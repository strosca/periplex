"""Gemeinsame Helfer für die Datenpipeline (nur Standardbibliothek)."""
from __future__ import annotations

import json
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# daten/: alles, was der Server braucht – dieser eine Ordner kommt auf den Server.
DATEN = Path(os.environ.get("PERIPLUS_DATEN") or ROOT / "daten")
BUILD = DATEN / "raster"           # Raster und Listen für die API
TILES = DATEN / "tiles"            # Basiskarte, Schriften, eigene Kacheln
WEB_DATA = DATEN / "data"          # erzeugte Daten für das Frontend
WEB_VENDOR = DATEN / "vendor"      # MapLibre und andere Bibliotheken

# rohdaten/: Downloads und Zwischenstände, bleiben auf dem Rechner mit der Pipeline.
ROH = ROOT / "rohdaten"
RAW = ROH / "downloads"
ZWISCHEN = ROH / "zwischen"

USER_AGENT = "geo-pipeline/1.0"


def kurz(path: Path) -> str:
    """Pfad relativ zum Projekt, wenn möglich (für Ausgaben)."""
    try:
        return str(Path(path).resolve().relative_to(ROOT))
    except ValueError:
        return str(path)


def download(url: str, dest: Path, force: bool = False, leise: bool = False, versuche: int = 4) -> Path:
    """Wie _download, versucht es bei Verbindungsabbrüchen aber mehrmals (und setzt dabei fort)."""
    for versuch in range(versuche):
        try:
            return _download(url, dest, force, leise)
        except urllib.error.HTTPError:
            raise
        except (urllib.error.URLError, ConnectionError, TimeoutError) as err:
            if versuch == versuche - 1:
                raise
            print(f"  Verbindung abgebrochen ({err}); neuer Versuch …")
            time.sleep(3 * (versuch + 1))
    return dest


def _download(url: str, dest: Path, force: bool = False, leise: bool = False) -> Path:
    """Lädt url nach dest, falls die Datei noch nicht existiert."""
    if dest.exists() and dest.stat().st_size > 0 and not force:
        if not leise:
            print(f"  vorhanden: {kurz(dest)}")
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    # ein abgebrochener Download wird fortgesetzt, wenn der Server das unterstützt
    start = tmp.stat().st_size if tmp.exists() else 0
    headers = {"User-Agent": USER_AGENT}
    if start:
        headers["Range"] = f"bytes={start}-"
    if not leise:
        print(f"  lade {url}" + (f" (weiter ab {start / 1e6:.0f} MB)" if start else ""))
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=120) as resp:
        if start and resp.status != 206:
            start = 0  # Server ignoriert Range: von vorn beginnen
        total = start + int(resp.headers.get("Content-Length") or 0)
        done = start
        with open(tmp, "ab" if start else "wb") as out:
            while chunk := resp.read(1 << 20):
                out.write(chunk)
                done += len(chunk)
                if sys.stdout.isatty():
                    print(f"\r  {done / 1e6:7.1f} / {total / 1e6:.1f} MB", end="")
        if sys.stdout.isatty():
            print()
    shutil.move(tmp, dest)
    return dest


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  geschrieben: {kurz(path)} ({path.stat().st_size / 1e3:.0f} kB)")
