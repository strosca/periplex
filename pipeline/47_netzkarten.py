"""Gleise und Flüsse Deutschlands als Kartenkacheln.

Die Basiskarte enthält Gleise und Flüsse erst in hohen Zoomstufen. Für den Überblick
zeichnet dieses Skript die Linien aus 45_netze.py als halbtransparente Rasterkacheln
(Web-Mercator, 256 px, doppelt so groß gezeichnet und verkleinert = Kantenglättung).
Innerhalb des Ausschnitts wird jede Kachel geschrieben, auch leere – so fragt die
Karte nie eine fehlende Datei an.

Ergebnis: daten/tiles/gleise/{z}/{x}/{y}.png, daten/tiles/fluesse/…, daten/data/netze.json

    python pipeline/47_netzkarten.py      # setzt 45_netze.py voraus
"""
import io
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import TILES, WEB_DATA, ZWISCHEN, write_json  # noqa: E402

MINZOOM, MAXZOOM = 5, 12
SS = 2                      # Überabtastung
RAND = 6                    # px: Linien dürfen über den Kachelrand ragen
NETZE = {
    # Name: (Linien aus 45_netze.py, Farbe, Deckkraft 0–255)
    "gleise": ("schienen", (176, 42, 96), 235),
    "fluesse": ("fluesse", (29, 127, 214), 235),
}


def linienbreite(z: int) -> int:
    """Strichstärke in überabgetasteten Pixeln (2 = 1 px auf der Karte)."""
    return 1 if z <= 6 else 2 if z <= 8 else 3 if z <= 10 else 4


def pixel(lat: np.ndarray, lon: np.ndarray, z: int):
    welt = 256 * 2 ** z
    x = (lon.astype(np.float64) + 180) / 360 * welt
    s = np.sin(np.radians(lat.astype(np.float64)))
    y = (0.5 - np.log((1 + s) / (1 - s)) / (4 * np.pi)) * welt
    return x, y


def leere_kachel() -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", (256, 256), (0, 0, 0, 0)).save(buf, "PNG", optimize=True)
    return buf.getvalue()


