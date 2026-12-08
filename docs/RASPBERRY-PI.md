# Zweisam auf dem Raspberry Pi (Heimnetz)

Zweisam läuft auf dem Raspberry Pi und ist im eigenen WLAN unter `https://<IP-Adresse>` erreichbar.
Ein kleiner Caddy davor sorgt für HTTPS – ohne HTTPS funktionieren im Browser Kamera-Scanner,
App-Installation, Offline-Modus und Push nicht. Dafür installiert jedes Gerät **einmal** ein Zertifikat.

## Was du brauchst
- Raspberry Pi 4 oder 5, empfohlen **2 GB RAM oder mehr** (1 GB geht, das Bauen dauert dann sehr lange).
- **Raspberry Pi OS Lite (64-Bit)**, mit dem *Raspberry Pi Imager* auf die SD-Karte geschrieben.
  Im Imager unter „Einstellungen“: Benutzername/Passwort, WLAN (oder Netzwerkkabel) und **SSH aktivieren**.
- Speicher: SD-Karte ab 16 GB; robuster ist eine SSD am USB-Anschluss.

## 1. Feste IP-Adresse im Router
Damit Zweisam immer unter derselben Adresse erreichbar ist.
FRITZ!Box: *Heimnetz → Netzwerk → beim Raspberry Pi auf „Bearbeiten“ → „Diesem Netzwerkgerät immer die
gleiche IPv4-Adresse zuweisen“*. Andere Router: „DHCP-Reservierung“ / „feste IP“.
Die Adresse (z. B. `192.168.178.50`) brauchst du gleich.

## 2. Mit dem Pi verbinden
In Terminus (oder einem anderen SSH-Programm) eine Verbindung zu `192.168.178.50` (eigene Adresse) mit dem
im Imager gewählten Benutzer anlegen und verbinden.

## 3. Docker und GitHub-Zugang (einmalig)
```bash
curl -fsSL https://get.docker.com | sudo sh
sudo apt-get install -y git gh
gh auth login
```
Bei `gh auth login` viermal **Enter** drücken (GitHub.com, HTTPS, Git anmelden: ja, im Browser anmelden).
Es erscheint ein Code wie `ABCD-1234`: am Handy <https://github.com/login/device> öffnen, Code eingeben,
bestätigen. (Das Repository ist privat – so darf der Pi es herunterladen.)

## 4. Zweisam holen und installieren
```bash
git clone https://github.com/samh2001/Zweisam.git ~/zweisam
cd ~/zweisam/deploy/heimnetz && sudo ./install.sh
```
Das Skript schlägt die IP-Adresse vor (mit Enter übernehmen), baut alles (Pi 4/5: ca. 10–20 Minuten) und zeigt
am Ende die Adressen und den **Einrichtungscode** (nicht weitergeben).

## 5. Geräte einrichten (Handys und Surface, je einmal)
1. Im Browser **`http://192.168.178.50`** öffnen (eigene Adresse, bewusst *http*). Es erscheint eine kurze
   Anleitung: Zertifikat herunterladen und je nach Gerät vertrauen (Android, iPhone, Windows).
2. **Zweisam öffnen** → `https://192.168.178.50`.
3. Beim ersten Gerät: Einrichtungscode, Haushalt, eigenes Konto. Danach „Person einladen“ – der Link
   funktioniert auf dem Handy der anderen Person, sobald dort ebenfalls das Zertifikat installiert ist.
4. Handy: „Zum Startbildschirm hinzufügen“. Surface: in Edge „Als App installieren“, dann unter
   *Einstellungen → Wandtablet* „Als Wandtablet einrichten“ (Details: `docs/BETRIEB.md`, Abschnitt 1).

## Update
```bash
cd ~/zweisam/deploy/heimnetz && sudo ./update.sh
```
Legt vorher eine Sicherung an, holt den neuen Stand, baut neu und prüft den Start.

## Was im Heimnetz anders ist
- **Nur zu Hause erreichbar.** Unterwegs lässt sich Zweisam nicht öffnen. Push-Mitteilungen und WhatsApp
  kommen trotzdem an (der Pi verschickt sie über das Internet).
- **Google Kalender geht so nicht:** Google erlaubt als Rücksprungadresse keine IP-Adressen. Dafür bräuchte
  Zweisam eine echte Adresse (z. B. über den Hetzner-Server oder Tailscale) – bei Bedarf nachrüstbar.
- **WhatsApp:** Senden funktioniert, der Zustellstatus („gelesen“) nicht (Meta erreicht den Pi nicht).
- Alles andere (Einkauf + Scanner, Aufgaben, Müll, Essen, Gute Nudel Board, Büro, Finanzen mit lokaler Belegerkennung,
  Pinnwand, Live-Sync zwischen Handys und Wand) funktioniert wie beschrieben.

## Datensicherung
Zweisam sichert jede Nacht automatisch nach `data/backups` – aber auf derselben SD-Karte. SD-Karten gehen
irgendwann kaputt, deshalb regelmäßig eine Kopie woanders ablegen:
- In der App: *Einstellungen → Daten & Sicherung → Vollständige Sicherung* herunterladen (z. B. monatlich), oder
- auf einen USB-Stick (Stick einstecken, Pfad mit `ls /media/*` prüfen):
  ```bash
  sudo cp -r ~/zweisam/deploy/heimnetz/{data,zertifikate,.env} /media/<benutzer>/<stick>/zweisam-sicherung/
  ```
`zertifikate/` enthält die eigene Zertifizierungsstelle: geht sie verloren, müssen alle Geräte das Zertifikat
neu installieren. `.env` enthält den Hauptschlüssel. Sicherungen enthalten die Daten **beider** Personen.

## Probleme
| Problem | Lösung |
|---|---|
| „Verbindung ist nicht privat“ / https durchgestrichen / „App installieren“ fehlt | Zertifikat auf diesem Gerät noch nicht (richtig) installiert. `http://<IP>` öffnen → „Jetzt prüfen“. Android: als **CA-Zertifikat** installieren (nicht „VPN- und App-Nutzer“), danach Chrome ganz schließen. iPhone: zusätzlich Zertifikatsvertrauenseinstellungen einschalten. Zweisam zeigt selbst einen Hinweis „Zertifikat fehlt auf diesem Gerät“. |
| IP-Adresse hat sich geändert | `cd ~/zweisam/deploy/heimnetz && sudo nano .env` → `ZWEISAM_HOST` anpassen, dann `sudo docker compose up -d` (Zertifikat bleibt gültig) |
| Bauen bricht ab (wenig RAM) | Auslagerungsspeicher vergrößern: `sudo nano /etc/dphys-swapfile` → `CONF_SWAPSIZE=2048`, dann `sudo systemctl restart dphys-swapfile` und `sudo ./install.sh` erneut |
| Läuft es? | `cd ~/zweisam/deploy/heimnetz && sudo docker compose ps` und `sudo docker compose logs --tail=100` |
| Passwort vergessen | `sudo docker compose exec -it zweisam node dist/server/cli.js reset-password <anmeldename>` |

## Entfernen
```bash
cd ~/zweisam/deploy/heimnetz && sudo docker compose down
sudo rm -rf ~/zweisam
```
(Löscht auch alle Daten – vorher Sicherung herunterladen.)
