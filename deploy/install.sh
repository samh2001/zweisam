#!/usr/bin/env bash
# Zweisam auf dem FluentLine-Server einrichten (einmalig) – danach Updates mit ./update.sh.
#   ./install.sh
# Voraussetzungen: FluentStoring/FluentLine läuft (Caddy mit Caddyfile.suite, Netz „fluentline-apps“).
# Pfad der FluentLine-Installation anders? FLUENTLINE_DIR=/pfad/deploy/hetzner ./install.sh
set -euo pipefail
cd "$(dirname "$0")"
FL="${FLUENTLINE_DIR:-/opt/fluentstoring/deploy/hetzner}"

command -v docker >/dev/null || { echo "Docker fehlt."; exit 1; }
docker network inspect fluentline-apps >/dev/null 2>&1 || {
  echo "Netz „fluentline-apps“ fehlt – läuft FluentStoring? (cd $FL && docker compose up -d)"; exit 1; }
[[ -d "$FL/caddy/apps.d" ]] || { echo "Caddy-Ordner $FL/caddy/apps.d nicht gefunden (FLUENTLINE_DIR setzen)."; exit 1; }
grep -q '^CADDYFILE=./caddy/Caddyfile.suite' "$FL/.env" 2>/dev/null || {
  echo "Hinweis: Caddy läuft nicht im FluentLine-Modus (CADDYFILE in $FL/.env). Erst ./fluentline-migrate.sh ausführen."; exit 1; }

if [[ ! -f .env ]]; then
  read -r -p "Adresse für Zweisam [zuhause.fluentline.de]: " DOMAIN || true
  DOMAIN="${DOMAIN:-zuhause.fluentline.de}"
  SECRET="$(openssl rand -hex 32)"
  CODE="$(openssl rand -hex 4 | tr 'a-f' 'A-F')"
  umask 077
  sed -e "s|^ZWEISAM_DOMAIN=.*|ZWEISAM_DOMAIN=${DOMAIN}|" \
      -e "s|^APP_SECRET=.*|APP_SECRET=${SECRET}|" \
      -e "s|^SETUP_TOKEN=.*|SETUP_TOKEN=${CODE}|" env.example > .env
  chmod 600 .env
  echo "== .env angelegt (Rechte 600). Optionale Zugänge (Google, WhatsApp, Claude) dort nachtragen: nano .env"
fi
set -a; . ./.env; set +a
: "${ZWEISAM_DOMAIN:?ZWEISAM_DOMAIN fehlt in .env}"

mkdir -p data
chown -R 1000:1000 data

echo "== Bauen (3–8 Minuten) =="
docker compose build
docker compose up -d

echo "== Warten, bis Zweisam antwortet =="
ok=0
for i in $(seq 1 60); do
  if docker compose exec -T zweisam node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
[[ $ok = 1 ]] || { echo "!! Zweisam antwortet nicht – Logs: docker compose logs --tail=200 zweisam"; exit 1; }

echo "== Caddy-Eintrag für https://${ZWEISAM_DOMAIN} =="
sed "s|__DOMAIN__|${ZWEISAM_DOMAIN}|" zweisam.caddy.template > "$FL/caddy/apps.d/zweisam.caddy"
(cd "$FL" && docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile >/dev/null && \
  docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile)

echo
echo "Fertig. Öffnen: https://${ZWEISAM_DOMAIN}"
if [[ "$(docker compose exec -T zweisam node dist/server/cli.js setup-code | tr -d '\r')" != Bereits* ]]; then
  echo "Einrichtungscode für den Assistenten: ${SETUP_TOKEN}"
fi
