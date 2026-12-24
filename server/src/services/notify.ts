/**
 * Benachrichtigungen: App (Benachrichtigungscenter), Push und WhatsApp.
 * - Doppelte Nachrichten verhindert ein eindeutiger Schlüssel je Person (dedupe).
 * - Ruhezeiten verschieben Push/WhatsApp, Stummschaltung unterdrückt sie.
 * - Status: queued → sent (vom Dienst angenommen) → delivered/read (nur WhatsApp per Webhook) | failed | skipped.
 */
import { db, nowIso } from '../db/db';
import { uuid } from '../lib/crypto';
import { emitTo } from '../lib/bus';
import { notifyPrefs } from '../lib/settings';
import { inWindow, nowIn, parseTime, zonedToUtc, addDays } from '@shared/dates';
import { householdTz } from '../lib/settings';
import { MODULES, type ChannelSet, type ModuleKey, type NotifType } from '@shared/settings';
import { sendPush } from './push';
import { sendTemplate, WhatsAppError, whatsappConfigured } from './whatsapp';
import { integrations } from '../lib/settings';

export interface NotifyInput {
  userId: string;
  type: NotifType | 'digest' | 'system';
  title: string;
  body: string;
  link?: string | null;
  /** eindeutig je Person – gleicher Schlüssel = keine zweite Nachricht */
  dedupe: string;
  /** Variante ohne sensible Details */
  reduced?: { title: string; body: string };
  /** Einstellungen ignorieren (Testnachricht) */
  force?: boolean;
  channels?: Partial<ChannelSet>;
  /** WhatsApp-Vorlage 'digest' statt 'notify' */
  waTemplate?: 'notify' | 'digest';
}

export interface NotifyResult {
  created: boolean;
  id?: string;
  reason?: string;
}

function tzOf(userId: string): string {
  return notifyPrefs(userId).timezone || householdTz();
}

/** Ende der Ruhezeit als UTC-Zeitpunkt, falls gerade Ruhezeit ist. */
export function quietUntil(userId: string, now = Date.now()): string | null {
  const p = notifyPrefs(userId);
  if (!p.quiet.enabled) return null;
  const tz = tzOf(userId);
  const n = nowIn(tz, now);
  if (!inWindow(n.minutes, p.quiet.from, p.quiet.to)) return null;
  const endDate = n.minutes < parseTime(p.quiet.to) ? n.date : addDays(n.date, 1);
  return zonedToUtc(endDate, p.quiet.to, tz).toISOString();
}

