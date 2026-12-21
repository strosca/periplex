"""Benannte Gipfel weltweit aus GeoNames (CC BY 4.0) für „höchster Gipfel im Umkreis“.

Behält Berge, Gipfel und Vulkane mit Höhenangabe. Fehlt die Höhe, wird der Wert des
Geländemodells an dieser Stelle genommen, den GeoNames mitliefert.

Ergebnis: daten/raster/gipfel.npz (lat, lon, hoehe, namen)

    python pipeline/46_gipfel.py          # lädt ca. 0,4 GB
"""
import io
import sys
import zipfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import BUILD, RAW, download  # noqa: E402

URL = "https://download.geonames.org/export/dump/allCountries.zip"
ARTEN = {"PK", "MT", "VLC"}   # Gipfel, Berg, Vulkan
MIN_HOEHE = 50


def main() -> None:
    print("Gipfel aus GeoNames")
    zpath = download(URL, RAW / "geonames" / "allCountries.zip")
    lat, lon, hoehe, namen = [], [], [], []
    with zipfile.ZipFile(zpath) as z, z.open("allCountries.txt") as raw:
        for line in io.TextIOWrapper(raw, encoding="utf-8"):
            f = line.split("\t")
            if f[6] != "T" or f[7] not in ARTEN:
                continue
            try:
                h = int(f[15]) if f[15] else int(f[16])
            except ValueError:
                continue
            if h < MIN_HOEHE or h > 8900:
                continue
            lat.append(float(f[4]))
            lon.append(float(f[5]))
            hoehe.append(h)
            namen.append(f[1])
    BUILD.mkdir(parents=True, exist_ok=True)
    np.savez(BUILD / "gipfel.npz", lat=np.array(lat, dtype=np.float32), lon=np.array(lon, dtype=np.float32),
             hoehe=np.array(hoehe, dtype=np.int16), namen=np.array("\n".join(namen)))
    i = int(np.argmax(hoehe))
    print(f"  {len(namen):,} Gipfel, höchster: {namen[i]} ({hoehe[i]} m)")


if __name__ == "__main__":
    main()
