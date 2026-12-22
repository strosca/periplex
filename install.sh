#!/usr/bin/env bash
# Periplus – Installation als systemd-Dienst (Debian/Ubuntu)
#
#   sudo bash install.sh                       # Port 8000
#   sudo bash install.sh --port 9000
#   sudo bash install.sh --host 127.0.0.1      # nur lokal, z. B. hinter Caddy
#
# Erneut ausführen = Update (Einstellungen, Datenordner und Port bleiben erhalten):
#   git pull && sudo bash install.sh
set -euo pipefail

SERVICE=periplus-api
UNIT="/etc/systemd/system/$SERVICE.service"
STATE_DIR=/var/lib/periplus
INSTALL_DIR=/opt/periplus
RUN_USER=periplus
PORT=""
HOST=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port|--host)
      [[ $# -ge 2 ]] || { echo "Zu $1 fehlt der Wert." >&2; exit 1; }
      if [[ "$1" == --port ]]; then PORT="$2"; else HOST="$2"; fi
      shift 2 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "Unbekannte Option: $1" >&2; exit 1 ;;
  esac
done

c_ok()   { printf '\033[32m✓\033[0m %s\n' "$*"; }
c_info() { printf '\033[36m→\033[0m %s\n' "$*"; }
c_warn() { printf '\033[33m!\033[0m %s\n' "$*"; }
fehler() { printf '\033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

[[ $(id -u) -eq 0 ]] || fehler "Bitte mit sudo ausführen: sudo bash install.sh"
[[ -z "$PORT" || "$PORT" =~ ^[0-9]+$ ]] || fehler "Ungültiger Port: $PORT"
[[ -z "$HOST" || "$HOST" =~ ^[0-9A-Za-z.:-]+$ ]] || fehler "Ungültige Adresse: $HOST"

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
[[ -f "$SRC_DIR/api/main.py" && -f "$SRC_DIR/web/index.html" ]] || fehler "api/ bzw. web/ nicht gefunden – im Projektordner ausführen."

# --- Bestehende Installation übernehmen -----------------------------------------
UPDATE=no
if [[ -f "$UNIT" ]]; then
  UPDATE=yes
  start="$(systemctl show -p ExecStart --value "$SERVICE" 2>/dev/null || true)"
  [[ -n "$PORT" ]] || PORT="$(sed -nE 's/.*--port[= ]([0-9]+).*/\1/p' <<<"$start" | head -n1)"
  [[ -n "$HOST" ]] || HOST="$(sed -nE 's/.*--host[= ]([^ ;]+).*/\1/p' <<<"$start" | head -n1)"
  [[ -n "$HOST" ]] || HOST=127.0.0.1   # Vorgabe von uvicorn
  alt_user="$(sed -nE 's/^User=(.+)$/\1/p' "$UNIT" | tail -n1)"
  alt_ordner="$(sed -nE 's/^WorkingDirectory=(.+)$/\1/p' "$UNIT" | tail -n1)"
  [[ -z "$alt_user" ]] || RUN_USER="$alt_user"
  [[ -z "$alt_ordner" || ! -d "$alt_ordner" ]] || INSTALL_DIR="$(cd "$alt_ordner" && pwd -P)"
fi
PORT="${PORT:-8000}"
if [[ -z "$HOST" ]]; then
  # Steht schon ein Caddy davor, reicht der lokale Zugriff
  if grep -qsE "^[^#]*reverse_proxy.*:$PORT\b" /etc/caddy/Caddyfile; then HOST=127.0.0.1; else HOST=0.0.0.0; fi
fi

VOR_ORT=no
[[ "$SRC_DIR" != "$INSTALL_DIR" ]] || VOR_ORT=yes
if [[ $VOR_ORT == no && -e "$INSTALL_DIR/.git" ]]; then
  fehler "$INSTALL_DIR ist selbst ein Git-Ordner. Bitte dort aktualisieren:
  cd $INSTALL_DIR && git pull && sudo bash install.sh"
fi

# --- Python ---------------------------------------------------------------------
if ! command -v python3 >/dev/null 2>&1 || ! python3 -c 'import venv, ensurepip' 2>/dev/null; then
  c_info "Installiere python3 und python3-venv …"
  apt-get update -qq && apt-get install -y -qq python3 python3-venv
fi
python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' || fehler "Python 3.11 oder neuer wird benötigt (gefunden: $(python3 --version 2>&1))."
c_ok "$(python3 --version)"

if [[ $UPDATE == no ]] && ! python3 - "$HOST" "$PORT" <<'PY'
import socket, sys
host, port = sys.argv[1], int(sys.argv[2])
s = socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    s.bind((host, port))
except OSError:
    sys.exit(1)
PY
then
  fehler "Port $PORT ist schon belegt. Läuft Periplus dort noch von Hand gestartet? Dann erst beenden, sonst einen anderen Port wählen: --port 8001"
fi

# --- Benutzer -------------------------------------------------------------------
if ! id "$RUN_USER" >/dev/null 2>&1; then
  useradd --system --home "$INSTALL_DIR" --no-create-home --shell /usr/sbin/nologin "$RUN_USER"
  c_ok "Benutzer $RUN_USER angelegt"
fi
RUN_GROUP="$(id -gn "$RUN_USER")"

# --- Python-Pakete (vor dem Anhalten, damit die App nur kurz weg ist) -------------
mkdir -p "$INSTALL_DIR"
VENV="$INSTALL_DIR/.venv"
if ! "$VENV/bin/python" -m pip --version >/dev/null 2>&1; then
  c_info "Lege Python-Umgebung an …"
  rm -rf "$VENV"
  python3 -m venv "$VENV"
fi
c_info "Prüfe Python-Pakete …"
"$VENV/bin/python" -m pip install --quiet --disable-pip-version-check -r "$SRC_DIR/api/requirements.txt"
c_ok "Python-Pakete aktuell"

# --- Dateien --------------------------------------------------------------------
systemctl stop "$SERVICE" 2>/dev/null || true
if [[ $VOR_ORT == yes ]]; then
  c_ok "Läuft direkt aus $INSTALL_DIR"
else
  rm -rf "$INSTALL_DIR/api" "$INSTALL_DIR/web"
  cp -r "$SRC_DIR/api" "$SRC_DIR/web" "$INSTALL_DIR/"
  chown -R root:root "$INSTALL_DIR/api" "$INSTALL_DIR/web"
  c_ok "Programm nach $INSTALL_DIR kopiert"
fi
find "$INSTALL_DIR/api" -name '__pycache__' -type d -prune -exec rm -rf {} +
chmod a+rx "$INSTALL_DIR"
chmod -R a+rX "$INSTALL_DIR/api" "$INSTALL_DIR/web" "$VENV"

# --- systemd --------------------------------------------------------------------
neu="$(mktemp)"
trap 'rm -f "$neu"' EXIT
sed -E \
  -e "s|^User=.*|User=$RUN_USER|" \
  -e "s|^Group=.*|Group=$RUN_GROUP|" \
  -e "s|/opt/periplus|$INSTALL_DIR|g" \
  -e "s|--host [^ ]+|--host $HOST|" \
  -e "s|--port [0-9]+|--port $PORT|" \
  "$SRC_DIR/deploy/periplus-api.service" > "$neu"
if [[ -f "$UNIT" ]] && ! cmp -s "$neu" "$UNIT"; then
  cp "$UNIT" "$UNIT.alt"
  c_warn "Dienstdatei erneuert, die bisherige liegt in $UNIT.alt"
  c_warn "Eigene Anpassungen bleiben dauerhaft mit: sudo systemctl edit $SERVICE"
fi
install -m 644 "$neu" "$UNIT"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1
systemctl start "$SERVICE" || fehler "Der Dienst startet nicht. Ursache: journalctl -u $SERVICE -n 50"

# --- Antwortet die App? -----------------------------------------------------------
case "$HOST" in 0.0.0.0|::) ziel=127.0.0.1 ;; *:*) ziel="[$HOST]" ;; *) ziel="$HOST" ;; esac
stand="$(python3 - "http://$ziel:$PORT/api/info" <<'PY'
import json, sys, time, urllib.request
ohne_proxy = urllib.request.build_opener(urllib.request.ProxyHandler({}))
for _ in range(60):
    try:
        info = json.load(ohne_proxy.open(sys.argv[1], timeout=5))
        print("bereit" if info["bereit"] else "einrichten")
        if not all(info["aufbereitet"].values()):
            print("aufbereitung")
        break
    except Exception:
        time.sleep(0.5)
