"""Periplus-Server: API (Einwohner, Gleise, Flüsse, Gipfel, Straßennamen) und Auslieferung der App.

    uvicorn api.main:app --port 8000                 # lokal
    uvicorn api.main:app --host 0.0.0.0 --port 8000  # im Heimnetz erreichbar

Ausgeliefert werden
  - der Code des Frontends aus web/ (Teil des Repositorys),
  - /tiles, /vendor, /data aus dem Datenordner (von der Pipeline erzeugt, nicht im Repository).

Wo der Datenordner liegt, wird auf der Seite /einrichtung festgelegt (siehe api/bestand.py).

Umgebungsvariablen (alle optional):
    PERIPLUS_KONFIG  Einstellungsdatei (Standard: einstellungen.json im Projekt)
    PERIPLUS_DATEN   Datenordner, solange auf /einrichtung keiner gewählt wurde
    PERIPLUS_KOMPAKT Ablage der kompakten Raster (Standard: kompakt/ neben der Einstellungsdatei)
    PERIPLUS_WEB     Frontend-Code (Standard: web/ im Projekt)
"""
from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import bestand as b
from .einrichtung import router as einrichtung

WEB = Path(os.environ.get("PERIPLUS_WEB") or b.ROOT / "web")
MAX_RADIUS_KM = 5000.0

CSP = ("default-src 'self'; img-src 'self' data: blob:; worker-src blob:; child-src blob:; "
       "style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")

app = FastAPI(title="Periplus", docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(einrichtung)

print(f"Periplus: Einrichtungscode {b.einrichtungscode()} (für die Seite /einrichtung)", flush=True)
_start = b.aktuell()
print(f"Periplus: Datenordner {_start.ordner or '– noch keiner –'}"
      f" ({'vollständig' if _start.bereit else 'unvollständig, bitte /einrichtung aufrufen'})", flush=True)


@app.middleware("http")
async def kopfzeilen(request, call_next):
    pfad = request.url.path
    if pfad in ("/", "/index.html") and not b.aktuell().bereit:
        return RedirectResponse("/einrichtung", status_code=307)
    response = await call_next(request)
    h = response.headers
    h["Content-Security-Policy"] = CSP
    h["X-Content-Type-Options"] = "nosniff"
    h["Referrer-Policy"] = "no-referrer"
    h["Permissions-Policy"] = "geolocation=(self)"
    if pfad.startswith(("/tiles/", "/vendor/")):
        h["Cache-Control"] = "public, max-age=86400"   # ändert sich nur mit neuen Daten
    else:
        h.setdefault("Cache-Control", "no-cache")      # Browser fragt nach (ETag) – Updates sofort sichtbar
    return response


# ---------------------------------------------------------------- API

@app.get("/api/einwohner")
def einwohner(
    lat: float = Query(ge=-90.0, le=90.0),
    lon: float = Query(ge=-360.0, le=360.0),
    r: float = Query(gt=0, le=MAX_RADIUS_KM, description="Radius in km"),
):
    d = b.aktuell()
    if d.raster["zensus"] is None:
        raise HTTPException(503, "Zensus-Raster fehlt. Datenordner auf /einrichtung prüfen.")
    lon = (lon + 180.0) % 360.0 - 180.0
    m = r * 1000.0
    quellen = {name: raster.im_kreis(lat, lon, m) if raster else 0 for name, raster in d.raster.items()}
    return {
        "einwohner": sum(quellen.values()),
        "quellen": quellen,
        "schienen_km": round(d.schienen.im_kreis(lat, lon, m) / 1000, 1) if d.schienen else None,
        "fluesse_km": round(d.fluesse.im_kreis(lat, lon, m) / 1000, 1) if d.fluesse else None,
        "gipfel": d.gipfel.hoechster(lat, lon, m) if d.gipfel else None,
        # Gesamtlängen in Deutschland, für den Vergleich mit dem Durchschnitt
        "gesamt_km": {"schienen": d.schienen.meta["summe_km"] if d.schienen else None,
                      "fluesse": d.fluesse.meta["summe_km"] if d.fluesse else None},
        "lat": lat, "lon": lon, "r": r,
    }


@app.get("/api/strassen")
def strassen(q: str = Query(min_length=3, max_length=60)):
    s = b.aktuell().strassen
    if s is None:
        raise HTTPException(503, "Straßennamen fehlen. Datenordner auf /einrichtung prüfen.")
    ergebnis = s.suche(q)
    if ergebnis is None:
        raise HTTPException(422, "Bitte mindestens drei Buchstaben angeben.")
    return {**ergebnis, "laender": s.laender, "alle_pro_land": s.pro_land}


@app.get("/api/info")
def info():
    d = b.aktuell()
    return {
        "raster": {name: raster.meta if raster else None for name, raster in d.raster.items()},
        "max_radius_km": MAX_RADIUS_KM,
        "bereit": d.bereit,
        "aufbereitet": d.aufbereitung(),   # Raster mit schneller, kompakter Fassung
    }


# ---------------------------------------------------------------- Dateien

class Datenordner:
    """Liefert einen Unterordner des gerade gewählten Datenordners aus (mit Range-Anfragen für PMTiles)."""

    def __init__(self, unterordner: str):
        self.unterordner = unterordner
        self._apps: dict[Path, StaticFiles] = {}

    async def __call__(self, scope, receive, send):
        ordner = b.aktuell().ordner
        ziel = ordner / self.unterordner if ordner else None
        if ziel is None or not ziel.is_dir():
            await PlainTextResponse("Nicht gefunden", status_code=404)(scope, receive, send)
            return
        app_ = self._apps.get(ziel)
        if app_ is None:
            app_ = self._apps[ziel] = StaticFiles(directory=ziel)
        await app_(scope, receive, send)


for _unter in ("tiles", "vendor", "data"):
    app.mount(f"/{_unter}", Datenordner(_unter), name=_unter)

app.mount("/", StaticFiles(directory=WEB, html=True), name="web")
