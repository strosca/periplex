# Periplus

Eine kleine Web-App für Aha-Momente über Geografie, mit Fokus auf Deutschland:

- **Umkreis** – Was liegt um dich herum? Punkt setzen, Radius ziehen (bis 5.000 km, weltweit) und zwischen Einwohnern, Gleisen, Flüssen und dem höchsten Gipfel umschalten. Ergebnis als Link oder Bild teilen.
- **Linie** – Was liegt auf deinem Breiten- und Längengrad, einmal um die Welt? Und was ist genau auf der anderen Seite der Erde?
- **Ortsnamen** – Wo enden Orte auf -ingen, -itz oder -rode, und wo heißen Straßen nach Karl Marx? Karte, erkannte Auffälligkeiten (Ost/West, sehr lokal, Flussnähe), Hochburgen nach Bundesland und Erklärungen zur Herkunft.

Die App ist komplett selbst gehostet: keine externen CDNs, Schriften, Karten- oder Tracking-Dienste, keine Cookies.

## Aufbau

```
web/        Frontend (HTML, CSS, JavaScript-Module – ohne Build-Schritt)
  js/views/   je eine Datei pro Ansicht: umkreis.js, linie.js, ortsnamen.js
  data/       kleine Datendateien; handgepflegt: vergleiche.json, fakten.json, endungen.json
  tiles/      Basiskarte (PMTiles), Kartenschriften, Symbole   ← von der Pipeline erzeugt
  vendor/     MapLibre GL JS, PMTiles, Protomaps-Kartenstil     ← von der Pipeline geladen
api/        Python-Dienst (FastAPI): Einwohner im Umkreis
pipeline/   Skripte, die alle Daten herunterladen und aufbereiten
deploy/     Caddyfile und systemd-Dienst für den Server
tools/      Entwicklungshelfer (Screenshots im Headless-Browser)
data/       Rohdaten (raw/) und aufbereitete API-Daten (build/) – nicht im Repository
```

So greifen die Teile ineinander:

- **Linie** und **Ortsnamen** rechnen vollständig im Browser. Der Server liefert dafür nur statische Dateien.
- **Umkreis** fragt `GET /api/einwohner?lat=…&lon=…&r=…` ab. Die API öffnet ein Raster des Zensus-Gitters mit zeilenweisen Präfixsummen per Memory-Mapping. Eine Kreisabfrage liest pro Rasterzeile zwei Werte und dauert auch bei 250 km Radius nur Millisekunden.
- Die **Basiskarte** ist eine einzige PMTiles-Datei. Der Webserver liefert daraus per HTTP-Range-Request die gerade benötigten Kacheln – es läuft kein Tile-Server.

## Lokale Entwicklung

Voraussetzung: Python 3.11 oder neuer. Node.js wird nicht gebraucht.

```powershell
# einmalig
python -m venv .venv
.venv\Scripts\pip install -r pipeline/requirements.txt -r api/requirements.txt

# Daten holen und aufbereiten (siehe nächster Abschnitt)
.venv\Scripts\python pipeline/alle.py

# starten: API und Frontend auf http://127.0.0.1:8000
.venv\Scripts\python -m uvicorn api.main:app --reload --port 8000
```

