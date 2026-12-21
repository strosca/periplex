"""Weltdaten für die Ansicht „Linie“ aufbereiten (Natural Earth, Public Domain).

Ergebnis in daten/data/:
  welt-laender.json  GeoJSON, Ländergrenzen 1:50 Mio., nur deutscher Name + Kürzel
  welt-deutschland.json  GeoJSON, die Bundesländer (1:10 Mio.) als Umriss Deutschlands
  welt-meere.json    GeoJSON, Meere und Ozeane (zum Benennen von Wasserabschnitten)
  welt-staedte.json  kompakte Liste [name, land, lat, lon, einwohner]

    python pipeline/10_welt.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import RAW, WEB_DATA, download, write_json  # noqa: E402

NE_TAG = "v5.1.2"
NE_BASE = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{NE_TAG}/geojson"
NE_DIR = RAW / "naturalearth"

COUNTRIES = "ne_50m_admin_0_countries"
MARINE = "ne_50m_geography_marine_polys"
PLACES = "ne_10m_populated_places"
STATES = "ne_10m_admin_1_states_provinces"

DECIMALS = 2  # ca. 1 km, reicht für den Weltmaßstab

# Natural Earth nennt manche Länder förmlicher, als man sie im Alltag sagt.
NAMEN = {
    "Volksrepublik China": "China",
    "Vereinigte Staaten": "USA",
    "Republik China": "Taiwan",
}


def load(name: str) -> dict:
    path = download(f"{NE_BASE}/{name}.geojson", NE_DIR / f"{name}.geojson")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def round_ring(ring: list) -> list | None:
    out = []
    for x, y, *_ in ring:
        p = [round(x, DECIMALS), round(y, DECIMALS)]
        if not out or out[-1] != p:
            out.append(p)
    if len(out) < 4:
        return None
    if out[0] != out[-1]:
        out.append(out[0])
    return out


def simplify_geometry(geom: dict) -> dict | None:
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    result = []
    for poly in polys:
        rings = [r for r in (round_ring(ring) for ring in poly) if r]
        # ein Polygon ohne gültigen Außenring entfällt komplett
        if rings and round_ring(poly[0]):
            result.append(rings)
    if not result:
        return None
    return {"type": "MultiPolygon", "coordinates": result}


def build_countries() -> dict[str, str]:
    src = load(COUNTRIES)
    names: dict[str, str] = {}
    feats = []
    for f in src["features"]:
        p = f["properties"]
        name = p.get("NAME_DE") or p["NAME"]
        name = NAMEN.get(name, name)
        names[p["ADM0_A3"]] = name
        geom = simplify_geometry(f["geometry"])
        if geom:
            feats.append({"type": "Feature", "properties": {"name": name, "a3": p["ADM0_A3"]}, "geometry": geom})
    feats.sort(key=lambda f: f["properties"]["name"])
    write_json(WEB_DATA / "welt-laender.json", {"type": "FeatureCollection", "features": feats})
    return names


def build_germany() -> None:
    """Die 16 Bundesländer als Flächen: genauer als der Länderumriss 1:50 Mio.
    Dient der Ansicht „Umkreis“ für den Hinweis, dass ein Kreis über die Grenze reicht."""
    feats = []
    for f in load(STATES)["features"]:
        p = f["properties"]
        if p.get("iso_a2") != "DE":
            continue
        geom = simplify_geometry(f["geometry"])
        if geom:
            feats.append({"type": "Feature", "properties": {"name": p.get("name_de") or p["name"]}, "geometry": geom})
    write_json(WEB_DATA / "welt-deutschland.json", {"type": "FeatureCollection", "features": feats})


def build_marine() -> None:
    src = load(MARINE)
    feats = []
    for f in src["features"]:
        p = f["properties"]
        name = p.get("name_de") or p.get("name")
        geom = simplify_geometry(f["geometry"])
        if name and geom:
            feats.append((p.get("scalerank", 0), {"type": "Feature", "properties": {"name": name}, "geometry": geom}))
    # kleinere Meere zuerst: der erste Treffer ist dann der genaueste Name
    feats.sort(key=lambda t: -t[0])
    write_json(WEB_DATA / "welt-meere.json", {"type": "FeatureCollection", "features": [f for _, f in feats]})


def build_places(country_names: dict[str, str]) -> None:
    src = load(PLACES)
    rows = []
    for f in src["features"]:
        p = f["properties"]
        lon, lat = f["geometry"]["coordinates"][:2]
        name = p.get("NAME_DE") or p["NAME"]
        country = country_names.get(p.get("ADM0_A3")) or p.get("ADM0NAME") or ""
        rows.append([name, country, round(lat, 3), round(lon, 3), int(p.get("POP_MAX") or 0)])
    rows.sort(key=lambda r: -r[4])
    write_json(WEB_DATA / "welt-staedte.json", rows)


if __name__ == "__main__":
    print("Weltdaten (Natural Earth)")
    names = build_countries()
    build_germany()
    build_marine()
    build_places(names)
