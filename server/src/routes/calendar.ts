import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, json, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import {
  actor,
  auth,
  badRequest,
  conflict,
  forbidden,
  notFound,
  parse,
  requireSensitive,
  requireUser,
  unavailable,
  zColor,
  zDate,
  zId,
  zRule,
  zTime,
} from '../lib/http';
import { eventCreated } from '../services/activity';
import { isMember, memberIds, memberName } from '../lib/auth';
import { householdTz } from '../lib/settings';
import { logActivity } from '../lib/activity';
import { assertFile, setFilePrivacy } from '../lib/files';
import {
  GoogleError,
  authUrl,
  createEvent,
  deleteEvent,
  exchangeCode,
  getEvent,
  googleConfigured,
  patchEvent,
  redirectUri,
  revoke,
  rruleToRule,
  syncAccount,
  takeState,
  toGoogleBody,
  type CalRow,
  type EventInput,
} from '../services/google';
import { addDays, diffDays, fmtDate, isValidTimeZone, zonedParts, zonedToUtc } from '@shared/dates';
import { occurrences, validateRule, type Rule } from '@shared/recurrence';
import type { CalEvent, CalendarAccount, CalendarInfo } from '@shared/types';

// ---------------------------------------------------------------- Sicht (wer schaut?)

export interface Viewer {
  userId: string | null;
  wall: boolean;
  elevated: Set<string>;
  wallPrivate: 'busy' | 'hidden' | 'show';
}

export function viewerOf(req: FastifyRequest): Viewer {
  const a = auth(req);
  return {
    userId: a.acting,
    wall: a.kind === 'wall',
    elevated: a.elevated,
    wallPrivate: (a.wall?.privateVisibility as Viewer['wallPrivate']) ?? 'busy',
  };
}

export const userViewer = (userId: string): Viewer => ({ userId, wall: false, elevated: new Set(), wallPrivate: 'busy' });

type Mode = 'full' | 'busy' | 'hidden';

function modeFor(v: Viewer, ownerId: string | null, calVis: Mode, evPrivate: boolean): Mode {
  if (ownerId && v.userId === ownerId && (!v.wall || v.elevated.has(ownerId))) return 'full';
  if (!ownerId) return 'full';
  if (calVis === 'hidden') return 'hidden';
  if (evPrivate) {
    if (v.wall) return v.wallPrivate === 'show' ? calVis : v.wallPrivate === 'hidden' ? 'hidden' : 'busy';
    return 'busy';
  }
  return calVis;
}

// ---------------------------------------------------------------- Zeilen

interface LocalRow {
  id: string;
  title: string;
  location: string | null;
  description: string | null;
  all_day: number;
  start_date: string;
  start_time: string | null;
  end_date: string;
  end_time: string | null;
  tz: string;
  rule: string | null;
  exdates: string;
  series_id: string | null;
  original_date: string | null;
  responsible: string | null;
  private: number;
  owner_id: string | null;
  reminders: string | null;
  created_by: string | null;
  created_at: string;
  version: number;
  deleted_at: string | null;
  color: string | null;
  category: string | null;
  photo_file: string | null;
}
interface GRow {
  key: string;
  calendar_id: string;
  google_id: string;
  ical_uid: string | null;
  recurring_event_id: string | null;
  original_start: string | null;
  title: string | null;
  location: string | null;
  description: string | null;
  all_day: number;
  start: string;
  end: string;
  visibility: string | null;
  reminders: string | null;
  html_link: string | null;
  etag: string | null;
  creator: string | null;
}

function calendars(): CalRow[] {
  return db().prepare('SELECT * FROM calendars WHERE removed = 0').all() as CalRow[];
}
function calendar(id: string): CalRow | undefined {
  return db().prepare('SELECT * FROM calendars WHERE id = ? AND removed = 0').get(id) as CalRow | undefined;
}

function googleWritable(cal: CalRow, by: string | null): boolean {
  if (cal.source !== 'google' || !['owner', 'writer'].includes(cal.access_role) || !by) return false;
  return by === cal.owner_id || (!!cal.partner_can_edit && isMember(by));
}

function calInfo(c: CalRow, v: Viewer): CalendarInfo {
  return {
    id: c.id,
    source: c.source,
    ownerId: c.owner_id,
    name: c.name,
    color: c.color,
    accessRole: c.access_role as CalendarInfo['accessRole'],
    selected: !!c.selected,
    partnerVisibility: c.partner_visibility,
    partnerCanEdit: !!c.partner_can_edit,
    isDefault: !!c.is_default,
    writable: c.source === 'local' || googleWritable(c, v.userId),
  };
}

// ---------------------------------------------------------------- Lokale Termine auflösen

function localTimes(r: LocalRow, date: string): { start: string; end: string } {
  const spanDays = diffDays(r.start_date, r.end_date);
  if (r.all_day) return { start: date, end: addDays(date, spanDays + 1) };
  const s = zonedToUtc(date, r.start_time ?? '00:00', r.tz);
  const e = zonedToUtc(addDays(date, spanDays), r.end_time ?? r.start_time ?? '00:00', r.tz);
  return { start: s.toISOString(), end: (e.getTime() < s.getTime() ? s : e).toISOString() };
}

