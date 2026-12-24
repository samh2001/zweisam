/**
 * Rauchen: ein Tipp = ein Eintrag (Zigarette oder Joint). Jede Person trägt nur für sich ein; sehen können es beide.
 * Ziele: höchstens x je Tag/Woche/Monat (0 = rauchfrei). Wird eins überschritten, entsteht je Zeitraum eine offene Strafe;
 * nimmt man den Eintrag zurück und liegt wieder im Ziel, verschwindet sie.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { emit } from '../lib/bus';
import { uuid } from '../lib/crypto';
import { actor, auth, badRequest, forbidden, idParam, notFound, parse, requireActing, requireSensitive, zId } from '../lib/http';
import { memberIds, memberName } from '../lib/auth';
import { householdTz } from '../lib/settings';
import { logActivity } from '../lib/activity';
import { notify } from '../services/notify';
import { addMonths, startOfMonth, todayIn, type DateStr } from '@shared/dates';
import { countOf, periodStart, shiftPeriod, smokeGoalTitle, sumDays } from '@shared/smoke';
import type { Smoke, SmokeData, SmokeDay, SmokeFine, SmokeGoal, SmokeKind, SmokePeriod } from '@shared/types';

interface GoalRow {
  id: string;
  user_id: string;
  kind: SmokeKind | 'all';
  max: number;
  period: SmokePeriod;
  penalty: string | null;
  start_date: string;
  created_at: string;
  deleted_at: string | null;
}

const zGoal = z.object({
  kind: z.enum(['all', 'cig', 'joint']),
  max: z.number().int().min(0).max(1000),
  period: z.enum(['day', 'week', 'month']),
  penalty: z.string().trim().max(200).nullable().optional(),
});

function daysSince(from: DateStr): SmokeDay[] {
  return db()
    .prepare(
      `SELECT user_id AS userId, date, SUM(kind = 'cig') AS cig, SUM(kind = 'joint') AS joint
       FROM smokes WHERE date >= ? GROUP BY user_id, date ORDER BY date`,
    )
    .all(from) as SmokeDay[];
}

/** Verbrauch eines Ziels in dem Zeitraum, der `date` enthält (zählt erst ab dem Start des Ziels) */
function usedIn(g: GoalRow, start: DateStr): number {
  const from = start < g.start_date ? g.start_date : start;
  const r = db()
    .prepare("SELECT COALESCE(SUM(kind = 'cig'), 0) AS cig, COALESCE(SUM(kind = 'joint'), 0) AS joint FROM smokes WHERE user_id = ? AND date >= ? AND date < ?")
    .get(g.user_id, from, shiftPeriod(g.period, start, 1)) as { cig: number; joint: number };
  return countOf(r, g.kind);
}

function goalDto(g: GoalRow, days: SmokeDay[], today: DateStr): SmokeGoal {
  const cur = periodStart(g.period, today);
  let streak = 0;
  // abgeschlossene Zeiträume rückwärts, bis einer drüber lag oder das Ziel noch nicht galt
  for (let s = shiftPeriod(g.period, cur, -1); shiftPeriod(g.period, s, 1) > g.start_date && streak < 400; s = shiftPeriod(g.period, s, -1)) {
    if (countOf(sumDays(days, g.user_id, s < g.start_date ? g.start_date : s, shiftPeriod(g.period, s, 1)), g.kind) > g.max) break;
    streak++;
  }
  return { id: g.id, userId: g.user_id, kind: g.kind, max: g.max, period: g.period, penalty: g.penalty, startDate: g.start_date, used: usedIn(g, cur), streak };
}

const goalsOf = (uid?: string) =>
  db()
    .prepare(`SELECT * FROM smoke_goals WHERE deleted_at IS NULL${uid ? ' AND user_id = ?' : ''} ORDER BY created_at`)
    .all(...(uid ? [uid] : [])) as GoalRow[];
const getGoal = (id: string) => db().prepare('SELECT * FROM smoke_goals WHERE id = ? AND deleted_at IS NULL').get(id) as GoalRow | undefined;

