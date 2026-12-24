/**
 * Zeitplaner: läuft im Serverprozess, alle 10 Sekunden (Erinnerungen kommen damit auf wenige Sekunden genau).
 * Jede Aufgabe ist idempotent (Dedupe-Schlüssel / Job-Marken) – ein Neustart oder doppelter Lauf
 * erzeugt keine doppelten Nachrichten oder Buchungen.
 */
import { config } from '../config';
import { ROUTE_DAYS } from '@shared/types';
import { db, nowIso } from '../db/db';
import { heartbeat, emit } from '../lib/bus';
import { memberIds, memberName } from '../lib/auth';
import { getHousehold, getMeta, getSecret, householdTz, notifyPrefs, setMeta } from '../lib/settings';
import { hasJob, markJob, notify, processDeliveries } from './notify';
import { anchorOf, isDone, loadWaste, pickupsBetween, responsibleFor } from './waste';
import { syncAll } from './google';
import { backupPath, backupSlots, createBackup, createFullBackup, pruneBackups, uploadOffsite } from './backup';
import { runCaseReminders, caseDto, type CaseRow } from '../routes/office';
import { bookDueRecurring } from '../routes/finance';
import { eventsBetween, userViewer } from '../routes/calendar';
import { uuid } from '../lib/crypto';
import { purgeExpired } from '../routes/trash';
import { goalReminders } from '../routes/goals';
import { addDays, nowIn, parseTime, todayIn, zonedToUtc, fmtDate } from '@shared/dates';

const MIN = 60_000;
let timer: NodeJS.Timeout | null = null;
let busy = false;
let tickNo = 0;
let lastGoogle = 0;