/** Wer hat den Termin angelegt? Person im Haushalt, sonst nur der Name (z. B. eine Einladung in Google) */
function creatorOf(userId: string | null, name: string | null, at: string | null): CalEvent['creator'] {
  if (userId && !isMember(userId)) return { userId: null, name: memberName(userId) || name, at };
  return userId || name ? { userId, name, at } : null;
}

function localDto(r: LocalRow, date: string, seriesBase: LocalRow | null, v: Viewer): CalEvent | null {
  const mode = modeFor(v, r.private ? r.owner_id : null, 'full', !!r.private);
  if (mode === 'hidden') return null;
  const t = localTimes(r, r.series_id ? r.start_date : date);
  const isSeries = !!(seriesBase?.rule || r.rule);
  const key = seriesBase ? `l:${seriesBase.id}:${r.series_id ? r.original_date : date}` : `l:${r.id}`;
  const members = memberIds();
  const persons = r.responsible === 'both' ? members : r.responsible ? [r.responsible] : r.private && r.owner_id ? [r.owner_id] : [];
  const busy = mode === 'busy';
  return {
    key,
    calendarId: 'local',
    source: 'local',
    ownerId: r.private ? r.owner_id : null,
    persons,
    title: busy ? 'Beschäftigt' : r.title,
    location: busy ? null : r.location,
    description: busy ? null : r.description,
    allDay: !!r.all_day,
    start: t.start,
    end: t.end,
    recurring: isSeries,
    seriesId: seriesBase?.id ?? null,
    rule: seriesBase ? json<Rule | null>(seriesBase.rule, null) : null,
    reminders: json<number[] | null>(r.reminders, null),
    busyOnly: busy,
    private: !!r.private,
    writable: !busy,
    htmlLink: null,
    responsible: (r.responsible as CalEvent['responsible']) ?? null,
    color: busy ? null : r.color ?? seriesBase?.color ?? null,
    category: busy ? null : r.category ?? seriesBase?.category ?? null,
    photo: busy ? null : (seriesBase ?? r).photo_file ?? null,
    creator: busy ? null : creatorOf((seriesBase ?? r).created_by, null, (seriesBase ?? r).created_at),
  };
}

function overlaps(e: { start: string; end: string; allDay: boolean }, fromUtc: number, toUtc: number, from: string, to: string) {
  if (e.allDay) return e.start <= to && e.end > from;
  return Date.parse(e.start) < toUtc && Date.parse(e.end) > fromUtc;
}

function localEvents(v: Viewer, from: string, to: string, fromUtc: number, toUtc: number): CalEvent[] {
  const out: CalEvent[] = [];
  const rows = db()
    .prepare('SELECT * FROM local_events WHERE deleted_at IS NULL AND series_id IS NULL AND (rule IS NOT NULL OR (start_date <= ? AND end_date >= ?))')
    .all(addDays(to, 1), addDays(from, -1)) as LocalRow[];
  for (const r of rows) {
    if (!r.rule) {
      const e = localDto(r, r.start_date, null, v);
      if (e && overlaps(e, fromUtc, toUtc, from, to)) out.push(e);
      continue;
    }
    const rule = json<Rule>(r.rule, null as unknown as Rule);
    const span = diffDays(r.start_date, r.end_date);
    const ex = new Set(json<string[]>(r.exdates, []));
    const overrides = db().prepare('SELECT * FROM local_events WHERE series_id = ? AND deleted_at IS NULL').all(r.id) as LocalRow[];
    const ovByDate = new Map(overrides.map((o) => [o.original_date!, o]));
    for (const d of occurrences(rule, addDays(from, -span - 1), addDays(to, 1), 2000)) {
      const ov = ovByDate.get(d);
      if (ov) continue;
      if (ex.has(d)) continue;
      const e = localDto(r, d, r, v);
      if (e && overlaps(e, fromUtc, toUtc, from, to)) out.push(e);
    }
    for (const ov of overrides) {
      const e = localDto(ov, ov.start_date, r, v);
      if (e && overlaps(e, fromUtc, toUtc, from, to)) out.push(e);
    }
  }
  return out;
}

// ---------------------------------------------------------------- Google-Termine + Zusammenführen

