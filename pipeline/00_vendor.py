"""Lädt die Frontend-Bibliotheken in fester Version nach daten/vendor/.

Die App bindet zur Laufzeit nichts von externen Servern ein; dieses Skript
holt die Dateien einmalig (oder bei einem Versionswechsel) ab.

    python pipeline/00_vendor.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import WEB_VENDOR, download  # noqa: E402

MAPLIBRE = "5.24.1"

FILES = {
    f"https://unpkg.com/maplibre-gl@{MAPLIBRE}/dist/maplibre-gl.js": "maplibre-gl.js",
    f"https://unpkg.com/maplibre-gl@{MAPLIBRE}/dist/maplibre-gl.css": "maplibre-gl.css",
    f"https://unpkg.com/maplibre-gl@{MAPLIBRE}/LICENSE.txt": "maplibre-gl.LICENSE.txt",
}

if __name__ == "__main__":
    force = "--force" in sys.argv
    print("Frontend-Bibliotheken")
    for url, name in FILES.items():
        download(url, WEB_VENDOR / name, force=force)
