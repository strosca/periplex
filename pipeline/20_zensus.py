"""Zensus-2022-Gitter (Einwohner je 100-m-Zelle) in ein Präfixsummen-Raster umwandeln.

Quelle: Statistische Ämter des Bundes und der Länder, Zensus 2022,
Datenlizenz Deutschland – Namensnennung – Version 2.0.

Ergebnis in daten/raster/:
  einwohner.u32   uint32 (little endian), Form (nrows, ncols + 1). Jede Zeile enthält die
                  laufende Summe der Einwohner von West nach Ost, beginnend mit 0. Die
                  Einwohner der Spalten a..b einer Zeile sind damit P[z, b + 1] - P[z, a].
  einwohner.json  Lage des Rasters in EPSG:3035 (ETRS89-LAEA) und Kennzahlen.

Die API braucht für eine Kreisabfrage pro Rasterzeile nur zwei Werte aus dieser Datei.

    python pipeline/20_zensus.py
"""
import io
import sys
import zipfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import BUILD, RAW, download, write_json  # noqa: E402

URL = "https://www.destatis.de/static/DE/zensus/gitterdaten/Zensus2022_Bevoelkerungszahl.zip"
CELL = 100   # Meter
PAD = 10     # leere Zellen Rand


def main() -> None:
    print("Zensus 2022, Einwohner im 100-m-Gitter")
    zpath = download(URL, RAW / "zensus" / "Zensus2022_Bevoelkerungszahl.zip")
    with zipfile.ZipFile(zpath) as z:
        name = next(n for n in z.namelist() if "100m" in n and n.endswith(".csv"))
        print(f"  lese {name}")
        raw = z.read(name)
    # Spalten: GITTER_ID_100m; x_mp_100m; y_mp_100m; Einwohner (Mittelpunkte in EPSG:3035)
    data = np.loadtxt(io.BytesIO(raw), delimiter=";", skiprows=1, usecols=(1, 2, 3), dtype=np.int64)
    del raw
    x, y, pop = data[:, 0], data[:, 1], data[:, 2]
    print(f"  {len(pop):,} bewohnte Zellen, {pop.sum():,} Einwohner, Maximum je Zelle {pop.max():,}")

    if ((x - CELL // 2) % CELL).any() or ((y - CELL // 2) % CELL).any():
        raise SystemExit("Unerwartetes Gitter: Mittelpunkte liegen nicht auf dem 100-m-Raster.")

    x0 = int(x.min()) - CELL // 2 - PAD * CELL   # linke Kante von Spalte 0
    y0 = int(y.min()) - CELL // 2 - PAD * CELL   # untere Kante von Zeile 0
    col = (x - x0) // CELL
    row = (y - y0) // CELL
    ncols = int(col.max()) + 1 + PAD
    nrows = int(row.max()) + 1 + PAD

    prefix = np.zeros((nrows, ncols + 1), dtype=np.uint32)
    np.add.at(prefix, (row, col + 1), pop.astype(np.uint32))
    np.cumsum(prefix, axis=1, out=prefix)
    if int(prefix[:, -1].sum(dtype=np.int64)) != int(pop.sum()):
        raise SystemExit("Prüfsumme stimmt nicht.")

    BUILD.mkdir(parents=True, exist_ok=True)
    out = BUILD / "einwohner.u32"
    prefix.astype("<u4").tofile(out)
    print(f"  geschrieben: daten/raster/einwohner.u32 ({out.stat().st_size / 1e6:.0f} MB, {nrows} × {ncols + 1})")
    write_json(BUILD / "einwohner.json", {
        "crs": "EPSG:3035",
        "cell": CELL,
        "x0": x0,
        "y0": y0,
        "ncols": ncols,
        "nrows": nrows,
        "einwohner": int(pop.sum()),
        "zellen": int(len(pop)),
        "stichtag": "2022-05-15",
        "quelle": "Statistische Ämter des Bundes und der Länder, Zensus 2022 (dl-de/by-2-0)",
    })


if __name__ == "__main__":
    main()
