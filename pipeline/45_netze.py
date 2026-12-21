"""Gleise, Flüsse und Straßennamen Deutschlands aus OpenStreetMap (ODbL).

Liest den Geofabrik-Extrakt zweimal: erst die Wege (welche Punkte werden gebraucht?),
dann genau diese Punkte. So bleibt der Arbeitsspeicher klein.

Ergebnis:
  daten/raster/schienen.u32/.json  Gleislänge je 1-km-Zelle (EPSG:3035), als Präfixsummen in Metern
  daten/raster/fluesse.u32/.json   Länge von Flüssen und Kanälen je 1-km-Zelle, ebenso
  rohdaten/zwischen/schienen_linien.npz, fluesse_linien.npz   die Linien selbst (für 47_netzkarten.py)
  daten/raster/strassen.npz       Straßennamen mit je einem Punkt pro Name und Gegend (für /api/strassen)
  daten/data/orte.json             bekommt das Feld "fluss": 1, wenn ein Fluss oder Kanal
                                 höchstens etwa 1,5 km vom Ort entfernt verläuft

    python pipeline/45_netze.py           # setzt 20_zensus.py und 40_orte.py voraus
"""
import importlib
import json
import sys
from array import array
from pathlib import Path

import numpy as np
import osmium

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from api.einwohner import to_laea  # noqa: E402
from common import BUILD, RAW, WEB_DATA, ZWISCHEN, write_json  # noqa: E402

PBF = RAW / "osm" / "germany-latest.osm.pbf"
CELL = 1000
NEBENGLEISE = {"yard", "siding", "spur", "crossover"}
STRASSEN = {"residential", "living_street", "unclassified", "tertiary", "secondary", "primary", "trunk", "pedestrian", "road"}
# Straßen gleichen Namens im selben Feld (ca. 3 km) gelten als eine Straße
FELD_LAT, FELD_LON = 0.03, 0.045


