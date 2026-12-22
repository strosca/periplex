"""Kompakte Fassung der Raster, damit Abfragen auch von einer Festplatte (HDD) schnell sind.

Die Raster der Pipeline enthalten für jede Zelle die laufende Zeilensumme. Eine Abfrage braucht
daraus nur zwei Werte je Zeile, aber die liegen weit auseinander: Eine Festplatte muss für jede
Zeile neu positionieren, bei großen Kreisen zehntausendfach.

Fast alle Zellen sind jedoch unbewohnt, die Summe ändert sich dort nicht. Hier stehen deshalb nur
die Stellen, an denen sie sich ändert – je Zeile hintereinander. Aus 3,7 GB für die Welt werden so
wenige hundert MB, die der Server beim Start in den Arbeitsspeicher holt. Die Ergebnisse sind
exakt dieselben.

Angelegt werden die Dateien einmalig im Hintergrund, neben der Einstellungsdatei (auf dem Server
/var/lib/periplus/kompakt, änderbar mit PERIPLUS_KOMPAKT). Ändert sich ein Raster im Datenordner,
wird seine kompakte Fassung beim nächsten Einlesen erneuert.

    zeilen.npy    nrows + 1 Positionen: Zeile z belegt die Einträge zeilen[z] .. zeilen[z + 1]
    spalten.bin   Spalte jeder Zelle, die etwas enthält
    summen.bin    laufende Zeilensumme einschließlich dieser Zelle (uint32)
    stand.json    aus welcher Datei das Ganze entstanden ist
"""
from __future__ import annotations

import json
import mmap
import os
import shutil
import tempfile
import threading
import time
from pathlib import Path

import numpy as np

VERSION = 1
BLOCK_BYTES = 16 * 2**20   # so viel wird beim Aufbereiten am Stück gelesen

_sperre = threading.Lock()


def _stand(quelle: Path, nrows: int, ncols: int) -> dict:
    s = quelle.stat()
    return {"version": VERSION, "quelle": str(quelle), "bytes": s.st_size, "geaendert": s.st_mtime_ns,
            "nrows": nrows, "ncols": ncols}


class Kompakt:
    """Liest eine kompakte Fassung. `werte` liefert dasselbe wie prefix[rows, k] im Original."""

    def __init__(self, ordner: Path):
        self.zeilen = np.load(ordner / "zeilen.npy")
        with open(ordner / "stand.json", encoding="utf-8") as f:
            ncols = json.load(f)["ncols"]
        self.spalten = self._oeffne(ordner / "spalten.bin", _spaltentyp(ncols))
        self.summen = self._oeffne(ordner / "summen.bin", "<u4")

    def _oeffne(self, pfad: Path, typ: str) -> np.ndarray:
        n = int(self.zeilen[-1])
        if pfad.stat().st_size != n * np.dtype(typ).itemsize:
            raise ValueError(f"{pfad} ist unvollständig")
        if n == 0:
            return np.zeros(0, dtype=typ)
        # Memory-Mapping: Wird der Speicher anderswo gebraucht, darf das System die Seiten abgeben
        with open(pfad, "rb") as f:
            karte = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
        if hasattr(mmap, "MADV_WILLNEED"):
            karte.madvise(mmap.MADV_WILLNEED)
        return np.frombuffer(karte, dtype=typ)

    def werte(self, rows: np.ndarray, k: np.ndarray) -> np.ndarray:
        """Laufende Summe der Spalten 0 .. k-1 je Zeile. Binäre Suche in allen Zeilen gleichzeitig."""
        anfang = self.zeilen[rows]
        lo, hi = anfang.copy(), self.zeilen[rows + 1]
        while True:
            offen = np.flatnonzero(lo < hi)
            if not len(offen):
                break
            mitte = (lo[offen] + hi[offen]) >> 1
            links = self.spalten[mitte] < k[offen]
            lo[offen[links]] = mitte[links] + 1
            hi[offen[~links]] = mitte[~links]
        ergebnis = np.zeros(len(rows), dtype=np.int64)
        da = lo > anfang
        ergebnis[da] = self.summen[lo[da] - 1]
        return ergebnis


def _spaltentyp(ncols: int) -> str:
    return "<u2" if ncols <= 65536 else "<u4"


def oeffne(ablage: Path, name: str, quelle: Path, nrows: int, ncols: int) -> Kompakt | None:
    """Die fertige kompakte Fassung, oder None, wenn sie fehlt oder nicht mehr zum Raster passt."""
    ordner = ablage / name
    try:
        with open(ordner / "stand.json", encoding="utf-8") as f:
            if json.load(f) != _stand(quelle, nrows, ncols):
                return None
        return Kompakt(ordner)
    except (OSError, ValueError, KeyError):
        return None


def erstelle(ablage: Path, name: str, quelle: Path, nrows: int, ncols: int) -> Kompakt:
    """Legt die kompakte Fassung an. Liest das Raster einmal von vorn bis hinten, ohne Sprünge."""
    with _sperre:
        fertig = oeffne(ablage, name, quelle, nrows, ncols)  # vielleicht war ein anderer schneller
        if fertig:
            return fertig
        ablage.mkdir(parents=True, exist_ok=True)
        for rest in ablage.glob(f"{name}.neu-*"):   # von einem abgebrochenen Lauf
            shutil.rmtree(rest, ignore_errors=True)
        stand = _stand(quelle, nrows, ncols)
        if stand["bytes"] != nrows * (ncols + 1) * 4:
            raise ValueError(f"{quelle} hat nicht die erwartete Größe")
        start = time.monotonic()
        neu = Path(tempfile.mkdtemp(prefix=f"{name}.neu-", dir=ablage))
        try:
            anzahl = np.zeros(nrows, dtype=np.int64)
            je_block = max(1, BLOCK_BYTES // ((ncols + 1) * 4))
            with open(quelle, "rb") as roh, open(neu / "spalten.bin", "wb") as sp, open(neu / "summen.bin", "wb") as su:
                for z in range(0, nrows, je_block):
                    n = min(je_block, nrows - z)
                    p = np.fromfile(roh, dtype="<u4", count=n * (ncols + 1)).reshape(n, ncols + 1)
                    zeile, spalte = np.nonzero(p[:, 1:] != p[:, :-1])
                    anzahl[z:z + n] = np.bincount(zeile, minlength=n)
                    spalte.astype(_spaltentyp(ncols)).tofile(sp)
                    p[zeile, spalte + 1].tofile(su)
            np.save(neu / "zeilen.npy", np.concatenate([[0], np.cumsum(anzahl)]).astype(np.int64))
            with open(neu / "stand.json", "w", encoding="utf-8") as f:
                json.dump(stand, f, ensure_ascii=False, indent=2)
            shutil.rmtree(ablage / name, ignore_errors=True)
            os.replace(neu, ablage / name)
        except BaseException:
            shutil.rmtree(neu, ignore_errors=True)
            raise
        mb = sum(d.stat().st_size for d in (ablage / name).iterdir()) / 1e6
        print(f"Periplus: {name} aufbereitet ({stand['bytes'] / 1e6:,.0f} MB -> {mb:,.0f} MB, "
              f"{time.monotonic() - start:.0f} s)", flush=True)
        return Kompakt(ablage / name)
