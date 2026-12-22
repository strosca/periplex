# Periplus

Eine kleine Web-App für Aha-Momente über Geografie, mit Fokus auf Deutschland:

- **Umkreis** – Was liegt um dich herum? Punkt setzen, Radius ziehen (bis 5.000 km, weltweit) und zwischen Einwohnern, Gleisen, Flüssen und dem höchsten Gipfel umschalten. Ergebnis als Link oder Bild teilen.
- **Linie** – Was liegt auf deinem Breiten- und Längengrad, einmal um die Welt? Und was ist genau auf der anderen Seite der Erde?
- **Ortsnamen** – Wo enden Orte auf -ingen, -itz oder -rode, und wo heißen Straßen nach Karl Marx? Karte, erkannte Auffälligkeiten (Ost/West, sehr lokal, Flussnähe), Hochburgen nach Bundesland und Erklärungen zur Herkunft.

Die App ist komplett selbst gehostet: keine externen CDNs, Schriften, Karten- oder Tracking-Dienste, keine Cookies.

## Aufbau

Das Projekt ist in drei Ordner getrennt, damit Code, Serverdaten und Rohdaten sauber auseinanderliegen:

```
periplus/              ← Git-Repository (nur Code, unter 1 MB)
  web/                   Frontend (HTML, CSS, JavaScript-Module – ohne Build-Schritt)
    js/views/              je eine Datei pro Ansicht: umkreis.js, linie.js, ortsnamen.js
    inhalt/                handgepflegte Daten: vergleiche.json, fakten.json, endungen.json
  api/                   Python-Server (FastAPI): API, Auslieferung, Seite /einrichtung
  pipeline/              Skripte, die alle Daten herunterladen und aufbereiten
  deploy/                Caddyfile und systemd-Dienst für den Server
  install.sh             Installation und Update auf dem Server (uninstall.sh entfernt alles wieder)
  tools/                 Entwicklungshelfer (Screenshots im Headless-Browser)

  daten/                 ← von der Pipeline erzeugt, nicht im Repository. Kommt auf den Server.
    raster/                Raster und Listen für die API (Einwohner, Gleise, Flüsse, Gipfel, Straßen)
    tiles/                 Basiskarte (PMTiles), Schriften, Symbole, eigene Kacheln
    data/                  erzeugte Daten fürs Frontend (Orte, Weltkarte, Dichtekarte …)
    vendor/                MapLibre GL JS, PMTiles, Protomaps-Kartenstil

  rohdaten/              ← von der Pipeline erzeugt, nicht im Repository. Bleibt auf dem PC.
    downloads/             heruntergeladene Rohdaten (OSM, GHSL, Zensus …)
    zwischen/              Zwischenstände (Linien für die Gleis- und Flusskacheln)
    werkzeuge/             pmtiles-Programm
```

Der Server liefert den Code aus `web/` und die Dateien aus dem Datenordner unter `/tiles`, `/vendor` und `/data` aus. Wo der Datenordner liegt, legst du im Browser auf der Seite `/einrichtung` fest – er kann also z. B. auf einer externen Platte liegen.

So greifen die Teile ineinander:

- **Linie** und **Ortsnamen** rechnen vollständig im Browser. Der Server liefert dafür nur Dateien.
- **Umkreis** fragt `GET /api/einwohner?lat=…&lon=…&r=…` ab. Die API öffnet Raster mit zeilenweisen Präfixsummen per Memory-Mapping. Eine Kreisabfrage liest pro Rasterzeile zwei Werte und dauert auch bei großen Radien nur Millisekunden, sobald die Daten im Cache liegen.
- Die **Basiskarte** besteht aus PMTiles-Dateien. Der Server liefert daraus per HTTP-Range-Request die gerade benötigten Kacheln – es läuft kein Tile-Server.

## Lokale Entwicklung

Voraussetzung: Python 3.11 oder neuer. Node.js wird nicht gebraucht.