function googleEvents(v: Viewer, from: string, to: string, fromUtc: number, toUtc: number): CalEvent[] {
  const cals = new Map(calendars().filter((c) => c.source === 'google' && c.selected).map((c) => [c.id, c]));
  if (!cals.size) return [];
  const rows = db()
    .prepare('SELECT * FROM cal_events WHERE start <= ? AND end >= ? ORDER BY start')
    .all(`${addDays(to, 1)}T23:59:59Z`, addDays(from, -1)) as GRow[];
  const groups = new Map<string, Array<{ e: CalEvent; mode: Mode }>>();
  const tags = new Map(
    (db().prepare('SELECT google_id, color, category, photo, created_by FROM event_tags').all() as Array<{ google_id: string; color: string | null; category: string | null; photo: string | null; created_by: string | null }>).map((t) => [t.google_id, t]),
  );
  // Google-Konto (E-Mail) → Person im Haushalt
  const byMail = new Map(
    (db().prepare('SELECT user_id, email FROM cal_accounts WHERE email IS NOT NULL').all() as Array<{ user_id: string; email: string }>).map((a) => [a.email.toLowerCase(), a.user_id]),
  );
  for (const r of rows) {
    const cal = cals.get(r.calendar_id);
    if (!cal) continue;
    const priv = r.visibility === 'private' || r.visibility === 'confidential';
    const mode = modeFor(v, cal.owner_id, cal.partner_visibility, priv);
    if (mode === 'hidden') continue;
    const busy = mode === 'busy';
    const e: CalEvent = {
      key: r.key,
      calendarId: cal.id,
      source: 'google',
      ownerId: cal.owner_id,
      persons: cal.owner_id ? [cal.owner_id] : [],
      title: busy ? 'Beschäftigt' : r.title || '(ohne Titel)',
      location: busy ? null : r.location,
      description: busy ? null : r.description,
      allDay: !!r.all_day,
      start: r.start,
      end: r.end,
      recurring: !!r.recurring_event_id,
      seriesId: r.recurring_event_id,
      rule: null,
      reminders: json<number[] | null>(r.reminders, null),
      busyOnly: busy,
      private: priv,
      writable: !busy && googleWritable(cal, v.userId),
      htmlLink: busy ? null : r.html_link,
      responsible: null,
      color: busy ? null : (tags.get(r.google_id)?.color ?? tags.get(r.recurring_event_id ?? '')?.color ?? null),
      category: busy ? null : (tags.get(r.google_id)?.category ?? tags.get(r.recurring_event_id ?? '')?.category ?? null),
      photo: busy ? null : (tags.get(r.google_id)?.photo ?? tags.get(r.recurring_event_id ?? '')?.photo ?? null),
      creator: busy ? null : googleCreator(r),
    };
    if (!overlaps(e, fromUtc, toUtc, from, to)) continue;
    // Gleicher Termin in beiden Kalendern (Einladung, geteilter Kalender) → einmal anzeigen, beide Personen
    const dk = r.ical_uid ? `${r.ical_uid}|${r.start}` : r.key;
    const g = groups.get(dk) ?? [];
    g.push({ e, mode });
    groups.set(dk, g);
  }
  const out: CalEvent[] = [];
  for (const g of groups.values()) {
    g.sort((a, b) => score(b) - score(a));
    const best = { ...g[0].e };
    best.persons = [...new Set(g.flatMap((x) => x.e.persons))];
    out.push(best);
  }
  return out;

  function googleCreator(r: GRow): CalEvent['creator'] {
    const c = json<{ email?: string | null; name?: string | null; at?: string | null } | null>(r.creator, null);
    // in der App angelegt → wissen wir genau, sonst über die Google-Adresse
    const uid = tags.get(r.google_id)?.created_by ?? tags.get(r.recurring_event_id ?? '')?.created_by ?? byMail.get(c?.email?.toLowerCase() ?? '') ?? null;
    return creatorOf(uid, c?.name || c?.email || null, c?.at ?? null);
  }

  function score(x: { e: CalEvent; mode: Mode }) {
    return (x.mode === 'full' ? 4 : 0) + (x.e.writable ? 2 : 0) + (x.e.ownerId === v.userId ? 1 : 0);
  }
}

export function eventsBetween(v: Viewer, from: string, to: string): CalEvent[] {
  const tz = householdTz();
  const fromUtc = zonedToUtc(from, '00:00', tz).getTime();
  const toUtc = zonedToUtc(addDays(to, 1), '00:00', tz).getTime();
  const list = [...localEvents(v, from, to, fromUtc, toUtc), ...googleEvents(v, from, to, fromUtc, toUtc)];
  return list.sort((a, b) => sortKey(a, tz).localeCompare(sortKey(b, tz)) || a.title.localeCompare(b.title));
}

function sortKey(e: CalEvent, tz: string) {
  if (e.allDay) return `${e.start}T00`;
  const p = zonedParts(e.start, tz);
  return `${p.date}T${p.time}`;
}

// ---------------------------------------------------------------- Eingaben

const zReminders = z.array(z.number().int().min(0).max(40320)).max(5).nullable().optional();
const zEvent = z.object({
  calendarId: z.string().min(1).max(64).default('local'),
  title: z.string().trim().min(1, 'Titel fehlt').max(200),
  location: z.string().trim().max(300).nullable().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  allDay: z.boolean().default(false),
  startDate: zDate,
  startTime: zTime.nullable().optional(),
  endDate: zDate.optional(),
  endTime: zTime.nullable().optional(),
  tz: z.string().max(64).optional(),
  rule: zRule.nullable().optional(),
  reminders: zReminders,
  private: z.boolean().optional(),
  responsible: z.union([zId, z.literal('both')]).nullable().optional(),
  color: zColor.nullable().optional(),
  category: z.string().trim().max(40).nullable().optional(),
  photo: zId.nullable().optional(),
});
type EventBody = z.infer<typeof zEvent>;

