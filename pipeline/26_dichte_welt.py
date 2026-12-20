"""Weltweite Bevölkerungsdichte als Kachelbilder für die Karte (Zoom 0 bis 6).

Rechnet das GHSL-Raster (siehe 23_welt.py) in Web-Mercator um und färbt es nach
Einwohnern je km². Die feinere Deutschlandkarte aus 25_dichtekarte.py liegt beim
Hineinzoomen darüber.

Ergebnis: web/tiles/dichte/{z}/{x}/{y}.png und web/data/dichte-welt.json

    python pipeline/26_dichte_welt.py     # setzt den GHSL-Download aus 23_welt.py voraus
"""
import sys
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import RAW, WEB, WEB_DATA, write_json  # noqa: E402

TIF = RAW / "ghsl" / "GHS_POP_E2025_GLOBE_R2023A_4326_30ss_V1_0.tif"
ZOOM = 6
KACHEL = 256
HALB = 20037508.342789244
D_MIN, D_MAX = 5.0, 15000.0
FARBEN = [(0.0, 255, 237, 160), (0.35, 254, 178, 76), (0.6, 240, 59, 32), (0.8, 189, 0, 38), (1.0, 90, 0, 70)]


def faerbe(dichte: np.ndarray) -> np.ndarray:
    t = np.clip((np.log10(np.maximum(dichte, 1e-9)) - np.log10(D_MIN)) / (np.log10(D_MAX) - np.log10(D_MIN)), 0, 1)
    stops = [s[0] for s in FARBEN]
    rgba = np.zeros(dichte.shape + (4,), dtype=np.uint8)
    for k in range(3):
        rgba[..., k] = np.interp(t, stops, [s[k + 1] for s in FARBEN]).astype(np.uint8)
    rgba[..., 3] = np.where(dichte >= D_MIN, 110 + 130 * t, 0).astype(np.uint8)
    return rgba


def main() -> None:
    print("Dichtekarte weltweit")
    n = KACHEL * 2**ZOOM
    pixel = 2 * HALB / n
    menschen = np.zeros((n, n), dtype=np.float32)
    with rasterio.open(TIF) as src:
        print(f"  rechne {src.width} × {src.height} nach Web-Mercator um ({n} × {n}) …")
        reproject(
            source=rasterio.band(src, 1), destination=menschen,
            src_nodata=src.nodata, dst_nodata=0,
            dst_transform=from_origin(-HALB, HALB, pixel, pixel), dst_crs="EPSG:3857",
            resampling=Resampling.sum, num_threads=4,
        )
    menschen[~(menschen > 0)] = 0
    # Fläche eines Pixels am Boden: Mercator streckt mit 1 / cos(Breite)
    y = HALB - (np.arange(n) + 0.5) * pixel
    cos = 1 / np.cosh(y / 6378137.0)
    dichte = menschen / ((pixel / 1000) ** 2 * (cos**2)[:, None])
    del menschen

    ziel = WEB / "tiles" / "dichte"
    anzahl = 0
    for z in range(ZOOM, -1, -1):
        k = 2**z
        for ty in range(k):
            for tx in range(k):
                teil = dichte[ty * KACHEL:(ty + 1) * KACHEL, tx * KACHEL:(tx + 1) * KACHEL]
                pfad = ziel / str(z) / str(tx) / f"{ty}.png"
                pfad.parent.mkdir(parents=True, exist_ok=True)
                Image.fromarray(faerbe(teil), "RGBA").save(pfad, optimize=True)
                anzahl += 1
        # nächste, gröbere Stufe: je 2 × 2 Pixel mitteln
        if z:
            m = dichte.shape[0] // 2
            dichte = dichte.reshape(m, 2, m, 2).mean(axis=(1, 3))
    groesse = sum(f.stat().st_size for f in ziel.rglob("*.png"))
    print(f"  {anzahl:,} Kacheln, {groesse / 1e6:.0f} MB")
    write_json(WEB_DATA / "dichte-welt.json", {
        "kacheln": "tiles/dichte/{z}/{x}/{y}.png",
        "maxzoom": ZOOM,
        "min": D_MIN,
        "max": D_MAX,
        "farben": [f"#{r:02x}{g:02x}{b:02x}" for _, r, g, b in FARBEN],
    })


if __name__ == "__main__":
    main()