Unter Linux und macOS heißt der Pfad `.venv/bin/` statt `.venv\Scripts\`.

Änderungen an Dateien in `web/` sind nach einem Neuladen der Seite sichtbar. Die handgepflegten Listen liegen in `web/data/`:

| Datei | Inhalt |
|---|---|
| `vergleiche.json` | Länder, Städte, Bundesländer und Veranstaltungsorte für die Umkreis-Vergleiche |
| `fakten.json` | Fakten, die ab einem bestimmten Breitengrad gelten |
| `endungen.json` | Erklärtexte und Vorschläge für Ortsnamen-Endungen |

`tools/browser_check.py` öffnet eine Seite in Edge oder Chrome ohne Fenster, gibt Konsolenfehler aus und speichert einen Screenshot (`pip install websocket-client`).

## Datenpipeline

Alle Daten werden von Skripten geladen und aufbereitet. Die Skripte laufen auf dem eigenen Rechner; auf den Server kommen nur die Ergebnisse.

| Schritt | Quelle | Download | Ergebnis |
|---|---|---|---|
| `00_vendor.py` | MapLibre GL JS (unpkg) | 1 MB | `web/vendor/` |
| `10_welt.py` | Natural Earth: Länder 1:50 Mio., Meere, Städte | 24 MB | `web/data/welt-*.json` (2,5 MB) |
| `20_zensus.py` | Zensus 2022, Einwohner im 100-m-Gitter | 19 MB | `data/build/einwohner.u32` (221 MB) |
| `22_europa.py` | Eurostat Census Grid 2021, Einwohner im 1-km-Gitter | 540 MB | `data/build/europa.u32` (100 MB) |
| `23_welt.py` | GHSL GHS-POP R2023A, Bevölkerung weltweit, 30 Bogensekunden | 0,5 GB | `data/build/welt.u32` (3,7 GB) |
| `25_dichtekarte.py` | Raster aus Schritt 20 | – | `web/data/dichte.png` (4,9 MB), einblendbare Dichtekarte |
| `26_dichte_welt.py` | GHSL (aus Schritt 23) | – | `web/tiles/dichte/` (Dichtekarte weltweit, Zoom 0–6) |
| `30_basiskarte.py` | Protomaps-Tagesbuild (OpenStreetMap): Welt bis Zoom 8, Europa bis Zoom 9, Deutschland bis Zoom 13 | 3,3 GB | `web/tiles/` (3,2 GB) |
| `40_orte.py` | Geofabrik-Extrakt Deutschland, Natural Earth Bundesländer | 4,9 GB | `web/data/orte.json` (2,8 MB, 92.365 Orte) |
| `45_netze.py` | Geofabrik-Extrakt (aus Schritt 40): Gleise, Flüsse, Straßennamen | – | `data/build/schienen.u32`, `fluesse.u32`, `strassen.npz` |
| `46_gipfel.py` | GeoNames, benannte Gipfel weltweit | 0,4 GB | `data/build/gipfel.npz` |
| `47_netzkarten.py` | Linien aus Schritt 45: Gleise und Flüsse als Kartenkacheln | – | `web/tiles/gleise/`, `web/tiles/fluesse/` (Zoom 5–12), `web/data/netze.json` |

`python pipeline/alle.py` führt alles nacheinander aus; jeder Schritt lässt sich auch einzeln starten. Vorhandene Downloads werden wiederverwendet, abgebrochene fortgesetzt. Auf der Platte braucht die Pipeline rund 20 GB (Rohdaten, entpacktes GHSL-Raster, Ergebnisse).

### Daten aktualisieren

- **Basiskarte:** `python pipeline/30_basiskarte.py --force` lädt den neuesten Tagesbuild.
- **Orte:** `data/raw/osm/germany-latest.osm.pbf` löschen, dann `python pipeline/40_orte.py`.
- **Zensus:** Der Stichtag ist fest (15. Mai 2022). Bei einer Korrektur der Daten die ZIP-Datei in `data/raw/zensus/` löschen und `20_zensus.py` neu starten.
- **Bibliotheken:** Versionsnummern stehen oben in `00_vendor.py` und `30_basiskarte.py`; nach einer Änderung mit `--force` (bzw. gelöschter Datei) neu laden.

Danach `web/` und `data/build/` wieder auf den Server kopieren und die API neu starten.

### Details zur Aufbereitung

- **Zensus:** Die Zellmittelpunkte liegen in EPSG:3035 (ETRS89-LAEA). Das Skript legt ein Raster über Deutschland (8.606 × 6.423 Zellen) und speichert je Zeile die laufende Summe. Die API rechnet den angeklickten Punkt in dieselbe Projektion um; der Kreis wird dort gebildet. Die Verzerrung dieser Projektion liegt innerhalb Deutschlands unter 0,1 %.
- **Basiskarte:** `pmtiles extract` schneidet Deutschland mit Umland (5,5–15,6° O, 47,0–55,2° N) bis Zoomstufe 13 aus. Darüber vergrößert MapLibre die Kacheln der Stufe 13. Mit `--maxzoom 12` wird die Datei halb so groß (1,0 GB), mit `--maxzoom 14` doppelt so groß (3,9 GB).
- **Orte:** Verwendet werden OSM-Punkte mit `place=city/town/village/hamlet/suburb/quarter` und Namen. Das Bundesland stammt aus einem Punkt-in-Polygon-Test gegen Natural Earth (1:10 Mio.). Direkt an Landesgrenzen kann die Zuordnung deshalb um einige hundert Meter danebenliegen.

## Speicherbedarf auf dem Server

Ausgelegt für Debian mit 4 GB RAM und 32 GB SSD.

| Was | Größe |
|---|---|
| Basiskarte `web/tiles/` (Welt 0,6 GB, Europa 0,6 GB, Deutschland 2,0 GB, Schriften, Dichtekacheln) | ca. 3,4 GB |
| Raster und Listen für die API `data/build/` (davon Weltbevölkerung 3,7 GB) | 4,1 GB |
| Übriges Frontend und Daten | ca. 15 MB |
| Python-Umgebung | ca. 0,1 GB |
| **Summe** | **ca. 7,6 GB** |

Arbeitsspeicher: Caddy und zwei API-Prozesse brauchen zusammen rund 400 MB (je Prozess etwa 150 MB für Straßennamen und Gipfel). Die Raster werden nicht in den Speicher geladen, sondern vom Betriebssystem seitenweise gecacht; die erste Abfrage einer Gegend kann deshalb ein bis mehrere Sekunden dauern, danach sind es Millisekunden. Die Rohdaten (OSM-Extrakt usw.) müssen nicht auf den Server.

## Deployment auf Debian

Die Schritte gehen von Debian 12 und einem Benutzer mit `sudo` aus. Die Daten werden vorher lokal mit der Pipeline erzeugt.

### 1. Pakete und Benutzer

```bash
sudo apt update
sudo apt install -y python3-venv caddy
sudo useradd --system --home /opt/periplus --shell /usr/sbin/nologin periplus
sudo mkdir -p /opt/periplus
sudo chown $USER: /opt/periplus
```

### 2. Dateien auf den Server kopieren

Vom eigenen Rechner aus, im Projektordner (`server` durch Adresse oder SSH-Alias ersetzen):

```bash
scp -r api web deploy server:/opt/periplus/
ssh server "mkdir -p /opt/periplus/data"
scp -r data/build server:/opt/periplus/data/
```

Mit `rsync` (Linux, macOS, WSL) geht ein späteres Update schneller, weil nur Änderungen übertragen werden:

```bash
rsync -av --delete api web deploy server:/opt/periplus/
rsync -av --delete data/build server:/opt/periplus/data/
```

### 3. API einrichten

```bash
cd /opt/periplus
python3 -m venv .venv
.venv/bin/pip install -r api/requirements.txt
sudo cp deploy/periplus-api.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now periplus-api
curl "http://127.0.0.1:8000/api/einwohner?lat=52.52&lon=13.405&r=20"   # ca. 3,8 Mio.
```

### 4. Webserver und HTTPS

```bash
sudo cp /opt/periplus/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile        # Domain eintragen, siehe unten
sudo systemctl reload caddy
```

- **Mit Domain:** In der ersten Zeile des Caddyfile `periplus.example.de` durch die eigene Domain ersetzen und deren DNS-Eintrag (A, ggf. AAAA) auf den Server zeigen lassen. Caddy holt und erneuert das Let's-Encrypt-Zertifikat selbst. Die Ports 80 und 443 müssen von außen erreichbar sein.
- **Ohne Domain:** Die erste Zeile durch `:80 {` ersetzen. Die App läuft dann unverschlüsselt unter `http://<Server-IP>/`. Alles funktioniert bis auf den Standort-Knopf, weil Browser den Standort nur über HTTPS herausgeben. Für echtes HTTPS genügt eine beliebige (Sub-)Domain, die auf den Server zeigt.

Falls eine Firewall aktiv ist: `sudo ufw allow 80,443/tcp`.

### 5. Prüfen

- Startseite lädt, Karte erscheint, im Netzwerk-Tab des Browsers tauchen nur Anfragen an den eigenen Server auf.
- `sudo systemctl status periplus-api caddy` zeigt beide Dienste als aktiv.
- Fehler der API: `journalctl -u periplus-api -e`.

### Datenschutz

Die Seite setzt keine Cookies und bindet nichts von Dritten ein. Im Browser wird nur die Wahl hell/dunkel gespeichert (`localStorage`). Caddy schreibt in dieser Konfiguration kein Zugriffsprotokoll, die API ebenfalls nicht. Der Standort wird nur nach Klick auf „Standort“ abgefragt; an den Server gehen dabei die Koordinaten der Einwohnerabfrage, gespeichert werden sie nicht. Ein Impressum und eine Datenschutzerklärung sind für eine öffentlich erreichbare Seite in Deutschland trotzdem nötig und fehlen noch.

## Quellen und Lizenzen

Die App zeigt diese Angaben unter „Quellen“ und direkt an der Karte.

| Daten | Quelle | Lizenz |
|---|---|---|
| Einwohner in Deutschland, 100-m-Gitter | Statistische Ämter des Bundes und der Länder, Zensus 2022 | [Datenlizenz Deutschland – Namensnennung – 2.0](https://www.govdata.de/dl-de/by-2-0) |
| Einwohner im übrigen Europa, 1-km-Gitter | Eurostat / GISCO, Census Grid 2021 | © Europäische Union, Weiterverwendung mit Quellenangabe |
| Basiskarte, Ortsnamen | © OpenStreetMap-Mitwirkende, über Protomaps und Geofabrik | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/) |
| Länder, Meere, Weltstädte, Bundesländer | Natural Earth | Public Domain |
| Kartenschrift Noto Sans | Google / Protomaps basemaps-assets | SIL Open Font License |
| MapLibre GL JS, PMTiles, Protomaps Basemaps | jeweilige Projekte | BSD-3-Clause |

Hinweise zu den Pflichten:

- **ODbL:** Die Namensnennung steht an der Karte. `web/data/orte.json` ist eine aus OSM abgeleitete Datenbank und steht deshalb selbst unter der ODbL; die App verlinkt die Datei im Quellen-Dialog.
- **Datenlizenz Deutschland:** Quelle und Lizenz werden genannt, ebenso der Hinweis, dass die Daten weiterverarbeitet wurden. Auch das geteilte Bild trägt den Quellenvermerk.
- Die **Vergleichswerte** in `vergleiche.json` sind gerundete, von Hand zusammengestellte Zahlen (Stand etwa 2023/2024) und sollten gelegentlich geprüft werden.

## Bekannte Grenzen

- Außerhalb Deutschlands wird im 1-km-Gitter von Eurostat gezählt (EU, Schweiz, Liechtenstein, Norwegen). Kleine Kreise sind dort ungenauer; Länder ohne Daten wie das Vereinigte Königreich, die Ukraine oder der Westbalkan zählen nicht mit.
- Der Kreis wird in der Projektion ETRS89-LAEA gebildet. Bei 1.000 km Radius weicht er um bis zu etwa 1 % vom gezeichneten Kreis ab.
- Kleine Zellwerte sind im Zensus zum Schutz der Privatsphäre leicht verändert. Summen über größere Flächen sind davon kaum betroffen.
- Die Detailkarte (bis Zoom 13) gibt es nur für Deutschland mit Umland. Im übrigen Europa bleibt die Karte beim Hineinzoomen auf dem Stand von Zoom 9.
- Die Weltkarte der Ansicht „Linie“ ist bewusst grob (1:50 Mio.). Sehr kleine Inseln und Meerengen unter 25 km fehlen in der Abfolge.