```powershell
# einmalig
python -m venv .venv
.venv\Scripts\pip install -r pipeline/requirements.txt -r api/requirements.txt

# Daten holen und aufbereiten (siehe nächster Abschnitt) – schreibt nach daten/ und rohdaten/
.venv\Scripts\python pipeline/alle.py

# starten: App auf http://127.0.0.1:8000 (mit --host 0.0.0.0 auch im Heimnetz)
.venv\Scripts\python -m uvicorn api.main:app --reload --port 8000
```

Unter Linux und macOS heißt der Pfad `.venv/bin/` statt `.venv\Scripts\`.

Lokal nimmt der Server ohne weitere Einstellung den Ordner `daten/` im Projekt. Beim ersten Start legt er `einstellungen.json` an (Einrichtungscode, gewählter Datenordner; nicht im Repository).

Änderungen an Dateien in `web/` sind nach einem Neuladen der Seite sichtbar. Die handgepflegten Listen liegen in `web/inhalt/`:

| Datei | Inhalt |
|---|---|
| `vergleiche.json` | Länder, Städte, Bundesländer und Veranstaltungsorte für die Umkreis-Vergleiche |
| `fakten.json` | Fakten, die ab einem bestimmten Breitengrad gelten |
| `endungen.json` | Erklärtexte und Vorschläge für Ortsnamen-Endungen |

`tools/browser_check.py` öffnet eine Seite in Edge oder Chrome ohne Fenster, gibt Konsolenfehler aus und speichert einen Screenshot (`pip install websocket-client`).

### Handy-Ansicht und Web-App

Bis 820 px Breite liegt die Karte vollflächig im Hintergrund; Navigation, Knöpfe und die Info-Pille mit der wichtigsten Zahl schweben darüber (`web/css/app.css`, letzter Abschnitt). Hier scrollt die Seite selbst, nicht das Panel.

iOS 26 zeichnet den oberen Rand von Web-Apps auf dem Home-Bildschirm weich, solange dort kein festes, deckendes Element über die ganze Breite steht. Dafür gibt es `.statusleiste` in `index.html`. Damit das so bleibt: kein `backdrop-filter` und keine Transparenz auf dieser Leiste, und kein `apple-mobile-web-app-status-bar-style` mit `black-translucent`.

## Datenpipeline

Alle Daten werden von Skripten geladen und aufbereitet. Die Skripte laufen auf dem eigenen Rechner; auf den Server kommen nur die Ergebnisse.

| Schritt | Quelle | Download | Ergebnis |
|---|---|---|---|
| `00_vendor.py` | MapLibre GL JS (unpkg) | 1 MB | `daten/vendor/` |
| `10_welt.py` | Natural Earth: Länder 1:50 Mio., Meere, Städte | 24 MB | `daten/data/welt-*.json` (2,5 MB) |
| `20_zensus.py` | Zensus 2022, Einwohner im 100-m-Gitter | 19 MB | `daten/raster/einwohner.u32` (221 MB) |
| `22_europa.py` | Eurostat Census Grid 2021, Einwohner im 1-km-Gitter | 540 MB | `daten/raster/europa.u32` (100 MB) |
| `23_welt.py` | GHSL GHS-POP R2023A, Bevölkerung weltweit, 30 Bogensekunden | 0,5 GB | `daten/raster/welt.u32` (3,7 GB) |
| `25_dichtekarte.py` | Raster aus Schritt 20 | – | `daten/data/dichte.png` (4,9 MB), einblendbare Dichtekarte |
| `26_dichte_welt.py` | GHSL (aus Schritt 23) | – | `daten/tiles/dichte/` (Dichtekarte weltweit, Zoom 0–6) |
| `30_basiskarte.py` | Protomaps-Tagesbuild (OpenStreetMap): Welt bis Zoom 8, Europa bis Zoom 9, Deutschland bis Zoom 13 | 3,3 GB | `daten/tiles/` (3,2 GB) |
| `40_orte.py` | Geofabrik-Extrakt Deutschland, Natural Earth Bundesländer | 4,9 GB | `daten/data/orte.json` (2,8 MB, 92.365 Orte) |
| `45_netze.py` | Geofabrik-Extrakt (aus Schritt 40): Gleise, Flüsse, Straßennamen | – | `daten/raster/schienen.u32`, `fluesse.u32`, `strassen.npz` |
| `46_gipfel.py` | GeoNames, benannte Gipfel weltweit | 0,4 GB | `daten/raster/gipfel.npz` |
| `47_netzkarten.py` | Linien aus Schritt 45: Gleise und Flüsse als Kartenkacheln | – | `daten/tiles/gleise/`, `fluesse/` (Zoom 5–12), `daten/data/netze.json` |

`python pipeline/alle.py` führt alles nacheinander aus; jeder Schritt lässt sich auch einzeln starten. Vorhandene Downloads werden wiederverwendet, abgebrochene fortgesetzt. Auf der Platte braucht die Pipeline rund 20 GB: etwa 7 GB in `daten/`, der Rest in `rohdaten/`. Mit der Umgebungsvariablen `PERIPLUS_DATEN` schreibt sie `daten/` an einen anderen Ort.

### Daten aktualisieren

- **Basiskarte:** `python pipeline/30_basiskarte.py --force` lädt den neuesten Tagesbuild.
- **Orte:** `rohdaten/downloads/osm/germany-latest.osm.pbf` löschen, dann `python pipeline/40_orte.py`.
- **Zensus:** Der Stichtag ist fest (15. Mai 2022). Bei einer Korrektur der Daten die ZIP-Datei in `rohdaten/downloads/zensus/` löschen und `20_zensus.py` neu starten.
- **Bibliotheken:** Versionsnummern stehen oben in `00_vendor.py` und `30_basiskarte.py`; nach einer Änderung mit `--force` (bzw. gelöschter Datei) neu laden.

Danach den Ordner `daten/` wieder auf den Server übertragen (siehe „Updates“ unten).

### Details zur Aufbereitung

- **Zensus:** Die Zellmittelpunkte liegen in EPSG:3035 (ETRS89-LAEA). Das Skript legt ein Raster über Deutschland (8.606 × 6.423 Zellen) und speichert je Zeile die laufende Summe. Die API rechnet den angeklickten Punkt in dieselbe Projektion um; der Kreis wird dort gebildet. Die Verzerrung dieser Projektion liegt innerhalb Deutschlands unter 0,1 %.
- **Basiskarte:** `pmtiles extract` schneidet Deutschland mit Umland (5,5–15,6° O, 47,0–55,2° N) bis Zoomstufe 13 aus. Darüber vergrößert MapLibre die Kacheln der Stufe 13. Mit `--maxzoom 12` wird die Datei halb so groß (1,0 GB), mit `--maxzoom 14` doppelt so groß (3,9 GB).
- **Orte:** Verwendet werden OSM-Punkte mit `place=city/town/village/hamlet/suburb/quarter` und Namen. Das Bundesland stammt aus einem Punkt-in-Polygon-Test gegen Natural Earth (1:10 Mio.). Direkt an Landesgrenzen kann die Zuordnung deshalb um einige hundert Meter danebenliegen.

## Speicherbedarf auf dem Server

Ausgelegt für Debian mit 4 GB RAM.

| Was | Wo | Größe |
|---|---|---|
| Code aus dem Repository und Python-Umgebung | `/opt/periplus` | ca. 0,2 GB |
| Datenordner `daten/` (Basiskarte 3,1 GB, Raster 3,9 GB, davon Weltbevölkerung 3,7 GB) | beliebig, z. B. externe Platte | ca. 7,0 GB |
| Rohdaten `rohdaten/` | nur auf dem PC | – |

Arbeitsspeicher: Der Periplus-Dienst braucht etwa 200 MB (Straßennamen und Gipfel liegen im Speicher), Caddy wenige MB. Dazu kommen einige hundert MB für die kompakten Raster (siehe unten); braucht ein anderes Programm den Platz, gibt das System sie wieder frei.

**Schnell auch auf einer Festplatte (HDD):** Beim ersten Start mit einem Datenordner legt der Server im Hintergrund kompakte Fassungen der Raster an, unter `/var/lib/periplus/kompakt` (einige hundert MB, dauert wenige Minuten). Sie enthalten nur bewohnte Zellen, passen in den Arbeitsspeicher und liefern dieselben Zahlen wie die Originale. Abfragen brauchen damit Millisekunden statt Sekunden und fassen die Festplatte nicht mehr an. Nach neuen Daten erneuert der Server sie von selbst. Ob alle fertig sind, zeigt `/api/info` unter `aufbereitet`. Ein anderer Ablageort lässt sich mit der Umgebungsvariablen `PERIPLUS_KOMPAKT` festlegen.

## Deployment auf Debian

Die Schritte gehen von Debian 12 und einem Benutzer mit `sudo` aus. Der Code kommt per `git clone`, der Datenordner per SFTP, z. B. auf eine externe Platte (Platzhalter: `/mnt/platte`).

### 1. Installieren

```bash
sudo apt install -y git
git clone https://github.com/strosca/periplex.git periplus && cd periplus
sudo bash install.sh                 # Port 8000
# oder z. B.:
sudo bash install.sh --port 9000
```

Der Installer legt den Benutzer `periplus` an, kopiert das Programm nach `/opt/periplus`, installiert die Python-Pakete und richtet den Dienst `periplus-api` ein. Am Ende zeigt er die Adresse und den Einrichtungscode für Schritt 4 an.

### 2. Externe Platte einbinden und Datenordner übertragen

Platte dauerhaft einbinden (UUID mit `lsblk -f` oder `sudo blkid` herausfinden), Zeile in `/etc/fstab`:

```
UUID=1234-ABCD  /mnt/platte  ext4  defaults,nofail  0  2
```

`nofail` sorgt dafür, dass der Server auch ohne angesteckte Platte startet. Für eine mit exFAT oder NTFS formatierte Platte statt `ext4 defaults,nofail` z. B. `exfat defaults,nofail,umask=022` eintragen, damit der Dienst lesen darf. Danach `sudo mount -a`.

Dann den Ordner `daten/` vom PC übertragen. Er enthält zehntausende kleine Kacheldateien – als ein Archiv geht das viel schneller. In PowerShell im Projektordner:

```powershell
tar -cf daten.tar daten
```

`daten.tar` per SFTP (z. B. WinSCP oder FileZilla) nach `/mnt/platte/periplus/` hochladen und auf dem Server auspacken:

```bash
cd /mnt/platte/periplus
tar -xf daten.tar && rm daten.tar
sudo chmod -R a+rX /mnt/platte/periplus     # Dienst-Benutzer darf lesen (bei ext4)
```

### 3. Webserver (optional)

Ohne Webserver läuft die App unter `http://<Server-IP>:8000/`. Für Port 80 oder HTTPS kommt Caddy davor (bei anderem Port die Zeile `reverse_proxy` im Caddyfile anpassen):