/** Strafen zum Zeitraum eines Tages abgleichen; liefert Ziele, die gerade eben überschritten wurden */
function settleFines(uid: string, date: DateStr): GoalRow[] {
  const over: GoalRow[] = [];
  for (const g of goalsOf(uid)) {
    if (date < g.start_date) continue;
    const start = periodStart(g.period, date);
    const used = usedIn(g, start);
    if (used > g.max) {
      if (used === g.max + 1) over.push(g);
      if (g.penalty)
        db()
          .prepare('INSERT OR IGNORE INTO smoke_fines (id, goal_id, user_id, period, period_start, penalty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(uuid(), g.id, uid, g.period, start, g.penalty, nowIso());
    } else db().prepare('DELETE FROM smoke_fines WHERE goal_id = ? AND period_start = ? AND settled_at IS NULL').run(g.id, start);
  }
  return over;
}

const smokeDto = (r: { id: string; user_id: string; kind: SmokeKind; at: string; date: string }): Smoke => ({ id: r.id, userId: r.user_id, kind: r.kind, at: r.at, date: r.date });

export async function smokeRoutes(app: FastifyInstance) {
  app.get('/api/smoke', async (req): Promise<SmokeData> => {
    auth(req);
    const today = todayIn(householdTz());
    const goals = goalsOf();
    const from = startOfMonth(addMonths(today, -13));
    const days = daysSince(from);
    const ends = db().prepare('SELECT user_id, MAX(at) AS last, MIN(date) AS first FROM smokes GROUP BY user_id').all() as Array<{ user_id: string; last: string; first: string }>;
    return {
      days,
      recent: (db().prepare('SELECT * FROM smokes ORDER BY at DESC LIMIT 80').all() as Parameters<typeof smokeDto>[0][]).map(smokeDto),
      last: Object.fromEntries(ends.map((e) => [e.user_id, e.last])),
      first: Object.fromEntries(ends.map((e) => [e.user_id, e.first])),
      goals: goals.map((g) => goalDto(g, days, today)),
      // offene Strafen bleiben, auch wenn das Ziel inzwischen gelöscht ist
      fines: db()
        .prepare(
          `SELECT id, goal_id AS goalId, user_id AS userId, period, period_start AS periodStart, penalty, settled_at AS settledAt
           FROM smoke_fines ORDER BY (settled_at IS NOT NULL), period_start DESC LIMIT 60`,
        )
        .all() as SmokeFine[],
    };
  });

  /** Ein Tipp. `at` nur für offline Eingetragenes (Zeitpunkt des Tippens). */
  app.post('/api/smoke', async (req) => {
    const uid = requireActing(req);
    const b = parse(z.object({ id: zId.optional(), kind: z.enum(['cig', 'joint']), at: z.string().datetime().optional() }), req.body);
    const at = b.at ? Date.parse(b.at) : Date.now();
    if (at > Date.now() + 10 * 60_000 || at < Date.now() - 31 * 86400_000) throw badRequest('Zeitpunkt ungültig');
    const id = b.id ?? uuid();
    const date = todayIn(householdTz(), at);
    const prev = db().prepare('SELECT * FROM smokes WHERE id = ?').get(id) as Parameters<typeof smokeDto>[0] | undefined;
    if (prev) return { smoke: smokeDto(prev), over: [] };
    const over = tx(() => {
      db().prepare('INSERT INTO smokes (id, user_id, kind, at, date, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, uid, b.kind, new Date(at).toISOString(), date, nowIso());
      const list = settleFines(uid, date);
      for (const g of list)
        for (const other of memberIds())
          if (other !== uid)
            notify({
              userId: other,
              type: 'smoke',
              title: `${memberName(uid)} hat das Ziel überschritten`,
              body: [smokeGoalTitle(g), g.penalty ? `Strafe: ${g.penalty}` : ''].filter(Boolean).join(' · '),
              link: '/rauchen',
              dedupe: `smoke-over:${g.id}:${periodStart(g.period, date)}`,
            });
      return list;
    })();
    emit(['smoke']);
    return { smoke: smokeDto({ id, user_id: uid, kind: b.kind, at: new Date(at).toISOString(), date }), over: over.map((g) => ({ title: smokeGoalTitle(g), penalty: g.penalty })) };
  });

  app.delete('/api/smoke/:id', async (req) => {
    const uid = requireActing(req);
    const { id } = parse(idParam, req.params);
    const cur = db().prepare('SELECT user_id, date FROM smokes WHERE id = ?').get(id) as { user_id: string; date: string } | undefined;
    if (!cur) throw notFound();
    if (cur.user_id !== uid) throw forbidden('Nur eigene Einträge');
    tx(() => {
      db().prepare('DELETE FROM smokes WHERE id = ?').run(id);
      settleFines(uid, cur.date);
    })();
    emit(['smoke']);
    return { ok: true };
  });

  // ---------- Ziele (jede Person für sich)
  app.post('/api/smoke/goals', async (req) => {
    const uid = requireActing(req);
    const b = parse(zGoal.extend({ id: zId.optional() }), req.body);
    const id = b.id ?? uuid();
    if (db().prepare('SELECT 1 FROM smoke_goals WHERE id = ?').get(id)) return { ok: true, id };
    const now = nowIso();
    tx(() => {
      db()
        .prepare('INSERT INTO smoke_goals (id, user_id, kind, max, period, penalty, start_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, uid, b.kind, b.max, b.period, b.penalty || null, todayIn(householdTz()), now, now);
      logActivity(req, 'smoke_goal', id, 'create', smokeGoalTitle(b));
      for (const other of memberIds())
        if (other !== uid)
          notify({
            userId: other,
            type: 'smoke',
            title: `Neues Ziel von ${memberName(uid)}: ${smokeGoalTitle(b)}`,
            body: b.penalty ? `sonst: ${b.penalty}` : '',
            link: '/rauchen',
            dedupe: `smoke-goal:${id}`,
          });
    })();
    emit(['smoke']);
    return { ok: true, id };
  });

  const own = (id: string, uid: string) => {
    const g = getGoal(id);
    if (!g) throw notFound();
    if (g.user_id !== uid) throw forbidden('Nur eigene Ziele');
    return g;
  };
  app.patch('/api/smoke/goals/:id', async (req) => {
    const uid = requireActing(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zGoal.partial(), req.body);
    const cur = own(id, uid);
    tx(() => {
      db()
        .prepare('UPDATE smoke_goals SET kind = ?, max = ?, period = ?, penalty = ?, updated_at = ? WHERE id = ?')
        .run(b.kind ?? cur.kind, b.max ?? cur.max, b.period ?? cur.period, b.penalty !== undefined ? b.penalty || null : cur.penalty, nowIso(), id);
      logActivity(req, 'smoke_goal', id, 'update', smokeGoalTitle({ ...cur, ...b }));
    })();
    emit(['smoke']);
    return { ok: true };
  });
  app.delete('/api/smoke/goals/:id', async (req) => {
    const uid = requireActing(req);
    requireSensitive(req, 'delete');
    const { id } = parse(idParam, req.params);
    const cur = own(id, uid);
    tx(() => {
      db().prepare('UPDATE smoke_goals SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
      logActivity(req, 'smoke_goal', id, 'delete', smokeGoalTitle(cur));
    })();
    emit(['smoke']);
    return { ok: true };
  });
  app.post('/api/smoke/goals/:id/restore', async (req) => {
    const uid = requireActing(req);
    const { id } = parse(idParam, req.params);
    const r = db().prepare('UPDATE smoke_goals SET deleted_at = NULL WHERE id = ? AND user_id = ?').run(id, uid);
    if (!r.changes) throw notFound();
    emit(['smoke']);
    return { ok: true };
  });

  /** Strafe erledigt (oder doch noch offen) – darf auch die andere Person abhaken */
  app.post('/api/smoke/fines/:id/settle', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const { done } = parse(z.object({ done: z.boolean().default(true) }), req.body ?? {});
    const cur = db().prepare('SELECT user_id, penalty, settled_at FROM smoke_fines WHERE id = ?').get(id) as { user_id: string; penalty: string; settled_at: string | null } | undefined;
    if (!cur) throw notFound();
    if (!!cur.settled_at === done) return { ok: true };
    const by = actor(req);
    const now = nowIso();
    tx(() => {
      db().prepare('UPDATE smoke_fines SET settled_at = ?, settled_by = ? WHERE id = ?').run(done ? now : null, done ? by : null, id);
      if (done)
        for (const uid of memberIds())
          if (uid !== by) notify({ userId: uid, type: 'smoke', title: `Strafe erledigt: ${cur.penalty}`, body: `${memberName(cur.user_id)} · Rauchen`, link: '/rauchen', dedupe: `smoke-settle:${id}:${now}` });
    })();
    emit(['smoke']);
    return { ok: true };
  });
}
