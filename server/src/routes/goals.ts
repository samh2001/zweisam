/**
 * Ziele: für eine Person oder beide, optional zählbar (z. B. 12 Bücher), mit regelmäßiger Erinnerung per Hinweis/Push.
 * Zusätzlich poppen sie beim Öffnen der App auf – wie oft, stellt jede Person für sich ein (user_setting `goalPopup`).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { emit, emitTo } from '../lib/bus';
import { uuid } from '../lib/crypto';
import { actor, auth, badRequest, idParam, notFound, parse, requireSensitive, requireUser, zColor, zDate, zIcon, zId, zName, zTime } from '../lib/http';
import { isMember, memberIds, memberName } from '../lib/auth';
import { getUserSetting, householdTz, setUserSetting } from '../lib/settings';
import { logActivity } from '../lib/activity';
import { notify } from '../services/notify';
import { fmtDate, todayIn, zonedToUtc } from '@shared/dates';
import { progressText, remindsOn } from '@shared/goals';
import type { GoalPopup, GoalRemind, LifeGoal } from '@shared/types';

interface GoalRow {
  id: string;
  title: string;
  note: string | null;
  icon: string;
  color: string;
  who: string;
  until: string | null;
  target: number | null;
  unit: string | null;
  value: number;
  remind: GoalRemind;
  remind_time: string;
  remind_day: number;
  popup: number;
  done_at: string | null;
  created_by: string | null;
  created_at: string;
  deleted_at: string | null;
}

const dto = (r: GoalRow): LifeGoal => ({
  id: r.id,
  title: r.title,
  note: r.note,
  icon: r.icon,
  color: r.color,
  who: r.who,
  until: r.until,
  target: r.target,
  unit: r.unit,
  value: r.value,
  remind: r.remind,
  remindTime: r.remind_time,
  remindDay: r.remind_day,
  popup: !!r.popup,
  doneAt: r.done_at,
  createdBy: r.created_by,
  createdAt: r.created_at,
});
const get = (id: string) => db().prepare('SELECT * FROM life_goals WHERE id = ? AND deleted_at IS NULL').get(id) as GoalRow | undefined;
const peopleOf = (who: string) => (who === 'both' ? memberIds() : memberIds().filter((u) => u === who));

const zGoal = z.object({
  title: zName(120),
  note: z.string().trim().max(1000).nullable().optional(),
  icon: zIcon,
  color: zColor,
  who: z.union([z.literal('both'), zId]),
  until: zDate.nullable().optional(),
  target: z.number().positive().max(1_000_000_000).nullable().optional(),
  unit: z.string().trim().max(30).nullable().optional(),
  value: z.number().min(0).max(1_000_000_000).optional(),
  remind: z.enum(['off', 'daily', 'weekly', 'monthly']).optional(),
  remindTime: zTime.optional(),
  remindDay: z.number().int().min(1).max(28).optional(),
  popup: z.boolean().optional(),
});
const zPopup = z.enum(['off', 'daily', 'often', 'always']);

function check(who: string | undefined, remind: string, day: number) {
  if (who && who !== 'both' && !isMember(who)) throw badRequest('Unbekannte Person');
  if (remind === 'weekly' && day > 7) throw badRequest('Wochentag ungültig');
}

export async function goalRoutes(app: FastifyInstance) {
  app.get('/api/goals', async (req) => {
    const a = auth(req);
    const goals = (db().prepare('SELECT * FROM life_goals WHERE deleted_at IS NULL ORDER BY (done_at IS NOT NULL), until IS NULL, until, created_at').all() as GoalRow[]).map(dto);
    const popup: GoalPopup = a.kind === 'user' ? getUserSetting<GoalPopup>(a.userId!, 'goalPopup', 'daily') : 'off';
    return { goals, popup };
  });

  /** Aufpoppen beim Öffnen der App: aus / einmal am Tag / öfter / jedes Mal (je Person) */
  app.put('/api/goals/popup', async (req) => {
    const uid = requireUser(req);
    const { mode } = parse(z.object({ mode: zPopup }), req.body);
    setUserSetting(uid, 'goalPopup', mode);
    emitTo(uid, ['goals']);
    return { ok: true, popup: mode };
  });

  app.post('/api/goals', async (req) => {
    auth(req);
    const b = parse(zGoal.extend({ id: zId.optional() }), req.body);
    const remind = b.remind ?? 'weekly';
    const day = b.remindDay ?? (remind === 'monthly' ? 1 : 7);
    check(b.who, remind, day);
    const id = b.id ?? uuid();
    const prev = db().prepare('SELECT * FROM life_goals WHERE id = ?').get(id) as GoalRow | undefined;
    if (prev) return dto(prev);
    const by = actor(req);
    const now = nowIso();
    tx(() => {
      db()
        .prepare(
          `INSERT INTO life_goals (id, title, note, icon, color, who, until, target, unit, value, remind, remind_time, remind_day, popup, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, b.title, b.note || null, b.icon, b.color, b.who, b.until ?? null, b.target ?? null, b.target ? b.unit || null : null, b.value ?? 0, remind, b.remindTime ?? '18:00', day, b.popup === false ? 0 : 1, by, now, now);
      logActivity(req, 'aim', id, 'create', `Ziel: ${b.title}`);
      for (const uid of memberIds())
        if (uid !== by)
          notify({
            userId: uid,
            type: 'goal',
            title: `Neues Ziel${by ? ` von ${memberName(by)}` : ''}: ${b.title}`,
            body: [`Für ${b.who === 'both' ? 'euch beide' : b.who === uid ? 'dich' : memberName(b.who)}`, b.until ? `bis ${fmtDate(b.until, { short: true, year: true })}` : ''].filter(Boolean).join(' · '),
            link: `/ziele?z=${id}`,
            dedupe: `goal-new:${id}`,
          });
    })();
    emit(['goals']);
    return dto(get(id)!);
  });

  app.patch('/api/goals/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zGoal.partial(), req.body);
    const cur = get(id);
    if (!cur) throw notFound();
    const remind = b.remind ?? cur.remind;
    const target = b.target !== undefined ? b.target : cur.target;
    const day = b.remindDay ?? (remind === 'weekly' ? Math.min(7, cur.remind_day) : cur.remind_day);
    check(b.who, remind, day);
    tx(() => {
      db()
        .prepare(
          `UPDATE life_goals SET title = ?, note = ?, icon = ?, color = ?, who = ?, until = ?, target = ?, unit = ?, value = ?, remind = ?, remind_time = ?, remind_day = ?,
           popup = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          b.title ?? cur.title,
          b.note !== undefined ? b.note || null : cur.note,
          b.icon ?? cur.icon,
          b.color ?? cur.color,
          b.who ?? cur.who,
          b.until !== undefined ? b.until : cur.until,
          target,
          target ? (b.unit !== undefined ? b.unit || null : cur.unit) : null,
          b.value ?? cur.value,
          remind,
          b.remindTime ?? cur.remind_time,
          day,
          b.popup === undefined ? cur.popup : b.popup ? 1 : 0,
          nowIso(),
          id,
        );
      logActivity(req, 'aim', id, 'update', `Ziel geändert: ${b.title ?? cur.title}`);
    })();
    emit(['goals']);
    return dto(get(id)!);
  });

  /** Fortschritt setzen – zählbares Ziel gilt ab dem Zielwert als erreicht */
  app.post('/api/goals/:id/progress', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const { value } = parse(z.object({ value: z.number().min(0).max(1_000_000_000) }), req.body);
    const cur = get(id);
    if (!cur) throw notFound();
    if (!cur.target) throw badRequest('Dieses Ziel hat keinen Zähler');
    const reached = value >= cur.target;
    const by = actor(req);
    tx(() => {
      db()
        .prepare('UPDATE life_goals SET value = ?, done_at = ?, updated_at = ? WHERE id = ?')
        .run(value, reached ? (cur.done_at ?? nowIso()) : null, nowIso(), id);
      logActivity(req, 'aim', id, 'progress', `Fortschritt: ${progressText({ ...cur, value })}`);
      if (reached && !cur.done_at) reachedNotice(cur, by);
    })();
    emit(['goals']);
    return dto(get(id)!);
  });

  app.post('/api/goals/:id/done', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const { done } = parse(z.object({ done: z.boolean().default(true) }), req.body ?? {});
    const cur = get(id);
    if (!cur) throw notFound();
    if (!!cur.done_at === done) return dto(cur);
    const by = actor(req);
    tx(() => {
      db().prepare('UPDATE life_goals SET done_at = ?, updated_at = ? WHERE id = ?').run(done ? nowIso() : null, nowIso(), id);
      logActivity(req, 'aim', id, 'done', done ? `Ziel erreicht: ${cur.title}` : `Ziel wieder offen: ${cur.title}`);
      if (done) reachedNotice(cur, by);
    })();
    emit(['goals']);
    return dto(get(id)!);
  });

  app.delete('/api/goals/:id', async (req) => {
    auth(req);
    requireSensitive(req, 'delete');
    const { id } = parse(idParam, req.params);
    const cur = get(id);
    if (!cur) throw notFound();
    tx(() => {
      db().prepare('UPDATE life_goals SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
      logActivity(req, 'aim', id, 'delete', `Ziel gelöscht: ${cur.title}`);
    })();
    emit(['goals', 'trash']);
    return { ok: true };
  });
  app.post('/api/goals/:id/restore', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const r = db().prepare('UPDATE life_goals SET deleted_at = NULL WHERE id = ?').run(id);
    if (!r.changes) throw notFound();
    emit(['goals', 'trash']);
    return { ok: true };
  });
}

