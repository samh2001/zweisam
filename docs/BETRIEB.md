# Zweisam – Betrieb

Zweisam ist das private Haushalts- und Paardashboard: Wandtablet (Surface, quer) und Handy-App (PWA) für zwei
Personen, live synchron. Diese Anleitung beschreibt Installation, Updates, die optionalen Verbindungen
(Google Kalender, WhatsApp, Push, Belegerkennung) und die Datensicherung.

> **Warum kein Vercel?** Zweisam braucht einen dauerhaft laufenden Server: Datenbank (SQLite) mit Dateien,
> Live-Aktualisierung zwischen Wand und Handys, nächtliche Sicherung und Erinnerungen zur richtigen Uhrzeit.
> Serverlose Anbieter wie Vercel beenden Prozesse nach jeder Anfrage und haben kein dauerhaftes Dateisystem.
> Zweisam läuft deshalb auf einem eigenen Server (z. B. Hetzner Cloud) mit eigenem Caddy für HTTPS.

> **Zu Hause auf dem Raspberry Pi?** Dafür gibt es eine eigene Variante mit eigenem HTTPS-Zertifikat im Heimnetz:
> `docs/RASPBERRY-PI.md`. Der Rest dieser Anleitung (Server mit eigener Domain) gilt für den Hetzner-Betrieb.

## 1. Installation auf dem Server (einmalig, ca. 10 Minuten)

Eigener Server (z. B. Hetzner Cloud, Ubuntu 24.04), Anleitung mit Firewall und Adresse: `docs/EIGENER-SERVER.md`.

```bash
apt-get update && apt-get install -y git
git clone https://github.com/samh2001/zweisam.git /opt/zweisam
cd /opt/zweisam/deploy/server && ./install.sh
```

Das Skript installiert Docker, fragt nach der Adresse, erzeugt `.env` (Rechte 600, mit zufälligem Hauptschlüssel und
Einrichtungscode), baut und startet Zweisam samt Caddy und zeigt am Ende die Adresse und den **Einrichtungscode**.
Den Code nicht weitergeben – er gilt nur bis zur Einrichtung.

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
cd /opt/zweisam/deploy/server && ./update.sh
```
Legt vorher eine Sicherung an, holt den neuen Stand, baut neu (3–8 Min. auf CAX11), startet und prüft.
Datenbank-Änderungen laufen beim Start automatisch.

Nützliche Befehle (im Ordner `/opt/zweisam/deploy/server`):

```bash
docker compose logs --tail=100 zweisam                               # Protokoll (nur Warnungen/Fehler)
docker compose exec zweisam node dist/server/cli.js status           # Version, Personen, Sicherungen
docker compose exec zweisam node dist/server/cli.js backup           # Sicherung jetzt
docker compose exec -it zweisam node dist/server/cli.js reset-password alex   # Passwort vergessen
docker compose exec zweisam node dist/server/cli.js reset-pin alex   # PIN entfernen + Sperre aufheben
docker compose exec zweisam node dist/server/cli.js reset-2fa alex   # Zwei-Faktor aus (Handy und Notfallcodes weg)
docker compose logs --tail=50 turn turn443                                   # Anruf-Vermittler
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
   `https://<deine-adresse>/api/google/callback`.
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

Die Liste *Hinweise* zeigt keine Zahl mehr und gilt beim Öffnen als gelesen. Chat-Nachrichten kommen nur als
Push (nicht in die Liste). Gelesene Hinweise werden nach 14 Tagen, alle nach 30 Tagen automatisch gelöscht.
Wer etwas nicht braucht, blendet es unter *Einstellungen → Ausblenden* nur für sich aus – Mitteilungen kommen weiter.
Mitteilungen desselben Bereichs werden am Handy zusammengefasst; Aufgaben lassen sich direkt aus der Mitteilung
erledigen oder auf morgen schieben.

