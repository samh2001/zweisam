# CLAUDE.md – Zweisam (eigenes Repository)

Eigenständiges Repository (`samh2001/Zweisam`), **nichts** mit FluentStoring/FluentLine gemeinsam – weder Code noch Betrieb.
Privates Haushalts- und Paardashboard für **genau zwei Personen**: Wandtablet (Surface quer, „Haushaltsmodus“ mit
Personenwahl + PIN) und Handy-PWA, live synchron. Auftrag: „Entwicklungsauftrag – Digitales Haushalts- und Paardashboard“
(§19 = Abnahmekriterien). Betrieb/Installation für Menschen: `docs/BETRIEB.md`.

## Zusammenarbeit
Wie im Haupt-CLAUDE.md: Deutsch, kurz, Server-Befehle copy-paste-fertig, keine Geheimnisse in Chat/Commits,
Testdaten nur `.example`. Keine erklärenden Texte in der Oberfläche – Hilfe nur über „?“ (`help`-Prop an `Field`).

## Struktur
```
shared/   Fachlogik für Server + Web: dates (Zeitzonen), recurrence, waste (+holidays), money (Cent, Ausgleich),
          shopping (GTIN), forms, widgets, settings (Standardwerte), types
server/   Fastify 5 + better-sqlite3 + zod; src/routes/<modul>.ts, src/services/* (google, notify, push, whatsapp,
          scheduler, ocr, backup, products, weather, ics), src/db/schema.ts (MIGRATIONS), src/cli.ts
web/      React 19 + Vite 6 + TanStack Query (persistiert) + react-router 7; src/pages/<modul>, src/shell (Shell, Rail,
          WallHost, ScanHost, StatusStrip), src/lib (api, actions/act, outbox, sync/SSE, session, scanner), src/ui/kit.tsx
e2e/      acceptance.mjs (+ scenarios.mjs, tour.mjs, mock.mjs): Browser-Abnahme, 70 Prüfungen
deploy/   deploy/server/: eigener Server (z. B. Hetzner Cloud) – eigener Caddy mit Let's Encrypt, Anleitung docs/EIGENER-SERVER.md
          deploy/heimnetz/: Raspberry Pi im Heimnetz – eigener Caddy (`local_certs`, `default_sni` = IP), Hilfeseite + Zertifikat
          auf http://<IP>/, install.sh/update.sh; Anleitung `docs/RASPBERRY-PI.md`
Dockerfile (Kontext = Repo-Wurzel)
```

## Befehle (im Repo-Ordner)
```bash
npm run typecheck
npx vitest run                      # 240 Servertests
npm run build                       # dist/web + dist/server (index.js, cli.js)
node e2e/acceptance.mjs             # nach build; startet eigenen Server + Attrappen (Google, WhatsApp, OFF, Wetter)
E2E_IMAGE=zweisam:test node e2e/acceptance.mjs   # dieselbe Abnahme gegen den Container (docker build -t zweisam:test .)
```
Bildschirmfotos: `e2e/screenshots/` (ignoriert). Vor Commit: typecheck, vitest, build, Abnahme 97/97.

## Regeln
1. **Schreiben + Ereignis:** Routen ändern in `db().transaction`/`tx(...)`, danach `emit([topic])` (SSE, `lib/bus.ts`).
   Client invalidiert per Topic. Idempotenz: Header `Idempotency-Key` (nur 2xx wird gespeichert) – `act()` setzt ihn.
2. **Client-Schreibzugriffe** nur über `act(method, url, body, { topics, label, queue })` (`lib/actions.ts`):
   Offline-Warteschlange (`outbox`), PIN-Nachfrage am Wandtablet (`askForPin`), Fehler-Toast. Lesen: `useApi(key, url)`.
   **Nichts wartet auf den Server:** Geht nach dem Speichern ein Blatt zu, `closes: true` mitgeben (Zahl = so viele Blätter) – es ist sofort weg
   (`lib/away.ts`, bleibt unsichtbar eingebaut) und kommt bei einem Fehler mit allen Eingaben zurück; nicht bei Passwort/PIN/Code. Ändern, Löschen und die
   Aktionen in `lib/optimistic.ts` (`ACTIONS`) erscheinen sofort in allen Listen. Nachgeladen wird gesammelt nach der Antwort (`holdReload`) – nie
   selbst `invalidateQueries` direkt nach `act`. Neue Hauptabfragen einer Seite in `lib/warm.ts` eintragen (Vorladen, nie Spicy).
3. **Zwei Personen, Privatsphäre:** private Termine/Finanzen/Notizen nur für Eigentümer; Partner sieht je nach Freigabe
   Details oder „Beschäftigt“. Am Wandtablet: `acting`-Person (Header), private Aktionen verlangen PIN (`person_required`/`pin_required`).
4. **Eingaben per zod** (`parse(schema, …)`), Fehler mit `badRequest/forbidden/notFound/unavailable` + Code.
5. **Schema nur additiv** als neuer Eintrag am Ende von `MIGRATIONS` (`server/src/db/schema.ts`).
6. **Geheimnisse** (Google-/WhatsApp-Token, Claude-/OpenAI-Schlüssel, VAPID) nur verschlüsselt (`encryptSecret`, `setSecret`);
   Hauptschlüssel `APP_SECRET` bzw. `DATA_DIR/.app-secret`. Codes/Tokens nur als Hash.
7. **Ehrlicher Status:** Push/WhatsApp nie als „gesendet“ zeigen, wenn nicht angenommen. Ohne Gerät → `skipped` + Grund.
8. **UI-Bausteine wiederverwenden** (`ui/kit.tsx`: Button, Field, Sheet, Segmented, Chips, Toggle, MoneyInput, PersonPicker …).
   `Field` nutzt `<label>` nur bei genau einem Eingabeelement (oder Komponente mit `.fieldControl = true`), sonst `role=group`.
9a. **Verspielte Optik:** Maskottchen „Nudel“ (`web/src/ui/Mascot.tsx`, Stimmungen), Farbe + Emoji je Bereich in
   `MODULE_LOOK` (`shared/settings.ts`) für Navigation, Titelmarke (`PageHead`) und Kacheln. Nur CSS-Animationen
   (transform/opacity), Bewegungs-Einstellung wird global respektiert; am Wandtablet kein Dauerhüpfen.
9b. **Deutschland:** Ortssuche nur `countryCode=DE` (liefert Bundesland für Feiertage), Wetter mit DWD-Modell ICON
   (Rückfall Standardmodell), Barcodes zuerst `de.openfoodfacts.org` mit `lc=de&cc=de`. Das Modul „Gute Nudel Board“
   (früher „Sterne“) heißt überall so – Pfad `/sterne` und interne Namen `stars` bleiben.
