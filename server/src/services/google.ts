/**
 * Google Kalender: OAuth (Web-Ablauf, Offline-Zugriff), Kalenderliste, Termin-Abgleich und Schreiben.
 *
 * Abgleich: je ausgewähltem Kalender werden alle Einzeltermine (Wiederholungen aufgelöst) im Fenster
 * −90 … +366 Tage geholt und ersetzt. Ein Prüfwert verhindert unnötige Aktualisierungen der Oberfläche.
 */
import { config } from '../config';
import { db, nowIso, tx } from '../db/db';
import { decryptSecret, encryptSecret, randomToken, sha256 } from '../lib/crypto';
import { integrations, householdTz } from '../lib/settings';
import { emit } from '../lib/bus';
import { notify } from './notify';
import { addDays, todayIn } from '@shared/dates';
import type { Rule } from '@shared/recurrence';

export const SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
];

export class GoogleError extends Error {
  constructor(
    message: string,
    public status = 0,
    public code: 'reauth' | 'conflict' | 'not_found' | 'rate' | 'error' = 'error',
  ) {
    super(message);
  }
}

interface AccountRow {
  user_id: string;
  email: string | null;
  refresh_token: string | null;
  access_token: string | null;
  expires_at: string | null;
  scope: string | null;
  status: 'ok' | 'reauth' | 'error';
  error: string | null;
  last_sync: string | null;
}
export interface CalRow {
  id: string;
  source: 'local' | 'google';
  owner_id: string | null;
  google_id: string | null;
  name: string;
  color: string;
  access_role: string;
  selected: number;
  partner_visibility: 'full' | 'busy' | 'hidden';
  partner_can_edit: number;
  is_default: number;
  primary_cal: number;
  sync_hash: string | null;
  removed: number;
}

export function googleConfigured() {
  const g = integrations().google;
  return !!(g.clientId && g.clientSecret);
}

export function redirectUri() {
  return `${config.publicUrl.replace(/\/$/, '')}/api/google/callback`;
}

// ---------------------------------------------------------------- OAuth

const states = new Map<string, { userId: string; exp: number }>();

