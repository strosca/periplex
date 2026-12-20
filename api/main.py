"""Periplus-API. Einziger dynamischer Teil der App: Einwohner im Umkreis.

Entwicklung (liefert zusätzlich das Frontend aus web/ aus):
    uvicorn api.main:app --reload --port 8000

Betrieb: hinter Caddy, das nur /api/* hierher weiterleitet (siehe README).

Umgebungsvariablen:
    PERIPLUS_DATA   Verzeichnis mit den Rastern einwohner, europa, welt (Standard: data/build)
    PERIPLUS_WEB    Verzeichnis mit dem Frontend; leer = nicht ausliefern (Standard: web)
"""
from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.staticfiles import StaticFiles

from .einwohner import LaeaRaster, WeltRaster
from .extras import Gipfel, Strassen

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("PERIPLUS_DATA", ROOT / "data" / "build"))
WEB = os.environ.get("PERIPLUS_WEB", str(ROOT / "web"))

MAX_RADIUS_KM = 5000.0

app = FastAPI(title="Periplus", docs_url=None, redoc_url=None, openapi_url=None)


def lade(klasse, *args):
    try:
        return klasse(DATA, *args)
    except FileNotFoundError:
        return None


# Reihenfolge = Genauigkeit. Fehlt ein Raster, zählt sein Gebiet einfach nicht mit.
RASTER = {
    "zensus": lade(LaeaRaster, "einwohner"),   # Deutschland, 100 m, gezählt
    "eurostat": lade(LaeaRaster, "europa"),    # übriges Europa, 1 km, gezählt
    "ghsl": lade(WeltRaster, "welt"),          # übrige Welt, ca. 1 km, geschätzt
}


# Weitere Kennzahlen. Gleise und Flüsse gibt es nur für Deutschland (OpenStreetMap).
SCHIENEN = lade(LaeaRaster, "schienen")
FLUESSE = lade(LaeaRaster, "fluesse")
GIPFEL = lade(Gipfel)
STRASSEN = lade(Strassen)


@app.get("/api/einwohner")
def einwohner(
    lat: float = Query(ge=-90.0, le=90.0),
    lon: float = Query(ge=-360.0, le=360.0),
    r: float = Query(gt=0, le=MAX_RADIUS_KM, description="Radius in km"),
):
    if RASTER["zensus"] is None:
        raise HTTPException(503, "Zensus-Raster fehlt. Bitte pipeline/20_zensus.py ausführen.")
    lon = (lon + 180.0) % 360.0 - 180.0
    quellen = {name: raster.im_kreis(lat, lon, r * 1000.0) if raster else 0 for name, raster in RASTER.items()}
    m = r * 1000.0
    return {
        "einwohner": sum(quellen.values()),
        "quellen": quellen,
        "schienen_km": round(SCHIENEN.im_kreis(lat, lon, m) / 1000, 1) if SCHIENEN else None,
        "fluesse_km": round(FLUESSE.im_kreis(lat, lon, m) / 1000, 1) if FLUESSE else None,
        "gipfel": GIPFEL.hoechster(lat, lon, m) if GIPFEL else None,
        # Gesamtlängen in Deutschland, für den Vergleich mit dem Durchschnitt
        "gesamt_km": {"schienen": SCHIENEN.meta["summe_km"] if SCHIENEN else None, "fluesse": FLUESSE.meta["summe_km"] if FLUESSE else None},
        "lat": lat, "lon": lon, "r": r,
    }


@app.get("/api/strassen")
def strassen(q: str = Query(min_length=3, max_length=60)):
    if STRASSEN is None:
        raise HTTPException(503, "Straßennamen fehlen. Bitte pipeline/45_netze.py ausführen.")
    ergebnis = STRASSEN.suche(q)
    if ergebnis is None:
        raise HTTPException(422, "Bitte mindestens drei Buchstaben angeben.")
    return {**ergebnis, "laender": STRASSEN.laender, "alle_pro_land": STRASSEN.pro_land}


@app.get("/api/info")
def info():
    return {
        "raster": {name: raster.meta if raster else None for name, raster in RASTER.items()},
        "max_radius_km": MAX_RADIUS_KM,
    }


if WEB and Path(WEB).is_dir():
    # Entwicklung: dieselbe Content-Security-Policy wie im Caddyfile, damit Verstöße früh auffallen
    CSP = ("default-src 'self'; img-src 'self' data: blob:; worker-src blob:; child-src blob:; "
           "style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")

    @app.middleware("http")
    async def sicherheits_header(request, call_next):
        response = await call_next(request)
        response.headers["Content-Security-Policy"] = CSP
        # Nach jeder Änderung sofort sichtbar: der Browser fragt nach (ETag), statt alte Dateien zu nehmen
        response.headers.setdefault("Cache-Control", "no-cache")
        return response

    app.mount("/", StaticFiles(directory=WEB, html=True), name="web")