9. **Kopfzeile** `PageHead` (shell/Shell.tsx): immer **eine** Zeile (Marke · Titel mit … · Aktionen). Aktionen mit Symbol
   werden am Handy runde Symbolknöpfe (Text bleibt `aria-label`). Reiter/Segmente über `tabs` (eigene Zeile, volle Breite).
   **Keine Doppel-Aktionen:** jede Aktion genau einmal je Seite (Schnelleingabe-Feld mit rundem Knopf rechts statt
   zusätzlichem Kopf-Knopf). Filter in **einer** wischbaren Zeile (`.filter-bar`, `chip-select` für Kategorien).
   **Anlegen = Plus unten rechts** (`ui/Fab.tsx`, Portal, über der Leiste; PC/Wand mit Beschriftung): eine Aktion direkt,
   mehrere als Schnellwahl (`actions`). Nie zusätzlich „+“ im Kopf oder als Kachel/Leer-Zustand-Knopf. Höchstens ein Fab je
   Seite (Finanzen: `FinFab`, auf „Planen“ stattdessen je Reiter). `?neu=1` öffnet das Anlegen direkt (`useNewParam`,
   `lib/deeplink.ts`) – genutzt vom Plus der Übersicht („Schnell hinzufügen“).
9c. **Effekte** (`lib/fx.ts`): `burst(kind)` an der zuletzt getippten Stelle (sparkle/hearts/stars/crumbs/food/party),
   `heartRain()`, `fireworks()`, `confetti()`, Töne `sounds`/`sfx`. Blätter (`Sheet`) lassen sich am Griff/Kopf bzw. im
   Inhalt (ganz oben) nach unten wegwischen. Gute Nudel Board: Sterne als Sticker je Person, Antippen → Grund,
   „Stern abkratzen“ (Schaufel) = `revoke`, Rückgängig = `restore`.
9d. **Farben:** nur die gewählte Akzentfarbe (`--accent`), keine Farbe je Modul. Text in Akzentfarbe immer
   `var(--accent-text)` (wird bei hellen/Pastell-Akzenten abgedunkelt, `textOn()` in `lib/theme.ts`), Füllung mit
   `--accent-ink`. Pastell: Farbwelten `PASTEL_PALETTES` (shared/settings.ts) und `PASTELS` in `COLORS`/`PERSON_COLORS`
   – zusätzlich, ersetzen nichts. Personenfarbe als Text: `--pct` (Avatar setzt sie).
9e. **Symbole je Person** (`users.glyphs`: icons | hybrid | emoji): nie Emojis fest in UI-Text schreiben, sondern
   `<Glyph emoji icon level>` bzw. `useEmojiText()` (`ui/Glyph.tsx`). `level="nav"` = Emoji nur im Modus „Emojis“,
   `level="mark"` = auch in „Gemischt“. `<html data-glyphs>` steuert Effekte.
9f. **Bedienung Handy/iPhone:** Mehrfachschalter (`Segmented`) zeigen immer alle Optionen (lieber zweizeilig, nie
   scrollen/abschneiden); Datum+Uhrzeit nebeneinander mit `.dt-row`, nie in `grid-2` quetschen. Lange drücken/Rechtsklick
   über `useLongPress()` (kit.tsx) → kleines Menü (`Popover`), z. B. Einkauf (Menge ±, Abhaken, Bearbeiten, Entfernen).
   Übersicht verschieben am Touch-Gerät nur über den Greifpunkt `.w-grip` (Pointer-Events, kein HTML-Drag).
   Bedienelemente ohne Textmarkierung (`user-select:none`, `-webkit-touch-callout:none`), Eingaben ≥ 16 px (kein Zoom).
9h. **Untere Leiste (Handy)** je Person: `users.nav_bar` (JSON, NULL = Standard), Logik `bottomBar()` in
   shared/settings.ts (Standard `DEFAULT_BAR` = Übersicht, Kalender, Chat, Einkauf, Essen; max. `BAR_MAX` 5 + „Mehr“).
   Einstellung „Leiste unten – nur für dich“ unter Aussehen; Haushalts-„Menü“ bleibt die Reihenfolge für Seitenleiste/Mehr.
9g. **Push:** `sw.js` zeigt mit Ton/Vibration (`silent:false`, `vibrate`, `renotify`), Badge `badge-96.png`, App-Zähler;
   Server sendet `urgency: 'high'`, VAPID-Absender `VAPID_SUBJECT` oder neutrale mailto (Apple lehnt lokale ab).
   Installierte App fragt einmal nach (`PushPrompt` in Shell). iPhone: nur als Home-Bildschirm-App (iOS ≥ 16.4).
9i. **Rezepte** (`web/src/pages/meals/Recipe.tsx`, Fachlogik `shared/meals.ts`): Gericht = Rezept mit `servings`,
   `prepMinutes`, `steps[]`, Zutaten `{name, qty, unit, note}`. Zutaten immer über `parseIngredientLine(s)` erfassen
   („200 g Mehl“, „½ Bund Petersilie, gehackt“), Anzeige mit `formatQtyUnit`, Umrechnen mit `scaleQty`. Einkauf nur über
   `collectIngredients(meals, dishes)` (rechnet Portionen um, fasst g/kg + ml/l zusammen, Vorrat `isPantry` nicht
   vorausgewählt) → `POST /api/meals/to-shopping {items, mealIds}` setzt `meals.shopped_at`. Essen kann eigene
   Portionen haben (`meals.servings`, NULL = Rezept). Import `POST /api/dishes/import` liest schema.org/Recipe (JSON-LD)
   über `safeFetchText` (nur https, keine privaten Adressen; Test: `RECIPE_IMPORT_ALLOW_LOCAL=1`), speichert nichts.
   `Sheet` darf beim Tippen nie den Fokus holen (Effekt hängt nur an `open`, `onClose` über Ref) – sonst geht die Tastatur zu.
9j. **Hinweise an die andere Person** (`services/activity.ts`): Einkaufsliste (`shoppingAdded` in `addItem`, je Person
   nur Sekunden gesammelt, siehe 9zy, `flushShopping()` beim Beenden), Aufgabe zugewiesen (`taskAssigned`),
   neuer gemeinsamer Termin (`eventCreated`). Nie an sich selbst, nie bei privaten Einträgen, ohne Person (Wandtablet) keiner.
   Neue Benachrichtigungsarten: `NotifType` + `NOTIF_TYPES` + `defaultNotifyPrefs` in shared/settings.ts (Einstellungen zeigen sie automatisch).
