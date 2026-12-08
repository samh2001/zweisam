#!/usr/bin/env bash
# Verschlüsselte Kopie der Zweisam-Sicherungen außerhalb des Servers – nutzt dieselbe restic.env wie FluentStoring.
#   Einmalig prüfen:  ./backup-offsite.sh
#   Täglich (root):   crontab -e  →  45 3 * * * /opt/zweisam/deploy/backup-offsite.sh >> /var/log/zweisam-offsite.log 2>&1
# Wiederherstellen: restic -r … restore latest --tag zweisam --target /tmp/zweisam-restore
set -euo pipefail
cd "$(dirname "$0")"
ENVFILE="${RESTIC_ENV:-/opt/fluentstoring/deploy/hetzner/restic.env}"
[[ -f "$ENVFILE" ]] || { echo "restic.env nicht gefunden ($ENVFILE) – zuerst die Offsite-Sicherung von FluentStoring einrichten"; exit 1; }
set -a; . "$ENVFILE"; set +a
export RESTIC_REPOSITORY RESTIC_PASSWORD

echo "$(date -Is) Zweisam-Offsite-Sicherung startet"
# Tägliche Datenbank-Sicherungen, hochgeladene Dateien (Fotos, Belege) und .env (enthält APP_SECRET – ohne ihn sind gespeicherte Zugänge unlesbar)
restic backup --tag zweisam data/backups data/files .env
restic forget --tag zweisam --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
echo "$(date -Is) Zweisam-Offsite-Sicherung fertig"
