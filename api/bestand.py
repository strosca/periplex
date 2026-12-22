"""Wo liegen die Daten, sind sie vollständig, und die daraus geladenen Raster.

Der Datenordner (von der Pipeline erzeugt, siehe README) hat diesen Aufbau:

    raster/   Raster und Listen für die API
    tiles/    Basiskarte, Schriften, Symbole, eigene Kacheln
    data/     erzeugte Daten für das Frontend
    vendor/   MapLibre und andere Bibliotheken

Sein Pfad steht in der Einstellungsdatei (über die Seite /einrichtung gesetzt). Ohne
Eintrag gilt die Umgebungsvariable PERIPLUS_DATEN, sonst der Ordner daten/ im Projekt.
"""
from __future__ import annotations

import json
import os
import secrets
import threading
from pathlib import Path

from .einwohner import LaeaRaster, WeltRaster
from .extras import Gipfel, Strassen

ROOT = Path(__file__).resolve().parent.parent
KONFIG = Path(os.environ.get("PERIPLUS_KONFIG") or ROOT / "einstellungen.json")
KOMPAKT = Path(os.environ.get("PERIPLUS_KOMPAKT") or KONFIG.parent / "kompakt")   # siehe api/kompakt.py

# (Bereich, Dateien oder Ordner relativ zum Datenordner, Pflicht?)
TEILE = [
    ("Einwohner Deutschland (Zensus)", ["raster/einwohner.json", "raster/einwohner.u32"], True),
    ("Einwohner übriges Europa (Eurostat)", ["raster/europa.json", "raster/europa.u32"], False),
    ("Einwohner übrige Welt (GHSL)", ["raster/welt.json", "raster/welt.u32"], False),
    ("Gleise und Flüsse (Kilometer)", ["raster/schienen.json", "raster/schienen.u32", "raster/fluesse.json", "raster/fluesse.u32"], False),
    ("Gipfel", ["raster/gipfel.npz"], False),
    ("Straßennamen", ["raster/strassen.npz"], False),
    ("Basiskarte Welt", ["tiles/welt.pmtiles"], True),
    ("Basiskarte Europa", ["tiles/europa.pmtiles"], False),
    ("Basiskarte Deutschland", ["tiles/deutschland.pmtiles"], False),
    ("Schriften und Kartensymbole", ["tiles/fonts", "tiles/sprites"], True),
    ("Bibliotheken (MapLibre)", ["vendor/maplibre-gl.js", "vendor/maplibre-gl.css", "vendor/pmtiles.js", "vendor/basemaps.js"], True),
    ("Orte und Weltkarte", ["data/orte.json", "data/welt-laender.json", "data/welt-meere.json", "data/welt-staedte.json", "data/welt-deutschland.json"], True),
    ("Dichtekarten", ["data/dichte.json", "data/dichte.png", "data/dichte-welt.json", "tiles/dichte"], False),
    ("Gleis- und Flusskarten", ["data/netze.json", "tiles/gleise", "tiles/fluesse"], False),
]


# ---------------------------------------------------------------- Einstellungen

def lies_einstellungen() -> dict:
    try:
        with open(KONFIG, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def schreibe_einstellungen(werte: dict) -> None:
    KONFIG.parent.mkdir(parents=True, exist_ok=True)
    tmp = KONFIG.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(werte, f, ensure_ascii=False, indent=2)
    os.replace(tmp, KONFIG)


def einrichtungscode() -> str:
    """Code für die Seite /einrichtung; wird beim ersten Start erzeugt und gespeichert."""
    werte = lies_einstellungen()
    if not werte.get("code"):
        alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
        code = "-".join("".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3))
        werte["code"] = code
        schreibe_einstellungen(werte)
    return werte["code"]


def gewaehlter_ordner() -> Path | None:
    eintrag = lies_einstellungen().get("daten") or os.environ.get("PERIPLUS_DATEN")
    if eintrag:
        return Path(eintrag)
    standard = ROOT / "daten"
    return standard if standard.is_dir() else None


# ---------------------------------------------------------------- Prüfung

def _lesbar(p: Path) -> bool:
    return os.access(p, os.R_OK | (os.X_OK if p.is_dir() else 0))


def pruefe(ordner: Path) -> list[dict]:
    """Für jeden Teil: vorhanden, lesbar, was fehlt."""
    ergebnis = []
    for name, dateien, pflicht in TEILE:
        fehlt = [d for d in dateien if not (ordner / d).exists()]
        gesperrt = [d for d in dateien if d not in fehlt and not _lesbar(ordner / d)]
        ergebnis.append({"name": name, "pflicht": pflicht, "fehlt": fehlt, "gesperrt": gesperrt,
                         "ok": not fehlt and not gesperrt})
    return ergebnis


