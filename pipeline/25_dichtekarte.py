"""Bevölkerungsdichte als Bild für die Karte (einblendbare Ebene in der Ansicht „Umkreis“).

Liest das Raster aus 20_zensus.py, fasst je 3 × 3 Zellen zusammen (300 m) und rechnet es
in ein Bild in Web-Mercator um, das MapLibre direkt über die Karte legen kann.

Ergebnis:
  daten/data/dichte.png   RGBA, Farbe und Deckkraft nach Einwohnern je km² (logarithmisch)
  daten/data/dichte.json  Eckkoordinaten und Legende

    python pipeline/25_dichtekarte.py [--breite 2400]
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import BUILD, WEB_DATA, write_json  # noqa: E402

WEST, OST, SUED, NORD = 5.5, 15.5, 47.0, 55.3
D_MIN, D_MAX = 30.0, 15000.0   # Einwohner je km²: darunter durchsichtig, darüber dunkelste Farbe
BLOCK = 3                      # 3 × 3 Zellen = 300 m

# Farbverlauf (Anteil, R, G, B): hellgelb → orange → rot → dunkelviolett
FARBEN = [(0.0, 255, 237, 160), (0.35, 254, 178, 76), (0.6, 240, 59, 32), (0.8, 189, 0, 38), (1.0, 90, 0, 70)]

# ETRS89-LAEA (EPSG:3035), wie in api/einwohner.py, hier für ganze Felder
A = 6378137.0
F = 1 / 298.257222101
E2 = 2 * F - F * F
E = np.sqrt(E2)
LAT0, LON0, FE, FN = np.radians(52.0), np.radians(10.0), 4321000.0, 3210000.0


def _q(phi):
    s = np.sin(phi)
    return (1 - E2) * (s / (1 - E2 * s * s) - (1 / (2 * E)) * np.log((1 - E * s) / (1 + E * s)))


def to_laea(lat, lon):
    qp = _q(np.pi / 2)
    rq = A * np.sqrt(qp / 2)
    beta0 = np.arcsin(_q(LAT0) / qp)
    d = A * (np.cos(LAT0) / np.sqrt(1 - E2 * np.sin(LAT0) ** 2)) / (rq * np.cos(beta0))
    beta = np.arcsin(np.clip(_q(np.radians(lat)) / qp, -1, 1))
    dlon = np.radians(lon) - LON0
    b = rq * np.sqrt(2 / (1 + np.sin(beta0) * np.sin(beta) + np.cos(beta0) * np.cos(beta) * np.cos(dlon)))
    return FE + b * d * np.cos(beta) * np.sin(dlon), FN + (b / d) * (np.cos(beta0) * np.sin(beta) - np.sin(beta0) * np.cos(beta) * np.cos(dlon))


def merc_y(lat):
    return np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--breite", type=int, default=2400, help="Bildbreite in Pixeln")
    args = ap.parse_args()

    print("Dichtekarte")
    with open(BUILD / "einwohner.json", encoding="utf-8") as f:
        m = json.load(f)
    prefix = np.memmap(BUILD / "einwohner.u32", dtype="<u4", mode="r", shape=(m["nrows"], m["ncols"] + 1))
    zellen = np.diff(prefix, axis=1).astype(np.float32)
    rows, cols = (zellen.shape[0] // BLOCK) * BLOCK, (zellen.shape[1] // BLOCK) * BLOCK
    grob = zellen[:rows, :cols].reshape(rows // BLOCK, BLOCK, cols // BLOCK, BLOCK).sum(axis=(1, 3))
    del zellen
    # leicht glätten (Mittel über 3 × 3 Blöcke), damit einzelne Häuserblocks nicht flimmern
    p = np.pad(grob, 1)
    grob = sum(p[i:i + grob.shape[0], j:j + grob.shape[1]] for i in range(3) for j in range(3)) / 9
    seite = m["cell"] * BLOCK
    dichte_grob = grob / (seite / 1000) ** 2   # Einwohner je km²

    breite = args.breite
    y_n, y_s = merc_y(NORD), merc_y(SUED)
    hoehe = int(round(breite * (y_n - y_s) / np.radians(OST - WEST)))
    lon = WEST + (np.arange(breite) + 0.5) * (OST - WEST) / breite
    y = y_n - (np.arange(hoehe) + 0.5) * (y_n - y_s) / hoehe
    lat = np.degrees(2 * np.arctan(np.exp(y)) - np.pi / 2)
    x3035, y3035 = to_laea(lat[:, None], lon[None, :])
    c = np.floor((x3035 - m["x0"]) / seite).astype(np.int64)
    r = np.floor((y3035 - m["y0"]) / seite).astype(np.int64)
    ok = (c >= 0) & (c < dichte_grob.shape[1]) & (r >= 0) & (r < dichte_grob.shape[0])
    dichte = np.zeros((hoehe, breite), dtype=np.float32)
    dichte[ok] = dichte_grob[r[ok], c[ok]]

    t = np.clip((np.log10(np.maximum(dichte, 1e-6)) - np.log10(D_MIN)) / (np.log10(D_MAX) - np.log10(D_MIN)), 0, 1)
    stops = np.array([s[0] for s in FARBEN])
    rgba = np.zeros((hoehe, breite, 4), dtype=np.uint8)
    for k in range(3):
        rgba[..., k] = np.interp(t, stops, [s[k + 1] for s in FARBEN]).astype(np.uint8)
    rgba[..., 3] = np.where(dichte >= D_MIN, 110 + 130 * t, 0).astype(np.uint8)

    out = WEB_DATA / "dichte.png"
    Image.fromarray(rgba, "RGBA").save(out, optimize=True)
    print(f"  geschrieben: daten/data/dichte.png ({breite} × {hoehe}, {out.stat().st_size / 1e6:.1f} MB)")
    write_json(WEB_DATA / "dichte.json", {
        "bild": "data/dichte.png",
        "ecken": [[WEST, NORD], [OST, NORD], [OST, SUED], [WEST, SUED]],
        "min": D_MIN,
        "max": D_MAX,
        "farben": [f"#{r_:02x}{g:02x}{b:02x}" for _, r_, g, b in FARBEN],
    })


if __name__ == "__main__":
    main()
