#!/usr/bin/env bash
# Zweisam aktualisieren: Sicherung → neuen Stand holen → bauen → starten → prüfen.
#   ./update.sh
set -euo pipefail
cd "$(dirname "$0")"

echo "== Sicherung vor dem Update =="
if docker compose ps --status running -q zweisam | grep -q .; then
  docker compose exec -T zweisam node dist/server/cli.js backup || { echo "Sicherung fehlgeschlagen – Update abgebrochen."; exit 1; }
fi

echo "== Neuen Stand holen =="
git -C .. pull --ff-only

echo "== Bauen =="
docker compose build --pull

echo "== Neu starten (Datenbank-Migrationen laufen automatisch) =="
docker compose up -d

for i in $(seq 1 60); do
  if docker compose exec -T zweisam node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo "== Zweisam läuft =="
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 3
done
echo "!! Zweisam antwortet nicht – Logs: docker compose logs --tail=200 zweisam"
exit 1