**Papierkorb:** Gelöschtes bleibt 30 Tage unter *Einstellungen → Papierkorb* und lässt sich dort wiederherstellen
oder endgültig löschen. Danach räumt Zweisam es automatisch weg. Private Einträge sieht nur die eigene Person.

## 6. Belegerkennung

- **Lokal (Standard):** Texterkennung auf dem eigenen Server (Tesseract). Belegfotos verlassen den Server nicht.
- **Claude (optional):** genauer bei schwierigen Belegen. Dafür wird das Belegbild an Anthropic übertragen.
  Schlüssel unter *Einstellungen → Verbindungen* (oder `ANTHROPIC_API_KEY` in `.env`), Auswahl unter
  *Einstellungen → Module → Belegerkennung*.
- **ChatGPT (optional):** ebenso über einen OpenAI-API-Schlüssel (*Einstellungen → Verbindungen* oder `OPENAI_API_KEY`).
  „Günstig“ = `gpt-6-luna` (Standard), „Genauer“ = `gpt-6.1-terra`. Das API-Guthaben ist unabhängig vom ChatGPT-Abo.

Erkannte Werte werden immer erst zur Prüfung angezeigt und nie automatisch gebucht.

## 7. Datensicherung

- **Automatisch nach Plan** (*Einstellungen → Daten & Sicherung*): täglich, 2× täglich oder sonntags zur gewählten
  Uhrzeit (Standard täglich 03:30) eine Datenbank-Sicherung in `data/backups`; zusätzlich wöchentlich oder monatlich
  eine **vollständige Sicherung mit Fotos, Belegen und Dokumenten** (ZIP). Aufbewahrung 7–180 Tage (Standard 14), die
  neuesten bleiben immer. War der Server zur Uhrzeit aus, wird am selben Tag nachgeholt. Schlägt etwas fehl, bekommt
  der Inhaber eine Push-Mitteilung.
- **Kopie auf zweitem Speicher** (empfohlen): jede Sicherung zusätzlich per WebDAV, z. B. auf eine Hetzner Storage Box
  oder eine Nextcloud – Adresse (nur https), Benutzer und Passwort dort eintragen, „Speichern & prüfen“ testet sofort.
  Das Passwort wird verschlüsselt gespeichert. Ältere Kopien dort bei Bedarf selbst löschen.
- **Herunterladen (mit Fotos)**, **Export** (JSON/CSV) und **Wiederherstellen** (mit Passwortbestätigung) ebenfalls unter
  *Einstellungen → Daten & Sicherung*.

**Wichtig:** Sicherungen enthalten die Daten **beider** Personen (auch private Termine und Finanzen).
`.env` enthält den Hauptschlüssel – ohne ihn sind gespeicherte Zugänge (Google, WhatsApp) nach einer
Wiederherstellung auf einem neuen Server unlesbar und müssen neu verbunden werden.

## 7a. KI-Assistent (Claude oder ChatGPT)

Unter *Einstellungen → KI-Assistent → Assistent verbinden* bekommt jede Person eine eigene Adresse
(`https://<deine-adresse>/mcp/zwk_…`, nur einmal sichtbar – sie ist der Schlüssel). Diese Adresse trägt man ein:

- **Claude** (claude.ai oder App): Einstellungen → Konnektoren → „Benutzerdefinierten Konnektor hinzufügen“,
  Name „Zweisam“, Adresse einfügen. Im Chat über „+“ / Werkzeuge einschalten.
- **ChatGPT**: Einstellungen → Apps & Konnektoren → Erweitert → Entwicklermodus an → „Erstellen“, Adresse als
  MCP-Server-URL, Authentifizierung „Keine“.

Die KI handelt im Namen der Person und sieht dasselbe wie sie in der App (private Einträge der anderen Person nicht):
Termine, Aufgaben, Einkauf, Essen/Rezepte, Finanzen, Büro, Pinnwand, Gute Nudel Board, Müll und Chat. Einstellungen,
Sicherungen, Konten und Zugänge bleiben gesperrt. „Nur lesen“-Zugänge können nichts ändern. Ein Zugang lässt sich dort
jederzeit trennen. Was die KI liest, geht an den jeweiligen Anbieter (Anthropic bzw. OpenAI).

