#!/usr/bin/env bash
# Zweisam im Heimnetz einrichten (z. B. Raspberry Pi) – einmalig. Danach Updates mit: sudo ./update.sh
#   sudo ./install.sh
set -euo pipefail
cd "$(dirname "$0")"
[[ $EUID -eq 0 ]] || { echo "Bitte mit sudo starten:  sudo ./install.sh"; exit 1; }

case "$(uname -m)" in
  aarch64|arm64|x86_64) ;;
  *) echo "Hinweis: $(uname -m) ist ein 32-Bit-System. Empfohlen ist Raspberry Pi OS (64-Bit)."
     read -r -p "Trotzdem fortfahren? [j/N] " a; [[ "$a" == [jJ]* ]] || exit 1 ;;
esac
command -v docker >/dev/null || { echo "Docker fehlt. Installieren mit:"; echo "  curl -fsSL https://get.docker.com | sudo sh"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "„docker compose“ fehlt – Docker neu installieren (siehe oben)."; exit 1; }
mem=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
if (( mem < 1800 )); then
  echo "Hinweis: nur ${mem} MB Arbeitsspeicher – das Bauen dauert länger. Bei Abbruch Auslagerungsspeicher vergrößern"
  echo "(siehe docs/RASPBERRY-PI.md) und install.sh erneut starten."
fi
for p in 80 443; do
  if ss -ltnH "sport = :$p" 2>/dev/null | grep -q . && ! docker compose ps -q caddy 2>/dev/null | grep -q .; then
    echo "Port $p ist schon belegt (läuft hier ein anderer Webserver?). Bitte erst beenden."; exit 1
  fi
done

rnd() { openssl rand -hex "$1" 2>/dev/null || head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
if [[ ! -f .env ]]; then
  ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  read -r -p "IP-Adresse dieses Geräts im Heimnetz [${ip}]: " in || true
  ip="${in:-$ip}"
  [[ -n "$ip" ]] || { echo "Keine IP-Adresse – Abbruch."; exit 1; }
  code="$(rnd 4 | tr 'a-f' 'A-F')"
  umask 077
  sed -e "s|^ZWEISAM_HOST=.*|ZWEISAM_HOST=${ip}|" \
      -e "s|^APP_SECRET=.*|APP_SECRET=$(rnd 32)|" \
      -e "s|^SETUP_TOKEN=.*|SETUP_TOKEN=${code}|" env.example > .env
  if (( mem < 1500 )); then sed -i 's|^ZWEISAM_MEMORY=.*|ZWEISAM_MEMORY=384m|' .env; fi
  chmod 600 .env
  echo "== .env angelegt (Rechte 600)"
fi
set -a; . ./.env; set +a

mkdir -p data zertifikate
chown -R 1000:1000 data

echo "== Bauen (Raspberry Pi 4/5: ca. 10–20 Minuten) =="
docker compose build
docker compose up -d

echo "== Warten, bis Zweisam antwortet =="
ok=0
for i in $(seq 1 100); do
  if [[ -f zertifikate/caddy/pki/authorities/local/root.crt ]] && \
     docker compose exec -T zweisam node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
[[ $ok = 1 ]] || { echo "!! Zweisam antwortet nicht – Logs: sudo docker compose logs --tail=200"; exit 1; }

echo
echo "Fertig. Auf jedem Gerät (Handys, Surface) einmal öffnen und der Anleitung folgen:"
echo "    http://${ZWEISAM_HOST}"
echo "Danach ist Zweisam erreichbar unter:  https://${ZWEISAM_HOST}"
if [[ "$(docker compose exec -T zweisam node dist/server/cli.js setup-code | tr -d '\r')" != Bereits* ]]; then
  echo "Einrichtungscode für den ersten Start: ${SETUP_TOKEN}   (nicht weitergeben)"
fi