```bash
sudo apt install -y caddy
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo bash install.sh --host 127.0.0.1   # App nur noch über Caddy erreichbar
```

Die App ist damit unter `http://<Server-IP>/` erreichbar. Falls eine Firewall aktiv ist: `sudo ufw allow 80/tcp` (mit Domain zusätzlich 443).

- **Ohne Domain (Heimnetz):** Caddyfile so lassen. Alles funktioniert bis auf den Standort-Knopf, weil Browser den Standort nur über HTTPS herausgeben.
- **Mit Domain:** In der Zeile `:80 {` die eigene Domain eintragen und deren DNS-Eintrag auf den Server zeigen lassen. Caddy holt und erneuert das HTTPS-Zertifikat selbst.

### 4. Datenordner im Browser festlegen

Die App im Browser öffnen – solange kein vollständiger Datenordner gewählt ist, leitet die App auf `/einrichtung` weiter. Dort den Pfad eintragen (z. B. `/mnt/platte/periplus/daten`) und den Einrichtungscode. Der Server prüft, ob alle nötigen Teile da und lesbar sind, zeigt eine Übersicht und übernimmt den Ordner sofort – ohne Neustart.

### Updates

- **Code:** im geklonten Ordner die neue Version ziehen und den Installer erneut aufrufen. Port, Einstellungen und Datenordner bleiben erhalten.

  ```bash
  git pull && sudo bash install.sh
  ```

  Wurde das Repository früher direkt nach `/opt/periplus` geklont, dort ausführen; der Installer erkennt das und lässt den Code an Ort und Stelle.
