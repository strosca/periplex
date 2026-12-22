#!/usr/bin/env bash
# Periplus entfernen. Der Datenordner (daten/) wird NICHT angetastet.
#   sudo bash uninstall.sh            # Dienst und Programm entfernen, Einstellungen behalten
#   sudo bash uninstall.sh --purge    # zusätzlich Einstellungen löschen
set -euo pipefail
[[ $(id -u) -eq 0 ]] || { echo "Bitte mit sudo ausführen: sudo bash uninstall.sh" >&2; exit 1; }

UNIT=/etc/systemd/system/periplus-api.service
ORDNER="$(sed -nE 's/^WorkingDirectory=(.+)$/\1/p' "$UNIT" 2>/dev/null | tail -n1 || true)"
ORDNER="${ORDNER:-/opt/periplus}"

systemctl disable --now periplus-api 2>/dev/null || true
rm -f "$UNIT" "$UNIT.alt"
systemctl daemon-reload

rm -rf "$ORDNER/.venv"
if [[ -e "$ORDNER/.git" ]]; then
  echo "Dienst entfernt. Der Git-Ordner $ORDNER bleibt liegen."
else
  rm -rf "$ORDNER/api" "$ORDNER/web"
  rmdir "$ORDNER" 2>/dev/null || true   # nur wenn leer
  echo "Dienst und Programm entfernt."
fi
if [[ "${1:-}" == "--purge" ]]; then
  rm -rf /var/lib/periplus
  echo "Einstellungen gelöscht."
else
  echo "Einstellungen liegen weiter in /var/lib/periplus (--purge löscht sie)."
fi
