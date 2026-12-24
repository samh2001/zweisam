# Zweisam auf einem eigenen Server (z. B. Hetzner Cloud)

Unabhängig von FluentStoring/FluentLine: eigener Server, eigener Caddy, echtes HTTPS-Zertifikat (Let's Encrypt).
Dateien: `deploy/server/` (install.sh, update.sh, docker-compose.yml, Caddyfile).

## Server
Kleinster Hetzner-Cloud-Server reicht (2 vCPU, 4 GB RAM, 40 GB), z. B. **CAX11** (ARM) oder **CX22/CX23** (Intel/AMD).
Abbild **Ubuntu 24.04**, Standort Nürnberg oder Falkenstein. Firewall (optional): eingehend 22, 80, 443, 3478 (TCP) und 443, 3478 (UDP).
Anrufe im Chat laufen über 443 (UDP) oder 3478; ist beides zu, klappen sie nur, wenn sich die Handys direkt finden (z. B. im selben WLAN).

## Adresse
- Eigene Domain: beim Domain-Anbieter einen **A-Eintrag** auf die Server-IP setzen, z. B. `zuhause.meinedomain.de`.
- Ohne Domain: `<IP mit Bindestrichen>.sslip.io`, z. B. `203-0-113-7.sslip.io` (schlägt install.sh vor).

## Einrichten (einmalig, als root per SSH)
```bash
apt-get update && apt-get install -y git
git clone https://github.com/samh2001/zweisam.git /opt/zweisam
cd /opt/zweisam/deploy/server && ./install.sh
```
install.sh installiert Docker, legt `.env` an (Adresse, Schlüssel, Einrichtungscode), baut und startet.
Am Ende stehen Adresse und Einrichtungscode für den Assistenten im Browser.

## Update
```bash
cd /opt/zweisam/deploy/server && ./update.sh
```

## Umzug vom Raspberry Pi
1. Am Pi in der App: Einstellungen → Daten & Sicherung → „Herunterladen (mit Fotos)“.
2. Auf dem neuen Server den Assistenten kurz durchlaufen (vorläufiges Konto), dann Einstellungen → Daten & Sicherung →
   „Wiederherstellen“ und die Datei vom Pi hochladen. Danach gelten wieder die Konten und Daten vom Pi.
3. Handys und Wandtablet einmal mit der neuen Adresse anmelden bzw. neu koppeln.

## App auf den Handys
Zweisam ist eine installierbare Web-App (PWA) mit Push:
- **Android (Chrome):** Adresse öffnen → Menü ⋮ → „App installieren“.
- **iPhone (Safari, iOS ≥ 16.4):** Adresse öffnen → Teilen → „Zum Home-Bildschirm“ → App vom Home-Bildschirm starten
  und Benachrichtigungen erlauben (Push geht auf dem iPhone nur aus der installierten App).
