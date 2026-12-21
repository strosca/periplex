"""Weltweite Bevölkerung (GHSL GHS-POP, 30 Bogensekunden ≈ 1 km) als Präfixsummen-Raster.

Deckt alles ab, was weder das deutsche 100-m-Raster (20_zensus.py) noch das
Eurostat-Raster (22_europa.py) enthält. Damit niemand doppelt zählt, werden GHSL-Zellen
auf 0 gesetzt, deren Mittelpunkt in einer Zelle liegt, die ein Land an Eurostat gemeldet hat.

GHSL ist eine Modellrechnung: Zensuszahlen der Länder werden anhand von Satellitenbildern
der Bebauung auf das Raster verteilt. Die Werte sind Schätzungen mit Nachkommastellen;
gespeichert wird die laufende Zeilensumme mal SCALE als Ganzzahl.

Quelle: Europäische Kommission, Gemeinsame Forschungsstelle (JRC), GHS-POP R2023A, CC BY 4.0.

Ergebnis in daten/raster/: welt.u32 (ca. 3,7 GB) und welt.json

    python pipeline/23_welt.py            # setzt 22_europa.py voraus
"""
import csv
import io
import re
import sys
import zipfile
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from api.einwohner import to_laea  # noqa: E402
from common import BUILD, RAW, download, write_json  # noqa: E402

JAHR = 2025
NAME = f"GHS_POP_E{JAHR}_GLOBE_R2023A_4326_30ss_V1_0"
URL = f"https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E{JAHR}_GLOBE_R2023A_4326_30ss/V1-0/{NAME}.zip"
EUROSTAT_ZIP = RAW / "eurostat" / "Eurostat_Census-GRID_2021_V3.zip"

SCALE = 16     # Auflösung der gespeicherten Summen: 1/16 Person
BLOCK = 256    # Zeilen je Durchgang
# Bereich, in dem Eurostat-Zellen liegen können (Europa mit Kanaren, Azoren, Zypern)
EU_LAT = (24.0, 73.0)
EU_LON = (-35.0, 50.0)
GRID_ID = re.compile(r"RES1000mN(\d+)E(\d+)$")


def eurostat_maske() -> tuple[np.ndarray, int, int]:
    """Wahr für jede 1-km-Zelle (EPSG:3035), die im Eurostat-Gitter vorkommt – bewohnt oder nicht."""
    xs, ys = [], []
    with zipfile.ZipFile(EUROSTAT_ZIP) as z:
        name = next(n for n in z.namelist() if n.endswith("_V3.csv"))
        with z.open(name) as raw:
            for row in csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8", newline="")):
                m = GRID_ID.search(row["GRD_ID"])
                if m:
                    ys.append(int(m.group(1)) // 1000)
                    xs.append(int(m.group(2)) // 1000)
    x, y = np.array(xs), np.array(ys)
    x0, y0 = int(x.min()), int(y.min())
    maske = np.zeros((int(y.max()) - y0 + 1, int(x.max()) - x0 + 1), dtype=bool)
    maske[y - y0, x - x0] = True
    return maske, x0, y0


def main() -> None:
    print(f"GHSL GHS-POP {JAHR}, Bevölkerung weltweit")
    zpath = download(URL, RAW / "ghsl" / f"{NAME}.zip")
    tif = RAW / "ghsl" / f"{NAME}.tif"
    if not tif.exists():
        print("  entpacke GeoTIFF")
        with zipfile.ZipFile(zpath) as z:
            z.extract(f"{NAME}.tif", tif.parent)

    print("  lese Eurostat-Abdeckung")
    maske, mx0, my0 = eurostat_maske()

    with rasterio.open(tif) as src:
        t = src.transform
        if abs(t.b) > 1e-12 or abs(t.d) > 1e-12 or t.e >= 0:
            raise SystemExit("Unerwartete Ausrichtung des GeoTIFF.")
        ncols, nrows = src.width, src.height
        lon0, lat0, dx, dy = t.c, t.f, t.a, -t.e
        nodata = src.nodata
        print(f"  Raster {ncols} × {nrows}, Zelle {dx * 3600:.0f} Bogensekunden, Ursprung {lon0:.4f}, {lat0:.4f}")

        lon = lon0 + (np.arange(ncols) + 0.5) * dx
        eu_cols = np.flatnonzero((lon >= EU_LON[0]) & (lon <= EU_LON[1]))
        c0, c1 = int(eu_cols[0]), int(eu_cols[-1]) + 1

        ziel = np.memmap(BUILD / "welt.u32", dtype="<u4", mode="w+", shape=(nrows, ncols + 1))
        gesamt = 0.0
        entfernt = 0.0
        groesste = 0.0
        for r0 in range(0, nrows, BLOCK):
            n = min(BLOCK, nrows - r0)
            block = src.read(1, window=Window(0, r0, ncols, n)).astype(np.float64)
            if nodata is not None:
                block[block == nodata] = 0
            block[~(block > 0)] = 0   # auch NaN und negative Füllwerte

            lat = lat0 - (r0 + np.arange(n) + 0.5) * dy
            if lat.max() >= EU_LAT[0] and lat.min() <= EU_LAT[1]:
                x, y = to_laea(lat[:, None], lon[None, c0:c1])
                mx = np.floor(x / 1000).astype(np.int64) - mx0
                my = np.floor(y / 1000).astype(np.int64) - my0
                drin = (mx >= 0) & (mx < maske.shape[1]) & (my >= 0) & (my < maske.shape[0])
                gedeckt = np.zeros(drin.shape, dtype=bool)
                gedeckt[drin] = maske[my[drin], mx[drin]]
                teil = block[:, c0:c1]
                entfernt += float(teil[gedeckt].sum())
                teil[gedeckt] = 0

            summen = np.cumsum(block, axis=1)
            gesamt += float(summen[:, -1].sum())
            groesste = max(groesste, float(summen[:, -1].max()))
            ziel[r0:r0 + n, 0] = 0
            ziel[r0:r0 + n, 1:] = np.rint(summen * SCALE).astype(np.uint32)
            if r0 % (BLOCK * 16) == 0:
                print(f"\r  Zeile {r0:,} von {nrows:,}", end="", flush=True)
        print()
        if groesste * SCALE >= 2**32:
            raise SystemExit("Zeilensumme passt nicht in 32 Bit – SCALE verkleinern.")
        ziel.flush()

    print(f"  {gesamt:,.0f} Menschen außerhalb des Eurostat-Gebiets, {entfernt:,.0f} dort herausgenommen")
    print(f"  geschrieben: daten/raster/welt.u32 ({(BUILD / 'welt.u32').stat().st_size / 1e9:.1f} GB)")
    write_json(BUILD / "welt.json", {
        "crs": "EPSG:4326",
        "lon0": lon0,
        "lat0": lat0,
        "dx": dx,
        "dy": dy,
        "ncols": ncols,
        "nrows": nrows,
        "scale": SCALE,
        "einwohner": round(gesamt),
        "stichtag": str(JAHR),
        "quelle": f"Europäische Kommission, JRC: GHS-POP R2023A, Schätzung für {JAHR}, ohne Eurostat-Gebiet",
    })


if __name__ == "__main__":
    main()