def zeichne(name: str, quelle: str, farbe, deckkraft: int) -> dict:
    d = np.load(ZWISCHEN / f"{quelle}_linien.npz")
    lat, lon, ok = d["lat"], d["lon"], d["ok"]
    seg = np.nonzero(ok)[0]                  # Teilstück i verbindet Punkt i und i+1
    ziel = TILES / name
    shutil.rmtree(ziel, ignore_errors=True)
    leer = leere_kachel()
    west, ost = float(lon[seg].min()), float(lon[seg].max())
    sued, nord = float(lat[seg].min()), float(lat[seg].max())
    gesamt = 0

    for z in range(MINZOOM, MAXZOOM + 1):
        px, py = pixel(lat, lon, z)
        x0, x1 = px[seg], px[seg + 1]
        y0, y1 = py[seg], py[seg + 1]
        tx0 = np.floor((np.minimum(x0, x1) - RAND) / 256).astype(np.int64)
        tx1 = np.floor((np.maximum(x0, x1) + RAND) / 256).astype(np.int64)
        ty0 = np.floor((np.minimum(y0, y1) - RAND) / 256).astype(np.int64)
        ty1 = np.floor((np.maximum(y0, y1) + RAND) / 256).astype(np.int64)
        # Jedes Teilstück jeder Kachel zuordnen, die es (samt Rand) berührt
        nx, ny = tx1 - tx0 + 1, ty1 - ty0 + 1
        anzahl = nx * ny
        idx = np.repeat(np.arange(len(seg)), anzahl)
        k = np.arange(len(idx)) - np.repeat(np.cumsum(anzahl) - anzahl, anzahl)
        tx = tx0[idx] + k % nx[idx]
        ty = ty0[idx] + k // nx[idx]
        order = np.lexsort((idx, ty, tx))
        tx, ty, idx = tx[order], ty[order], idx[order]
        # Grenzen: neue Kachel oder Lücke in der Teilstückfolge = neuer Linienzug
        neue_kachel = np.ones(len(idx), dtype=bool)
        neue_kachel[1:] = (tx[1:] != tx[:-1]) | (ty[1:] != ty[:-1])
        neuer_zug = neue_kachel.copy()
        neuer_zug[1:] |= seg[idx[1:]] != seg[idx[:-1]] + 1
        kachel_start = np.nonzero(neue_kachel)[0]
        zug_start = np.nonzero(neuer_zug)[0]
        zug_ende = np.append(zug_start[1:], len(idx))

        breite = linienbreite(z)
        alle_x = range(int(np.floor((west + 180) / 360 * 2 ** z)), int(np.floor((ost + 180) / 360 * 2 ** z)) + 1)
        _, ny0 = pixel(np.array([nord]), np.array([0.0]), z)
        _, ny1 = pixel(np.array([sued]), np.array([0.0]), z)
        alle_y = range(int(ny0[0] // 256), int(ny1[0] // 256) + 1)
        gezeichnet = set()
        z_pos = 0
        for a, b in zip(kachel_start, np.append(kachel_start[1:], len(idx))):
            kx, ky = int(tx[a]), int(ty[a])
            if kx not in alle_x or ky not in alle_y:
                continue
            maske = Image.new("L", (256 * SS, 256 * SS), 0)
            stift = ImageDraw.Draw(maske)
            ox, oy = kx * 256, ky * 256
            while z_pos < len(zug_start) and zug_start[z_pos] < a:
                z_pos += 1
            while z_pos < len(zug_start) and zug_start[z_pos] < b:
                s, e = zug_start[z_pos], zug_ende[z_pos]
                punkte = seg[idx[s:e]]
                punkte = np.append(punkte, punkte[-1] + 1)
                xy = np.empty((len(punkte), 2))
                xy[:, 0] = (px[punkte] - ox) * SS
                xy[:, 1] = (py[punkte] - oy) * SS
                stift.line(xy.ravel().tolist(), fill=255, width=breite)
                z_pos += 1
            alpha = np.asarray(maske.reduce(SS), dtype=np.uint16) * deckkraft // 255
            if not alpha.any():
                continue
            rgba = np.zeros((256, 256, 4), dtype=np.uint8)
            rgba[..., :3] = farbe
            rgba[..., 3] = alpha
            pfad = ziel / str(z) / str(kx) / f"{ky}.png"
            pfad.parent.mkdir(parents=True, exist_ok=True)
            Image.fromarray(rgba, "RGBA").save(pfad, optimize=True)
            gezeichnet.add((kx, ky))
        for kx in alle_x:
            for ky in alle_y:
                if (kx, ky) not in gezeichnet:
                    pfad = ziel / str(z) / str(kx) / f"{ky}.png"
                    pfad.parent.mkdir(parents=True, exist_ok=True)
                    pfad.write_bytes(leer)
        gesamt += len(alle_x) * len(alle_y)
        print(f"  {name} z{z}: {len(gezeichnet):,} Kacheln mit Linien")

    groesse = sum(p.stat().st_size for p in ziel.rglob("*.png")) / 1e6
    print(f"  {name}: {gesamt:,} Kacheln, {groesse:.0f} MB")
    return {"kacheln": f"tiles/{name}/{{z}}/{{x}}/{{y}}.png", "minzoom": MINZOOM, "maxzoom": MAXZOOM,
            "bounds": [round(west, 3), round(sued, 3), round(ost, 3), round(nord, 3)]}


def main() -> None:
    print("Netzkarten")
    info = {name: zeichne(name, *werte) for name, werte in NETZE.items()}
    write_json(WEB_DATA / "netze.json", info)
    for alt in ("gleise.png", "fluesse.png"):     # frühere Übersichtsbilder
        (WEB_DATA / alt).unlink(missing_ok=True)


if __name__ == "__main__":
    main()
