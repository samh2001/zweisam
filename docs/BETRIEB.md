# Zweisam – Betrieb

Zweisam ist das private Haushalts- und Paardashboard: Wandtablet (Surface, quer) und Handy-App (PWA) für zwei
Personen, live synchron. Diese Anleitung beschreibt Installation, Updates, die optionalen Verbindungen
(Google Kalender, WhatsApp, Push, Belegerkennung) und die Datensicherung.

> **Warum kein Vercel?** Zweisam braucht einen dauerhaft laufenden Server: Datenbank (SQLite) mit Dateien,
> Live-Aktualisierung zwischen Wand und Handys, nächtliche Sicherung und Erinnerungen zur richtigen Uhrzeit.
> Serverlose Anbieter wie Vercel beenden Prozesse nach jeder Anfrage und haben kein dauerhaftes Dateisystem.
> Zweisam läuft deshalb als Container auf dem vorhandenen Hetzner-Server neben FluentStoring – getrennt
> (eigener Container, eigene Daten, eigene Adresse), Caddy davor kümmert sich um HTTPS.

> **Zu Hause auf dem Raspberry Pi?** Dafür gibt es eine eigene Variante mit eigenem HTTPS-Zertifikat im Heimnetz:
> `docs/RASPBERRY-PI.md`. Der Rest dieser Anleitung (Server mit eigener Domain) gilt für den Hetzner-Betrieb.

## 1. Installation auf dem Hetzner-Server (einmalig, ca. 10 Minuten)

Voraussetzung: FluentStoring läuft im FluentLine-Modus (Caddy mit `Caddyfile.suite`), und der DNS-Eintrag der
gewünschten Adresse zeigt auf den Server. Mit dem Platzhalter-Eintrag `*.fluentline.de → Server` ist das für
jede `….fluentline.de`-Adresse schon erledigt. Vorschlag: `zuhause.fluentline.de`.

Zweisam bekommt einen eigenen Checkout unter `/opt/zweisam` (eigenes Repository, FluentStoring bleibt unberührt; das Repository ist privat, ggf. vorher `gh auth login`):

```bash
git clone https://github.com/samh2001/Zweisam.git /opt/zweisam
cd /opt/zweisam/deploy && ./install.sh
```

Das Skript fragt nach der Adresse, erzeugt `.env` (Rechte 600, mit zufälligem Hauptschlüssel und
Einrichtungscode), baut das Image, startet den Container, trägt Zweisam bei Caddy ein und zeigt am Ende
die Adresse und den **Einrichtungscode**. Den Code nicht weitergeben – er gilt nur bis zur Einrichtung.

### Erster Start
1. Adresse am Handy öffnen → Einrichtungscode, Name des Haushalts, eigene Person, Anmeldename, Passwort.
2. Auf der Willkommensseite: Farbe wählen, dann **Person einladen** → Link an den Partner schicken.
   Mehr als zwei Personen sind nicht möglich; es gibt keine öffentliche Registrierung.
3. Beide: unter *Einstellungen → Profil & Sicherheit* eine **PIN** setzen (für das Wandtablet).
4. Surface: Adresse öffnen, mit einem der beiden Konten anmelden, *Einstellungen → Wandtablet →
   Als Wandtablet einrichten*. Danach ist das Gerät ein Haushaltsgerät: Person wird links unten gewählt,
   private Dinge (Finanzen, eigene Termine bearbeiten …) fragen nach der PIN.

### Surface als Wandtablet
- In Edge: Menü → *Apps → Diese Website als App installieren*, dann die App starten und mit F11 in Vollbild.
- Autostart: `Win + R` → `shell:startup` → Verknüpfung der installierten App hineinlegen.
- Windows: *Einstellungen → System → Bildschirm und Energie* → Bildschirm „Nie“ ausschalten.
  Nachtmodus (gedimmt) stellt Zweisam selbst unter *Einstellungen → Wandtablet*.
- Barcode-Scanner an der Wand: USB- oder Bluetooth-Handscanner im **Tastaturmodus (HID) mit Enter am Ende**
  (Werkseinstellung der meisten Geräte). Einfach scannen – Zweisam erkennt Scans überall in der App und legt
  das Produkt auf die Einkaufsliste. Alternativ die Kamera des Surface (*Einstellungen → Wandtablet → Kamera dauerhaft*).

### Handy-App
Adresse im Browser öffnen und zum Startbildschirm hinzufügen (Android/Chrome: Menü → *App installieren*;
iPhone/Safari: Teilen → *Zum Home-Bildschirm*). Am iPhone funktionieren Push-Mitteilungen nur aus der so
installierten App (ab iOS 16.4).