export function notify(input: NotifyInput): NotifyResult {
  const prefs = notifyPrefs(input.userId);
  let channels: ChannelSet;
  if (input.type === 'digest') {
    channels = { ...prefs.digest.channels, ...input.channels };
  } else if (input.type === 'system') {
    channels = { app: true, push: false, whatsapp: false, ...input.channels };
  } else {
    const tp = prefs.types[input.type];
    if (!input.force && tp && !tp.enabled) return { created: false, reason: 'disabled' };
    channels = { ...(tp?.channels ?? { app: true, push: false, whatsapp: false }), ...input.channels };
  }
  const id = uuid();
  const now = nowIso();
  const ins = db()
    .prepare(
      `INSERT OR IGNORE INTO notifications (id, user_id, type, title, body, title_reduced, body_reduced, link, dedupe, created_at, in_app)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.userId,
      input.type,
      input.title.slice(0, 200),
      input.body.slice(0, 1000),
      input.reduced?.title ?? null,
      input.reduced?.body ?? null,
      input.link ?? null,
      input.dedupe,
      now,
      channels.app ? 1 : 0,
    );
  if (!ins.changes) return { created: false, reason: 'duplicate' };

  const muted = !input.force && prefs.muteUntil && Date.parse(prefs.muteUntil) > Date.now();
  const quiet = input.force ? null : quietUntil(input.userId);
  // außerhalb der Ruhezeit immer sofort – „Bündeln“ fasst nur zusammen, was ohnehin gleichzeitig ansteht
  const notBefore = quiet;
  const addDelivery = (channel: 'push' | 'whatsapp') => {
    const status = muted ? 'skipped' : 'queued';
    db()
      .prepare(
        `INSERT INTO deliveries (id, notification_id, channel, status, error, not_before, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(uuid(), id, channel, status, muted ? 'Stummgeschaltet' : null, notBefore, now);
  };
  if (channels.push) addDelivery('push');
  if (channels.whatsapp) addDelivery('whatsapp');
  if (channels.app) emitTo(input.userId, ['notifications']);
  if ((channels.push || channels.whatsapp) && !muted && !notBefore) void processDeliveries();
  return { created: true, id };
}

/** Beim Abschließen eines Vorgangs: noch nicht versendete Erinnerungen verwerfen. */
export function cancelPending(dedupePrefix: string) {
  const rows = db()
    .prepare(`SELECT id FROM notifications WHERE dedupe LIKE ? ESCAPE '\\'`)
    .all(dedupePrefix.replace(/[%_\\]/g, (c) => '\\' + c) + '%') as Array<{ id: string }>;
  for (const r of rows) {
    db()
      .prepare(`UPDATE deliveries SET status = 'skipped', error = 'Bereits erledigt', updated_at = ? WHERE notification_id = ? AND status = 'queued'`)
      .run(nowIso(), r.id);
  }
}

/**
 * Push je Bereich bündeln: gleicher Bereich = gleiche Mitteilung am Handy (aktualisiert sich statt sich zu stapeln).
 * Das Handy (sw.js) sammelt die letzten Zeilen und brummt kurz hintereinander nicht erneut.
 */
export const PUSH_AREA: Record<string, ModuleKey | 'partner' | 'system'> = {
  calendar: 'calendar',
  partner_event: 'calendar',
  waste: 'waste',
  task: 'tasks',
  assigned: 'tasks',
  case: 'office',
  case_reminder: 'office',
  star: 'stars',
  finance: 'finance',
  board: 'board',
  shopping: 'shopping',
  chat: 'chat',
  location: 'location',
  partner: 'partner',
  nudge: 'partner',
  rule: 'rules',
  goal: 'goals',
  smoke: 'smoke',
  security: 'settings',
};
/** Hinweis-Arten je Bereich (für „Bereich geöffnet → gelesen“) */
export function typesOfModule(m: string): string[] {
  return Object.entries(PUSH_AREA)
    .filter(([, a]) => a === m)
    .map(([t]) => t);
}

export function pushArea(type: string): { group: string; area: string; areaLink: string } {
  const a = PUSH_AREA[type] ?? 'system';
  if (a === 'partner') return { group: 'partner', area: 'Neuigkeiten', areaLink: '/' };
  if (a === 'system') return { group: 'system', area: type === 'digest' ? 'Tagesübersicht' : 'Zweisam', areaLink: '/benachrichtigungen' };
  return { group: a, area: MODULES[a].short, areaLink: MODULES[a].path };
}

/** Bereich zum Link – „Neuigkeiten“ tragen als Überschrift, worum es geht (Aufgaben, Einkauf, Müll …) */
function areaOfLink(link: string | null): string | null {
  const m = Object.values(MODULES).find((x) => x.path !== '/' && (link === x.path || link?.startsWith(`${x.path}/`) || link?.startsWith(`${x.path}?`)));
  return m?.short ?? null;
}

/**
 * Mitteilung am Handy: oben nur die Kategorie, darunter, was passiert ist. Keine Emojis.
 * `line` = Kurzfassung in einer Zeile, wenn mehrere Mitteilungen eines Bereichs zusammenstehen.
 */
export function pushText(area: string, title: string, body: string) {
  return { title: area, area, body: [title, body].filter(Boolean).join('\n'), line: body ? `${title}: ${body}` : title };
}
/** Aufgaben-Erinnerung: Knöpfe „Erledigt“ / „Morgen“ direkt in der Mitteilung */
function pushActions(r: PendingRow): { taskId: string } | null {
  if (r.type !== 'task' && r.type !== 'assigned') return null;
  const m = /^\/aufgaben\?t=([\w-]+)$/.exec(r.link ?? '');
  return m ? { taskId: m[1] } : null;
}

interface PendingRow {
  id: string;
  notification_id: string;
  channel: 'push' | 'whatsapp';
  attempts: number;
  user_id: string;
  type: string;
  title: string;
  body: string;
  title_reduced: string | null;
  body_reduced: string | null;
  link: string | null;
}

/**
 * Ausstehende Zustellungen versenden – je Person und Kanal eine eigene Schlange: ein langsames Gerät oder ein
 * hängender Push-Dienst hält die andere Person nicht auf. Läuft die Schlange schon, nimmt sie Neues gleich mit;
 * gewartet wird auf alle laufenden (so meldet z. B. die Testnachricht den echten Status statt „wartet“).
 */
const running = new Map<string, Promise<void>>();
const QUEUED = `SELECT d.id, d.notification_id, d.channel, d.attempts, n.user_id, n.type, n.title, n.body, n.title_reduced, n.body_reduced, n.link
  FROM deliveries d JOIN notifications n ON n.id = d.notification_id
  WHERE d.status = 'queued' AND (d.not_before IS NULL OR d.not_before <= @now)`;

export async function processDeliveries(): Promise<void> {
  const keys = db()
    .prepare(
      `SELECT DISTINCT n.user_id, d.channel FROM deliveries d JOIN notifications n ON n.id = d.notification_id
       WHERE d.status = 'queued' AND (d.not_before IS NULL OR d.not_before <= ?)`,
    )
    .all(nowIso()) as Array<{ user_id: string; channel: string }>;
  for (const k of keys) {
    const key = `${k.user_id}|${k.channel}`;
    if (running.has(key)) continue;
    running.set(key, drain(k.user_id, k.channel).finally(() => running.delete(key)));
  }
  await Promise.allSettled([...running.values()]);
}

async function drain(userId: string, channel: string): Promise<void> {
  const next = db().prepare(`${QUEUED} AND n.user_id = @userId AND d.channel = @channel ORDER BY n.created_at LIMIT 30`);
  for (let round = 0; round < 200; round++) {
    const rows = next.all({ now: nowIso(), userId, channel }) as PendingRow[];
    if (!rows.length) return;
    await deliverGroup(rows);
  }
}

/** Erneut versuchen, wenn der Push-Dienst gerade nicht erreichbar ist (danach gilt es als fehlgeschlagen) */
const RETRY_S = [5, 20, 60, 300, 900];

function contentOf(r: PendingRow, reduce: boolean) {
  return reduce && r.title_reduced ? { title: r.title_reduced, body: r.body_reduced ?? '' } : { title: r.title, body: r.body };
}

async function deliverGroup(list: PendingRow[]) {
  const first = list[0];
  const prefs = notifyPrefs(first.user_id);
  const reduce = prefs.reduceSensitive;
  const setStatus = (ids: string[], status: string, error: string | null, providerId: string | null = null, retryAt: string | null = null) => {
    for (const id of ids) {
      db()
        .prepare(
          `UPDATE deliveries SET status = ?, error = ?, provider_id = COALESCE(?, provider_id), attempts = attempts + 1,
           not_before = COALESCE(?, not_before), updated_at = ? WHERE id = ?`,
        )
        .run(status, error, providerId, retryAt, nowIso(), id);
    }
    emitTo(first.user_id, ['notifications']);
  };
  const ids = list.map((r) => r.id);
  // Sammelmeldung nur, wenn die Person das möchte und mehrere anstehen
  const bundled = list.length > 1 && prefs.bundle;
  const items = bundled ? list : [first];
  const c = bundled
    ? {
        title: `${list.length} neue Hinweise`,
        body: list
          .map((r) => contentOf(r, reduce).title)
          .slice(0, 6)
          .join(' · '),
      }
    : contentOf(first, reduce);
  const usedIds = bundled ? ids : [first.id];
  // Überschrift = Kategorie („Neuigkeiten“ nennen den Bereich, um den es geht)
  const heading = bundled ? 'Zweisam' : first.type === 'partner' ? (areaOfLink(first.link) ?? pushArea(first.type).area) : pushArea(first.type).area;

  if (first.channel === 'push') {
    const area = bundled ? { group: 'bundle', area: 'Zweisam', areaLink: '/benachrichtigungen' } : pushArea(first.type);
    const task = bundled ? null : pushActions(first);
    const res = await sendPush(first.user_id, {
      ...pushText(heading, c.title, c.body),
      link: bundled ? '/benachrichtigungen' : first.link,
      tag: area.group,
      group: area.group,
      areaLink: area.areaLink,
      // Sterne melden sich immer, auch kurz hintereinander
      ...(first.type === 'star' && !bundled ? { alert: true } : {}),
      ...(task ? { taskId: task.taskId } : {}),
    });
    if (res.ok) setStatus(usedIds, 'sent', null);
    // Ohne aktiviertes Gerät ist nichts schiefgegangen – ehrlich als „übersprungen“ mit Grund
    else if (res.noDevice) setStatus(usedIds, 'skipped', res.error);
    else if (res.retry && first.attempts < RETRY_S.length) {
      const wait = RETRY_S[first.attempts] * 1000;
      setStatus(usedIds, 'queued', res.error, null, new Date(Date.now() + wait).toISOString());
      setTimeout(() => void processDeliveries(), wait + 50).unref();
    } else setStatus(usedIds, 'failed', res.error ?? 'Push fehlgeschlagen');
  } else {
    const u = db().prepare('SELECT phone, whatsapp_consent_at FROM users WHERE id = ?').get(first.user_id) as
      | { phone: string | null; whatsapp_consent_at: string | null }
      | undefined;
    if (!whatsappConfigured()) setStatus(usedIds, 'failed', 'WhatsApp ist nicht eingerichtet');
    else if (!u?.phone) setStatus(usedIds, 'failed', 'Keine WhatsApp-Nummer hinterlegt');
    else if (!u.whatsapp_consent_at) setStatus(usedIds, 'failed', 'Keine Einwilligung für WhatsApp');
    else {
      const w = integrations().whatsapp;
      const isDigest = items.every((r) => r.type === 'digest');
      try {
        const res = isDigest
          ? await sendTemplate(u.phone, w.templateDigest || 'zweisam_tagesuebersicht', [c.body])
          : await sendTemplate(u.phone, w.templateNotify || 'zweisam_hinweis', [heading, [c.title, c.body].filter(Boolean).join(' – ')]);
        setStatus([usedIds[0]], 'sent', null, res.id);
        if (usedIds.length > 1) setStatus(usedIds.slice(1), 'sent', null, null);
      } catch (e) {
        const err = e as WhatsAppError;
        if (err.retryable && first.attempts < 3) {
          const retry = new Date(Date.now() + (first.attempts + 1) * 5 * 60000).toISOString();
          for (const id of usedIds)
            db()
              .prepare(`UPDATE deliveries SET attempts = attempts + 1, error = ?, not_before = ?, updated_at = ? WHERE id = ?`)
              .run(err.message, retry, nowIso(), id);
        } else setStatus(usedIds, 'failed', err.message || 'WhatsApp fehlgeschlagen');
      }
    }
  }
}

/** Zustellstatus aus dem WhatsApp-Webhook übernehmen. */
export function applyWhatsAppStatus(providerId: string, status: string, error: string | null) {
  const map: Record<string, string> = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed' };
  const st = map[status];
  if (!st) return;
  const row = db().prepare('SELECT d.id, d.status, n.user_id FROM deliveries d JOIN notifications n ON n.id = d.notification_id WHERE d.provider_id = ?').get(providerId) as
    | { id: string; status: string; user_id: string }
    | undefined;
  if (!row) return;
  // Reihenfolge: read > delivered > sent; failed überschreibt
  const rank: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
  if (st !== 'failed' && (rank[row.status] ?? 0) >= rank[st]) return;
  db().prepare('UPDATE deliveries SET status = ?, error = ?, updated_at = ? WHERE id = ?').run(st, error, nowIso(), row.id);
  emitTo(row.user_id, ['notifications']);
}

export function markJob(key: string): boolean {
  const r = db().prepare('INSERT OR IGNORE INTO job_marks (key, at) VALUES (?, ?)').run(key, nowIso());
  return r.changes > 0;
}

export function hasJob(key: string): boolean {
  return !!db().prepare('SELECT 1 FROM job_marks WHERE key = ?').get(key);
}
