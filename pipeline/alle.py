"""Führt alle Pipeline-Schritte der Reihe nach aus.

    python pipeline/alle.py

Bereits heruntergeladene Rohdaten werden wiederverwendet. Für frische Daten vorher den
Ordner rohdaten/downloads/ (oder einzelne Unterordner) und daten/tiles/deutschland.pmtiles löschen.
"""
import subprocess
import sys
from pathlib import Path

SCHRITTE = ["00_vendor.py", "10_welt.py", "20_zensus.py", "22_europa.py", "23_welt.py", "25_dichtekarte.py", "26_dichte_welt.py", "30_basiskarte.py", "40_orte.py", "45_netze.py", "46_gipfel.py", "47_netzkarten.py"]

if __name__ == "__main__":
    here = Path(__file__).resolve().parent
    for schritt in SCHRITTE:
        print(f"\n=== {schritt} ===", flush=True)
        subprocess.run([sys.executable, str(here / schritt)], check=True)
    print("\nFertig.")