## 2. Update

```bash
cd /opt/zweisam/deploy && ./update.sh
```
Legt vorher eine Sicherung an, holt den neuen Stand, baut neu (3–8 Min. auf CAX11), startet und prüft.
Datenbank-Änderungen laufen beim Start automatisch.

Nützliche Befehle (im Ordner `/opt/zweisam/deploy`):

```bash
docker compose logs --tail=100 zweisam                               # Protokoll (nur Warnungen/Fehler)
docker compose exec zweisam node dist/server/cli.js status           # Version, Personen, Sicherungen
docker compose exec zweisam node dist/server/cli.js backup           # Sicherung jetzt
docker compose exec -it zweisam node dist/server/cli.js reset-password alex   # Passwort vergessen
docker compose exec zweisam node dist/server/cli.js reset-pin alex   # PIN entfernen + Sperre aufheben
```

## 3. Google Kalender (optional)

Jede Person verbindet ihren eigenen Google-Kalender unter *Einstellungen → Kalender*. Dafür braucht Zweisam
einmalig einen eigenen Google-Zugang (kostenlos):

1. <https://console.cloud.google.com> → neues Projekt „Zweisam“.
2. *APIs & Dienste → Bibliothek* → **Google Calendar API** aktivieren.
3. *Google Auth Platform → Branding*: App-Name „Zweisam“, Support-E-Mail eintragen.
   *Zielgruppe*: **Extern**. *Datenzugriff*: Bereiche `…/auth/calendar.events`,
   `…/auth/calendar.calendarlist.readonly`, `openid`, `email` hinzufügen.
4. **Wichtig:** unter *Zielgruppe* die App **veröffentlichen („In Produktion“)**. Im Testmodus verfallen
   Google-Verbindungen nach 7 Tagen. Eine Überprüfung durch Google ist für private Nutzung nicht nötig; beim
   Verbinden zeigt Google dann „Google hat diese App nicht überprüft“ → *Erweitert → Weiter zu Zweisam*.
5. *Clients → Client erstellen* → Typ **Webanwendung**, autorisierte Weiterleitungs-URI:
   `https://zuhause.fluentline.de/api/google/callback` (eigene Adresse einsetzen).