function reachedNotice(g: GoalRow, by: string | null) {
  for (const uid of memberIds())
    if (uid !== by)
      notify({
        userId: uid,
        type: 'goal',
        title: `Ziel erreicht: ${g.title}`,
        body: g.who === 'both' ? 'Das habt ihr zusammen geschafft' : g.who === uid ? 'Geschafft!' : `${memberName(g.who)} hat es geschafft`,
        link: `/ziele?z=${g.id}`,
        dedupe: `goal-done:${g.id}:${nowIso()}`,
      });
}

/** Regelmäßige Erinnerung (Scheduler): täglich, am Wochentag oder am Monatstag zur gewählten Uhrzeit */
export function goalReminders(now = Date.now()) {
  const tz = householdTz();
  const today = todayIn(tz, now);
  const rows = db().prepare("SELECT * FROM life_goals WHERE deleted_at IS NULL AND done_at IS NULL AND remind <> 'off'").all() as GoalRow[];
  for (const g of rows) {
    if (!remindsOn({ remind: g.remind, remindDay: g.remind_day }, today)) continue;
    const at = zonedToUtc(today, g.remind_time, tz).getTime();
    // Server war aus: noch bis zu 3 Stunden nachholen; vor dem Anlegen liegende Zeiten nicht
    if (now < at || now - at > 3 * 3600_000 || Date.parse(g.created_at) > at) continue;
    const body = [progressText(g), g.until ? `bis ${fmtDate(g.until, { short: true, year: true })}` : null, g.note?.split('\n')[0].slice(0, 120)].filter(Boolean).join(' · ');
    for (const uid of peopleOf(g.who))
      notify({ userId: uid, type: 'goal', title: g.title, body: body || 'Dranbleiben!', link: `/ziele?z=${g.id}`, dedupe: `goal:${g.id}:${today}` });
  }
}