export function authUrl(userId: string): string {
  const g = integrations().google;
  if (!g.clientId) throw new GoogleError('Google ist nicht eingerichtet');
  const state = randomToken(24);
  states.set(state, { userId, exp: Date.now() + 15 * 60_000 });
  for (const [k, v] of states) if (v.exp < Date.now()) states.delete(k);
  const p = new URLSearchParams({
    client_id: g.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `${config.google.authUrl}?${p}`;
}

export function takeState(state: string): string | null {
  const s = states.get(state);
  states.delete(state);
  if (!s || s.exp < Date.now()) return null;
  return s.userId;
}

async function tokenRequest(body: Record<string, string>) {
  const g = integrations().google;
  const res = await fetch(config.google.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: g.clientId ?? '', client_secret: g.clientSecret ?? '', ...body }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = (await res.json().catch(() => ({}))) as Record<string, string | number | undefined>;
  return { ok: res.ok, status: res.status, j };
}

export async function exchangeCode(userId: string, code: string) {
  const { ok, j } = await tokenRequest({ code, redirect_uri: redirectUri(), grant_type: 'authorization_code' });
  if (!ok || !j.access_token) throw new GoogleError(`Google hat die Anmeldung abgelehnt (${String(j.error ?? 'unbekannt')})`);
  const scope = String(j.scope ?? '');
  if (!scope.includes('calendar.events')) throw new GoogleError('Bitte bei Google den Zugriff auf den Kalender erlauben (Haken setzen)');
  const prev = db().prepare('SELECT * FROM cal_accounts WHERE user_id = ?').get(userId) as AccountRow | undefined;
  const refresh = (j.refresh_token as string | undefined) ?? (prev?.refresh_token ? decryptSecret(prev.refresh_token) : null);
  if (!refresh) throw new GoogleError('Google hat keinen dauerhaften Zugriff erteilt – bitte erneut verbinden');
  let email: string | null = null;
  try {
    const r = await fetch(config.google.userinfoUrl, { headers: { authorization: `Bearer ${j.access_token}` }, signal: AbortSignal.timeout(15_000) });
    if (r.ok) email = ((await r.json()) as { email?: string }).email ?? null;
  } catch {
    /* E-Mail ist nur zur Anzeige */
  }
  const exp = new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString();
  db()
    .prepare(
      `INSERT INTO cal_accounts (user_id, email, refresh_token, access_token, expires_at, scope, status, error, connected_at)
       VALUES (?, ?, ?, ?, ?, ?, 'ok', NULL, ?)
       ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, refresh_token = excluded.refresh_token, access_token = excluded.access_token,
         expires_at = excluded.expires_at, scope = excluded.scope, status = 'ok', error = NULL`,
    )
    .run(userId, email, encryptSecret(refresh), encryptSecret(String(j.access_token)), exp, scope, nowIso());
}

function account(userId: string): AccountRow | undefined {
  return db().prepare('SELECT * FROM cal_accounts WHERE user_id = ?').get(userId) as AccountRow | undefined;
}

function markReauth(userId: string, msg: string) {
  db().prepare("UPDATE cal_accounts SET status = 'reauth', error = ?, access_token = NULL WHERE user_id = ?").run(msg, userId);
  notify({
    userId,
    type: 'system',
    title: 'Google Kalender neu verbinden',
    body: msg,
    link: '/einstellungen/kalender',
    dedupe: `google:reauth:${todayIn(householdTz())}`,
  });
  emit(['calendar']);
}

async function accessToken(userId: string, force = false): Promise<string> {
  const a = account(userId);
  if (!a || !a.refresh_token) throw new GoogleError('Google Kalender ist nicht verbunden', 0, 'reauth');
  if (a.status === 'reauth') throw new GoogleError(a.error ?? 'Google Kalender neu verbinden', 0, 'reauth');
  if (!force && a.access_token && a.expires_at && Date.parse(a.expires_at) > Date.now() + 60_000) return decryptSecret(a.access_token) ?? '';
  const { ok, j, status } = await tokenRequest({ refresh_token: decryptSecret(a.refresh_token) ?? '', grant_type: 'refresh_token' });
  if (!ok) {
    if (j.error === 'invalid_grant' || status === 401) {
      markReauth(userId, 'Der Zugriff auf Google Kalender ist abgelaufen oder wurde entzogen – bitte neu verbinden.');
      throw new GoogleError('Google Kalender neu verbinden', status, 'reauth');
    }
    throw new GoogleError(`Google nicht erreichbar (${status})`, status);
  }
  const exp = new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString();
  db().prepare("UPDATE cal_accounts SET access_token = ?, expires_at = ?, status = 'ok', error = NULL WHERE user_id = ?").run(encryptSecret(String(j.access_token)), exp, userId);
  return String(j.access_token);
}

async function gfetch<T = unknown>(userId: string, path: string, init: RequestInit & { etag?: string } = {}): Promise<{ status: number; body: T | null }> {
  if (config.offline) throw new GoogleError('Server ist im Offline-Modus');
  let token = await accessToken(userId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json' };
    if (init.body) headers['content-type'] = 'application/json';
    if (init.etag) headers['if-match'] = init.etag;
    const res = await fetch(`${config.google.apiBase}${path}`, { ...init, headers, signal: AbortSignal.timeout(30_000) });
    if (res.status === 401 && attempt === 0) {
      token = await accessToken(userId, true);
      continue;
    }
    if ((res.status === 429 || res.status === 403 || res.status >= 500) && attempt < 2) {
      const text = await res.text();
      if (res.status === 403 && !/rate|quota/i.test(text)) return fail(res.status, text);
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      continue;
    }
    if (res.status === 204) return { status: 204, body: null };
    if (!res.ok) return fail(res.status, await res.text());
    return { status: res.status, body: (await res.json()) as T };
  }
  throw new GoogleError('Google antwortet gerade nicht – bitte später erneut versuchen', 503, 'rate');

  function fail(status: number, text: string): never {
    if (status === 412) throw new GoogleError('Termin wurde inzwischen in Google geändert', status, 'conflict');
    if (status === 404 || status === 410) throw new GoogleError('Termin gibt es in Google nicht mehr', status, 'not_found');
    if (status === 403) throw new GoogleError('Keine Schreibrechte für diesen Google-Kalender', status);
    let msg = '';
    try {
      msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? '';
    } catch {
      /* kein JSON */
    }
    throw new GoogleError(`Google-Fehler ${status}${msg ? `: ${msg.slice(0, 160)}` : ''}`, status);
  }
}

export async function revoke(userId: string) {
  const a = account(userId);
  if (a?.refresh_token && !config.offline) {
    try {
      await fetch(`${config.google.revokeUrl}?token=${encodeURIComponent(decryptSecret(a.refresh_token) ?? '')}`, {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      /* Entzug auch ohne Rückmeldung lokal durchführen */
    }
  }
  tx(() => {
    const cals = db().prepare("SELECT id FROM calendars WHERE source = 'google' AND owner_id = ?").all(userId) as Array<{ id: string }>;
    for (const c of cals) db().prepare('DELETE FROM cal_events WHERE calendar_id = ?').run(c.id);
    db().prepare("DELETE FROM calendars WHERE source = 'google' AND owner_id = ?").run(userId);
    db().prepare('DELETE FROM cal_accounts WHERE user_id = ?').run(userId);
  })();
}

// ---------------------------------------------------------------- Kalenderliste

export const calId = (userId: string, googleId: string) => `g${sha256(`${userId}:${googleId}`).slice(0, 23)}`;

interface GCalListItem {
  id: string;
  summary?: string;
  summaryOverride?: string;
  backgroundColor?: string;
  accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
  primary?: boolean;
  selected?: boolean;
  deleted?: boolean;
}

export async function syncCalendarList(userId: string) {
  const items: GCalListItem[] = [];
  let page: string | undefined;
  do {
    const q = new URLSearchParams({ maxResults: '250', ...(page ? { pageToken: page } : {}) });
    const r = await gfetch<{ items?: GCalListItem[]; nextPageToken?: string }>(userId, `/calendar/v3/users/me/calendarList?${q}`);
    items.push(...(r.body?.items ?? []));
    page = r.body?.nextPageToken;
  } while (page);
  tx(() => {
    const seen = new Set<string>();
    const hasDefault = !!db().prepare("SELECT 1 FROM calendars WHERE owner_id = ? AND is_default = 1 AND removed = 0").get(userId);
    const personColor = (db().prepare('SELECT color FROM users WHERE id = ?').get(userId) as { color: string } | undefined)?.color ?? '#4f7cff';
    for (const it of items) {
      if (it.deleted) continue;
      const id = calId(userId, it.id);
      seen.add(id);
      // Hauptkalender in der Personenfarbe (wie die eigenen Termine), weitere Kalender in ihrer Google-Farbe
      const color = it.primary || !/^#[0-9a-fA-F]{6}$/.test(it.backgroundColor ?? '') ? personColor : it.backgroundColor!;
      const exists = db().prepare('SELECT id FROM calendars WHERE id = ?').get(id);
      if (exists)
        db()
          .prepare('UPDATE calendars SET name = ?, access_role = ?, primary_cal = ?, removed = 0 WHERE id = ?')
          .run(it.summaryOverride || it.summary || it.id, it.accessRole, it.primary ? 1 : 0, id);
      else
        db()
          .prepare(
            `INSERT INTO calendars (id, source, owner_id, google_id, name, color, access_role, selected, partner_visibility, partner_can_edit, is_default, primary_cal)
             VALUES (?, 'google', ?, ?, ?, ?, ?, ?, 'full', 0, ?, ?)`,
          )
          .run(
            id,
            userId,
            it.id,
            it.summaryOverride || it.summary || it.id,
            color,
            it.accessRole,
            it.primary || it.selected ? 1 : 0,
            it.primary && !hasDefault ? 1 : 0,
            it.primary ? 1 : 0,
          );
    }
    const mine = db().prepare("SELECT id FROM calendars WHERE source = 'google' AND owner_id = ?").all(userId) as Array<{ id: string }>;
    for (const c of mine)
      if (!seen.has(c.id)) {
        db().prepare('UPDATE calendars SET removed = 1, selected = 0, is_default = 0 WHERE id = ?').run(c.id);
        db().prepare('DELETE FROM cal_events WHERE calendar_id = ?').run(c.id);
      }
  })();
}

// ---------------------------------------------------------------- Termine

export interface GEvent {
  id: string;
  status?: string;
  etag?: string;
  iCalUID?: string;
  recurringEventId?: string;
  originalStartTime?: { date?: string; dateTime?: string };
  summary?: string;
  location?: string;
  description?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
  visibility?: string;
  reminders?: { useDefault?: boolean; overrides?: Array<{ method: string; minutes: number }> };
  htmlLink?: string;
  recurrence?: string[];
  created?: string;
  creator?: { email?: string; displayName?: string; self?: boolean };
}

function eventRow(cal: CalRow, e: GEvent) {
  const allDay = !!e.start?.date;
  const start = allDay ? e.start!.date! : new Date(e.start?.dateTime ?? 0).toISOString();
  const end = allDay ? (e.end?.date ?? addDays(e.start!.date!, 1)) : new Date(e.end?.dateTime ?? e.start?.dateTime ?? 0).toISOString();
  const rem = e.reminders?.useDefault ? null : (e.reminders?.overrides ?? []).map((o) => o.minutes);
  return {
    key: `g:${cal.id}:${e.id}`,
    calendar_id: cal.id,
    google_id: e.id,
    ical_uid: e.iCalUID ?? null,
    recurring_event_id: e.recurringEventId ?? null,
    original_start: e.originalStartTime?.dateTime ?? e.originalStartTime?.date ?? null,
    title: e.summary ?? '',
    location: e.location ?? null,
    description: e.description?.slice(0, 5000) ?? null,
    all_day: allDay ? 1 : 0,
    start,
    end,
    visibility: e.visibility ?? null,
    reminders: rem ? JSON.stringify(rem) : null,
    html_link: e.htmlLink ?? null,
    etag: e.etag ?? null,
    creator: e.creator?.email || e.creator?.displayName ? JSON.stringify({ email: e.creator.email ?? null, name: e.creator.displayName ?? null, at: e.created ?? null }) : null,
  };
}

function upsertEvent(row: ReturnType<typeof eventRow>) {
  db()
    .prepare(
      `INSERT OR REPLACE INTO cal_events (key, calendar_id, google_id, ical_uid, recurring_event_id, original_start, title, location, description, all_day, start, end, visibility, reminders, html_link, etag, creator)
       VALUES (@key, @calendar_id, @google_id, @ical_uid, @recurring_event_id, @original_start, @title, @location, @description, @all_day, @start, @end, @visibility, @reminders, @html_link, @etag, @creator)`,
    )
    .run(row);
}

export function syncWindow() {
  const today = todayIn(householdTz());
  return { from: addDays(today, -90), to: addDays(today, 366) };
}

/** Termine eines Kalenders abgleichen. Rückgabe: true = etwas hat sich geändert. */
export async function syncCalendarEvents(cal: CalRow): Promise<boolean> {
  if (!cal.owner_id || !cal.google_id || cal.access_role === 'freeBusyReader') return false;
  const w = syncWindow();
  const events: GEvent[] = [];
  let page: string | undefined;
  let guard = 0;
  do {
    const q = new URLSearchParams({
      singleEvents: 'true',
      showDeleted: 'false',
      maxResults: '2500',
      timeMin: new Date(`${w.from}T00:00:00Z`).toISOString(),
      timeMax: new Date(`${w.to}T00:00:00Z`).toISOString(),
      ...(page ? { pageToken: page } : {}),
    });
    const r = await gfetch<{ items?: GEvent[]; nextPageToken?: string }>(cal.owner_id, `/calendar/v3/calendars/${encodeURIComponent(cal.google_id)}/events?${q}`);
    events.push(...(r.body?.items ?? []).filter((e) => e.status !== 'cancelled' && (e.start?.date || e.start?.dateTime)));
    page = r.body?.nextPageToken;
  } while (page && ++guard < 20);
  const rows = events.map((e) => eventRow(cal, e));
  const hash = sha256(JSON.stringify(rows.map((r) => [r.key, r.etag, r.start, r.end, r.title])));
  if (hash === cal.sync_hash) return false;
  tx(() => {
    db().prepare('DELETE FROM cal_events WHERE calendar_id = ?').run(cal.id);
    for (const r of rows) upsertEvent(r);
    db().prepare('UPDATE calendars SET sync_hash = ? WHERE id = ?').run(hash, cal.id);
  })();
  return true;
}

/** Ein Konto vollständig abgleichen (Kalenderliste + ausgewählte Kalender). */
export async function syncAccount(userId: string): Promise<{ changed: boolean; error?: string }> {
  const a = account(userId);
  if (!a || a.status === 'reauth') return { changed: false, error: a?.error ?? undefined };
  let changed = false;
  try {
    await syncCalendarList(userId);
    const cals = db().prepare("SELECT * FROM calendars WHERE source = 'google' AND owner_id = ? AND selected = 1 AND removed = 0").all(userId) as CalRow[];
    for (const c of cals) if (await syncCalendarEvents(c)) changed = true;
    // Abgewählte Kalender: Termine entfernen
    const off = db().prepare("SELECT id FROM calendars WHERE source = 'google' AND owner_id = ? AND selected = 0").all(userId) as Array<{ id: string }>;
    for (const c of off) {
      const r = db().prepare('DELETE FROM cal_events WHERE calendar_id = ?').run(c.id);
      if (r.changes) {
        changed = true;
        db().prepare('UPDATE calendars SET sync_hash = NULL WHERE id = ?').run(c.id);
      }
    }
    db().prepare("UPDATE cal_accounts SET last_sync = ?, status = 'ok', error = NULL WHERE user_id = ?").run(nowIso(), userId);
  } catch (e) {
    const msg = e instanceof GoogleError ? e.message : 'Abgleich fehlgeschlagen';
    if (!(e instanceof GoogleError && e.code === 'reauth')) db().prepare("UPDATE cal_accounts SET status = 'error', error = ? WHERE user_id = ?").run(msg, userId);
    return { changed, error: msg };
  }
  if (changed) emit(['calendar']);
  return { changed };
}

export async function syncAll() {
  const users = db().prepare("SELECT user_id FROM cal_accounts WHERE status <> 'reauth'").all() as Array<{ user_id: string }>;
  for (const u of users) await syncAccount(u.user_id);
}

// ---------------------------------------------------------------- Schreiben

const BYDAY = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const FREQ = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' } as const;

export function ruleToRRule(rule: Rule, allDay: boolean): string {
  const p = [`FREQ=${FREQ[rule.freq]}`];
  if (rule.interval > 1) p.push(`INTERVAL=${rule.interval}`);
  if (rule.freq === 'week' && rule.weekdays?.length) p.push(`BYDAY=${rule.weekdays.map((d) => BYDAY[d - 1]).join(',')}`);
  if (rule.freq === 'month' && rule.monthMode === 'nth' && rule.nth && rule.nthWeekday) p.push(`BYDAY=${rule.nth}${BYDAY[rule.nthWeekday - 1]}`);
  if (rule.until) p.push(`UNTIL=${rule.until.replace(/-/g, '')}${allDay ? '' : 'T235959Z'}`);
  else if (rule.count) p.push(`COUNT=${rule.count}`);
  return `RRULE:${p.join(';')}`;
}

/** RRULE → Regel (nur die Formen, die die App selbst bearbeiten kann; sonst null). */
export function rruleToRule(lines: string[] | undefined, start: string): Rule | null {
  const line = lines?.find((l) => l.startsWith('RRULE:'));
  if (!line || lines!.some((l) => l.startsWith('RDATE') || l.startsWith('EXRULE'))) return null;
  const kv = Object.fromEntries(line.slice(6).split(';').map((s) => s.split('=') as [string, string]));
  const freq = (Object.entries(FREQ).find(([, v]) => v === kv.FREQ)?.[0] ?? null) as Rule['freq'] | null;
  if (!freq) return null;
  const allowed = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'UNTIL', 'COUNT', 'WKST', 'BYMONTHDAY', 'BYMONTH']);
  if (Object.keys(kv).some((k) => !allowed.has(k))) return null;
  const rule: Rule = { freq, interval: Number(kv.INTERVAL || 1), start };
  if (kv.BYDAY) {
    if (freq === 'week') {
      const days = kv.BYDAY.split(',').map((d) => BYDAY.indexOf(d) + 1);
      if (days.some((d) => d < 1)) return null;
      rule.weekdays = days;
    } else if (freq === 'month') {
      const m = kv.BYDAY.match(/^(-?\d)([A-Z]{2})$/);
      if (!m) return null;
      rule.monthMode = 'nth';
      rule.nth = Number(m[1]);
      rule.nthWeekday = BYDAY.indexOf(m[2]) + 1;
    } else return null;
  } else if (freq === 'month') rule.monthMode = 'day';
  if (kv.UNTIL) rule.until = `${kv.UNTIL.slice(0, 4)}-${kv.UNTIL.slice(4, 6)}-${kv.UNTIL.slice(6, 8)}`;
  if (kv.COUNT) rule.count = Number(kv.COUNT);
  return rule;
}

export interface EventInput {
  title: string;
  location?: string | null;
  description?: string | null;
  allDay: boolean;
  startDate: string;
  startTime?: string | null;
  endDate: string;
  endTime?: string | null;
  tz: string;
  rule?: Rule | null;
  reminders?: number[] | null;
  private?: boolean;
}

export function toGoogleBody(e: EventInput, withRecurrence: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    summary: e.title,
    location: e.location ?? '',
    description: e.description ?? '',
    start: e.allDay ? { date: e.startDate } : { dateTime: `${e.startDate}T${e.startTime}:00`, timeZone: e.tz },
    // Ganztägig: Google erwartet das Ende exklusiv
    end: e.allDay ? { date: addDays(e.endDate, 1) } : { dateTime: `${e.endDate}T${e.endTime}:00`, timeZone: e.tz },
    reminders: e.reminders ? { useDefault: false, overrides: e.reminders.slice(0, 5).map((m) => ({ method: 'popup', minutes: m })) } : { useDefault: true },
    visibility: e.private ? 'private' : 'default',
  };
  if (withRecurrence) body.recurrence = e.rule ? [ruleToRRule(e.rule, e.allDay)] : [];
  return body;
}

export async function createEvent(cal: CalRow, e: EventInput) {
  const r = await gfetch<GEvent>(cal.owner_id!, `/calendar/v3/calendars/${encodeURIComponent(cal.google_id!)}/events`, {
    method: 'POST',
    body: JSON.stringify(toGoogleBody(e, true)),
  });
  await afterWrite(cal);
  return r.body;
}

export async function getEvent(cal: CalRow, googleId: string) {
  const r = await gfetch<GEvent>(cal.owner_id!, `/calendar/v3/calendars/${encodeURIComponent(cal.google_id!)}/events/${encodeURIComponent(googleId)}`);
  return r.body;
}

export async function patchEvent(cal: CalRow, googleId: string, body: Record<string, unknown>, etag?: string | null) {
  await gfetch<GEvent>(cal.owner_id!, `/calendar/v3/calendars/${encodeURIComponent(cal.google_id!)}/events/${encodeURIComponent(googleId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
    etag: etag ?? undefined,
  });
  await afterWrite(cal);
}

export async function deleteEvent(cal: CalRow, googleId: string, etag?: string | null) {
  try {
    await gfetch(cal.owner_id!, `/calendar/v3/calendars/${encodeURIComponent(cal.google_id!)}/events/${encodeURIComponent(googleId)}`, {
      method: 'DELETE',
      etag: etag ?? undefined,
    });
  } catch (e) {
    // bereits gelöscht → Ziel erreicht
    if (!(e instanceof GoogleError && e.code === 'not_found')) throw e;
  }
  await afterWrite(cal);
}

async function afterWrite(cal: CalRow) {
  const fresh = db().prepare('SELECT * FROM calendars WHERE id = ?').get(cal.id) as CalRow;
  await syncCalendarEvents({ ...fresh, sync_hash: null }).catch(() => undefined);
  emit(['calendar']);
}