- **Daten:** Neuen `daten/`-Ordner wie in Schritt 2 übertragen. Am einfachsten in einen neuen Ordner (z. B. `/mnt/platte/periplus/daten-2027-01`) und auf `/einrichtung` auf diesen umstellen – die App läuft dabei ohne Unterbrechung weiter, danach kann der alte Ordner weg. Wurde der Inhalt am selben Ort ersetzt: auf `/einrichtung` „Nur neu einlesen“.
- **Entfernen:** `sudo bash uninstall.sh` (mit `--purge` auch die Einstellungen). Der Datenordner bleibt immer liegen.
- Probleme: `sudo systemctl status periplus-api caddy` und `journalctl -u periplus-api -e`.

### Datenschutz

Die Seite setzt keine Cookies und bindet nichts von Dritten ein. Im Browser wird nur die Wahl hell/dunkel gespeichert (`localStorage`). Caddy schreibt in dieser Konfiguration kein Zugriffsprotokoll, der Periplus-Dienst ebenfalls nicht. Der Standort wird nur nach Klick auf „Standort“ abgefragt; an den Server gehen dabei die Koordinaten der Einwohnerabfrage, gespeichert werden sie nicht. Ein Impressum und eine Datenschutzerklärung sind für eine öffentlich erreichbare Seite in Deutschland trotzdem nötig und fehlen noch.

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

