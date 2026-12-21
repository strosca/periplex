"""Eurostat Census Grid 2021 (Einwohner je 1-km-Zelle, Europa) als Präfixsummen-Raster.

Ergänzt das deutsche 100-m-Raster aus 20_zensus.py um das übrige Europa. Deutschland
wird hier herausgerechnet, damit niemand doppelt zählt:
  - Zellen, die nur Deutschland gemeldet hat, werden auf 0 gesetzt.
  - Bei Grenzzellen (z. B. "DE-FR") wird der deutsche Anteil abgezogen, der sich aus
    dem 100-m-Raster ergibt. Beide Gitter liegen in EPSG:3035 und sind deckungsgleich.

Quelle: Eurostat / GISCO, © Europäische Union, Weiterverwendung mit Quellenangabe.

Ergebnis in daten/raster/: europa.u32 und europa.json (Aufbau wie einwohner.u32 / .json).

    python pipeline/22_europa.py          # setzt 20_zensus.py voraus
"""
import csv
import io
import json
import re
import sys
import zipfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import BUILD, RAW, download, write_json  # noqa: E402

VERSION = "V3"
URL = f"https://gisco-services.ec.europa.eu/census/2021/Eurostat_Census-GRID_2021_{VERSION}.zip"
CELL = 1000
PAD = 5
GRID_ID = re.compile(r"RES1000mN(\d+)E(\d+)$")


def deutscher_anteil() -> tuple[np.ndarray, dict]:
    """Einwohner Deutschlands je 1-km-Zelle, aus dem 100-m-Raster summiert."""
    with open(BUILD / "einwohner.json", encoding="utf-8") as f:
        m = json.load(f)
    prefix = np.memmap(BUILD / "einwohner.u32", dtype="<u4", mode="r", shape=(m["nrows"], m["ncols"] + 1))
    zellen = np.diff(prefix, axis=1).astype(np.int64)
    rows, cols = np.nonzero(zellen)
    # Kilometerzelle jeder 100-m-Zelle: untere linke Ecke, abgerundet auf volle Kilometer
    kx = (m["x0"] + cols * m["cell"]) // CELL
    ky = (m["y0"] + rows * m["cell"]) // CELL
    kx0, ky0 = int(kx.min()), int(ky.min())
    summe = np.zeros((int(ky.max()) - ky0 + 1, int(kx.max()) - kx0 + 1), dtype=np.int64)
    np.add.at(summe, (ky - ky0, kx - kx0), zellen[rows, cols])
    return summe, {"x0": kx0 * CELL, "y0": ky0 * CELL}


def main() -> None:
    print("Eurostat Census Grid 2021, Einwohner im 1-km-Gitter")
    zpath = download(URL, RAW / "eurostat" / f"Eurostat_Census-GRID_2021_{VERSION}.zip")
    de, dm = deutscher_anteil()

    xs, ys, pops = [], [], []
    laender: set[str] = set()
    nur_de = grenz = 0
    with zipfile.ZipFile(zpath) as z:
        name = next(n for n in z.namelist() if n.endswith(f"_{VERSION}.csv"))
        print(f"  lese {name}")
        with z.open(name) as raw:
            for row in csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8", newline="")):
                m = GRID_ID.search(row["GRD_ID"])
                if not m:
                    continue  # nicht verortete Bevölkerung ("FR_unallocated")
                t = int(row["T"])
                if t <= 0:
                    continue  # unbewohnt oder nicht verfügbar (-9999 / -8888)
                y, x = int(m.group(1)), int(m.group(2))
                codes = row["CNTR_ID"].split("-")
                if "DE" in codes:
                    if codes == ["DE"]:
                        nur_de += 1
                        continue
                    r, c = (y - dm["y0"]) // CELL, (x - dm["x0"]) // CELL
                    if 0 <= r < de.shape[0] and 0 <= c < de.shape[1]:
                        t = max(0, t - int(de[r, c]))
                    grenz += 1
                    if t == 0:
                        continue
                laender.update(c for c in codes if c != "DE")
                xs.append(x)
                ys.append(y)
                pops.append(t)

    x, y, pop = np.array(xs), np.array(ys), np.array(pops, dtype=np.int64)
    print(f"  {len(pop):,} bewohnte Zellen außerhalb Deutschlands, {pop.sum():,} Einwohner")
    print(f"  {nur_de:,} rein deutsche Zellen entfernt, {grenz:,} Grenzzellen bereinigt")
    print(f"  Länder: {', '.join(sorted(laender))}")

    x0 = int(x.min()) - PAD * CELL
    y0 = int(y.min()) - PAD * CELL
    col = (x - x0) // CELL
    row = (y - y0) // CELL
    ncols = int(col.max()) + 1 + PAD
    nrows = int(row.max()) + 1 + PAD
    prefix = np.zeros((nrows, ncols + 1), dtype=np.uint32)
    np.add.at(prefix, (row, col + 1), pop.astype(np.uint32))
    np.cumsum(prefix, axis=1, out=prefix)

    out = BUILD / "europa.u32"
    prefix.astype("<u4").tofile(out)
    print(f"  geschrieben: daten/raster/europa.u32 ({out.stat().st_size / 1e6:.0f} MB, {nrows} × {ncols + 1})")
    write_json(BUILD / "europa.json", {
        "crs": "EPSG:3035",
        "cell": CELL,
        "x0": x0,
        "y0": y0,
        "ncols": ncols,
        "nrows": nrows,
        "einwohner": int(pop.sum()),
        "zellen": int(len(pop)),
        "laender": sorted(laender),
        "stichtag": "2021",
        "quelle": f"Eurostat, Census Grid 2021 ({VERSION}), ohne Deutschland",
    })


if __name__ == "__main__":
    main()