def lese_wege():
    netze = {"schienen": (array("q"), array("q")), "fluesse": (array("q"), array("q"))}  # (Punkt-IDs, Weglängen)
    namen, punkte = [], array("q")
    fp = osmium.FileProcessor(str(PBF), osmium.osm.WAY).with_filter(osmium.filter.KeyFilter("waterway", "railway", "highway"))
    for w in fp:
        t = w.tags
        art = None
        if t.get("railway") == "rail" and t.get("service") not in NEBENGLEISE:
            art = "schienen"
        elif t.get("waterway") in ("river", "canal"):
            art = "fluesse"
        if art:
            refs = [n.ref for n in w.nodes]
            if len(refs) >= 2:
                netze[art][0].extend(refs)
                netze[art][1].append(len(refs))
            continue
        name = t.get("name")
        if name and t.get("highway") in STRASSEN and len(w.nodes):
            namen.append(name)
            punkte.append(w.nodes[len(w.nodes) // 2].ref)
    return netze, namen, punkte


def lese_punkte(ids: np.ndarray):
    """Koordinaten zu den gesuchten Punkt-IDs (aufsteigend sortiert)."""
    pid, lat, lon = array("q"), array("d"), array("d")
    fp = osmium.FileProcessor(str(PBF), osmium.osm.NODE).with_filter(osmium.filter.IdFilter(ids.tolist()))
    for n in fp:
        pid.append(n.id)
        lat.append(n.location.lat)
        lon.append(n.location.lon)
    pid = np.frombuffer(pid, dtype=np.int64)
    order = np.argsort(pid)
    return pid[order], np.frombuffer(lat, dtype=np.float64)[order], np.frombuffer(lon, dtype=np.float64)[order]


def raster_rahmen() -> dict:
    """Kilometerraster, das das deutsche 100-m-Raster überdeckt."""
    with open(BUILD / "einwohner.json", encoding="utf-8") as f:
        m = json.load(f)
    x0 = (m["x0"] // CELL - 20) * CELL
    y0 = (m["y0"] // CELL - 20) * CELL
    ncols = (m["x0"] + m["ncols"] * m["cell"]) // CELL + 20 - x0 // CELL
    nrows = (m["y0"] + m["nrows"] * m["cell"]) // CELL + 20 - y0 // CELL
    return {"crs": "EPSG:3035", "cell": CELL, "x0": int(x0), "y0": int(y0), "ncols": int(ncols), "nrows": int(nrows)}


def baue_raster(name: str, refs, laengen, pid, lat, lon, rahmen: dict, quelle: str) -> np.ndarray:
    refs = np.frombuffer(refs, dtype=np.int64)
    laengen = np.frombuffer(laengen, dtype=np.int64)
    pos = np.searchsorted(pid, refs)
    pos[pos >= len(pid)] = 0
    bekannt = pid[pos] == refs
    x, y = to_laea(lat[pos], lon[pos])
    # Teilstück = zwei aufeinanderfolgende Punkte desselben Wegs
    ende = np.cumsum(laengen) - 1
    gleicher_weg = np.ones(len(refs) - 1, dtype=bool)
    gleicher_weg[ende[:-1]] = False
    ok = gleicher_weg & bekannt[:-1] & bekannt[1:]
    # Linienzüge für die Kartenkacheln (47_netzkarten.py): Punkte in Wegreihenfolge,
    # "ok" sagt, ob Punkt i mit Punkt i+1 verbunden ist
    ZWISCHEN.mkdir(parents=True, exist_ok=True)
    np.savez(ZWISCHEN / f"{name}_linien.npz", lat=lat[pos].astype(np.float32), lon=lon[pos].astype(np.float32), ok=ok)
    laenge = np.hypot(x[1:] - x[:-1], y[1:] - y[:-1])[ok]
    col = np.floor(((x[1:] + x[:-1]) / 2 - rahmen["x0"]) / CELL).astype(np.int64)[ok]
    row = np.floor(((y[1:] + y[:-1]) / 2 - rahmen["y0"]) / CELL).astype(np.int64)[ok]
    drin = (col >= 0) & (col < rahmen["ncols"]) & (row >= 0) & (row < rahmen["nrows"])
    zellen = np.zeros((rahmen["nrows"], rahmen["ncols"]), dtype=np.float64)
    np.add.at(zellen, (row[drin], col[drin]), laenge[drin])
    prefix = np.zeros((rahmen["nrows"], rahmen["ncols"] + 1), dtype=np.uint32)
    prefix[:, 1:] = np.rint(np.cumsum(zellen, axis=1)).astype(np.uint32)
    prefix.astype("<u4").tofile(BUILD / f"{name}.u32")
    km = zellen.sum() / 1000
    print(f"  {name}: {km:,.0f} km in {len(laengen):,} Wegen")
    write_json(BUILD / f"{name}.json", {**rahmen, "einheit": "m", "summe_km": round(km), "quelle": quelle})
    return zellen > 0


def baue_strassen(namen, punkte, pid, lat, lon) -> None:
    refs = np.frombuffer(punkte, dtype=np.int64)
    pos = np.searchsorted(pid, refs)
    pos[pos >= len(pid)] = 0
    slat, slon = lat[pos], lon[pos]
    gesehen = set()
    behalten = []
    for i, name in enumerate(namen):
        if pid[pos[i]] != refs[i]:
            continue
        key = (name, int(slat[i] / FELD_LAT), int(slon[i] / FELD_LON))
        if key not in gesehen:
            gesehen.add(key)
            behalten.append(i)
    del gesehen
    behalten = np.array(behalten)
    slat, slon = slat[behalten], slon[behalten]
    laender, land = importlib.import_module("40_orte").bundeslaender(slat, slon)
    drin = land >= 0
    behalten, slat, slon, land = behalten[drin], slat[drin], slon[drin], land[drin]

    einzeln = sorted({namen[i] for i in behalten})
    nummer = {n: k for k, n in enumerate(einzeln)}
    idx = np.array([nummer[namen[i]] for i in behalten], dtype=np.int32)
    order = np.argsort(idx, kind="stable")
    idx, slat, slon, land = idx[order], slat[order], slon[order], land[order]
    start = np.searchsorted(idx, np.arange(len(einzeln) + 1)).astype(np.int32)
    np.savez(
        BUILD / "strassen.npz",
        namen=np.array("\n".join(einzeln)), start=start,
        lat=slat.astype(np.float32), lon=slon.astype(np.float32), land=land.astype(np.int8),
        laender=np.array(laender), pro_land=np.bincount(land, minlength=len(laender)),
    )
    print(f"  strassen: {len(einzeln):,} verschiedene Namen an {len(idx):,} Stellen")


def markiere_orte(fluss: np.ndarray, rahmen: dict) -> None:
    """Ort liegt „am Fluss“, wenn seine 1-km-Zelle oder eine der acht Nachbarzellen einen enthält."""
    path = WEB_DATA / "orte.json"
    with open(path, encoding="utf-8") as f:
        orte = json.load(f)
    p = np.pad(fluss, 1)
    nah = np.zeros_like(fluss)
    for i in range(3):
        for j in range(3):
            nah |= p[i:i + fluss.shape[0], j:j + fluss.shape[1]]
    x, y = to_laea(np.array(orte["lat"]) / 1e4, np.array(orte["lon"]) / 1e4)
    col = np.clip(np.floor((x - rahmen["x0"]) / CELL).astype(np.int64), 0, rahmen["ncols"] - 1)
    row = np.clip(np.floor((y - rahmen["y0"]) / CELL).astype(np.int64), 0, rahmen["nrows"] - 1)
    orte["fluss"] = nah[row, col].astype(int).tolist()
    write_json(path, orte)
    print(f"  {sum(orte['fluss']):,} von {len(orte['fluss']):,} Orten liegen an einem Fluss oder Kanal")


def main() -> None:
    print("Gleise, Flüsse und Straßennamen aus OpenStreetMap")
    print("  lese Wege (dauert einige Minuten) …")
    netze, namen, punkte = lese_wege()
    ids = np.unique(np.concatenate([np.frombuffer(netze["schienen"][0], dtype=np.int64),
                                    np.frombuffer(netze["fluesse"][0], dtype=np.int64),
                                    np.frombuffer(punkte, dtype=np.int64)]))
    print(f"  lese {len(ids):,} Punkte …")
    pid, lat, lon = lese_punkte(ids)
    rahmen = raster_rahmen()
    quelle = "© OpenStreetMap-Mitwirkende, ODbL 1.0 (nur Deutschland)"
    baue_raster("schienen", *netze["schienen"], pid, lat, lon, rahmen, quelle)
    fluss = baue_raster("fluesse", *netze["fluesse"], pid, lat, lon, rahmen, quelle)
    markiere_orte(fluss, rahmen)
    baue_strassen(namen, punkte, pid, lat, lon)


if __name__ == "__main__":
    main()