def vollstaendig(pruefung: list[dict]) -> bool:
    return all(t["ok"] for t in pruefung if t["pflicht"])


def vorschlaege(ordner: Path) -> list[Path]:
    """Unterordner (bis zwei Ebenen tief), die wie ein Datenordner aussehen."""
    treffer = []
    try:
        for kind in sorted(ordner.iterdir()):
            if not kind.is_dir():
                continue
            if (kind / "raster" / "einwohner.json").exists():
                treffer.append(kind)
                continue
            for enkel in sorted(kind.iterdir()) if _lesbar(kind) else []:
                if enkel.is_dir() and (enkel / "raster" / "einwohner.json").exists():
                    treffer.append(enkel)
    except OSError:
        pass
    return treffer[:10]


# ---------------------------------------------------------------- geladene Daten

def _lade(klasse, verzeichnis: Path, *args):
    try:
        return klasse(verzeichnis, *args)
    except (FileNotFoundError, OSError, ValueError):
        return None


class Bestand:
    """Die Daten eines Ordners, so weit vorhanden. Fehlt ein Raster, fehlt nur seine Kennzahl."""

    def __init__(self, ordner: Path | None):
        self.ordner = ordner
        self.pruefung = pruefe(ordner) if ordner and ordner.is_dir() else []
        self.bereit = bool(self.pruefung) and vollstaendig(self.pruefung)
        r = ordner / "raster" if ordner else None
        laden = (lambda k, *a: _lade(k, r, *a)) if r and r.is_dir() else (lambda *_: None)
        # Reihenfolge = Genauigkeit. Fehlt ein Raster, zählt sein Gebiet nicht mit.
        self.raster = {
            "zensus": laden(LaeaRaster, "einwohner"),   # Deutschland, 100 m, gezählt
            "eurostat": laden(LaeaRaster, "europa"),    # übriges Europa, 1 km, gezählt
            "ghsl": laden(WeltRaster, "welt"),          # übrige Welt, ca. 1 km, geschätzt
        }
        self.schienen = laden(LaeaRaster, "schienen")
        self.fluesse = laden(LaeaRaster, "fluesse")
        self.gipfel = laden(Gipfel)
        self.strassen = laden(Strassen)

        # Kompakte Fassungen nutzen; fehlende im Hintergrund anlegen, so lange gilt das Original
        fehlend = [x for x in self._alle_raster() if not x.oeffne_kompakt(KOMPAKT)]
        if fehlend:
            fehlend.sort(key=lambda x: x.datei.stat().st_size)
            threading.Thread(target=self._bereite_auf, args=(fehlend,), name="kompakt", daemon=True).start()

    def _alle_raster(self) -> list:
        return [x for x in (*self.raster.values(), self.schienen, self.fluesse) if x is not None]

    @staticmethod
    def _bereite_auf(raster: list) -> None:
        print(f"Periplus: bereite {len(raster)} Raster für schnelle Abfragen auf (einmalig, "
              f"wenige Minuten) nach {KOMPAKT}", flush=True)
        for x in raster:
            try:
                x.erstelle_kompakt(KOMPAKT)
            except Exception as err:  # z. B. Platte voll: Dann bleibt es bei der langsamen Abfrage
                print(f"Periplus: {x.name} konnte nicht aufbereitet werden: {err}", flush=True)

    def aufbereitung(self) -> dict[str, bool]:
        """Je Raster: Liegt die kompakte Fassung bereit?"""
        return {x.name: x.kompakt is not None for x in self._alle_raster()}


_sperre = threading.Lock()
_stand: dict = {"schluessel": object(), "bestand": None}


def aktuell() -> Bestand:
    """Der Bestand zur aktuellen Einstellung; nach einer Änderung wird neu geladen.

    Die Einstellungsdatei wird nur neu gelesen, wenn sich ihr Änderungszeitpunkt ändert –
    so merkt das auch ein zweiter Server-Prozess.
    """
    try:
        mtime = KONFIG.stat().st_mtime_ns
    except FileNotFoundError:
        mtime = None
    if _stand["schluessel"] == mtime and _stand["bestand"] is not None:
        return _stand["bestand"]
    with _sperre:
        if _stand["schluessel"] != mtime or _stand["bestand"] is None:
            ordner = gewaehlter_ordner()
            alt = _stand["bestand"]
            if alt is None or alt.ordner != ordner:
                _stand["bestand"] = Bestand(ordner)
            _stand["schluessel"] = mtime
    return _stand["bestand"]


def neu_laden() -> Bestand:
    with _sperre:
        _stand["bestand"] = None
    return aktuell()
