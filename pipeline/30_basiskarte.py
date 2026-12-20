"""Selbst gehostete Basiskarte: Deutschland und Europa als PMTiles plus Schriften und Symbole.

Die Kacheln stammen aus den täglichen Protomaps-Builds (OpenStreetMap-Daten, ODbL).
Das Kommandozeilenwerkzeug `pmtiles` lädt nur die benötigten Teile der Welt-Datei.

Ergebnis:
  web/tiles/deutschland.pmtiles   Vektorkacheln bis Zoom 13 (ca. 2,0 GB)
  web/tiles/europa.pmtiles        Vektorkacheln bis Zoom 9 (ca. 0,6 GB)
  web/tiles/welt.pmtiles          Vektorkacheln bis Zoom 8 (ca. 0,6 GB)
  web/tiles/fonts/…               Schrift-Glyphen (Noto Sans, OFL)
  web/tiles/sprites/…             Kartensymbole hell/dunkel
  web/vendor/pmtiles.js, basemaps.js

    python pipeline/30_basiskarte.py [--maxzoom 13] [--force]
"""
import argparse
import datetime as dt
import io
import platform
import subprocess
import sys
import tarfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import ROOT, USER_AGENT, WEB, WEB_VENDOR, download  # noqa: E402

PMTILES_CLI = "1.31.2"
PMTILES_JS = "4.5.0"
BASEMAPS_JS = "5.7.2"

# West, Süd, Ost, Nord. Deutschland mit etwas Umland in voller Tiefe, Europa als Überblick.
# Dieselben Werte stehen in web/js/basemap.js (STUFEN).
AUSSCHNITTE = {
    "welt": (None, 8),
    "europa": ("-25,33,45,72", 9),
    "deutschland": ("5.5,47.0,15.6,55.2", 13),
}

ASSETS = "https://protomaps.github.io/basemaps-assets"
FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic", "Noto Sans Devanagari Regular v1"]
# Alle Unicode-Bereiche der Grundebene; nicht jeder existiert für jede Schrift (dann 404)
FONT_RANGES = range(0, 65536, 256)
SPRITES = ["light", "dark"]

TILES = WEB / "tiles"
BIN = ROOT / "tools" / "bin"


def cli() -> Path:
    exe = BIN / ("pmtiles.exe" if platform.system() == "Windows" else "pmtiles")
    if exe.exists():
        return exe
    system = {"Windows": "Windows", "Linux": "Linux", "Darwin": "Darwin"}[platform.system()]
    arch = "arm64" if platform.machine().lower() in ("arm64", "aarch64") else "x86_64"
    ext = "zip" if system != "Linux" else "tar.gz"
    url = f"https://github.com/protomaps/go-pmtiles/releases/download/v{PMTILES_CLI}/go-pmtiles_{PMTILES_CLI}_{system}_{arch}.{ext}"
    print(f"  lade {url}")
    blob = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": USER_AGENT}), timeout=120).read()
    BIN.mkdir(parents=True, exist_ok=True)
    if ext == "zip":
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            z.extract(exe.name, BIN)
    else:
        with tarfile.open(fileobj=io.BytesIO(blob)) as t:
            t.extract(exe.name, BIN, filter="data")
    exe.chmod(0o755)
    return exe


def latest_build() -> str:
    """Die täglichen Builds bleiben nur einige Tage online; nimm den neuesten."""
    day = dt.date.today()
    for _ in range(10):
        url = f"https://build.protomaps.com/{day:%Y%m%d}.pmtiles"
        try:
            req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
            urllib.request.urlopen(req, timeout=30)
            return url
        except urllib.error.URLError:
            day -= dt.timedelta(days=1)
    raise SystemExit("Kein aktueller Protomaps-Build gefunden (https://maps.protomaps.com/builds/).")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--maxzoom", type=int, help="Zoomstufe für Deutschland (Standard 13)")
    ap.add_argument("--force", action="store_true", help="Kacheln neu laden, auch wenn sie existieren")
    args = ap.parse_args()

    print("Basiskarte")
    src = None
    for name, (bbox, maxzoom) in AUSSCHNITTE.items():
        if name == "deutschland" and args.maxzoom:
            maxzoom = args.maxzoom
        out = TILES / f"{name}.pmtiles"
        if out.exists() and not args.force:
            print(f"  vorhanden: {out.relative_to(ROOT)} ({out.stat().st_size / 1e9:.2f} GB)")
            continue
        TILES.mkdir(parents=True, exist_ok=True)
        src = src or latest_build()
        tmp = out.with_suffix(".pmtiles.part")
        tmp.unlink(missing_ok=True)
        print(f"  {name}: {bbox or 'ganze Welt'} bis Zoom {maxzoom} aus {src}")
        befehl = [str(cli()), "extract", src, str(tmp), f"--maxzoom={maxzoom}"]
        if bbox:
            befehl.append(f"--bbox={bbox}")
        subprocess.run(befehl, check=True)
        tmp.replace(out)
        print(f"  geschrieben: {out.relative_to(ROOT)} ({out.stat().st_size / 1e9:.2f} GB)")

    print("Schriften und Symbole")
    for font in FONTS:
        for start in FONT_RANGES:
            name = f"{start}-{start + 255}.pbf"
            try:
                download(f"{ASSETS}/fonts/{urllib.parse.quote(font)}/{name}", TILES / "fonts" / font / name, leise=True)
            except urllib.error.HTTPError as err:
                if err.code != 404:
                    raise
    for sprite in SPRITES:
        for suffix in (".json", ".png", "@2x.json", "@2x.png"):
            download(f"{ASSETS}/sprites/v4/{sprite}{suffix}", TILES / "sprites" / f"{sprite}{suffix}")

    print("Bibliotheken")
    download(f"https://unpkg.com/pmtiles@{PMTILES_JS}/dist/pmtiles.js", WEB_VENDOR / "pmtiles.js")
    download(f"https://unpkg.com/@protomaps/basemaps@{BASEMAPS_JS}/dist/basemaps.js", WEB_VENDOR / "basemaps.js")


if __name__ == "__main__":
    main()