9k. **Chat** (`routes/chat.ts`, `web/src/pages/chat/Chat.tsx`, Zeichnen `Draw.tsx`): nur persönliche App (`requireUser`, Wand
   blendet Modul `chat` aus). Nachrichten `chat_messages` (text/image/video/drawing, Reaktionen JSON, weich gelöscht),
   Lesestand `chat_reads` (+ `active_until`: Chat offen → kein Push). Uploads über `POST /api/chat/upload`
   (`storeMediaStream`, gestreamt, Typ per Magic Bytes, Videos bis `CHAT_MAX_MB` = 100); `GET /api/files/:id` kann Range (iPhone-Videos).
   Seite füllt die Höhe (`body.chat-open` per **Layout-Effekt**, `--navh`), beim Tippen verschwindet die untere Leiste (`chat-typing`).
   Startet immer bei der letzten Nachricht: `atBottom` + ResizeObserver + `load`/`loadedmetadata` (Capture) halten unten,
   auch bei gespeicherten Daten und nachladenden Bildern.
   Zeichnen = Befehlsliste (Rückgängig ohne Bildkopien), Ebenen Hintergrund/Zeichnung/Vorschau, Export PNG.
   **Plus rechts neben dem Eingabefeld** (`PlusSheet` in `pages/chat/parts.tsx`): Fotos/Videos, Kamera, Zeichnen,
   Sprachnachricht (`recorder.ts`, `kind=audio`, Upload `?kind=audio`), Abstimmung, Standort und **„Aus der App“ = Verweise**
   (`kind=ref`, `ref_type/ref_id`: task/event/dish/shopping/**list** (ganzer Einkaufszettel, ID `einkauf`)/pin/countdown/doc/
   case/tx/goal/**waste** (ID `<Müllart>:<Datum>`), Liste `REF_TYPES`). Neue Art: `ChatRefType` + `resolveRef` + `REF_META`
   (`done`-Text) + `APP_REFS`/`RefPicker` + `ShareButton` im Blatt + Verknüpfung `?<key>=<id>` (`useOpenParam`). Verweise werden beim Lesen je Person aufgelöst
   (`services/chatRefs.ts`: gelöscht → „gelöscht“, privat → „Privat“); Privates lässt sich nicht teilen (`ref_private`).
   **„Im Chat teilen“** = `ShareButton` (`pages/chat/share.tsx`, runder Knopf im Sheet-Kopf neben dem X; Wizard `menu`, Sheet
   `actions`) bzw. Menüpunkt + `ShareSheet` (Antrag). Nie direkt senden: Sheet zeigt Vorschau (`GET /api/chat/ref`, prüft wie
   `shareableRef()` beim Senden) + Feld „Nachricht dazu“, erst „An … senden“ schickt (`shareToChat`, Text = Bildunterschrift).
   Im Chat hängt ein gewählter Verweis als Chip über dem Eingabefeld (`RefAttachment`), Senden schickt Verweis + Text. Abstimmung `poll` JSON
   (`POST /api/chat/:id/vote`, Beenden nur Ersteller), Anheften (`pinned_at`), Suche, „schreibt …“ (`emitTo`, `zw-typing`).
   Server-Kopfzeile `Permissions-Policy` muss `microphone=(self)` erlauben (sonst keine Sprachnachricht).
9l. **Zahlenfelder** nur mit `NumInput` (kit.tsx): darf beim Tippen leer sein, übernimmt nur gültige Werte, `nullable` für „kein Wert“.
   Nie `type="number"` mit `Number(x) || 1`.
9m. **Aussehen je Person:** `PUT /api/me/design` (user_settings `design`, `null` = wie Wandtablet), `me.design`; Wand nutzt immer
   `household.design`. Android-Leiste schwarz (`theme_color` im Manifest), kein Zoom (Viewport + Gesten in main.tsx).
9n. **Gute Nudel:** lange drücken → Bearbeiten (`PATCH /api/stars/:id`) / Abkratzen; Zwischenziele `stars.milestones` +
   `milestoneScope` (Monat/insgesamt) → Linie `.nb-mark` nach dem n-ten Stern, „noch x bis …“, Push an beide beim Erreichen.
9o. **Übersicht bearbeiten:** je Kachel nur Greifpunkt `.w-grip`, Kreuz `.w-remove` (aria „Entfernen“) und Antippen (`.w-tap`) →
   Blatt mit Größe, Position (Nach vorne/hinten), Titel, Aussehen, Entfernen. Kalender-Woche scrollt in sich (`.tl-scroll`, Kopf sticky).
9p. **Push bei allem:** Ruhezeit ab Werk aus, alle Arten außer Termine mit Push (Migration 6 stellt bestehende Konten um).
   „Was der andere macht“ (`partnerDid` in services/activity.ts): erledigt/eingekauft/Essen/Ausgabe/Müll je Person+Art
   kurz gesammelt (`SHOPPING_DELAY_MS`) als eine Push-Nachricht Typ `partner` an die andere Person.
9q. **Standort** (`routes/location.ts`, Seite `/standort`, Modul `location`, nur persönliche App): Teilen je Person
   (user_setting `location`), nur letzte Position in `locations` (kein Verlauf, Aus = löschen). PWA meldet nur bei offener App
   (`LocationReporter` in Shell, alle 3 Min.) und nach Push „Wo bist du?“ (`/standort?senden=1`). Karte: Leaflet, Kacheln über
   `/api/tiles/z/x/y.png` (Server-Zwischenspeicher `dataDir/tiles`, Quelle `MAP_TILE_URL`, CSP bleibt `self`).
9r. **Büro & Finanzen** sind ein Bereich: `OfficeHub` (Anträge | Finanzen) oben auf beiden Seiten, Modul `finance` erscheint
   nicht mehr eigenständig in Leisten/Menüs (`fullOrder`, `navOn`). „Neu“ im Büro bietet auch Ausgabe/Einnahme/Beleg.
9s. **Finanzen = Einnahmen/Ausgaben-Auswertung** (`GET /api/finance/analysis?period=month|year&at=`, `Overview.tsx`):
   Bilanz, Sparquote, Vergleich Vorzeitraum, Verlauf 12 Monate (Einnahmen blau / Ausgaben orange, eine Achse),
   Kategorien (antippen → Buchungen gefiltert `?kat=&von=&bis=`), fix/variabel, größte Ausgaben, Hochrechnung.
   Wer-wem-schuldet nur noch als kleine Zeile `.fin-settle`, wenn offen. Alte Seite „Auswertung“ → Weiterleitung.
9t. **Anlegen = Schritt-Assistent** (`ui/Wizard.tsx`): Schritte mit Frage als Überschrift, Schrittleiste oben, „Weiter“ erst
   bei gültigem Schritt, Enter in einzeiligem Feld = Weiter; beim Bearbeiten Schritte frei antippbar + Speichern jederzeit
   (Fuß dann ohne Abbrechen/Zurück). Kopfknöpfe rund in `.head-btns` (`menu` + eigenes X, Sheet `ownClose`); Zusatz unten `footExtra`.
   Genutzt für Aufgabe, Termin, Rezept, Ausgabe/Einnahme, Antrag, Fixkosten, Sparziel, Notiz, Countdown. Neue Anlegen-Dialoge
   ebenso bauen (e2e-Helfer `wizNext`).
9u. **Fehlerfang:** `ErrorBoundary` um jede Seite (Shell + Lazy) und die ganze App; HTML-Antworten auf `/api/` werden nie als
   Daten übernommen (`api.ts`); Abstürze → `POST /api/client-error` ins Serverprotokoll.
9v. **Aufgaben ablehnen:** `POST /api/tasks/:id/decline {reason}` nur zuständige Person (nicht Ersteller selbst) → geht
   an die erstellende Person zurück, `declined_by/at/reason`, Hinweis mit Link `/aufgaben?t=<id>`; neue Zuweisung löscht es. Knopf „Aufgabe ablehnen“ unten im Aufgaben-Sheet (`footExtra`).
9w. **Termin-Farbe/-Kategorie:** `local_events.color/category`, Google-Termine über `event_tags` (Schlüssel = Termin-Key).
   Kategorien im Haushalt (`calendar.categories`, Standard `EVENT_CATEGORIES`), Farbe: eigene > Kategorie > Kalender > Person
   (`eventColor`). Private Termine zeigen der anderen Person keine Kategorie. `?e=<key>` öffnet einen Termin.
9x. **Startseite je Person:** user_setting `start` (`PUT /api/me/start`, `me.startPage`); `Home` in App.tsx springt einmal
   je Sitzung (sessionStorage `zw.started`), nie am Wandtablet; „Übersicht“ in der Leiste führt danach zur Übersicht.
9y. **Sicherung nach Plan** (`household.backup`, `services/backup.ts` + `autoBackup` im Scheduler): Zeitpunkte `backupSlots`
   (täglich/2×/sonntags, Nachholen am selben Tag, Job `backup:<datum>:<min>`), mit Fotos als ZIP wöchentlich/monatlich,
   Aufräumen nach `keepDays` (mind. 3 DB + 2 ZIP bleiben). Zweiter Speicher per WebDAV (nur https, Passwort als Geheimnis
   `backup.offsite.pass`); Fehler → Meta `backup.error`/`backup.offsite.error` + Push an Inhaber (Typ `system`, je Tag einmal).
9z. **KI-Anbindung (MCP)** `routes/mcp.ts`: `POST /mcp/<token>` bzw. Bearer, zustandsloses JSON-RPC (initialize, tools/list,
   tools/call …). Zugänge `api_tokens` (Präfix `zwk_`, nur Hash, „Nur lesen“ sieht keine Schreib-Werkzeuge), Einstellungen
   → KI-Assistent (`Ai.tsx`). Werkzeuge rufen die eigene API intern über `app.inject` mit Prozess-Geheimnis `x-zw-internal`
   + `x-zw-user` auf (`internalAuth`) – gleiche Regeln/Privatsphäre wie in der App. `api_anfrage` nur für erlaubte Pfade
   (`API_ALLOW`/`API_DENY`: keine Einstellungen, Sicherungen, Konten, Zugänge). Neues Werkzeug = Eintrag in `TOOLS` + Test.
9za. **Tastatur** (`web/src/lib/keyboard.ts`): offen = visualViewport > 140 px kleiner **und** Fokus in einem Eingabefeld →
   `body.kb-open`, `--vvh`/`--vvt`. Nie nur nach Fokus entscheiden (Android-Zurück schließt die Tastatur, Fokus bleibt →
   Plus und Leiste blieben weg). Chat nutzt `useKeyboardOpen()`.
9zb. **„schreibt …“** app-weit: `POST /api/chat/typing {active}` → `emitTo` an die andere Person, `lib/typing.ts` (6 s Ablauf,
   Senden höchstens alle 3,5 s), Punkte im Chat (`.typing-msg`) und am Chat-Symbol der Leiste (`.nav-typing`).
9zc. **Hinweise stapeln sich nicht:** keine Zahl in Leiste/Menü; Seite „Hinweise“ markiert beim Öffnen die sichtbaren als gelesen
   (`read-all {ids}`), Menü „Liste leeren“ (`DELETE /api/notifications`). Chat-Nachrichten nur Push (`channels.app=false` →
   `in_app=0`, Liste nur mit `?all=1`). Aufräumen im Scheduler: gelesen > 14 Tage, alles > 30 Tage.
9zd. **Ausblenden je Person** (`shared/hide.ts` `HIDE_AREAS`/`HIDE_KEYS`, `PUT /api/me/hidden`, `me.hidden`, `useHidden()`):
   nur Anzeige – Funktion, Push und Links (`/essen`, `?t=`) bleiben. Ausgeblendeter Bereich blendet seine Teile mit aus.
   Neue Funktion ausblendbar machen = Eintrag in `HIDE_AREAS` + `hidden('<key>')` an der Stelle. Wand blendet nie aus.
9ze. **Abhaken mit Nachweis** (Migration 8: `tasks.need_photo/need_note/done_note/done_photo`): `POST /api/tasks/:id/complete
   {note, photo}`; verlangt + fehlt → `proof_required`; schon erledigt + Nachweis → nachreichen (Aktivität `proof`).
   Client nur über `completeTask()` (`pages/tasks/Complete.tsx`, Blatt `CompleteHost` in der Shell), Toast mit Kamera-Knopf.
   Verlauf zeigt Notiz + Foto; Verlauf privater Aufgaben nur für Berechtigte.
9zf. **Schließen-Schutz** (`Wizard` Prop `dirty`, sonst merkt er Eingaben selbst über Capture-Ereignisse): X, Wischen,
   daneben tippen und „Abbrechen“ laufen über `requestClose` → `chooseDialog` (Verwerfen / Abbrechen / Speichern).
   `chooseDialog({title,text,choices})` in `ui/kit.tsx` gibt den gewählten Wert oder `null`. `useSwipeDown` federt zurück,
   wenn das Schließen abgefangen wurde.
9zg. **Feld über der Tastatur halten:** `keepInView(el, below)` (`lib/keyboard.ts`) scrollt `.sheet-body`, bis das Element über
   Tastatur/Blattende liegt. Knöpfe neben Eingabefeldern („Dazu“, „Schritt hinzufügen“, Unteraufgabe +) mit
   `onPointerDown/onMouseDown preventDefault`, damit der Fokus (und damit die Tastatur) bleibt.
9zh. **Meldungen:** immer nur eine (`lib/toast.ts`), gleicher Text verlängert nur; mit Bereich (`area`, aus den Themen über
   `areaOfTopics` bzw. der Seite) → Symbol + Bereichsname. Push: `pushArea(type)` (`services/notify.ts`) liefert
   `group/area/emoji/areaLink`; der Service Worker (`public/sw.js`, SHELL v4) fasst je Gruppe zusammen („🛒 Einkauf · 3 neu“,
   2 Min. still), Aufgaben-Push mit Knöpfen Erledigt/Morgen (`taskId`). Bereich öffnen räumt seine Push weg (`clearPushFor`).
9zi. **Foto: Kamera oder Galerie** überall: `usePhotoPick` / `canCamera()` (`ui/PhotoPick.tsx`, zwei Eingaben, eine mit
   `capture="environment"`), `PhotoField` zeigt beide Knöpfe. Termin-Foto (Migration 9): `local_events.photo_file`,
   Google über `event_tags.photo`, `setEventPhoto` in `routes/calendar.ts`, DTO `photo`.
9zj. **Verknüpfungen** (Migration 9, Tabelle `links`, `routes/links.ts`): ungerichtet, je Paar einmal, Arten wie Chat-Verweise
   (ohne `list`), lokale Termine als `l:<id>` (Serie). `GET /api/links?type&id`, `POST {from,to}`, `DELETE /:id`; Auflösung
   über `resolveRef` (Privates/Gelöschtes fällt weg). UI `ui/Links.tsx` (`LinkedItems`, `saveLinks` für neue Einträge) in
   Notiz, Countdown, Dokument, Termin, Aufgabe, Rezept, Vorgang; Pinnwand-Karte zeigt `pin.links`.
9zk. **Aufgaben: erst nach … / aufschieben** (Migration 9: `tasks.after_task`, `tasks.postponed`): `afterTask` mit Prüfung
   (`checkAfter`: kein Kreis, sichtbar); beim Erledigen Hinweis „Jetzt dran: …“ an die Zuständigen (`releaseWaiting`).
   `POST /api/tasks/:id/postpone {days|to}` (nur offen, nicht in die Vergangenheit, Zähler `postponed`), UI `Postpone`.
9zl. **Papierkorb** (`routes/trash.ts`, Einstellungen → Papierkorb, `pages/settings/Trash.tsx`): `GET /api/trash` listet
   Gelöschtes der letzten `TRASH_DAYS` (30) aus Aufgaben, Terminen, Rezepten, Einkauf, Notizen, Countdowns, Dokumenten,
   Vorgängen, Buchungen, Belegen – Privates nur für die eigene Person. Wiederherstellen über die `…/restore`-Route des
   Bereichs; `DELETE /api/trash/:type/:id` bzw. `DELETE /api/trash` endgültig. Scheduler `purgeExpired` räumt nach 30 Tagen
   samt Anhängseln (Unteraufgaben, Kommentare, Verknüpfungen). Neue löschbare Art = Eintrag in `LIST/TABLE/AREA/TOPICS`
   + `RESTORE` im Client.
9zm. **Abhaken immer mit Bestätigung** (`pages/tasks/Complete.tsx`): `completeTask(t, who)` ohne Nachweis öffnet stets das
   Blatt „Erledigt?“ (Foto, Dokument `DocPick`, Notiz); erst mit `proof` wird erledigt. Gemeinsame Aufgabe (`assignee: 'both'`):
   Auswahl „Nur ich“ (Standard) / „Wir beide“ → `POST …/complete {scope:'me'|'both'}`. „me“ speichert den Teil in
   `tasks.done_parts` (Migration 10, JSON `{by,at}[]`), Aufgabe bleibt offen (`partial:true`, Liste: halber Haken `.check.half`,
   „✓ Name“); hakt die andere Person ab, ist sie erledigt. `reopen` auf offene Aufgabe nimmt den eigenen Teil zurück.
   Dokument-Nachweis `tasks.done_file` → `Task.doneFile {id,name,mime}`, im Verlauf `proof.file`. Danach `celebrate()` (lib/fx:
   Haken zeichnet sich, Ringe, Funken, Konfetti; Teil = halber Ring). Chat-Verweis öffnet dasselbe Blatt (`completeById`).
9zn. **Büro → Dokumente** (`/buero/dokumente`, `pages/office/Documents.tsx`, auch weiter unter Pinnwand → Dokumente; gleiche
   Daten `/api/documents`, ein Ausblende-Schalter `board.docs`). `OfficeHub` zeigt Anträge/Finanzen/Dokumente (ab 2 sichtbar).
   Neu über `DocWizard`: Datei (Kamera oder Foto/Datei) → Art (`DOC_CATS` mit Symbol/Farbe oder eigene) + Name →
   Details (Ablaufdatum mit passender Beschriftung je Art, Notiz, Privat). Bearbeiten weiter über `DocSheet`.
   Chat-Verweis und Meldungen zeigen jetzt auf das Büro (`chatRefs`, Bereich `office`).
9zo. **Runde 11:** Übersicht-Widgets: Zeile antippen → Details (`/aufgaben?t=`, `/pinnwand?n=` (useOpenParam in Pins),
   `/pinnwand/countdowns?c=`, `/essen?rezept=`), Kreis = Abhak-Blatt (stopPropagation). Android-Leiste: `sw.js` holt das
   Manifest immer frisch (vorher Cache → alte Türkis-`theme_color` blieb), `SHELL` v5. Hintergründe `BACKGROUNDS` (12,
   CSS `:root[data-bg]` + Vorschau `.bg-prev`), Schriftart `design.font` (`FONTS`, Dateien per @fontsource, erst bei Wahl
   geladen: `applyFont` in lib/theme). Hinweise als Ordner je Bereich (`FOLDER_OF`, aufklappbar, Chat oben als eigene Zeile);
   Zahl ungelesener Hinweise nur an der Kachel „Hinweise“ im Mehr-Blatt, nie am Mehr-Knopf. Push: Chat brummt immer.
   `.segmented > button` füllt gestreckte Leisten gleichmäßig; Begrüßung zentriert.
9zp. **Runde 12:** KI-Zugänge mit Einzelrechten `api_tokens.perms` (Migration 11, JSON `{chat,finance,media}`, ab Werk alle aus):
   `permFor(url)` sperrt `/api/chat`, `/api/finance`, `/api/documents`+`/api/files` in `call()`; Werkzeuge mit `perm` fehlen in
   tools/list; `hideLocked` filtert Hinweise/Verlauf; `bild_ansehen` (nur mit `media`) liefert Bilder als MCP-Bildinhalt.
   Ändern per `PATCH /api/ai/tokens/:id {access?, perms?}`; UI: Zugang antippen → `EditSheet` (Schalter je Bereich).
   Dateien: Office-Dokumente (docx/xlsx/pptx/odt/ods/odp/doc/xls/ppt/rtf/txt/csv) über Endung + Container (`sniffDoc`),
   immer als Download ausgeliefert (`isOfficeMime`). Dokumentauswahl ohne `image/*` (`DOC_ACCEPT` in lib/accept – sonst
   öffnet Android nur Fotos); Dokumente ablegen: `FileSource` (Kamera / Foto / Dokument). Aufräumen: Einstellungen in
   Gruppen (`GROUPS`, `.settings-group`), Büro-Auswahl als kompakte Zeilen (`.pick-compact`, `.pick-list`), Abhaken:
   Foto + Dokument in einer Zeile, Finanz-Assistent Ausgabe/Einnahme als Segment, engere Abstände in Popups.
9zq. **Anstupsen & Anfragen** (`routes/nudges.ts`, Tabelle `nudges`, Migration 12; UI `ui/Nudge.tsx`): `openNudge(kind)` von
   überall (Plus-Menü der Übersicht, Chat-Kopf) → Blatt mit Grund/Anfrage-Chips + Freitext.
   Beim anderen: `NudgeHost` (im Shell) zeigt `.nudge-pop` (Live-Topic `nudges`, sonst 60-s-Abfrage) + `navigator.vibrate`
   kräftig; Push mit `strong:true` → `sw.js` `showStrong` meldet die Mitteilung dreimal neu (mehrmals Brummen, bleibt stehen).
   Anfrage: Antwort Ja/Später/Nein → Popup beim Absender bis `POST /:id/seen`. Hinweis-Typ `nudge` (abschaltbar, Ordner
   „Neuigkeiten“), Push respektiert Stumm/Ruhezeit. 12 Stupser je 10 Min.
9zr. **Kalender neu:** Ansichten Monat (Standard) / Woche / Liste im Drei-Punkte-Menü (`zw.calview.v2`; Tagesansicht entfällt, Ausblenden-Schlüssel
   `calendar.week`, `calendar.agenda`). Monat `MonthGrid`: große Zellen (Höhe aus Platz gemessen), Termine als Balken je Woche
   (`weekBars` → Spuren, mehrtägig durchgehend im gleichen Stil wie andere, max. 3 je Tag `MAX_LANES`, Rest „+n“ neben der Tageszahl), Antippen wählt nur den Tag → Liste darunter (`.cm-daylist`),
   erst dort öffnet ein Termin. Woche: Stunden 32 px (`HOUR`), mehrtägige/ganztägige als Balken oben (`.tl-topbars`), Antippen →
   `DaySheet` mit den Terminen des Tages. Zellen tragen `data-date`.
   **Bereichs-Punkte:** `GET /api/notifications/unread` liefert `byModule` (ohne Neuigkeiten/System/Chat) → Punkte an Leiste/Mehr;
   Bereich öffnen → `POST /api/notifications/read-module`; Hinweise-Seite verlassen → alles gelesen. App sichtbar →
   `clearAllPush()` (alle Mitteilungen + App-Punkt weg). Android-Kopfzeile: erste `.page-head` mit negativem Rand (kein Absacken).
9zs. **Scanner neu** (`pages/shopping/ScanScreen.tsx`, Vollbild statt Blatt): Rahmen, Zoom (1/1,5/2/3×, `zw.camzoom`), Licht,
   Kamera wechseln; Ergebnisfeld unten (Suche … → Treffer mit Menge ± und Rückgängig; Unbekannt als Frage im Feld).
   `scanner.ts`: jeder Code muss 2× gleich gelesen werden (Auslöser/Foto: 1×), EAN-8 neben EAN-13 = Teil-Lesung → verworfen,
   abwechselnd ganzes Bild / Mitte / Streifen. `ScanHost`: Unbekannt-Abfrage erst nach 1,6 s; kommt vorher (oder bis 12 s danach,
   solange nichts getippt) ein bekanntes Produkt → Abfrage zu + Scan verworfen. Server: Netzfehler bei der Produktsuche werden
   nicht mehr als „unbekannt“ gemerkt; Produktbild lädt im Hintergrund (Antwort wartet nicht).
   **Einkaufsmodus** (Migration 13 `shopping_trips`, `routes/trip.ts`, `GET/POST/PATCH /api/shopping/trip`, `POST …/trip/end`):
   „Zusammen“ oder „Aufteilen“ (Kategorie → Person, Vorschlag `autoSplit` in `shared/shopping.ts`: Laden-Reihenfolge, gleich viel).
   `TripBar` mit Fortschritt seit Start, Meins/Alles; Bildschirm bleibt an (Wake Lock); Beenden optional mit „Abgehakte entfernen“.
   Ausblenden-Schlüssel `shopping.trip`. Kalender-Ansicht in E2E: `calView(page, 'Woche')` aus `e2e/lib.mjs`.
9zt. **Regeln** (`pages/rules/`, `routes/rules.ts`, Migration 14 `rules`/`rule_breaks`): für eine Person oder beide, Strafe frei oder Schnellwahl.
   „Nicht eingehalten“ trägt einen Verstoß ein – die Strafe wird als Stand von damals mitgespeichert und bleibt unter „Offene Strafen“,
   bis sie abgehakt ist (ohne Strafe sofort erledigt).
   **Ziele** (`pages/goals/`, `routes/goals.ts`, Tabelle `life_goals`; Chat-/Papierkorb-Art heißt `aim`, weil `goal` = Sparziel):
   optional zählbar (ab Zielwert erreicht), Frist, Erinnerung täglich/wöchentlich/monatlich (`goalReminders` im Scheduler, `remindsOn` in
   `shared/goals.ts`). `GoalPopupHost` (im Shell) lässt beim Öffnen der App ein Ziel aufpoppen: je Person Aus / 1× am Tag / alle 4 Std. /
   jedes Mal (`goalPopup`), je Ziel abschaltbar; nicht bei Direktlinks und nicht über offenen Blättern. Gemerkt in `zw.goalPop.<uid>`.
   **Monatsbudget** gesamt: `meta` `finance.monthBudget` (nicht in den Haushaltsdaten, die ans Wandtablet gehen), `PUT /api/finance/budget`
   {total, categories}, `summary.total`; Hinweis bei 80 % und beim Überschreiten. UI `pages/finance/Budget.tsx`.
   Widgets `rules`, `goals`, `budget`. **Termin-Ersteller:** `CalEvent.creator` (lokal `created_by`; Google: `event_tags.created_by`, sonst
   `cal_events.creator` → Person über die Google-Adresse, sonst nur Name). „Beschäftigt“ verrät ihn nicht.
   **Mitteilungen:** Titel = Kategorie, darunter was passiert ist (`pushText` in `notify.ts`) – **keine Emojis** in `notify`-Titeln/-Texten.
   Sterne melden sich immer (`alert`), und kommen beim Öffnen als Feier nach, wenn die App zu war (`Celebrations`, `zw.starSeen.<uid>`).
9zu. **Scrollen am Handy:** nicht das Dokument, sondern `#main` scrollt (`html.in-app`, < 760 px) – sonst zieht das iPhone die untere Leiste
   mit. Nie `window.scrollY`/`scrollTo` benutzen, sondern `pageScroller()`/`scrollPageTop()` aus `lib/scroll.ts`.
9zv. **Belegerkennung über OpenAI:** `openaiReceipt` in `services/ocr.ts` (Responses-API per `fetch`, `store:false`, gleiches Schema und
   gleiche Auswertung `fromAi` wie Claude). Modelle fest in `OPENAI_MODELS` (`lib/settings.ts`, erstes = Standard); vor einem Wechsel
   die Abkündigungsseite von OpenAI prüfen. Schlüssel `openai.apiKey` verschlüsselt, Karte `OpenAiCard` unter Verbindungen.
9zw. **Runde 15:** Regeln „Eingehalten“ (Migration 15 `rule_keeps`, je Regel/Person/Tag einmal, `POST /api/rules/:id/keep`; ein Verstoß am
   selben Tag hebt es auf; `HouseRule.kept`). Links „Nicht eingehalten“ als Text (`.rule-broke`), rechts der Knopf.
   **Finanzen:** eine gemeinsame Übersicht, keine Bereichsleiste mehr; Bereiche, Monat/Jahr und Filter im Drei-Punkte-Menü (`FinHead`,
   `pages/finance/Head.tsx`). **Mehr-Blatt:** Hinweise vorletzter, Einstellungen letzter Eintrag. **Woche:** `.tl-now` in jeder Spalte
   (Punkt nur bei heute), `dayTint` färbt Tage mehrtägiger Termine, ab zwei schraffiert. **Termin-Kategorien:** `CategoryEditor` auch
   im Assistenten (Stift neben der Schnellauswahl), Reihenfolge = Reihenfolge in `calendar.categories`.
   **Chat:** Plus links, Emoji-Knopf im Feld öffnet `EmojiPanel` (eigene Auswahl, System-Emoji-Tastatur ist aus dem Web nicht
   aufrufbar); meistbenutzte je Person am Gerät (`zw.emoji.<uid>`, `lib/emojis.ts`, gezählt beim Senden).
9zx. **Kalender wischen/zoomen:** `Pager.tsx` hängt Nachbar-Zeitraum beim Ziehen daneben (nur dann im DOM; `key` = Beginn, wird zur aktuellen
   Seite), Nachbarn werden vorab geladen. Ansicht „Tag“ = `Timeline` mit einem Tag (ausgeblendet mit `calendar.week`). Zoom in Woche/Tag:
   CSS-Variable `--hour` (16–96 px, `zw.cal.hour`), zwei Finger oder Strg + Mausrad. Schraffur: ein Muster über die ganze Woche
   (`dayTint`, `STRIPES`), jeder Tag zeigt seinen Ausschnitt – nie je Spalte neu beginnen lassen.
9zy. **Runde 16 – Live-Benachrichtigungen:** kein künstliches Warten mehr. `activity.ts`: `noticeDelay` 2,5 s, 25 s nur wenn an dieselbe
   Person in der letzten Minute schon etwas ging. `notify.ts`: eine Warteschlange je Person + Kanal, Wiederholung 5/20/60/300/900 s.
   `push.ts`: alle Geräte parallel, 8 s Zeitlimit. Scheduler-Takt 10 s; Google-Abgleich/Backup laufen daneben (`aside`), nie davor warten.
   Client: `sw.js` meldet jeden Push an die offene App (`postMessage {type:'push'}`), `pushsubscriptionchange` meldet neu an;
   `sync.ts` verbindet nach dem Aufwachen sofort neu (`reconnectNow`). **Rauchen** (`pages/smoke/`, `routes/smoke.ts`, `shared/smoke.ts`,
   Migration 16 `smokes`/`smoke_goals`/`smoke_fines`): FAB → zwei Knöpfe; Ziel „höchstens n“ je Tag/Woche/Monat oder rauchfrei, Strafe
   entsteht beim Verfehlen einmal je Zeitraum. **Eigenes zuerst:** `lib/mine.ts` (`useMineRank`: eigen/gemeinsam vor Partner) für Kalender, Widgets,
   Aufgaben. Widget-Option `who` (`widgetWho`). Monat: „+n“ unten mittig, `fillGaps` lässt verdeckte Balken an freien Tagen nachrücken.
   Verknüpfte Aufgaben zeigen „Erledigt von …“ (`ChatRef.done`). Ziel-Popup 3 s gesperrt (`HOLD_MS`). Dateinamen nie nur in
   Groß-/Kleinschreibung unterscheiden (Smoke/smoke bricht auf Mac/Windows).
9zz. **Beleg einscannen:** immer über `scanReceipt()` (`ui/ReceiptScan.tsx`, Host im Rahmen), nie eigene Datei-Felder je Seite – Foto und Fenster
   überstehen so Seitenwechsel. Fenster kommt sofort (`ReceiptScanSheet`), lädt mit Wiederholung hoch. Schließen fragt: Abbrechen (Beleg
   gelöscht) / Im Hintergrund hinzufügen (`POST …/receipts/:id/auto`, `autoBook`): bucht nur bei klar gelesener (`totalClear`) oder eingetippter
   Summe und ohne mögliche Doppelbuchung, sonst bleibt der Beleg unter „Zu prüfen“ + Mitteilung. `runOcr` teilt laufende Erkennungen.
   **`lib/hold.ts`:** `hold()`/`release()` schiebt das automatische Neuladen nach einem Server-Update auf (Kamera offen, Hochladen) –
   nutzen, wo ein Neuladen Eingaben vernichten würde. Start-Plus: „Beleg einscannen“ statt „Notiz“ (Notiz nur noch am Wandtablet).
9zzz. **Runde 17 (Migration 17):**
   **Standort live** (`web/src/lib/geo.ts` `startLiveLocation`, im Rahmen): `watchPosition`, solange die App sichtbar ist; Karte offen → `ping`
   weckt offene Apps der anderen Person (`emitPersonal`). Web-Apps können nie im Hintergrund senden → optional **OwnTracks** (`POST /api/location/track`,
   Basic-Auth, Passwort = Token nur als Hash in `location_senders`, darf nur melden). **Route** (`location_points`, `ROUTE_DAYS` = 14): nur, wenn die Person
   selbst „Meine Route aufzeichnen“ einschaltet; Ausschalten löscht. Immer über `savePosition()` speichern.
   **Anrufe** (`routes/calls.ts` nur im Speicher, `web/src/lib/call.ts`, `ui/Call.tsx`): WebRTC von Gerät zu Gerät, Server vermittelt nur; Anrufer macht
   immer das Angebot; Sicherheitscode aus beiden DTLS-Zertifikaten. Vermittler = Dienste `turn` (coturn, 3478) und `turn443` (443/UDP, deshalb Caddy ohne HTTP/3; `TURN_ALT_PORT`), Einstellungen schreibt die App nach
   `TURN_CONF_DIR` (`services/turn.ts`), Zugangsdaten kurzlebig. Test nur über den Vermittler: `localStorage['zw.relay']='1'`.
   Schneller Aufbau: Anrufer legt Angebot + Wege schon beim Klingeln ab (Server gibt sie erst mit `accept` heraus), Angerufener bereitet `ensurePeer` beim
   Klingeln vor und nimmt an, ohne auf Kamera/Mikrofon zu warten (`attachLocal`). Klingeln: `ringCall` in `sw.js` (Knöpfe Annehmen/Ablehnen, brummt in
   Schleife) + Server wiederholt den Push alle 5 s (`RING_AGAIN_MS`); „Annehmen“ öffnet `/chat?annehmen=<id>`.
   **Anmeldung:** jeder Passwort-Vergleich zählt **vor** der Prüfung (`checkLogin`, `confirmOwnPassword`) – neue Stellen genauso; Zwei-Faktor (`lib/totp.ts`),
   Notfallcodes nur als Hash, Mitteilung bei neuer Anmeldung. Antworten mit Geheimnissen in `holdsSecret()` (app.ts) eintragen.
   **Sprachnachrichten** gehen als WAV raus (`lib/voice.ts`): WebM ohne Längenangabe spielt das iPhone stumm endlos.
9zzzz. **Schnellaktionen der Übersicht** (`shared/quick.ts`, `ui/QuickActions.tsx`, Migration 18 `users.quick_actions`, null = Standard): je Person
   Auswahl/Reihenfolge, Editor im Plus („Anpassen“) und unter Aussehen. Neue Aktion: Eintrag in `QUICK_ACTIONS` + `useAvailable` + Weg in `PATHS`
   (Seite öffnet per `useNewParam`, das auch die Art bekommt, z. B. `?neu=scan`).
10. Nach UI-Änderungen Layout-Rundgang (Handy 390, Wand 1280×800 + hochkant, PC 1440, dunkel) – macht `tour.mjs`.
9zzzzz. **Spicy** (`routes/spicy.ts`, `lib/spicy.ts`, `pages/spicy/*`, Migration 19): Ende-zu-Ende verschlüsselter Tresor. Der Server darf **nie**
   Schlüssel, Code, PIN oder Klartext bekommen – jedes Feld `…Box` ist auf dem Handy verschlüsselt (AES-GCM, an ID + Zweck gebunden).
   Code (25 Zeichen) → Tresorschlüssel; auf dem Handy liegt er verpackt mit Geräteschlüssel (IndexedDB, nicht auslesbar) + PIN + `share` vom Server
   (nach 10 falschen PINs vernichtet). Offen nur im Arbeitsspeicher; `Cover` (liegt fertig bereit, wird direkt im Ereignis eingeblendet – iPhone-Umschalter) deckt ab, `useAutoLock` sperrt beim Verlassen, Wegwischen, nach 2 Minuten. Vor
   Dateiauswahl `allowPick()`. Inhalte nur innerhalb von `<SpicyGate>` einbauen. Nie: Wandtablet, KI-Zugang, Export, Aktivitäten, Papierkorb,
   Zwischenspeicher (`shouldPersist`), Wörter wie „Spicy“ in Mitteilungen. Chat-Art `spicy` ist nur ein Verweis, Text dazu wird abgelehnt.
   Dateien ab `meta.seg` in 4-MB-Stücken verschlüsselt (Nummer + „letztes“ im AAD). Aufnahmen landen sofort als verschlüsselter Entwurf in
   IndexedDB (`newDraft`/`openDraft`), Kennung = spätere Datei-ID (409 = schon gespeichert). PIN öffnet mit der letzten Ziffer (`PinPad auto`).
   Licht (`torch`) immer allein in `applyConstraints` setzen – Chrome lehnt es zusammen mit Bildgröße ab. iPhone: nur `video/mp4` ohne Codec-Angabe.
   Kategorien (`Cats.tsx`, Migration 20): ein verschlüsseltes Paket in `spicy_vault.cats` mit `rev`; Zuordnung `meta.cat`. Verwalten nur über ⋯ im Spicy-Bereich.
   Blitz-Helligkeit (lang drücken): vorne Bildschirm-Grau, hinten `exposureCompensation` – eine LED-Stärke gibt es im Browser nicht.
   Kamera-Blitz: hinten LED (`lib/torch.ts`: Knopf immer da, sucht selbst die Linse mit LED und merkt sie), vorne weißer Bildschirm (`.spicy-full.lit`).
   KI-Zugang (`routes/mcp.ts`): `call()` lehnt Spicy ab und entfernt es aus jeder Antwort (`withoutSpicy`); Sperren immer auf `realPath()` prüfen,
   nie auf dem rohen Pfad (sonst mit `%2e%2e` umgehbar).

## Fallen
- Servertests sind uhrzeitabhängig, wenn Ruhezeiten aktiv sind (ab Werk aus; wer sie einschaltet: 22–7 Uhr) → in Tests `quiet.enabled = false`.
- Direktlinks (`?t=` usw.) erst mit frischen Daten öffnen (`!q.isFetching`), sonst zeigt das Blatt den gespeicherten alten Stand.
- Handscanner-Simulation: `keyboard.type(code, { delay: 8 })` + Enter; Scan-Entprellung am Server 2 s.
- SSE hält Verbindungen offen → `forceCloseConnections: true`, sonst dauert Server-Stopp ~80 s.
- Nie einen Quellordner `data` nennen (Root-`.gitignore`). `deploy/data/` = Laufzeitdaten auf dem Server (ignoriert).
- Docker-Build in der Cloud-Sandbox: Docker Hub 429 → Basisimage über `mirror.gcr.io/library/node:22-bookworm-slim`
  ziehen und taggen; npm/Netz nur mit `--network host`, Proxy-CA und `BUILD_TOOLS=0` (siehe CHANGELOG 2026-12-07).

## Betrieb (Server)
Eigener Hetzner-Cloud-Server, Checkout `/opt/zweisam` (Branch `main`), `deploy/server/` mit eigenem Caddy (Let's Encrypt).
Firewall: Hetzner Cloud Firewall (ein: 22/80/443/3478 TCP, 443/3478 UDP – Anrufe über 443/UDP oder 3478; aus: 80/443 TCP, 53, 123 UDP), SSH nur per Schlüssel.
Update für den Nutzer:
```bash
cd /opt/zweisam/deploy/server && ./update.sh
```