- **ODbL:** Die Namensnennung steht an der Karte. `orte.json` (im Datenordner unter `data/`) ist eine aus OSM abgeleitete Datenbank und steht deshalb selbst unter der ODbL; die App verlinkt die Datei im Quellen-Dialog.
- **Datenlizenz Deutschland:** Quelle und Lizenz werden genannt, ebenso der Hinweis, dass die Daten weiterverarbeitet wurden. Auch das geteilte Bild trägt den Quellenvermerk.
- Die **Vergleichswerte** in `vergleiche.json` sind gerundete, von Hand zusammengestellte Zahlen (Stand etwa 2023/2024) und sollten gelegentlich geprüft werden.

## Bekannte Grenzen

- Außerhalb Deutschlands wird im 1-km-Gitter von Eurostat gezählt (EU, Schweiz, Liechtenstein, Norwegen). Kleine Kreise sind dort ungenauer; Länder ohne Daten wie das Vereinigte Königreich, die Ukraine oder der Westbalkan zählen nicht mit.
- Der Kreis wird in der Projektion ETRS89-LAEA gebildet. Bei 1.000 km Radius weicht er um bis zu etwa 1 % vom gezeichneten Kreis ab.
- Kleine Zellwerte sind im Zensus zum Schutz der Privatsphäre leicht verändert. Summen über größere Flächen sind davon kaum betroffen.
- Die Detailkarte (bis Zoom 13) gibt es nur für Deutschland mit Umland. Im übrigen Europa bleibt die Karte beim Hineinzoomen auf dem Stand von Zoom 9.
- Die Weltkarte der Ansicht „Linie“ ist bewusst grob (1:50 Mio.). Sehr kleine Inseln und Meerengen unter 25 km fehlen in der Abfolge.