function normalize(b: EventBody): EventInput & { responsible: string | null; calendarId: string; color: string | null; category: string | null } {
  const tz = b.tz && isValidTimeZone(b.tz) ? b.tz : householdTz();
  const endDate = b.endDate ?? b.startDate;
  if (endDate < b.startDate) throw badRequest('Ende liegt vor dem Beginn');
  if (!b.allDay) {
    if (!b.startTime) throw badRequest('Uhrzeit für den Beginn fehlt');
    const endTime = b.endTime ?? b.startTime;
    if (endDate === b.startDate && endTime < b.startTime) throw badRequest('Ende liegt vor dem Beginn');
  }
  if (b.rule) {
    const err = validateRule({ ...(b.rule as Rule), start: b.startDate });
    if (err) throw badRequest(err);
  }
  if (b.responsible && b.responsible !== 'both' && !isMember(b.responsible)) throw badRequest('Unbekannte Person');
  return {
    calendarId: b.calendarId,
    title: b.title,
    location: b.location ?? null,
    description: b.description ?? null,
    allDay: b.allDay,
    startDate: b.startDate,
    startTime: b.allDay ? null : b.startTime!,
    endDate,
    endTime: b.allDay ? null : (b.endTime ?? b.startTime!),
    tz,
    rule: b.rule ? ({ ...(b.rule as Rule), start: b.startDate } as Rule) : null,
    reminders: b.reminders ?? null,
    private: !!b.private,
    responsible: b.responsible ?? null,
    color: b.color ?? null,
    category: b.category ?? null,
  };
}

const zKey = z.object({ key: z.string().regex(/^[lg]:[A-Za-z0-9_@.:-]{3,400}$/, 'ungültiger Termin') });

function parseLocalKey(key: string): { id: string; date: string | null } {
  const [, id, date] = key.split(':');
  return { id, date: date ?? null };
}
function parseGoogleKey(key: string): { calId: string; googleId: string } {
  const rest = key.slice(2);
  const i = rest.indexOf(':');
  return { calId: rest.slice(0, i), googleId: rest.slice(i + 1) };
}

function getLocal(id: string): LocalRow | undefined {
  return db().prepare('SELECT * FROM local_events WHERE id = ?').get(id) as LocalRow | undefined;
}

function googleErr(e: unknown): never {
  if (e instanceof GoogleError) {
    if (e.code === 'conflict') throw conflict(e.message);
    if (e.code === 'not_found') throw notFound(e.message);
    if (e.code === 'reauth') throw forbidden(e.message, 'google_reauth');
    throw unavailable(e.message, 'google_error');
  }
  throw e;
}

