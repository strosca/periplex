"""Einwohner im Umkreis: Kreisabfragen auf Präfixsummen-Rastern.

Drei Raster ergänzen sich, jedes Gebiet steckt in genau einem davon:
  einwohner  Deutschland, 100-m-Gitter (Zensus 2022), Projektion ETRS89-LAEA
  europa     EU, Schweiz, Liechtenstein, Norwegen, 1-km-Gitter (Eurostat 2021), ETRS89-LAEA
  welt       übrige Welt, 30 Bogensekunden (GHSL, geschätzt), geografische Koordinaten

Jede Rasterzeile speichert die laufende Summe von West nach Ost. Für einen Kreis werden
pro Zeile nur der westlichste und der östlichste Wert gelesen. Die Dateien sind per
Memory-Mapping geöffnet und belegen keinen eigenen Arbeitsspeicher. Sobald die kompakte
Fassung eines Rasters bereitliegt (siehe kompakt.py), kommen die Werte von dort.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from .kompakt import Kompakt, erstelle, oeffne

ERDRADIUS = 6371008.8  # Meter

# ETRS89-LAEA Europa (EPSG:3035) auf dem GRS80-Ellipsoid
_A = 6378137.0
_F = 1 / 298.257222101
_E2 = 2 * _F - _F * _F
_E = math.sqrt(_E2)
_LAT0 = math.radians(52.0)
_LON0 = math.radians(10.0)
_FE = 4321000.0
_FN = 3210000.0


def _q(phi):
    s = np.sin(phi)
    return (1 - _E2) * (s / (1 - _E2 * s * s) - (1 / (2 * _E)) * np.log((1 - _E * s) / (1 + _E * s)))


_QP = float(_q(math.pi / 2))
_RQ = _A * math.sqrt(_QP / 2)
_BETA0 = math.asin(float(_q(_LAT0)) / _QP)
_D = _A * (math.cos(_LAT0) / math.sqrt(1 - _E2 * math.sin(_LAT0) ** 2)) / (_RQ * math.cos(_BETA0))


def to_laea(lat, lon):
    """Geografische Koordinaten (Grad) nach EPSG:3035 in Metern; Zahlen oder NumPy-Felder."""
    beta = np.arcsin(np.clip(_q(np.radians(lat)) / _QP, -1.0, 1.0))
    dlon = np.radians(lon) - _LON0
    b = _RQ * np.sqrt(2 / (1 + math.sin(_BETA0) * np.sin(beta) + math.cos(_BETA0) * np.cos(beta) * np.cos(dlon)))
    x = _FE + b * _D * np.cos(beta) * np.sin(dlon)
    y = _FN + (b / _D) * (math.cos(_BETA0) * np.sin(beta) - math.sin(_BETA0) * np.cos(beta) * np.cos(dlon))
    return x, y


def abstand(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Großkreisentfernung in Metern."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * ERDRADIUS * math.asin(min(1.0, math.sqrt(a)))


def kreisrand(lat: float, lon: float, radius_m: float, n: int = 360) -> tuple[np.ndarray, np.ndarray]:
    """n + 1 Punkte auf dem Kreis um (lat, lon), geschlossen. Ergebnis (lat, lon) in Grad."""
    kurs = np.linspace(0.0, 2 * np.pi, n + 1)
    d = radius_m / ERDRADIUS
    p1 = math.radians(lat)
    p2 = np.arcsin(math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * np.cos(kurs))
    l2 = math.radians(lon) + np.arctan2(np.sin(kurs) * math.sin(d) * math.cos(p1), math.cos(d) - math.sin(p1) * np.sin(p2))
    return np.degrees(p2), np.degrees(l2)


class _Raster:
    def __init__(self, directory: Path, name: str):
        with open(directory / f"{name}.json", encoding="utf-8") as f:
            self.meta = json.load(f)
        self.ncols = int(self.meta["ncols"])
        self.nrows = int(self.meta["nrows"])
        self.name = name
        self.datei = directory / f"{name}.u32"
        self.prefix = np.memmap(self.datei, dtype="<u4", mode="r", shape=(self.nrows, self.ncols + 1))
        self.kompakt: Kompakt | None = None

    def oeffne_kompakt(self, ablage: Path) -> bool:
        """Nimmt die kompakte Fassung, falls sie schon da und aktuell ist."""
        self.kompakt = oeffne(ablage, self.name, self.datei, self.nrows, self.ncols)
        return self.kompakt is not None

    def erstelle_kompakt(self, ablage: Path) -> None:
        self.kompakt = erstelle(ablage, self.name, self.datei, self.nrows, self.ncols)

    def _werte(self, rows: np.ndarray, k: np.ndarray) -> np.ndarray:
        """Laufende Summe der Spalten 0..k-1 je Zeile."""
        kompakt = self.kompakt
        return kompakt.werte(rows, k) if kompakt else self.prefix[rows, k].astype(np.int64)

    def _summe(self, rows: np.ndarray, lo: np.ndarray, hi: np.ndarray) -> int:
        """Summe der Spalten lo..hi-1 je Zeile, über alle Zeilen."""
        ok = hi > lo
        if not ok.any():
            return 0
        rows, lo, hi = rows[ok], lo[ok], hi[ok]
        return int(self._werte(rows, hi).sum() - self._werte(rows, lo).sum())


class LaeaRaster(_Raster):
    """Raster in ETRS89-LAEA (Deutschland 100 m, Europa 1 km)."""

    REICHWEITE = 4.5e6  # weiter als so viele Meter liegt keine Rasterzelle von der Projektionsmitte entfernt
    BLOCK = 2048        # Zeilen je Rechenschritt, begrenzt den Arbeitsspeicher

    def __init__(self, directory: Path, name: str):
        super().__init__(directory, name)
        self.cell = float(self.meta["cell"])
        self.x0 = float(self.meta["x0"])
        self.y0 = float(self.meta["y0"])

    def im_kreis(self, lat: float, lon: float, radius_m: float) -> int:
        """Summe aller Zellen, deren Mittelpunkt im Kreis liegt.

        Der Kreisrand wird als Vieleck in die Rasterprojektion übertragen; je Rasterzeile
        ergibt der Schnitt mit dem Vieleck den westlichsten und östlichsten Punkt.
        """
        if abstand(lat, lon, 52.0, 10.0) > radius_m + self.REICHWEITE:
            return 0
        px, py = to_laea(*kreisrand(lat, lon, radius_m))
        c = self.cell
        row_lo = max(0, math.ceil((float(py.min()) - self.y0) / c - 0.5))
        row_hi = min(self.nrows - 1, math.floor((float(py.max()) - self.y0) / c - 0.5))
        if row_hi < row_lo:
            return 0
        x1, y1, x2, y2 = px[:-1], py[:-1], px[1:], py[1:]
        dy = np.where(y2 == y1, 1.0, y2 - y1)
        total = 0
        for start in range(row_lo, row_hi + 1, self.BLOCK):
            rows = np.arange(start, min(start + self.BLOCK, row_hi + 1))
            yc = (self.y0 + (rows + 0.5) * c)[:, None]
            schneidet = (y1[None, :] > yc) != (y2[None, :] > yc)
            xs = np.where(schneidet, x1[None, :] + (yc - y1[None, :]) / dy[None, :] * (x2 - x1)[None, :], np.nan)
            treffer = schneidet.any(axis=1)
            if not treffer.any():
                continue
            rows, xs = rows[treffer], xs[treffer]
            lo = np.clip(np.ceil((np.nanmin(xs, axis=1) - self.x0) / c - 0.5), 0, self.ncols).astype(np.int64)
            hi = np.clip(np.floor((np.nanmax(xs, axis=1) - self.x0) / c - 0.5) + 1, 0, self.ncols).astype(np.int64)
            total += self._summe(rows, lo, hi)
        return total


class WeltRaster(_Raster):
    """Weltweites Raster in geografischen Koordinaten. Werte sind mit `scale` multipliziert gespeichert."""

    def __init__(self, directory: Path, name: str):
        super().__init__(directory, name)
        m = self.meta
        self.lon0 = float(m["lon0"])   # westliche Kante von Spalte 0
        self.lat0 = float(m["lat0"])   # nördliche Kante von Zeile 0
        self.dx = float(m["dx"])
        self.dy = float(m["dy"])
        self.scale = float(m["scale"])

    def im_kreis(self, lat: float, lon: float, radius_m: float) -> int:
        """Kugelkappe: Auf jeder Breite reicht der Kreis gleich weit nach Westen wie nach Osten."""
        d = radius_m / ERDRADIUS
        row_lo = max(0, math.ceil((self.lat0 - (lat + math.degrees(d))) / self.dy - 0.5))
        row_hi = min(self.nrows - 1, math.floor((self.lat0 - (lat - math.degrees(d))) / self.dy - 0.5))
        if row_hi < row_lo:
            return 0
        rows = np.arange(row_lo, row_hi + 1)
        phi = np.radians(self.lat0 - (rows + 0.5) * self.dy)
        p0 = math.radians(lat)
        nenner = math.cos(p0) * np.cos(phi)
        arg = (math.cos(d) - math.sin(p0) * np.sin(phi)) / np.where(nenner < 1e-12, 1e-12, nenner)
        ok = arg < 1.0
        if not ok.any():
            return 0
        rows, arg = rows[ok], arg[ok]
        halb = np.degrees(np.arccos(np.clip(arg, -1.0, 1.0)))
        lo = np.ceil((lon - halb - self.lon0) / self.dx - 0.5).astype(np.int64)
        breite = np.minimum(np.floor((lon + halb - self.lon0) / self.dx - 0.5).astype(np.int64) + 1 - lo, self.ncols)
        okb = breite > 0
        rows, lo, breite = rows[okb], lo[okb], breite[okb]
        # über den 180. Längengrad hinweg: in zwei Stücke teilen
        lo = np.mod(lo, self.ncols)
        hi = lo + breite
        ueber = hi > self.ncols
        summe = self._summe(rows, lo, np.minimum(hi, self.ncols))
        if ueber.any():
            summe += self._summe(rows[ueber], np.zeros(int(ueber.sum()), dtype=np.int64), hi[ueber] - self.ncols)
        return int(round(summe / self.scale))