PY
)"
if [[ -z "$stand" ]] || ! systemctl is-active --quiet "$SERVICE"; then
  fehler "Der Dienst antwortet nicht. Ursache: journalctl -u $SERVICE -n 50"
fi
c_ok "Dienst $SERVICE läuft"
version="$(git -c safe.directory="$SRC_DIR" -C "$SRC_DIR" log -1 --date=format:%d.%m.%Y --format='%h vom %cd: %s' 2>/dev/null || true)"
[[ -z "$version" ]] || c_ok "Version $version"

ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo
if [[ "$HOST" == 127.0.0.1 || "$HOST" == localhost ]]; then
  c_ok "Fertig! Erreichbar über deinen Webserver (Caddy), lokal: http://127.0.0.1:$PORT/"
else
  [[ "$HOST" == 0.0.0.0 || "$HOST" == :: ]] || ip="$HOST"
  c_ok "Fertig! http://${ip:-localhost}:$PORT/"
fi
if [[ "$stand" == *aufbereitung* ]]; then
  c_info "Die Bevölkerungsdaten werden jetzt einmalig für schnelle Abfragen aufbereitet (wenige Minuten)."
  echo "   Bis dahin antwortet die App noch langsam. Verlauf: journalctl -u $SERVICE -f"
fi
if [[ "$stand" == einrichten* ]]; then
  code="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("code",""))' "$STATE_DIR/einstellungen.json" 2>/dev/null || true)"
  c_warn "Noch kein vollständiger Datenordner gewählt: im Browser /einrichtung öffnen."
  [[ -z "$code" ]] || echo "   Einrichtungscode: $code"
fi
echo "   Logs:    journalctl -u $SERVICE -f"
echo "   Update:  cd $SRC_DIR && git pull && sudo bash install.sh"