function insertLocal(id: string, n: ReturnType<typeof normalize>, by: string | null, extra: { seriesId?: string; originalDate?: string } = {}) {
  const now = nowIso();
  db()
    .prepare(
      `INSERT INTO local_events (id, title, location, description, all_day, start_date, start_time, end_date, end_time, tz, rule, exdates, series_id, original_date,
        responsible, private, owner_id, reminders, created_by, created_at, updated_at, color, category)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      n.title,
      n.location,
      n.description,
      n.allDay ? 1 : 0,
      n.startDate,
      n.startTime,
      n.endDate,
      n.endTime,
      n.tz,
      extra.seriesId ? null : n.rule ? JSON.stringify(n.rule) : null,
      extra.seriesId ?? null,
      extra.originalDate ?? null,
      n.responsible,
      n.private ? 1 : 0,
      n.private ? by : null,
      n.reminders ? JSON.stringify(n.reminders) : null,
      by,
      now,
      now,
      n.color,
      n.category,
    );
}

/** Farbe/Kategorie für Google-Termine (bleibt nur in der App, Google kennt sie nicht) */
/** Foto am Termin: lokal am Termin (bei Serien an der Serie), Google über event_tags */
function setEventPhoto(key: string, photo: string | null, owner: string | null, priv: boolean) {
  if (photo) {
    assertFile(photo);
    setFilePrivacy(photo, owner, priv);
  }
  if (key.startsWith('l:')) {
    db().prepare('UPDATE local_events SET photo_file = ? WHERE id = ?').run(photo, parseLocalKey(key).id);
    return;
  }
  const { googleId } = parseGoogleKey(key);
  db()
    .prepare('INSERT INTO event_tags (google_id, photo) VALUES (?, ?) ON CONFLICT(google_id) DO UPDATE SET photo = excluded.photo')
    .run(googleId, photo);
}

function setTags(googleId: string, color: string | null, category: string | null) {
  const cur = db().prepare('SELECT photo, created_by FROM event_tags WHERE google_id = ?').get(googleId) as { photo: string | null; created_by: string | null } | undefined;
  if (!color && !category && !cur?.photo && !cur?.created_by) db().prepare('DELETE FROM event_tags WHERE google_id = ?').run(googleId);
  else
    db()
      .prepare('INSERT INTO event_tags (google_id, color, category) VALUES (?, ?, ?) ON CONFLICT(google_id) DO UPDATE SET color = excluded.color, category = excluded.category')
      .run(googleId, color, category);
}

// ---------------------------------------------------------------- Routen

export async function calendarRoutes(app: FastifyInstance) {
  app.get('/api/calendar', async (req) => {
    auth(req);
    const v = viewerOf(req);
    const cals = calendars()
      .filter((c) => c.source === 'local' || c.owner_id === v.userId || c.partner_visibility !== 'hidden')
      .map((c) => calInfo(c, v));
    const accounts = (db().prepare('SELECT user_id, email, status, error, last_sync FROM cal_accounts').all() as Array<{
      user_id: string;
      email: string | null;
      status: CalendarAccount['status'];
      error: string | null;
      last_sync: string | null;
    }>).map((a) => ({ userId: a.user_id, email: a.user_id === v.userId ? a.email : null, status: a.status, error: a.error, lastSync: a.last_sync }));
    return { calendars: cals, accounts, google: { configured: googleConfigured(), redirectUri: redirectUri() } };
  });

  app.patch('/api/calendar/calendars/:id', async (req) => {
    auth(req);
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    const b = parse(
      z.object({
        name: z.string().trim().min(1).max(60).optional(),
        color: zColor.optional(),
        selected: z.boolean().optional(),
        partnerVisibility: z.enum(['full', 'busy', 'hidden']).optional(),
        partnerCanEdit: z.boolean().optional(),
        isDefault: z.boolean().optional(),
      }),
      req.body,
    );
    const c = calendar(id);
    if (!c) throw notFound();
    if (c.source === 'local') {
      requireSensitive(req, 'settings');
      db().prepare('UPDATE calendars SET name = ?, color = ? WHERE id = ?').run(b.name ?? c.name, b.color ?? c.color, id);
    } else {
      const me = auth(req).kind === 'user' ? requireUser(req) : requireSensitive(req, 'private');
      if (me !== c.owner_id) throw forbidden('Nur die Person, der der Kalender gehört, kann ihn einstellen');
      tx(() => {
        if (b.isDefault) db().prepare('UPDATE calendars SET is_default = 0 WHERE owner_id = ?').run(c.owner_id);
        db()
          .prepare('UPDATE calendars SET color = ?, selected = ?, partner_visibility = ?, partner_can_edit = ?, is_default = ? WHERE id = ?')
          .run(
            b.color ?? c.color,
            b.selected === undefined ? c.selected : b.selected ? 1 : 0,
            b.partnerVisibility ?? c.partner_visibility,
            b.partnerCanEdit === undefined ? c.partner_can_edit : b.partnerCanEdit ? 1 : 0,
            b.isDefault === undefined ? c.is_default : b.isDefault ? 1 : 0,
            id,
          );
      })();
      if (b.selected !== undefined && b.selected !== !!c.selected) void syncAccount(c.owner_id!);
    }
    emit(['calendar']);
    return calInfo(calendar(id)!, viewerOf(req));
  });

  // ---------- Termine
  app.get('/api/calendar/events', async (req) => {
    auth(req);
    const q = parse(z.object({ from: zDate, to: zDate }), req.query);
    if (q.to < q.from || diffDays(q.from, q.to) > 400) throw badRequest('Zeitraum ungültig');
    return eventsBetween(viewerOf(req), q.from, q.to);
  });

  app.get('/api/calendar/events/:key', async (req) => {
    auth(req);
    const { key } = parse(zKey, req.params);
    const v = viewerOf(req);
    if (key.startsWith('l:')) {
      const { id, date } = parseLocalKey(key);
      const base = getLocal(id);
      if (!base || base.deleted_at) throw notFound();
      const ov = date
        ? (db().prepare('SELECT * FROM local_events WHERE series_id = ? AND original_date = ? AND deleted_at IS NULL').get(id, date) as LocalRow | undefined)
        : undefined;
      const row = ov ?? base;
      const e = localDto(row, date ?? base.start_date, base.rule ? base : null, v);
      if (!e) throw notFound();
      return {
        event: e,
        edit: {
          startDate: ov ? ov.start_date : (date ?? base.start_date),
          startTime: row.start_time,
          endDate: ov ? ov.end_date : addDays(date ?? base.start_date, diffDays(base.start_date, base.end_date)),
          endTime: row.end_time,
          tz: row.tz,
          seriesStart: base.start_date,
          version: row.version,
        },
      };
    }
    const { calId: cid } = parseGoogleKey(key);
    const r = db().prepare('SELECT * FROM cal_events WHERE key = ?').get(key) as GRow | undefined;
    const cal = calendar(cid);
    if (!r || !cal) throw notFound();
    const e = eventsBetween(v, r.start.slice(0, 10), (r.all_day ? r.end : r.end.slice(0, 10)) as string).find((x) => x.key === key || (x.persons.length > 1 && x.start === r.start));
    if (!e) throw notFound();
    let rule: Rule | null = null;
    let seriesEditable = false;
    if (r.recurring_event_id && e.writable) {
      try {
        const base = await getEvent(cal, r.recurring_event_id);
        const start = base?.start?.date ?? base?.start?.dateTime?.slice(0, 10) ?? r.start.slice(0, 10);
        rule = rruleToRule(base?.recurrence, start);
        seriesEditable = !!rule;
      } catch {
        /* Serie nicht abrufbar – nur Einzeltermin bearbeiten */
      }
    }
    return { event: { ...e, rule }, edit: { seriesEditable } };
  });

  app.post('/api/calendar/events', async (req) => {
    auth(req);
    const b = parse(zEvent.extend({ id: zId.optional() }), req.body);
    const n = normalize(b);
    const by = actor(req);
    if (n.calendarId === 'local') {
      if (n.private && !by) throw forbidden('Private Termine nur mit ausgewählter Person', 'person_required');
      const id = b.id ?? uuid();
      if (!getLocal(id)) {
        tx(() => {
          insertLocal(id, n, by);
          if (b.photo) setEventPhoto(`l:${id}`, b.photo, by, !!n.private);
          logActivity(req, 'event', id, 'create', `Termin: ${n.title}`);
        })();
        emit(['calendar']);
        eventCreated(by, { id, title: n.title, private: n.private, when: `${fmtDate(n.startDate, { weekday: true, short: true })}${n.allDay || !n.startTime ? '' : `, ${n.startTime} Uhr`}` });
      }
      const row = getLocal(id)!;
      return localDto(row, row.start_date, row.rule ? row : null, viewerOf(req));
    }
    const cal = calendar(n.calendarId);
    if (!cal || cal.source !== 'google') throw badRequest('Kalender nicht gefunden');
    if (!googleWritable(cal, by)) throw forbidden('In diesen Kalender darf nicht geschrieben werden', 'calendar_readonly');
    try {
      const created = await createEvent(cal, n);
      if (created?.id && by) db().prepare('INSERT OR IGNORE INTO event_tags (google_id, created_by) VALUES (?, ?)').run(created.id, by);
      if (created?.id && (n.color || n.category)) setTags(created.id, n.color, n.category);
      if (created?.id && b.photo) setEventPhoto(`g:${cal.id}:${created.id}`, b.photo, by, !!n.private);
      logActivity(req, 'event', created?.id ?? 'google', 'create', `Termin (Google): ${n.title}`);
      const key = created ? `g:${cal.id}:${created.recurrence?.length ? '' : created.id}` : null;
      return { ok: true, key: key && !key.endsWith(':') ? key : null };
    } catch (e) {
      googleErr(e);
    }
  });

  app.patch('/api/calendar/events/:key', async (req) => {
    auth(req);
    const { key } = parse(zKey, req.params);
    const b = parse(zEvent.partial().extend({ scope: z.enum(['one', 'all']).default('one'), baseVersion: z.number().int().optional() }), req.body);
    const by = actor(req);
    const v = viewerOf(req);

    if (key.startsWith('l:')) {
      const { id, date } = parseLocalKey(key);
      const base = getLocal(id);
      if (!base || base.deleted_at) throw notFound();
      if (base.private && modeFor(v, base.owner_id, 'full', true) !== 'full') throw notFound();
      const series = !!base.rule;
      if (series && b.scope === 'one' && date) {
        // Ausnahme für einen Termin der Serie anlegen bzw. aktualisieren
        const ov = db().prepare('SELECT * FROM local_events WHERE series_id = ? AND original_date = ?').get(id, date) as LocalRow | undefined;
        const src = ov ?? base;
        const span = diffDays(base.start_date, base.end_date);
        const n = normalize({
          calendarId: 'local',
          title: b.title ?? src.title,
          location: b.location !== undefined ? b.location : src.location,
          description: b.description !== undefined ? b.description : src.description,
          allDay: b.allDay ?? !!src.all_day,
          startDate: b.startDate ?? (ov ? ov.start_date : date),
          startTime: b.startTime !== undefined ? b.startTime : src.start_time,
          endDate: b.endDate ?? (ov ? ov.end_date : addDays(date, span)),
          endTime: b.endTime !== undefined ? b.endTime : src.end_time,
          tz: b.tz ?? src.tz,
          rule: null,
          reminders: b.reminders !== undefined ? b.reminders : json(src.reminders, null),
          private: b.private ?? !!src.private,
          responsible: b.responsible !== undefined ? b.responsible : (src.responsible as EventBody['responsible']),
          color: b.color !== undefined ? b.color : (src.color ?? base.color),
          category: b.category !== undefined ? b.category : (src.category ?? base.category),
        });
        if (ov && b.baseVersion !== undefined && b.baseVersion !== ov.version) throw conflict('Termin wurde inzwischen geändert');
        tx(() => {
          if (ov) {
            db()
              .prepare(
                `UPDATE local_events SET title = ?, location = ?, description = ?, all_day = ?, start_date = ?, start_time = ?, end_date = ?, end_time = ?, tz = ?,
                  responsible = ?, private = ?, owner_id = ?, reminders = ?, color = ?, category = ?, deleted_at = NULL, version = version + 1, updated_at = ? WHERE id = ?`,
              )
              .run(n.title, n.location, n.description, n.allDay ? 1 : 0, n.startDate, n.startTime, n.endDate, n.endTime, n.tz, n.responsible, n.private ? 1 : 0, n.private ? (ov.owner_id ?? by) : null, n.reminders ? JSON.stringify(n.reminders) : null, n.color, n.category, nowIso(), ov.id);
          } else insertLocal(uuid(), n, by, { seriesId: id, originalDate: date });
          logActivity(req, 'event', id, 'update', `Termin am ${date.split('-').reverse().join('.')} geändert: ${n.title}`);
        })();
      } else {
        if (b.baseVersion !== undefined && b.baseVersion !== base.version) throw conflict('Termin wurde inzwischen geändert');
        // Ganze Serie bzw. Einzeltermin: Datum bleibt beim Serienbeginn, wenn ein Folgetermin bearbeitet wird
        const shift = series && date && b.startDate ? diffDays(date, b.startDate) : 0;
        const startDate = series && date ? addDays(base.start_date, shift) : (b.startDate ?? base.start_date);
        const span = b.endDate && b.startDate ? diffDays(b.startDate, b.endDate) : diffDays(base.start_date, base.end_date);
        const n = normalize({
          calendarId: 'local',
          title: b.title ?? base.title,
          location: b.location !== undefined ? b.location : base.location,
          description: b.description !== undefined ? b.description : base.description,
          allDay: b.allDay ?? !!base.all_day,
          startDate,
          startTime: b.startTime !== undefined ? b.startTime : base.start_time,
          endDate: addDays(startDate, span),
          endTime: b.endTime !== undefined ? b.endTime : base.end_time,
          tz: b.tz ?? base.tz,
          rule: b.rule !== undefined ? b.rule : json(base.rule, null),
          reminders: b.reminders !== undefined ? b.reminders : json(base.reminders, null),
          private: b.private ?? !!base.private,
          responsible: b.responsible !== undefined ? b.responsible : (base.responsible as EventBody['responsible']),
          color: b.color !== undefined ? b.color : base.color,
          category: b.category !== undefined ? b.category : base.category,
        });
        if (n.private && !by && !base.private) throw forbidden('Private Termine nur mit ausgewählter Person', 'person_required');
        db()
          .prepare(
            `UPDATE local_events SET title = ?, location = ?, description = ?, all_day = ?, start_date = ?, start_time = ?, end_date = ?, end_time = ?, tz = ?, rule = ?,
              responsible = ?, private = ?, owner_id = ?, reminders = ?, color = ?, category = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          )
          .run(
            n.title,
            n.location,
            n.description,
            n.allDay ? 1 : 0,
            n.startDate,
            n.startTime,
            n.endDate,
            n.endTime,
            n.tz,
            n.rule ? JSON.stringify(n.rule) : null,
            n.responsible,
            n.private ? 1 : 0,
            n.private ? (base.owner_id ?? by) : null,
            n.reminders ? JSON.stringify(n.reminders) : null,
            n.color,
            n.category,
            nowIso(),
            id,
          );
        logActivity(req, 'event', id, 'update', `Termin geändert: ${n.title}${series ? ' (ganze Serie)' : ''}`);
      }
      if (b.photo !== undefined) setEventPhoto(key, b.photo, base.owner_id ?? by, !!(b.private ?? base.private));
      emit(['calendar']);
      return { ok: true };
    }

    // Google
    const { calId: cid, googleId } = parseGoogleKey(key);
    const cal = calendar(cid);
    const r = db().prepare('SELECT * FROM cal_events WHERE key = ?').get(key) as GRow | undefined;
    if (!cal || !r) throw notFound();
    if (!googleWritable(cal, by)) throw forbidden('In diesen Kalender darf nicht geschrieben werden', 'calendar_readonly');
    try {
      const startDate = b.startDate ?? (r.all_day ? r.start : zonedParts(r.start, b.tz ?? householdTz()).date);
      const cur = {
        title: r.title ?? '',
        allDay: !!r.all_day,
        startDate,
        startTime: r.all_day ? null : hhmm(r.start, b.tz ?? householdTz()),
        endDate: r.all_day ? addDays(r.end, -1) : zonedParts(r.end, b.tz ?? householdTz()).date,
        endTime: r.all_day ? null : hhmm(r.end, b.tz ?? householdTz()),
      };
      const n = normalize({
        calendarId: cid,
        title: b.title ?? cur.title,
        location: b.location !== undefined ? b.location : r.location,
        description: b.description !== undefined ? b.description : r.description,
        allDay: b.allDay ?? cur.allDay,
        startDate: b.startDate ?? cur.startDate,
        startTime: b.startTime !== undefined ? b.startTime : cur.startTime,
        endDate: b.endDate ?? cur.endDate,
        endTime: b.endTime !== undefined ? b.endTime : cur.endTime,
        tz: b.tz,
        rule: b.rule ?? null,
        reminders: b.reminders !== undefined ? b.reminders : json(r.reminders, null),
        private: b.private ?? (r.visibility === 'private' || r.visibility === 'confidential'),
      });
      if (b.color !== undefined || b.category !== undefined) {
        const tagId = b.scope === 'all' && r.recurring_event_id ? r.recurring_event_id : googleId;
        const old = db().prepare('SELECT color, category FROM event_tags WHERE google_id = ?').get(tagId) as { color: string | null; category: string | null } | undefined;
        setTags(tagId, b.color !== undefined ? b.color : (old?.color ?? null), b.category !== undefined ? b.category : (old?.category ?? null));
        emit(['calendar']);
      }
      if (b.photo !== undefined) {
        // Foto gilt für den ganzen (Serien-)Termin
        setEventPhoto(`g:${cid}:${r.recurring_event_id ?? googleId}`, b.photo, by, !!n.private);
        emit(['calendar']);
      }
      if (b.scope === 'all' && r.recurring_event_id) {
        const base = await getEvent(cal, r.recurring_event_id);
        const baseStart = base?.start?.date ?? base?.start?.dateTime?.slice(0, 10) ?? n.startDate;
        const span = diffDays(n.startDate, n.endDate);
        const body = toGoogleBody({ ...n, startDate: baseStart, endDate: addDays(baseStart, span), rule: n.rule ? { ...n.rule, start: baseStart } : null }, b.rule !== undefined);
        await patchEvent(cal, r.recurring_event_id, body, null);
      } else {
        await patchEvent(cal, googleId, toGoogleBody({ ...n, rule: null }, false), r.etag);
      }
      logActivity(req, 'event', googleId, 'update', `Termin (Google) geändert: ${n.title}`);
      return { ok: true };
    } catch (e) {
      googleErr(e);
    }
  });

  app.delete('/api/calendar/events/:key', async (req) => {
    auth(req);
    const { key } = parse(zKey, req.params);
    const q = parse(z.object({ scope: z.enum(['one', 'all']).default('one') }), req.query);
    const by = actor(req);
    if (key.startsWith('l:')) {
      const { id, date } = parseLocalKey(key);
      const base = getLocal(id);
      if (!base || base.deleted_at) throw notFound();
      if (base.private && modeFor(viewerOf(req), base.owner_id, 'full', true) !== 'full') throw notFound();
      tx(() => {
        if (base.rule && date && q.scope === 'one') {
          const ex = new Set(json<string[]>(base.exdates, []));
          ex.add(date);
          db().prepare('UPDATE local_events SET exdates = ?, version = version + 1, updated_at = ? WHERE id = ?').run(JSON.stringify([...ex].sort()), nowIso(), id);
          db().prepare('UPDATE local_events SET deleted_at = ? WHERE series_id = ? AND original_date = ?').run(nowIso(), id, date);
        } else {
          db().prepare('UPDATE local_events SET deleted_at = ? WHERE id = ? OR series_id = ?').run(nowIso(), id, id);
        }
        logActivity(req, 'event', id, 'delete', `Termin gelöscht: ${base.title}`);
      })();
      emit(['calendar']);
      return { ok: true, undo: true };
    }
    const { calId: cid, googleId } = parseGoogleKey(key);
    const cal = calendar(cid);
    const r = db().prepare('SELECT * FROM cal_events WHERE key = ?').get(key) as GRow | undefined;
    if (!cal || !r) throw notFound();
    if (!googleWritable(cal, by)) throw forbidden('In diesen Kalender darf nicht geschrieben werden', 'calendar_readonly');
    try {
      if (q.scope === 'all' && r.recurring_event_id) await deleteEvent(cal, r.recurring_event_id, null);
      else await deleteEvent(cal, googleId, r.etag);
      logActivity(req, 'event', googleId, 'delete', `Termin (Google) gelöscht: ${r.title ?? ''}`);
      return { ok: true, undo: false };
    } catch (e) {
      googleErr(e);
    }
  });

  /** Rückgängig für lokale Termine */
  app.post('/api/calendar/events/:key/restore', async (req) => {
    auth(req);
    const { key } = parse(zKey, req.params);
    const q = parse(z.object({ scope: z.enum(['one', 'all']).default('one') }), req.body ?? {});
    if (!key.startsWith('l:')) throw badRequest('Google-Termine können nicht wiederhergestellt werden');
    const { id, date } = parseLocalKey(key);
    const base = getLocal(id);
    if (!base) throw notFound();
    tx(() => {
      if (base.rule && date && q.scope === 'one' && !base.deleted_at) {
        const ex = json<string[]>(base.exdates, []).filter((d) => d !== date);
        db().prepare('UPDATE local_events SET exdates = ?, version = version + 1 WHERE id = ?').run(JSON.stringify(ex), id);
        db().prepare('UPDATE local_events SET deleted_at = NULL WHERE series_id = ? AND original_date = ?').run(id, date);
      } else {
        db().prepare('UPDATE local_events SET deleted_at = NULL WHERE id = ? OR series_id = ?').run(id, id);
      }
    })();
    emit(['calendar']);
    return { ok: true };
  });

  // ---------- Google verbinden
  app.post('/api/google/connect', async (req) => {
    const uid = requireUser(req);
    if (!googleConfigured()) throw unavailable('Google ist noch nicht eingerichtet (Einstellungen → Verbindungen)', 'google_not_configured');
    return { url: authUrl(uid) };
  });

  app.get('/api/google/callback', async (req, reply: FastifyReply) => {
    const q = parse(z.object({ code: z.string().max(2000).optional(), state: z.string().max(200).optional(), error: z.string().max(200).optional() }), req.query);
    const back = (status: string) => reply.redirect(`/einstellungen/kalender?google=${encodeURIComponent(status)}`);
    if (q.error) return back(q.error === 'access_denied' ? 'abgebrochen' : 'fehler');
    const uid = q.state ? takeState(q.state) : null;
    if (!uid || !q.code) return back('abgelaufen');
    if (!req.auth || req.auth.kind !== 'user' || req.auth.userId !== uid) return back('falsches-konto');
    try {
      await exchangeCode(uid, q.code);
      const r = await syncAccount(uid);
      logActivity(req, 'calendar', uid, 'connect', 'Google Kalender verbunden');
      emit(['calendar']);
      return back(r.error ? 'teilweise' : 'ok');
    } catch (e) {
      req.log.warn({ err: (e as Error).message }, 'Google-Verbindung fehlgeschlagen');
      return back(e instanceof GoogleError && /Haken/.test(e.message) ? 'rechte' : 'fehler');
    }
  });

  app.post('/api/google/disconnect', async (req) => {
    const uid = requireUser(req);
    await revoke(uid);
    logActivity(req, 'calendar', uid, 'disconnect', 'Google Kalender getrennt');
    emit(['calendar']);
    return { ok: true };
  });

  app.post('/api/google/sync', async (req) => {
    auth(req);
    const v = viewerOf(req);
    const users = v.userId ? [v.userId] : memberIds();
    const errors: string[] = [];
    for (const u of users) {
      const r = await syncAccount(u);
      if (r.error) errors.push(r.error);
    }
    emit(['calendar']);
    return { ok: errors.length === 0, errors };
  });
}

function hhmm(iso: string, tz: string) {
  return zonedParts(iso, tz).time;
}