export function startScheduler() {
  if (timer || config.disableScheduler) return;
  timer = setInterval(() => void tick(), 10_000);
  timer.unref();
  setTimeout(() => void tick(), 3_000).unref();
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

async function step(name: string, fn: () => unknown) {
  try {
    await fn();
  } catch (e) {
    console.error(`[zeitplaner] ${name}:`, (e as Error).message);
  }
}

const asideBusy = new Set<string>();
function aside(name: string, fn: () => unknown) {
  if (asideBusy.has(name)) return;
  asideBusy.add(name);
  void step(name, fn).finally(() => asideBusy.delete(name));
}

export async function tick(now = Date.now()) {
  if (busy) return;
  busy = true;
  tickNo++;
  try {
    heartbeat();
    await step('zustellung', () => processDeliveries());
    await step('aufgaben', () => taskReminders(now));
    await step('müll', () => wasteJobs(now));
    await step('termine', () => calendarReminders(now));
    await step('büro', () => runCaseReminders(now));
    await step('ziele', () => goalReminders(now));
    await step('tagesübersicht', () => digests(now));
    if (tickNo % 30 === 1) await step('fixkosten', () => bookDueRecurring());
    // Langsames läuft nebenher und hält keine Erinnerung auf
    if (now - lastGoogle > MIN) {
      lastGoogle = now;
      aside('google', () => syncAll());
    }
    aside('sicherung', () => nightly(now));
    await step('zustellung', () => processDeliveries());
  } finally {
    busy = false;
  }
}

// ---------------------------------------------------------------- Aufgaben

interface TaskRemRow {
  id: string;
  title: string;
  due_date: string;
  due_time: string | null;
  assignee: string | null;
  visibility: string;
  owner_id: string | null;
  source: string | null;
}

export function taskReminders(now = Date.now()) {
  const tz = householdTz();
  const today = todayIn(tz, now);
  const rows = db()
    .prepare(
      `SELECT id, title, due_date, due_time, assignee, visibility, owner_id, source FROM tasks
       WHERE deleted_at IS NULL AND status = 'open' AND remind = 1 AND due_date IS NOT NULL AND due_date BETWEEN ? AND ?`,
    )
    .all(addDays(today, -7), addDays(today, 7)) as TaskRemRow[];
  for (const t of rows) {
    const users = t.visibility === 'private' && t.owner_id ? [t.owner_id] : t.assignee && memberIds().includes(t.assignee) ? [t.assignee] : memberIds();
    for (const u of users) {
      const p = notifyPrefs(u).types.task;
      if (!p?.enabled) continue;
      const base = zonedToUtc(t.due_date, t.due_time ?? '08:00', tz).getTime() - (t.due_time ? (p.leadMinutes ?? 0) * MIN : 0);
      if (now < base) continue;
      let n = 0;
      if (p.repeatHours) n = Math.min(Math.floor((now - base) / (p.repeatHours * 3600_000)), p.maxRepeats ?? 5);
      else if (now - base > 12 * 3600_000) continue; // ohne Wiederholung: nur einmal, nicht nachträglich
      const overdue = t.due_date < today;
      notify({
        userId: u,
        type: 'task',
        title: n === 0 ? (overdue ? `Überfällig: ${t.title}` : `Fällig: ${t.title}`) : `Noch offen: ${t.title}`,
        body: t.due_time ? `Fällig ${t.due_date === today ? 'heute' : fmtDate(t.due_date)} um ${t.due_time}` : `Fällig ${t.due_date === today ? 'heute' : fmtDate(t.due_date)}`,
        reduced: t.visibility === 'private' ? { title: 'Aufgabe fällig', body: 'Private Aufgabe' } : undefined,
        link: `/aufgaben?t=${t.id}`,
        dedupe: `task:${t.id}:${t.due_date}:${n}`,
      });
    }
  }
}

// ---------------------------------------------------------------- Müll

export function wasteJobs(now = Date.now()) {
  const tz = householdTz();
  const today = todayIn(tz, now);
  const h = getHousehold();
  const data = loadWaste();
  const types = new Map(data.types.map((t) => [t.id, t]));
  const pickups = pickupsBetween(today, addDays(today, 8), data);
  const ids = memberIds();
  for (const p of pickups) {
    const type = types.get(p.typeId);
    if (!type || !type.active) continue;
    if (isDone(p.typeId, p.date)) continue;
    const resp = responsibleFor(type, p.date, anchorOf(type, data), data);
    const targets = resp && resp !== 'both' ? [resp] : ids;

    // Automatische Aufgabe „… rausbringen“ (einmal je Abholung; gelöschte Aufgaben werden nicht neu angelegt)
    if (type.autoTask && p.date <= addDays(today, 2)) {
      const source = `waste:${p.typeId}:${p.date}`;
      const exists = db().prepare('SELECT 1 FROM tasks WHERE source = ?').get(source);
      if (!exists) {
        const due = type.reminders.eve ? addDays(p.date, -1) : p.date;
        const time = type.reminders.eve ? h.waste.reminderTimes.eve : h.waste.reminderTimes.day;
        db()
          .prepare(
            `INSERT OR IGNORE INTO tasks (id, title, description, category, priority, due_date, due_time, assignee, visibility, status, remind, source, created_at, updated_at)
             VALUES (?, ?, ?, 'Putzen', 0, ?, ?, ?, 'shared', 'open', 0, ?, ?, ?)`,
          )
          .run(uuid(), `${type.name} rausbringen`, `Abholung ${fmtDate(p.date, { weekday: true })}`, due, time, resp && resp !== 'both' ? resp : null, source, nowIso(), nowIso());
        emit(['tasks', 'waste']);
      }
    }

    // Erinnerungen: Vorabend, Abholtag, eigene
    const slots: Array<{ kind: string; date: string; time: string }> = [];
    if (type.reminders.eve) slots.push({ kind: 'eve', date: addDays(p.date, -1), time: h.waste.reminderTimes.eve });
    if (type.reminders.day) slots.push({ kind: 'day', date: p.date, time: h.waste.reminderTimes.day });
    for (const c of type.reminders.custom ?? []) slots.push({ kind: `c${c.daysBefore}-${c.time}`, date: addDays(p.date, -c.daysBefore), time: c.time });
    for (const s of slots) {
      const at = zonedToUtc(s.date, s.time, tz).getTime();
      if (now < at || now - at > 6 * 3600_000) continue;
      const when = p.date === today ? 'Heute' : p.date === addDays(today, 1) ? 'Morgen' : fmtDate(p.date, { weekday: true });
      for (const u of targets)
        notify({
          userId: u,
          type: 'waste',
          title: `${when}: ${type.name}`,
          body: `${resp && resp !== 'both' ? (resp === u ? 'Du bist dran' : `${memberName(resp)} ist dran`) : 'Bitte rausstellen'}${p.reason === 'holiday' ? ` · wegen ${p.holiday ?? 'Feiertag'} verschoben` : ''}`,
          link: '/muell',
          dedupe: `waste:${p.typeId}:${p.date}:${s.kind}`,
        });
    }
  }
}

// ---------------------------------------------------------------- Termine

export function calendarReminders(now = Date.now()) {
  const tz = householdTz();
  const today = todayIn(tz, now);
  for (const u of memberIds()) {
    const p = notifyPrefs(u).types.calendar;
    if (!p?.enabled) continue;
    const events = eventsBetween(userViewer(u), today, addDays(today, 1));
    for (const e of events) {
      if (e.busyOnly) continue;
      if (e.persons.length && !e.persons.includes(u)) continue;
      const lead = e.reminders?.length ? Math.min(...e.reminders) : (p.leadMinutes ?? 30);
      const start = e.allDay ? zonedToUtc(e.start, '08:00', tz).getTime() : Date.parse(e.start);
      const at = e.allDay ? start : start - lead * MIN;
      if (now < at || now > start + (e.allDay ? 4 * 3600_000 : 0)) continue;
      const time = e.allDay ? 'ganztägig' : nowIn(tz, start).time;
      notify({
        userId: u,
        type: 'calendar',
        title: e.title,
        body: `${e.allDay ? 'Heute' : lead >= 60 * 24 ? fmtDate(nowIn(tz, start).date, { weekday: true }) : lead > 0 ? `In ${lead >= 60 ? `${Math.round(lead / 60)} Std.` : `${lead} Min.`}` : 'Jetzt'} · ${time}${e.location ? ` · ${e.location}` : ''}`,
        reduced: e.private ? { title: 'Termin', body: time } : undefined,
        link: '/kalender',
        dedupe: `cal:${e.key}:${e.start}`,
      });
    }
  }
}

// ---------------------------------------------------------------- Tagesübersicht

/** Inhalte der Tagesübersicht für eine Person – leer, wenn nichts Relevantes ansteht. */
export function digestContent(u: string, now = Date.now()): string[] {
  const tz = notifyPrefs(u).timezone || householdTz();
  const today = todayIn(tz, now);
  const inc = notifyPrefs(u).digest.include;
  const lines: string[] = [];
  if (inc.calendar) {
    const evs = eventsBetween(userViewer(u), today, today).filter((e) => !e.persons.length || e.persons.includes(u));
    if (evs.length)
      lines.push(
        `Termine: ${evs
          .slice(0, 5)
          .map((e) => (e.allDay ? e.title : `${nowIn(tz, Date.parse(e.start)).time} ${e.title}`))
          .join(', ')}${evs.length > 5 ? ` (+${evs.length - 5})` : ''}`,
      );
  }
  if (inc.waste) {
    const data = loadWaste();
    const names = new Map(data.types.map((t) => [t.id, t.name]));
    const ps = pickupsBetween(today, addDays(today, 1), data).filter((p) => !isDone(p.typeId, p.date));
    if (ps.length) lines.push(`Müll: ${ps.map((p) => `${p.date === today ? 'heute' : 'morgen'} ${names.get(p.typeId) ?? 'Müll'}`).join(', ')}`);
  }
  if (inc.tasks) {
    const ts = db()
      .prepare(
        `SELECT title, due_date FROM tasks WHERE deleted_at IS NULL AND status = 'open' AND due_date IS NOT NULL AND due_date <= ?
         AND (assignee IS NULL OR assignee = ? OR assignee = 'both') AND (visibility = 'shared' OR owner_id = ?) ORDER BY due_date LIMIT 8`,
      )
      .all(today, u, u) as Array<{ title: string; due_date: string }>;
    if (ts.length) {
      const over = ts.filter((t) => t.due_date < today).length;
      lines.push(`${ts.length} Aufgabe${ts.length === 1 ? '' : 'n'}${over ? ` (${over} überfällig)` : ''}: ${ts.slice(0, 4).map((t) => t.title).join(', ')}`);
    }
  }
  if (inc.cases) {
    const rows = db().prepare('SELECT * FROM cases WHERE deleted_at IS NULL').all() as CaseRow[];
    const open = rows
      .map(caseDto)
      .filter((c) => c.statusKind !== 'closed' && (c.assignee === u || (!c.assignee && (c.to === u || (c.to === 'both' && c.fromUser !== u)))));
    if (open.length) lines.push(`${open.length} offene${open.length === 1 ? 'r Vorgang' : ' Vorgänge'} im Haushaltsbüro`);
  }
  if (inc.meals) {
    const meals = db().prepare('SELECT title FROM meals WHERE date = ? ORDER BY slot, sort').all(today) as Array<{ title: string }>;
    if (meals.length) lines.push(`Essen: ${meals.map((m) => m.title).join(', ')}`);
  }
  return lines;
}

export function digests(now = Date.now()) {
  for (const u of memberIds()) {
    const prefs = notifyPrefs(u);
    if (!prefs.digest.enabled) continue;
    const tz = prefs.timezone || householdTz();
    const n = nowIn(tz, now);
    if (n.minutes < parseTime(prefs.digest.time) || n.minutes > parseTime(prefs.digest.time) + 180) continue;
    const key = `digest:${u}:${n.date}`;
    if (hasJob(key)) continue;
    const lines = digestContent(u, now);
    markJob(key);
    // Nur senden, wenn es wirklich etwas gibt
    if (!lines.length) continue;
    notify({
      userId: u,
      type: 'digest',
      title: `Guten Morgen, ${memberName(u)}`,
      body: lines.join(' · '),
      reduced: { title: 'Deine Tagesübersicht', body: `${lines.length} Punkt${lines.length === 1 ? '' : 'e'} für heute – in der App ansehen` },
      link: '/',
      dedupe: key,
    });
  }
}

// ---------------------------------------------------------------- Sicherung nach Plan + nachts aufräumen

async function nightly(now: number) {
  const tz = householdTz();
  const n = nowIn(tz, now);
  await autoBackup(now);
  if (n.minutes < 3 * 60 || n.minutes > 5 * 60) return;
  if (!markJob(`nightly:${n.date}`)) return;
  cleanup(now);
}

/** Fällige Sicherung ausführen (holt einen verpassten Zeitpunkt desselben Tages nach) */
export async function autoBackup(now = Date.now(), force = false) {
  const b = getHousehold().backup;
  const n = nowIn(householdTz(), now);
  const due = force ? [0] : backupSlots(b, n.date).filter((m) => n.minutes >= m);
  if (!due.length) return null;
  const slot = due.length - 1;
  if (!force && !markJob(`backup:${n.date}:${slot}`)) return null;
  try {
    const made = [await createBackup('auto')];
    const lastFull = getMeta('backup.lastFull');
    const fullEvery = b.withFiles === 'weekly' ? 6.5 : b.withFiles === 'monthly' ? 29.5 : 0;
    if (fullEvery && (!lastFull || now - Date.parse(lastFull) > fullEvery * 86400_000)) {
      made.push(await createFullBackup('voll'));
      setMeta('backup.lastFull', nowIso());
    }
    pruneBackups(b.keepDays);
    setMeta('backup.last', nowIso());
    setMeta('backup.error', '');
    if (b.offsite.enabled && b.offsite.url) {
      try {
        const o = { url: b.offsite.url, user: b.offsite.user, pass: getSecret('backup.offsite.pass') ?? '' };
        for (const m of made) await uploadOffsite(o, backupPath(m.name)!);
        setMeta('backup.offsite.last', nowIso());
        setMeta('backup.offsite.error', '');
      } catch (e) {
        setMeta('backup.offsite.error', (e as Error).message);
        backupProblem(`Kopie auf den zweiten Speicher fehlgeschlagen: ${(e as Error).message}`, n.date);
      }
    }
    return made;
  } catch (e) {
    setMeta('backup.error', (e as Error).message);
    backupProblem(`Sicherung fehlgeschlagen: ${(e as Error).message}`, n.date);
    throw e;
  }
}

function backupProblem(body: string, date: string) {
  const owners = db().prepare("SELECT id FROM users WHERE role = 'owner' AND disabled = 0").all() as Array<{ id: string }>;
  for (const u of owners.length ? owners : memberIds().map((id) => ({ id })))
    notify({ userId: u.id, type: 'system', title: 'Sicherung', body, link: '/einstellungen/daten', dedupe: `backup-fail:${date}`, channels: { push: true }, force: true });
}

export function cleanup(now = Date.now()) {
  const d = db();
  const iso = (days: number) => new Date(now - days * 86400_000).toISOString();
  d.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date(now).toISOString());
  d.prepare('DELETE FROM elevations WHERE until < ?').run(new Date(now).toISOString());
  d.prepare('DELETE FROM idempotency WHERE created_at < ?').run(iso(3));
  d.prepare('DELETE FROM job_marks WHERE at < ?').run(iso(90));
  // Hinweise stapeln sich nicht: Gelesenes nach 14 Tagen weg, alles nach 30 Tagen
  // (länger als jedes Erinnerungsfenster, sonst würde die Entdopplung eine Erinnerung erneut auslösen)
  const oldNotif = 'SELECT id FROM notifications WHERE (read_at IS NOT NULL AND created_at < ?) OR created_at < ?';
  d.prepare(`DELETE FROM deliveries WHERE notification_id IN (${oldNotif})`).run(iso(14), iso(30));
  d.prepare(`DELETE FROM notifications WHERE id IN (${oldNotif})`).run(iso(14), iso(30));
  d.prepare('DELETE FROM scans WHERE at < ?').run(iso(60));
  d.prepare('DELETE FROM location_points WHERE until < ?').run(iso(ROUTE_DAYS));
  // Endgültig löschen, was seit 30 Tagen im Papierkorb liegt (Wiederherstellen ist dann nicht mehr möglich)
  purgeExpired(now);
  d.prepare("DELETE FROM shopping_items WHERE status = 'done' AND done_at < ?").run(iso(30));
}

