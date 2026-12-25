/**
 * Datenbankschema als fortlaufende Migrationen. Nie alte Einträge ändern – nur neue anhängen.
 */
export const MIGRATIONS: string[] = [
  // 1 – Grundschema
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    accent TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'smile',
    emoji TEXT,
    avatar_file TEXT,
    role TEXT NOT NULL DEFAULT 'member',
    pin_hash TEXT,
    pin_fails INTEGER NOT NULL DEFAULT 0,
    pin_locked_until TEXT,
    phone TEXT,
    whatsapp_consent_at TEXT,
    whatsapp_verified_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    disabled INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    created_by TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by TEXT
  );

  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    settings TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    last_seen TEXT
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    user_id TEXT,
    device_id TEXT,
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT,
    label TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE elevations (
    device_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    until TEXT NOT NULL,
    PRIMARY KEY (device_id, user_id)
  );

  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE user_settings (user_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, key));
  CREATE TABLE secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE layouts (scope TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);

  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    name TEXT,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    owner_id TEXT,
    private INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE activity (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    user_id TEXT,
    device_id TEXT,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    data TEXT
  );
  CREATE INDEX activity_entity ON activity(entity_type, entity_id, at);
  CREATE INDEX activity_at ON activity(at);

  CREATE TABLE idempotency (key TEXT PRIMARY KEY, status INTEGER NOT NULL, body TEXT, created_at TEXT NOT NULL);

  -- Aufgaben
  CREATE TABLE task_series (
    id TEXT PRIMARY KEY,
    rule TEXT NOT NULL,
    basis TEXT NOT NULL DEFAULT 'schedule',
    rotation TEXT,
    rotation_index INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    due_date TEXT,
    due_time TEXT,
    assignee TEXT,
    visibility TEXT NOT NULL DEFAULT 'shared',
    owner_id TEXT,
    photo_file TEXT,
    series_id TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    done_at TEXT,
    done_by TEXT,
    remind INTEGER NOT NULL DEFAULT 1,
    source TEXT,
    spawned_task_id TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT
  );
  CREATE UNIQUE INDEX tasks_series_due ON tasks(series_id, due_date) WHERE series_id IS NOT NULL AND deleted_at IS NULL;
  CREATE UNIQUE INDEX tasks_source ON tasks(source) WHERE source IS NOT NULL;
  CREATE INDEX tasks_status ON tasks(status, due_date);
  CREATE TABLE subtasks (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX subtasks_task ON subtasks(task_id);

  -- Einkauf
  CREATE TABLE products (
    id TEXT PRIMARY KEY,
    barcode TEXT UNIQUE,
    name TEXT NOT NULL,
    brand TEXT,
    category TEXT NOT NULL,
    unit TEXT,
    qty REAL,
    image_file TEXT,
    source TEXT NOT NULL,
    times_bought INTEGER NOT NULL DEFAULT 0,
    last_bought TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX products_name ON products(name COLLATE NOCASE);
  CREATE TABLE shopping_items (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    qty REAL,
    unit TEXT,
    category TEXT NOT NULL,
    brand TEXT,
    note TEXT,
    image_file TEXT,
    product_id TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    done_at TEXT,
    done_by TEXT,
    added_by TEXT,
    via TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT
  );
  CREATE INDEX shopping_status ON shopping_items(status, deleted_at);
  CREATE TABLE scans (
    id TEXT PRIMARY KEY,
    barcode TEXT NOT NULL,
    at TEXT NOT NULL,
    user_id TEXT,
    device_id TEXT,
    result TEXT NOT NULL,
    item_id TEXT,
    resolved_at TEXT
  );
  CREATE INDEX scans_at ON scans(at);
  CREATE TABLE barcode_cache (barcode TEXT PRIMARY KEY, found INTEGER NOT NULL, data TEXT, checked_at TEXT NOT NULL);

  -- Müll
  CREATE TABLE waste_types (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    responsible TEXT NOT NULL,
    auto_task INTEGER NOT NULL DEFAULT 0,
    reminders TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE waste_schedules (id TEXT PRIMARY KEY, type_id TEXT NOT NULL, rule TEXT, dates TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
  CREATE TABLE waste_exceptions (
    id TEXT PRIMARY KEY,
    type_id TEXT,
    date TEXT NOT NULL,
    kind TEXT NOT NULL,
    to_date TEXT,
    note TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE waste_done (type_id TEXT NOT NULL, date TEXT NOT NULL, user_id TEXT, at TEXT NOT NULL, PRIMARY KEY (type_id, date));

  -- Essen
  CREATE TABLE dishes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ingredients TEXT NOT NULL DEFAULT '[]',
    recipe_url TEXT,
    photo_file TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT
  );
  CREATE TABLE meals (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    slot TEXT NOT NULL DEFAULT 'any',
    dish_id TEXT,
    title TEXT NOT NULL,
    note TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX meals_date ON meals(date);

  -- Gute Nudel Board (Sterne)
  CREATE TABLE stars (
    id TEXT PRIMARY KEY,
    from_user TEXT,
    to_user TEXT NOT NULL,
    reason TEXT,
    message TEXT,
    given_at TEXT NOT NULL,
    date TEXT NOT NULL,
    source TEXT UNIQUE,
    revoked_at TEXT,
    revoked_by TEXT,
    revoke_note TEXT
  );
  CREATE INDEX stars_to ON stars(to_user, date);

  -- Haushaltsbüro
  CREATE TABLE form_types (
    id TEXT PRIMARY KEY,
    key TEXT UNIQUE,
    version INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    def TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE form_type_versions (type_id TEXT NOT NULL, version INTEGER NOT NULL, def TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (type_id, version));
  CREATE TABLE cases (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    type_id TEXT NOT NULL,
    type_version INTEGER NOT NULL,
    title TEXT NOT NULL,
    data TEXT NOT NULL,
    from_user TEXT,
    to_user TEXT NOT NULL,
    assignee TEXT,
    status TEXT NOT NULL,
    deadline TEXT,
    rem_enabled INTEGER NOT NULL DEFAULT 0,
    rem_interval INTEGER NOT NULL DEFAULT 24,
    rem_max INTEGER NOT NULL DEFAULT 5,
    rem_count INTEGER NOT NULL DEFAULT 0,
    rem_next_at TEXT,
    rem_paused_until TEXT,
    star_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT
  );
  CREATE TABLE case_comments (id TEXT PRIMARY KEY, case_id TEXT NOT NULL, user_id TEXT, text TEXT NOT NULL, files TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL);
  CREATE INDEX case_comments_case ON case_comments(case_id);

  -- Finanzen
  CREATE TABLE fin_categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'expense',
    budget INTEGER,
    active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE fin_tx (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    date TEXT NOT NULL,
    amount INTEGER NOT NULL,
    category_id TEXT,
    description TEXT NOT NULL,
    merchant TEXT,
    paid TEXT NOT NULL,
    shares TEXT NOT NULL,
    split TEXT NOT NULL,
    receipt_id TEXT,
    recurring_id TEXT,
    recurring_period TEXT,
    refund_of TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    visibility TEXT NOT NULL DEFAULT 'shared',
    owner_id TEXT,
    note TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT
  );
  CREATE UNIQUE INDEX fin_tx_recurring ON fin_tx(recurring_id, recurring_period) WHERE recurring_id IS NOT NULL;
  CREATE INDEX fin_tx_date ON fin_tx(date);
  CREATE TABLE fin_receipts (
    id TEXT PRIMARY KEY,
    file_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new',
    merchant TEXT,
    date TEXT,
    total INTEGER,
    ocr TEXT,
    sha256 TEXT,
    tx_id TEXT,
    uploaded_by TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE TABLE fin_recurring (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    amount INTEGER NOT NULL,
    category_id TEXT,
    kind TEXT NOT NULL DEFAULT 'expense',
    rule TEXT NOT NULL,
    paid TEXT,
    payer TEXT,
    split TEXT NOT NULL,
    next_date TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE fin_goals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    target INTEGER NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL,
    deadline TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE fin_goal_entries (id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, user_id TEXT, amount INTEGER NOT NULL, date TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL);

  -- Pinnwand
  CREATE TABLE pins (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    color TEXT NOT NULL,
    photo_file TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    author_id TEXT,
    for_user TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT
  );
  CREATE TABLE countdowns (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    date TEXT NOT NULL,
    kind TEXT NOT NULL,
    yearly INTEGER NOT NULL DEFAULT 0,
    icon TEXT NOT NULL,
    color TEXT NOT NULL,
    person_id TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    file_id TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'shared',
    owner_id TEXT,
    note TEXT,
    valid_until TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );

  -- Kalender
  CREATE TABLE cal_accounts (
    user_id TEXT PRIMARY KEY,
    email TEXT,
    refresh_token TEXT,
    access_token TEXT,
    expires_at TEXT,
    scope TEXT,
    status TEXT NOT NULL DEFAULT 'ok',
    error TEXT,
    last_sync TEXT,
    connected_at TEXT NOT NULL
  );
  CREATE TABLE calendars (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    owner_id TEXT,
    google_id TEXT,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    access_role TEXT NOT NULL,
    selected INTEGER NOT NULL DEFAULT 1,
    partner_visibility TEXT NOT NULL DEFAULT 'full',
    partner_can_edit INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    primary_cal INTEGER NOT NULL DEFAULT 0,
    sync_hash TEXT,
    removed INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE cal_events (
    key TEXT PRIMARY KEY,
    calendar_id TEXT NOT NULL,
    google_id TEXT NOT NULL,
    ical_uid TEXT,
    recurring_event_id TEXT,
    original_start TEXT,
    title TEXT,
    location TEXT,
    description TEXT,
    all_day INTEGER NOT NULL,
    start TEXT NOT NULL,
    end TEXT NOT NULL,
    visibility TEXT,
    reminders TEXT,
    html_link TEXT,
    etag TEXT
  );
  CREATE INDEX cal_events_range ON cal_events(calendar_id, start);
  CREATE TABLE local_events (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    location TEXT,
    description TEXT,
    all_day INTEGER NOT NULL,
    start_date TEXT NOT NULL,
    start_time TEXT,
    end_date TEXT NOT NULL,
    end_time TEXT,
    tz TEXT NOT NULL,
    rule TEXT,
    exdates TEXT NOT NULL DEFAULT '[]',
    series_id TEXT,
    original_date TEXT,
    responsible TEXT,
    private INTEGER NOT NULL DEFAULT 0,
    owner_id TEXT,
    reminders TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT
  );

  -- Benachrichtigungen
  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    title_reduced TEXT,
    body_reduced TEXT,
    link TEXT,
    dedupe TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read_at TEXT,
    in_app INTEGER NOT NULL DEFAULT 1,
    UNIQUE (user_id, dedupe)
  );
  CREATE INDEX notifications_user ON notifications(user_id, created_at);
  CREATE TABLE deliveries (
    id TEXT PRIMARY KEY,
    notification_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    provider_id TEXT,
    not_before TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX deliveries_pending ON deliveries(status, not_before);
  CREATE UNIQUE INDEX deliveries_provider ON deliveries(provider_id) WHERE provider_id IS NOT NULL;
  CREATE TABLE push_subs (
    endpoint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    ua TEXT,
    created_at TEXT NOT NULL,
    last_ok TEXT,
    fails INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE job_marks (key TEXT PRIMARY KEY, at TEXT NOT NULL);
  `,
  // 2: persönliche Darstellung (Icons / gemischt / Emojis)
  `
  ALTER TABLE users ADD COLUMN glyphs TEXT NOT NULL DEFAULT 'hybrid';
  `,
  // 3: persönliche untere Leiste (JSON-Liste der Bereiche, NULL = Standard)
  `
  ALTER TABLE users ADD COLUMN nav_bar TEXT;
  `,
  // 4: Rezepte (Portionen, Zeit, Schritte) und Portionen/Einkaufsstatus je geplantem Essen
  `
  ALTER TABLE dishes ADD COLUMN servings INTEGER NOT NULL DEFAULT 2;
  ALTER TABLE dishes ADD COLUMN prep_minutes INTEGER;
  ALTER TABLE dishes ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE meals ADD COLUMN servings INTEGER;
  ALTER TABLE meals ADD COLUMN shopped_at TEXT;
  `,
  // 5: Chat zwischen den beiden (Text, Bild, Video, Zeichnung) + Lesestand
  `
  CREATE TABLE chat_messages (
    id TEXT PRIMARY KEY,
    from_user TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT,
    file_id TEXT,
    reply_to TEXT,
    reactions TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT
  );
  CREATE INDEX chat_messages_created ON chat_messages(created_at);
  CREATE TABLE chat_reads (
    user_id TEXT PRIMARY KEY,
    last_read_at TEXT NOT NULL,
    active_until TEXT
  );
  `,
  // 6: Push immer: Ruhezeit aus und Push-Kanal für alle Arten an (gespeicherte Einstellungen); Standort
  `
  UPDATE user_settings SET value = json_set(value, '$.quiet.enabled', json('false'), '$.types.calendar.channels.push', json('true'), '$.types.waste.channels.push', json('true'), '$.types.task.channels.push', json('true'), '$.types.case.channels.push', json('true'), '$.types.case_reminder.channels.push', json('true'), '$.types.star.channels.push', json('true'), '$.types.finance.channels.push', json('true'), '$.types.board.channels.push', json('true'), '$.types.shopping.channels.push', json('true'), '$.types.assigned.channels.push', json('true'), '$.types.partner_event.channels.push', json('true'), '$.types.chat.channels.push', json('true'))
    WHERE key = 'notify' AND json_valid(value);
  CREATE TABLE locations (
    user_id TEXT PRIMARY KEY,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    accuracy REAL,
    battery REAL,
    charging INTEGER,
    at TEXT NOT NULL
  );
  `,
  // 7: Chat-Verweise/Abstimmungen/Anheften, Aufgaben ablehnen, Termin-Farben/Kategorien, KI-Zugänge
  `
  ALTER TABLE chat_messages ADD COLUMN ref_type TEXT;
  ALTER TABLE chat_messages ADD COLUMN ref_id TEXT;
  ALTER TABLE chat_messages ADD COLUMN poll TEXT;
  ALTER TABLE chat_messages ADD COLUMN meta TEXT;
  ALTER TABLE chat_messages ADD COLUMN pinned_at TEXT;
  ALTER TABLE chat_messages ADD COLUMN pinned_by TEXT;
  ALTER TABLE tasks ADD COLUMN declined_by TEXT;
  ALTER TABLE tasks ADD COLUMN declined_at TEXT;
  ALTER TABLE tasks ADD COLUMN decline_reason TEXT;
  ALTER TABLE local_events ADD COLUMN color TEXT;
  ALTER TABLE local_events ADD COLUMN category TEXT;
  CREATE TABLE event_tags (
    google_id TEXT PRIMARY KEY,
    color TEXT,
    category TEXT
  );
  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    access TEXT NOT NULL DEFAULT 'write',
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );
  `,
  // 8: Aufgaben mit Nachweis beim Abhaken (Foto/Notiz – freiwillig oder verlangt)
  `
  ALTER TABLE tasks ADD COLUMN done_note TEXT;
  ALTER TABLE tasks ADD COLUMN done_photo TEXT;
  ALTER TABLE tasks ADD COLUMN need_photo INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN need_note INTEGER NOT NULL DEFAULT 0;
  `,
  // 9: Verknüpfungen zwischen Einträgen, Aufgaben „erst nach …“ + aufschieben, Foto am Termin
  `
  CREATE TABLE links (
    id TEXT PRIMARY KEY,
    a_type TEXT NOT NULL,
    a_id TEXT NOT NULL,
    b_type TEXT NOT NULL,
    b_id TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX links_pair ON links(a_type, a_id, b_type, b_id);
  CREATE INDEX links_b ON links(b_type, b_id);
  ALTER TABLE tasks ADD COLUMN after_task TEXT;
  ALTER TABLE tasks ADD COLUMN postponed INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE local_events ADD COLUMN photo_file TEXT;
  ALTER TABLE event_tags ADD COLUMN photo TEXT;
  `,
  // 10: Abhaken mit Dokument als Nachweis; gemeinsame Aufgaben: jede Person hakt ihren Teil ab
  `
  ALTER TABLE tasks ADD COLUMN done_file TEXT;
  ALTER TABLE tasks ADD COLUMN done_parts TEXT;
  `,
  // 11: KI-Zugänge mit Einzelrechten (Chat, Finanzen, Bilder & Dokumente) – ab Werk alle aus
  `
  ALTER TABLE api_tokens ADD COLUMN perms TEXT;
  `,
  // 12: Anstupsen & Anfragen an die andere Person (poppt dort auf, Antwort Ja/Später/Nein)
  `
  CREATE TABLE nudges (
    id TEXT PRIMARY KEY,
    from_user TEXT NOT NULL,
    to_user TEXT NOT NULL,
    kind TEXT NOT NULL,
    emoji TEXT,
    text TEXT NOT NULL,
    answer TEXT,
    created_at TEXT NOT NULL,
    answered_at TEXT,
    seen_by_sender INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX nudges_to ON nudges(to_user, created_at);
  CREATE INDEX nudges_from ON nudges(from_user, created_at);
  `,
  // 13: Einkaufsmodus – gemeinsam oder nach Kategorien aufgeteilt (höchstens einer läuft)
  `
  CREATE TABLE shopping_trips (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    split TEXT,
    started_by TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX shopping_trips_open ON shopping_trips(ended_at);
  `,
  // 14: Regeln (mit Verstößen/Strafen), Ziele (mit Erinnerung + Aufpoppen), Ersteller von Google-Terminen
  `
  CREATE TABLE rules (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    note TEXT,
    icon TEXT NOT NULL,
    color TEXT NOT NULL,
    who TEXT NOT NULL,
    penalty TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE TABLE rule_breaks (
    id TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    date TEXT NOT NULL,
    note TEXT,
    penalty TEXT,
    settled_at TEXT,
    settled_by TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX rule_breaks_rule ON rule_breaks(rule_id, created_at);
  CREATE TABLE life_goals (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    note TEXT,
    icon TEXT NOT NULL,
    color TEXT NOT NULL,
    who TEXT NOT NULL,
    until TEXT,
    target REAL,
    unit TEXT,
    value REAL NOT NULL DEFAULT 0,
    remind TEXT NOT NULL DEFAULT 'weekly',
    remind_time TEXT NOT NULL DEFAULT '18:00',
    remind_day INTEGER NOT NULL DEFAULT 7,
    popup INTEGER NOT NULL DEFAULT 1,
    done_at TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  ALTER TABLE cal_events ADD COLUMN creator TEXT;
  ALTER TABLE event_tags ADD COLUMN created_by TEXT;
  -- nächster Abgleich lädt die Ersteller nach
  UPDATE calendars SET sync_hash = NULL WHERE source = 'google';
  `,
  // 15: Regeln „Eingehalten“ – je Person und Tag höchstens einmal
  `
  CREATE TABLE rule_keeps (
    rule_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    date TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (rule_id, user_id, date)
  );
  `,
  // 16: Rauchen – Einträge, Ziele (höchstens x je Zeitraum) und fällige Strafen
  `
  CREATE TABLE smokes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    at TEXT NOT NULL,
    date TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX smokes_user_date ON smokes(user_id, date);
  CREATE TABLE smoke_goals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    max INTEGER NOT NULL,
    period TEXT NOT NULL,
    penalty TEXT,
    start_date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE TABLE smoke_fines (
    id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    period TEXT NOT NULL,
    period_start TEXT NOT NULL,
    penalty TEXT NOT NULL,
    settled_at TEXT,
    settled_by TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (goal_id, period_start)
  );
  `,
  // 17: Standort-Verlauf (Route) + Sender im Hintergrund (OwnTracks), Zwei-Faktor-Anmeldung
  `
  CREATE TABLE location_points (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    accuracy REAL,
    at TEXT NOT NULL,
    until TEXT NOT NULL
  );
  CREATE INDEX location_points_user_at ON location_points(user_id, at);
  CREATE TABLE location_senders (
    user_id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_at TEXT
  );
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_step INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN totp_recovery TEXT;
  `,
  // 18: eigene Schnellaktionen im Plus der Übersicht
  `
  ALTER TABLE users ADD COLUMN quick_actions TEXT;
  `,
  // 19: Spicy – Ende-zu-Ende verschlüsselter Tresor (hier liegt nur Unlesbares)
  `
  CREATE TABLE spicy_vault (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    check_box TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE spicy_devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    auth_hash TEXT NOT NULL,
    share TEXT NOT NULL,
    fails INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_at TEXT
  );
  CREATE TABLE spicy_items (
    id TEXT PRIMARY KEY,
    by_user TEXT NOT NULL,
    size INTEGER NOT NULL,
    meta TEXT NOT NULL,
    thumb TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE spicy_wishes (
    id TEXT PRIMARY KEY,
    by_user TEXT NOT NULL,
    body TEXT NOT NULL,
    reply TEXT,
    done_at TEXT,
    created_at TEXT NOT NULL
  );
  `,
  // 20: Spicy-Kategorien (als ein verschlüsseltes Paket; rev gegen gleichzeitiges Überschreiben)
  `
  ALTER TABLE spicy_vault ADD COLUMN cats TEXT;
  ALTER TABLE spicy_vault ADD COLUMN cats_rev INTEGER NOT NULL DEFAULT 0;
  `,
];