6. Client-ID und Clientschlüssel in Zweisam unter *Einstellungen → Verbindungen* eintragen
   (oder in `.env` als `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, dann `docker compose up -d`).

Zweisam liest und schreibt nur Termine in den Kalendern, die die Person auswählt; die Kalenderliste wird nur
gelesen. Pro Kalender lässt sich einstellen, ob der Partner Details oder nur „Beschäftigt“ sieht.

## 4. WhatsApp (optional, kostenpflichtig bei Meta)

Benachrichtigungen per WhatsApp laufen über die offizielle **WhatsApp Cloud API** von Meta. Ohne sie bleiben
App-Hinweise und Push – Zweisam zeigt den Status ehrlich an („nicht eingerichtet“, „fehlgeschlagen“, …).

1. Meta-Business-Konto und App mit *WhatsApp* unter <https://developers.facebook.com> anlegen.
   Eine **eigene Telefonnummer** für den Absender hinterlegen (nicht die private WhatsApp-Nummer – eine
   Nummer kann nicht gleichzeitig normales WhatsApp und Cloud API sein).
2. Dauerhaften Zugangsschlüssel über einen *Systembenutzer* mit dem Recht `whatsapp_business_messaging` erzeugen.
3. Zwei **Nachrichtenvorlagen** (Kategorie *Dienstprogramm*, Sprache *Deutsch*) anlegen und freigeben lassen:
   - `zweisam_hinweis` – Text z. B.: `Zweisam: {{1}} – {{2}}. Details in der App.`
   - `zweisam_tagesuebersicht` – Text z. B.: `Guten Morgen! Deine Tagesübersicht: {{1}}. Details in der App.`
   (Andere Namen sind möglich und werden in Zweisam eingetragen.)
4. In Zweisam unter *Einstellungen → Verbindungen*: Telefonnummer-ID, Zugangsschlüssel und App-Geheimnis
   eintragen (werden verschlüsselt gespeichert). Optional den dort angezeigten Webhook (Adresse + selbst gewähltes Verify-Token)
   bei Meta eintragen – dann zeigt Zweisam auch „zugestellt“/„gelesen“.
5. Jede Person trägt unter *Einstellungen → Benachrichtigungen* ihre Nummer ein, **willigt ein** und wählt
   pro Hinweisart, ob WhatsApp genutzt wird. Ruhezeiten gelten auch für WhatsApp.

**Kosten:** Meta berechnet je zugestellter Vorlagen-Nachricht eine Gebühr (aktuelle Preise für Deutschland
bei Meta unter „WhatsApp Business Platform – Pricing“). Zweisam bündelt Hinweise auf Wunsch und schickt die
Tagesübersicht höchstens einmal täglich.

## 5. Push-Mitteilungen

Funktionieren ohne Einrichtung auf dem Server (Schlüssel erzeugt Zweisam selbst). Jede Person aktiviert
Push auf ihrem Handy unter *Einstellungen → Benachrichtigungen → Push auf diesem Gerät*. Ist auf keinem
Gerät Push aktiv, steht bei der Mitteilung „Push: übersprungen – kein Gerät aktiviert“.

## 6. Belegerkennung

- **Lokal (Standard):** Texterkennung auf dem eigenen Server (Tesseract). Belegfotos verlassen den Server nicht.
- **Claude (optional):** genauer bei schwierigen Belegen. Dafür wird das Belegbild an Anthropic übertragen.
  Schlüssel unter *Einstellungen → Verbindungen* (oder `ANTHROPIC_API_KEY` in `.env`), Auswahl unter
  *Einstellungen → Module → Belegerkennung*.

Erkannte Werte werden immer erst zur Prüfung angezeigt und nie automatisch gebucht.

## 7. Datensicherung

- **Automatisch jede Nacht** (3–5 Uhr) eine Datenbank-Sicherung in `data/backups`, aufbewahrt
  `BACKUP_KEEP_DAYS` Tage (Standard 14).
- **Vollständige Sicherung** (Datenbank + Fotos/Belege als ZIP) und **Export** (JSON/CSV) unter
  *Einstellungen → Daten & Sicherung*. Dort auch Wiederherstellen (mit Passwortbestätigung).
- **Außer Haus** (empfohlen): Wenn für FluentStoring die restic-Sicherung eingerichtet ist, nutzt Zweisam sie mit:
  ```bash
  cd /opt/zweisam/deploy && ./backup-offsite.sh
  ```
  Täglich per `crontab -e`:
  `45 3 * * * /opt/zweisam/deploy/backup-offsite.sh >> /var/log/zweisam-offsite.log 2>&1`

**Wichtig:** Sicherungen enthalten die Daten **beider** Personen (auch private Termine und Finanzen).
`.env` enthält den Hauptschlüssel – ohne ihn sind gespeicherte Zugänge (Google, WhatsApp) nach einer
Wiederherstellung auf einem neuen Server unlesbar und müssen neu verbunden werden.

## 8. Externe Dienste – was wohin geht

| Dienst | Wann | Was wird übertragen |
|---|---|---|
| Google Kalender | nur wenn verbunden | Termine der ausgewählten Kalender (lesen/schreiben) |
| Open Food Facts (deutsche Sicht) u. ä. | beim Scannen unbekannter Produkte | nur die Barcode-Nummer |
| Open-Meteo (DWD-Vorhersagemodell) | Wetter-Widget, Ortssuche (nur Deutschland) | ungefährer Ort (Koordinaten des Haushalts), Suchbegriff |
| Meta WhatsApp | nur wenn eingerichtet und eingewilligt | Telefonnummer + Hinweistext |
| Anthropic (Claude) | nur wenn als Belegerkennung gewählt | Belegbild |
| Push-Dienst des Browsers | wenn Push aktiv | verschlüsselte Mitteilung |

Feiertage und Müllkalender berechnet Zweisam selbst; Kalender-Importe (ICS) werden nur von der angegebenen
Adresse geladen.

## 9. Was getestet ist

- 97 Server-Tests (u. a. alle Abnahmeszenarien des Auftrags auf API-Ebene, Rechte/Privatsphäre zwischen den
  Personen, Finanz-Ausgleich 60/20/40 → 40 € → 0 €, Offline-Warteschlange ohne Duplikate).
- Browser-Abnahme mit 34 Prüfungen (`node e2e/acceptance.mjs`): zwei Handys + Wandtablet gleichzeitig,
  Live-Sync, Offline/Wiederverbinden, Server-Neustart, PIN, Kamera- und Handscanner, Layout auf Handy,
  Wandtablet quer/hochkant, PC und Dunkelmodus – auch gegen den fertigen Container
  (`E2E_IMAGE=zweisam:test node e2e/acceptance.mjs`).
- Google, WhatsApp, Produktdatenbank und Wetter dabei gegen Attrappen; echte Konten wurden nicht verwendet.