## 7b. Spicy-Tresor

- Bilder, Videos, Wünsche und Antworten werden auf dem Handy verschlüsselt. Server und Sicherungen enthalten nur Unlesbares.
- **Den Code aufbewahren** (Spicy → ⋯ → „Code zeigen“). Ohne Handy *und* ohne Code sind die Inhalte verloren; niemand kann sie zurückholen.
- Jedes Handy hat seine eigene PIN. Zehn falsche Versuche sperren dieses Handy, danach geht es nur mit dem Code weiter.
- KI-Assistenten (Claude, ChatGPT) sehen davon nichts, auch nicht mit allen Freigaben.
- Sichtbar für den Server: wer wann etwas gespeichert hat und wie groß es ist.
- Grenzen: Wer die App auf dem Server unbemerkt austauschen könnte, könnte beim nächsten Öffnen mitlesen. Bildschirmfotos kann eine Web-App nicht verhindern.
- Gelöschtes ist sofort weg; in älteren Sicherungen kann die verschlüsselte Datei noch liegen.

## 8. Externe Dienste – was wohin geht

| Dienst | Wann | Was wird übertragen |
|---|---|---|
| Google Kalender | nur wenn verbunden | Termine der ausgewählten Kalender (lesen/schreiben) |
| Open Food Facts (deutsche Sicht) u. ä. | beim Scannen unbekannter Produkte | nur die Barcode-Nummer |
| Open-Meteo (DWD-Vorhersagemodell) | Wetter-Widget, Ortssuche (nur Deutschland) | ungefährer Ort (Koordinaten des Haushalts), Suchbegriff |
| Meta WhatsApp | nur wenn eingerichtet und eingewilligt | Telefonnummer + Hinweistext |
| Anthropic (Claude) | nur wenn als Belegerkennung gewählt | Belegbild |
| OpenAI (ChatGPT) | nur wenn als Belegerkennung gewählt | Belegbild |
| Push-Dienst des Browsers | wenn Push aktiv | verschlüsselte Mitteilung |
| Claude / ChatGPT (KI-Assistent) | nur wenn eine Person einen Zugang anlegt und dort nutzt | was die KI für die Person abfragt |
| OwnTracks (App, nur wenn eingerichtet) | Standort im Hintergrund | geht direkt an den eigenen Server, kein Dritter |
| WebDAV-Speicher (zweiter Speicher) | nur wenn eingerichtet | jede Sicherungsdatei (Daten beider Personen) |

Anrufe laufen verschlüsselt von Handy zu Handy, notfalls über den eigenen Vermittler (`turn`) – der sieht nur verschlüsselte
Pakete. Braucht in der Firewall eingehend 443 (UDP) oder 3478 (UDP und TCP).

Feiertage und Müllkalender berechnet Zweisam selbst; Kalender-Importe (ICS) werden nur von der angegebenen
Adresse geladen.

## 9. Was getestet ist

- 239 Server-Tests (u. a. alle Abnahmeszenarien des Auftrags auf API-Ebene, Rechte/Privatsphäre zwischen den
  Personen, Finanz-Ausgleich 60/20/40 → 40 € → 0 €, Offline-Warteschlange ohne Duplikate, KI-Zugang, Sicherung nach Plan).
- Browser-Abnahme mit 96 Prüfungen (`node e2e/acceptance.mjs`): zwei Handys + Wandtablet gleichzeitig,
  Live-Sync, Offline/Wiederverbinden, Server-Neustart, PIN, Kamera- und Handscanner, Layout auf Handy,
  Wandtablet quer/hochkant, PC und Dunkelmodus – auch gegen den fertigen Container
  (`E2E_IMAGE=zweisam:test node e2e/acceptance.mjs`).
- Google, WhatsApp, Produktdatenbank und Wetter dabei gegen Attrappen; echte Konten wurden nicht verwendet.
