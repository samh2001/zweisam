#!/usr/bin/env bash
# Zweisam auf einem frischen Server einrichten (z. B. Hetzner Cloud, Ubuntu 24.04) – einmalig.
#   sudo ./install.sh
# Danach Updates mit: sudo ./update.sh
set -euo pipefail
cd "$(dirname "$0")"
[[ $EUID -eq 0 ]] || { echo "Bitte mit sudo starten:  sudo ./install.sh"; exit 1; }

if ! command -v docker >/dev/null; then
  echo "== Docker installieren =="
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || { echo "„docker compose“ fehlt – Docker neu installieren: curl -fsSL https://get.docker.com | sh"; exit 1; }

# Kleine Server (2 GB) brauchen beim Bauen Auslagerungsspeicher
mem=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
if (( mem < 3000 )) && ! swapon --show | grep -q .; then
  echo "== Auslagerungsspeicher (2 GB) anlegen =="
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

for p in 80 443; do
  if ss -ltnH "sport = :$p" 2>/dev/null | grep -q . && ! docker compose ps -q caddy 2>/dev/null | grep -q .; then
    echo "Port $p ist schon belegt (läuft hier ein anderer Webserver?). Bitte erst beenden."; exit 1
  fi
done

rnd() { openssl rand -hex "$1"; }
if [[ ! -f .env ]]; then
  ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src") print $(i+1)}')"; ip="${ip:-$(hostname -I | awk '{print $1}')}"
  def="${ip//./-}.sslip.io"
  echo "Adresse der App. Eigene Domain? Dann vorher beim Domain-Anbieter einen A-Eintrag auf ${ip} setzen."
  read -r -p "Adresse [${def}]: " in || true
  domain="${in:-$def}"
  domain="${domain#https://}"; domain="${domain%%/*}"
  # Reine IP-Adresse → Namens-Adresse über sslip.io (für IPs gibt es kein HTTPS-Zertifikat)
  if [[ "$domain" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then domain="${domain//./-}.sslip.io"; echo "→ Adresse: ${domain}"; fi
  umask 077
  sed -e "s|^ZWEISAM_DOMAIN=.*|ZWEISAM_DOMAIN=${domain}|" \
      -e "s|^APP_SECRET=.*|APP_SECRET=$(rnd 32)|" \
      -e "s|^SETUP_TOKEN=.*|SETUP_TOKEN=$(rnd 4 | tr 'a-f' 'A-F')|" env.example > .env
  chmod 600 .env
  echo "== .env angelegt (Rechte 600)"
fi
set -a; . ./.env; set +a

mkdir -p data zertifikate
chown -R 1000:1000 data

echo "== Bauen (3–8 Minuten) =="
docker compose build
docker compose up -d

echo "== Warten, bis Zweisam antwortet =="
ok=0
for i in $(seq 1 100); do
  if docker compose exec -T zweisam node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
[[ $ok = 1 ]] || { echo "!! Zweisam antwortet nicht – Logs: sudo docker compose logs --tail=200"; exit 1; }

# Tägliche Sicherung macht die App selbst (data/backups). Updates des Betriebssystems automatisch:
if command -v apt-get >/dev/null && ! dpkg -s unattended-upgrades >/dev/null 2>&1; then
  apt-get install -y -qq unattended-upgrades >/dev/null 2>&1 || true
fi

echo
echo "Fertig. Öffnen (genau so, nicht die IP-Adresse): https://${ZWEISAM_DOMAIN}"
echo "(Das Zertifikat holt Caddy beim ersten Aufruf – kann ein paar Sekunden dauern.)"
if [[ "$(docker compose exec -T zweisam node dist/server/cli.js setup-code | tr -d '\r')" != Bereits* ]]; then
  echo "Einrichtungscode für den Assistenten: ${SETUP_TOKEN}"
fi
