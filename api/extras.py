"""Weitere Abfragen neben den Einwohnern: höchster Gipfel im Umkreis und Straßennamen-Suche."""
from __future__ import annotations

import math
import re
from pathlib import Path

import numpy as np

from .einwohner import ERDRADIUS


class Gipfel:
    """Benannte Gipfel weltweit (GeoNames)."""

    def __init__(self, directory: Path):
        d = np.load(directory / "gipfel.npz")
        self.lat = d["lat"].astype(np.float64)
        self.lon = d["lon"].astype(np.float64)
        self.hoehe = d["hoehe"]
        self.namen = str(d["namen"]).split("\n")

    def hoechster(self, lat: float, lon: float, radius_m: float) -> dict | None:
        band = math.degrees(radius_m / ERDRADIUS)
        kandidaten = np.flatnonzero(np.abs(self.lat - lat) <= band)
        if not len(kandidaten):
            return None
        p1, p2 = math.radians(lat), np.radians(self.lat[kandidaten])
        a = np.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * np.cos(p2) * np.sin(np.radians(self.lon[kandidaten] - lon) / 2) ** 2
        drin = kandidaten[2 * ERDRADIUS * np.arcsin(np.minimum(1.0, np.sqrt(a))) <= radius_m]
        if not len(drin):
            return None
        i = int(drin[np.argmax(self.hoehe[drin])])
        return {"name": self.namen[i], "hoehe": int(self.hoehe[i]), "lat": round(float(self.lat[i]), 4),
                "lon": round(float(self.lon[i]), 4), "anzahl": int(len(drin))}


class Strassen:
    """Straßennamen Deutschlands (OpenStreetMap), ein Punkt je Name und Gegend."""

    MAX_PUNKTE = 30000

    def __init__(self, directory: Path):
        d = np.load(directory / "strassen.npz")
        self.namen = str(d["namen"]).split("\n")
        self.blob = "\n".join(n.lower() for n in self.namen)
        # Zeichenposition, an der jeder Name im Suchtext beginnt
        self.anfang = np.cumsum([0] + [len(n) + 1 for n in self.blob.split("\n")])[:-1]
        self.start = d["start"]
        self.lat, self.lon, self.land = d["lat"], d["lon"], d["land"]
        self.laender = [str(x) for x in d["laender"]]
        self.pro_land = [int(x) for x in d["pro_land"]]

    @staticmethod
    def regex(muster: str) -> re.Pattern | None:
        """-weg Endung · Karl- Anfang · *marx* mit Platzhalter · sonst: kommt irgendwo vor."""
        s = muster.strip().lower()
        anfang = ende = False
        if s.startswith("-"):
            ende, s = True, s[1:]
        elif s.endswith("-"):
            anfang, s = True, s[:-1]
        if len(re.sub(r"[*\s-]", "", s)) < 3:
            return None
        frei = r"[^\n]*"
        kern = frei.join(re.escape(t) for t in s.split("*"))
        if "*" in s:
            return re.compile(f"^{kern}$", re.M)
        if ende:
            return re.compile(f"^{frei}{kern}$", re.M)
        if anfang:
            return re.compile(f"^{kern}{frei}$", re.M)
        return re.compile(f"^{frei}{kern}{frei}$", re.M)

    def suche(self, muster: str) -> dict | None:
        rx = self.regex(muster)
        if rx is None:
            return None
        pos = np.fromiter((m.start() for m in rx.finditer(self.blob)), dtype=np.int64)
        idx = np.searchsorted(self.anfang, pos)
        if not len(idx):
            return {"namen": 0, "stellen": 0, "pro_land": [0] * len(self.laender), "haeufigste": [], "punkte": []}
        anzahl = self.start[idx + 1] - self.start[idx]
        zeilen = np.concatenate([np.arange(self.start[i], self.start[i + 1]) for i in idx]) if len(idx) < 200000 else None
        if zeilen is None:  # sehr viele Namen: Zeilen ohne Python-Schleife bestimmen
            marke = np.zeros(len(self.lat) + 1, dtype=np.int32)
            np.add.at(marke, self.start[idx], 1)
            np.add.at(marke, self.start[idx + 1], -1)
            zeilen = np.flatnonzero(np.cumsum(marke[:-1]) > 0)
        pro_land = np.bincount(self.land[zeilen], minlength=len(self.laender))
        top = np.argsort(-anzahl)[:8]
        if len(zeilen) > self.MAX_PUNKTE:
            zeilen = np.sort(np.random.default_rng(0).choice(zeilen, self.MAX_PUNKTE, replace=False))
        name_von = np.searchsorted(self.start, zeilen, side="right") - 1
        return {
            "namen": int(len(idx)),
            "stellen": int(anzahl.sum()),
            "pro_land": [int(x) for x in pro_land],
            "haeufigste": [[self.namen[idx[i]], int(anzahl[i])] for i in top],
            "punkte": [[round(float(self.lat[z]), 4), round(float(self.lon[z]), 4), int(self.land[z]), self.namen[n]]
                       for z, n in zip(zeilen, name_von)],
        }
