"""Alle Siedlungsnamen Deutschlands aus OpenStreetMap ziehen (ODbL).

Liest den Deutschland-Extrakt von Geofabrik, behält Punkte mit place=city/town/village/
hamlet/suburb/quarter und ordnet jedem Ort über die Ländergrenzen von Natural Earth
(1:10 Mio.) ein Bundesland zu. Orte außerhalb Deutschlands entfallen dabei.

Ergebnis: daten/data/orte.json, spaltenweise und nach Bedeutung sortiert
  { "laender": [...16 Namen], "arten": [...],
    "name": [...], "lat": [Grad × 10000], "lon": [Grad × 10000], "art": [Index], "land": [Index],
    "einw": [Einwohner laut OSM, 0 = unbekannt] }

    python pipeline/40_orte.py            # lädt ca. 4,9 GB, läuft einige Minuten
"""
import json
import sys
from pathlib import Path

import numpy as np
import osmium

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import RAW, WEB_DATA, download, write_json  # noqa: E402

PBF_URL = "https://download.geofabrik.de/europe/germany-latest.osm.pbf"
NE_TAG = "v5.1.2"
STATES_URL = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{NE_TAG}/geojson/ne_10m_admin_1_states_provinces.geojson"

# Reihenfolge = Rang bei der Suche
ARTEN = ["city", "town", "village", "suburb", "quarter", "hamlet"]


def lese_orte(pbf: Path) -> list[tuple]:
    orte = []
    fp = osmium.FileProcessor(str(pbf), osmium.osm.NODE).with_filter(osmium.filter.KeyFilter("place"))
    for n in fp:
        art = n.tags.get("place")
        name = n.tags.get("name")
        if art not in ARTEN or not name:
            continue
        try:
            pop = int(n.tags.get("population", "0").replace(".", "").replace(" ", ""))
        except ValueError:
            pop = 0
        orte.append((name.strip(), n.location.lat, n.location.lon, ARTEN.index(art), pop))
    return orte


def in_ring(x: np.ndarray, y: np.ndarray, ring: np.ndarray) -> np.ndarray:
    """Strahltest für viele Punkte gleichzeitig."""
    inside = np.zeros(len(x), dtype=bool)
    x1, y1 = ring[:-1, 0], ring[:-1, 1]
    x2, y2 = ring[1:, 0], ring[1:, 1]
    for i in range(len(x1)):
        if y1[i] == y2[i]:
            continue
        cross = ((y1[i] > y) != (y2[i] > y)) & (x < (x2[i] - x1[i]) * (y - y1[i]) / (y2[i] - y1[i]) + x1[i])
        inside ^= cross
    return inside


def bundeslaender(lat: np.ndarray, lon: np.ndarray) -> tuple[list[str], np.ndarray]:
    path = download(STATES_URL, RAW / "naturalearth" / "ne_10m_admin_1_states_provinces.geojson")
    with open(path, encoding="utf-8") as f:
        feats = [ft for ft in json.load(f)["features"] if ft["properties"].get("iso_a2") == "DE"]
    feats.sort(key=lambda ft: ft["properties"].get("name_de") or ft["properties"]["name"])
    namen = [(ft["properties"].get("name_de") or ft["properties"]["name"]).replace("Freie Hansestadt ", "") for ft in feats]
    land = np.full(len(lat), -1, dtype=np.int16)
    for idx, ft in enumerate(feats):
        g = ft["geometry"]
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        for poly in polys:
            outer = np.asarray(poly[0], dtype=np.float64)[:, :2]
            box = (lon >= outer[:, 0].min()) & (lon <= outer[:, 0].max()) & (lat >= outer[:, 1].min()) & (lat <= outer[:, 1].max()) & (land < 0)
            cand = np.flatnonzero(box)
            if not len(cand):
                continue
            inside = in_ring(lon[cand], lat[cand], outer)
            for hole in poly[1:]:  # z. B. Berlin in Brandenburg, Bremen in Niedersachsen
                inside &= ~in_ring(lon[cand], lat[cand], np.asarray(hole, dtype=np.float64)[:, :2])
            land[cand[inside]] = idx
    return namen, land


def main() -> None:
    print("Ortsnamen aus OpenStreetMap")
    pbf = download(PBF_URL, RAW / "osm" / "germany-latest.osm.pbf")
    print("  lese Orte (dauert einige Minuten) …")
    orte = lese_orte(pbf)
    print(f"  {len(orte):,} Orte mit Namen im Extrakt")

    lat = np.array([o[1] for o in orte])
    lon = np.array([o[2] for o in orte])
    laender, land = bundeslaender(lat, lon)
    print(f"  {int((land >= 0).sum()):,} davon in Deutschland")

    # wichtigste zuerst: Art, dann Einwohnerzahl, dann Name
    order = sorted((i for i in range(len(orte)) if land[i] >= 0), key=lambda i: (orte[i][3], -orte[i][4], orte[i][0]))
    write_json(WEB_DATA / "orte.json", {
        "quelle": "© OpenStreetMap-Mitwirkende, ODbL 1.0",
        "laender": laender,
        "arten": ARTEN,
        "name": [orte[i][0] for i in order],
        "lat": [round(orte[i][1] * 1e4) for i in order],
        "lon": [round(orte[i][2] * 1e4) for i in order],
        "art": [orte[i][3] for i in order],
        "land": [int(land[i]) for i in order],
        # Einwohnerzahl laut OSM-Angabe "population"; 0 = nicht angegeben
        "einw": [orte[i][4] for i in order],
    })
    for idx, name in enumerate(laender):
        print(f"    {name}: {int((land == idx).sum()):,}")


if __name__ == "__main__":
    main()
