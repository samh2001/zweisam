/**
 * Regeln: für wen (eine Person oder beide) und was passiert, wenn man sich nicht daran hält.
 * Ein Verstoß merkt sich die Strafe zum Zeitpunkt des Eintragens; sie bleibt offen, bis sie abgehakt ist.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { emit } from '../lib/bus';
import { uuid } from '../lib/crypto';
import { actor, auth, badRequest, idParam, notFound, parse, requireSensitive, zColor, zDate, zIcon, zId, zName } from '../lib/http';
import { isMember, memberIds, memberName } from '../lib/auth';
import { householdTz } from '../lib/settings';
import { logActivity } from '../lib/activity';
import { notify } from '../services/notify';
import { todayIn } from '@shared/dates';
import type { HouseRule, RuleBreak } from '@shared/types';

interface RuleRow {
  id: string;
  title: string;
  note: string | null;
  icon: string;
  color: string;
  who: string;
  penalty: string | null;
  active: number;
  created_by: string | null;
  created_at: string;
  deleted_at: string | null;
}
interface BreakRow {
  id: string;
  rule_id: string;
  rule_title: string;
  user_id: string;
  date: string;
  note: string | null;
  penalty: string | null;
  settled_at: string | null;
  created_by: string | null;
  created_at: string;
}

const ruleDto = (r: RuleRow): HouseRule => ({
  id: r.id,
  title: r.title,
  note: r.note,
  icon: r.icon,
  color: r.color,
  who: r.who,
  penalty: r.penalty,
  active: !!r.active,
  kept: Object.fromEntries(
    (db().prepare('SELECT user_id, COUNT(*) AS n, MAX(date) AS last FROM rule_keeps WHERE rule_id = ? GROUP BY user_id').all(r.id) as Array<{ user_id: string; n: number; last: string }>).map((k) => [
      k.user_id,
      { n: k.n, last: k.last },
    ]),
  ),
  createdBy: r.created_by,
  createdAt: r.created_at,
});
const breakDto = (r: BreakRow): RuleBreak => ({
  id: r.id,
  ruleId: r.rule_id,
  ruleTitle: r.rule_title,
  userId: r.user_id,
  date: r.date,
  note: r.note,
  penalty: r.penalty,
  settledAt: r.settled_at,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

const getRule = (id: string) => db().prepare('SELECT * FROM rules WHERE id = ? AND deleted_at IS NULL').get(id) as RuleRow | undefined;
const getBreak = (id: string) =>
  db().prepare('SELECT b.*, r.title AS rule_title FROM rule_breaks b JOIN rules r ON r.id = b.rule_id WHERE b.id = ? AND r.deleted_at IS NULL').get(id) as BreakRow | undefined;

const zWho = z.union([z.literal('both'), zId]);
const zRuleBody = z.object({
  title: zName(120),
  note: z.string().trim().max(1000).nullable().optional(),
  icon: zIcon,
  color: zColor,
  who: zWho,
  penalty: z.string().trim().max(200).nullable().optional(),
});
function checkWho(who: string | undefined) {
  if (who && who !== 'both' && !isMember(who)) throw badRequest('Unbekannte Person');
}

export async function ruleRoutes(app: FastifyInstance) {
  app.get('/api/rules', async (req) => {
    auth(req);
    const rules = (db().prepare('SELECT * FROM rules WHERE deleted_at IS NULL ORDER BY active DESC, created_at').all() as RuleRow[]).map(ruleDto);
    // offene Strafen immer, Erledigtes nur die letzten
    const breaks = (
      db()
        .prepare(
          `SELECT b.*, r.title AS rule_title FROM rule_breaks b JOIN rules r ON r.id = b.rule_id
           WHERE r.deleted_at IS NULL ORDER BY (b.settled_at IS NOT NULL), b.date DESC, b.created_at DESC LIMIT 200`,
        )
        .all() as BreakRow[]
    ).map(breakDto);
    return { rules, breaks };
  });

  app.post('/api/rules', async (req) => {
    auth(req);
    const b = parse(zRuleBody.extend({ id: zId.optional() }), req.body);
    checkWho(b.who);
    const id = b.id ?? uuid();
    const by = actor(req);
    const prev = db().prepare('SELECT * FROM rules WHERE id = ?').get(id) as RuleRow | undefined;
    if (prev) return ruleDto(prev);
    const now = nowIso();
    tx(() => {
      db()
        .prepare('INSERT INTO rules (id, title, note, icon, color, who, penalty, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.title, b.note || null, b.icon, b.color, b.who, b.penalty || null, by, now, now);
      logActivity(req, 'rule', id, 'create', `Regel: ${b.title}`);
      for (const uid of memberIds()) {
        if (uid === by) continue;
        notify({
          userId: uid,
          type: 'rule',
          title: `Neue Regel${by ? ` von ${memberName(by)}` : ''}: ${b.title}`,
          body: [`Gilt für ${b.who === 'both' ? 'beide' : b.who === uid ? 'dich' : memberName(b.who)}`, b.penalty ? `sonst: ${b.penalty}` : ''].filter(Boolean).join(' · '),
          link: `/regeln?r=${id}`,
          dedupe: `rule:${id}`,
        });
      }
    })();
    emit(['rules']);
    return ruleDto(getRule(id)!);
  });

  app.patch('/api/rules/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zRuleBody.partial().extend({ active: z.boolean().optional() }), req.body);
    const cur = getRule(id);
    if (!cur) throw notFound();
    checkWho(b.who);
    tx(() => {
      db()
        .prepare('UPDATE rules SET title = ?, note = ?, icon = ?, color = ?, who = ?, penalty = ?, active = ?, updated_at = ? WHERE id = ?')
        .run(
          b.title ?? cur.title,
          b.note !== undefined ? b.note || null : cur.note,
          b.icon ?? cur.icon,
          b.color ?? cur.color,
          b.who ?? cur.who,
          b.penalty !== undefined ? b.penalty || null : cur.penalty,
          b.active === undefined ? cur.active : b.active ? 1 : 0,
          nowIso(),
          id,
        );
      logActivity(req, 'rule', id, 'update', b.active === undefined ? `Regel geändert: ${b.title ?? cur.title}` : b.active ? 'Regel gilt wieder' : 'Regel pausiert');
    })();
    emit(['rules']);
    return ruleDto(getRule(id)!);
  });

  app.delete('/api/rules/:id', async (req) => {
    auth(req);
    requireSensitive(req, 'delete');
    const { id } = parse(idParam, req.params);
    const cur = getRule(id);
    if (!cur) throw notFound();
    tx(() => {
      db().prepare('UPDATE rules SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
      logActivity(req, 'rule', id, 'delete', `Regel gelöscht: ${cur.title}`);
    })();
    emit(['rules', 'trash']);
    return { ok: true };
  });
  app.post('/api/rules/:id/restore', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const r = db().prepare('UPDATE rules SET deleted_at = NULL WHERE id = ?').run(id);
    if (!r.changes) throw notFound();
    emit(['rules', 'trash']);
    return { ok: true };
  });

  // ---------- Eingehalten (heute, je Person einmal; erneutes Tippen nimmt es zurück)
  app.post('/api/rules/:id/keep', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ userIds: z.array(zId).min(1).max(10), kept: z.boolean() }), req.body);
    const rule = getRule(id);
    if (!rule) throw notFound();
    if (!b.userIds.every(isMember)) throw badRequest('Unbekannte Person');
    if (rule.who !== 'both' && b.userIds.some((u) => u !== rule.who)) throw badRequest('Die Regel gilt nicht für diese Person');
    const date = todayIn(householdTz());
    const by = actor(req);
    tx(() => {
      for (const uid of new Set(b.userIds)) {
        if (b.kept && db().prepare('SELECT 1 FROM rule_breaks WHERE rule_id = ? AND user_id = ? AND date = ?').get(id, uid, date))
          throw badRequest(`Für ${memberName(uid)} ist heute schon ein Verstoß eingetragen`);
        const r = b.kept
          ? db().prepare('INSERT OR IGNORE INTO rule_keeps (rule_id, user_id, date, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(id, uid, date, by, nowIso())
          : db().prepare('DELETE FROM rule_keeps WHERE rule_id = ? AND user_id = ? AND date = ?').run(id, uid, date);
        if (r.changes) logActivity(req, 'rule', id, b.kept ? 'keep' : 'unkeep', `${b.kept ? 'Eingehalten' : 'Eingehalten zurückgenommen'} (${memberName(uid)})`);
      }
    })();
    emit(['rules']);
    return ruleDto(getRule(id)!);
  });

  // ---------- Verstöße
  app.post('/api/rules/:id/breaks', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ id: zId.optional(), userId: zId, date: zDate.optional(), note: z.string().trim().max(300).nullable().optional() }), req.body);
    const rule = getRule(id);
    if (!rule) throw notFound();
    if (!isMember(b.userId)) throw badRequest('Unbekannte Person');
    if (rule.who !== 'both' && rule.who !== b.userId) throw badRequest('Die Regel gilt nicht für diese Person');
    const bid = b.id ?? uuid();
    const prev = getBreak(bid);
    if (prev) return breakDto(prev);
    const by = actor(req);
    tx(() => {
      db()
        .prepare('INSERT INTO rule_breaks (id, rule_id, user_id, date, note, penalty, settled_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        // ohne Strafe gibt es nichts abzuhaken
        .run(bid, id, b.userId, b.date ?? todayIn(householdTz()), b.note || null, rule.penalty, rule.penalty ? null : nowIso(), by, nowIso());
      // am selben Tag gilt die Regel damit nicht mehr als eingehalten
      db().prepare('DELETE FROM rule_keeps WHERE rule_id = ? AND user_id = ? AND date = ?').run(id, b.userId, b.date ?? todayIn(householdTz()));
      logActivity(req, 'rule', id, 'break', `Nicht eingehalten von ${memberName(b.userId)}${b.note ? `: ${b.note}` : ''}`);
      for (const uid of memberIds()) {
        if (uid === by) continue;
        notify({
          userId: uid,
          type: 'rule',
          title: uid === b.userId ? `Regel nicht eingehalten: ${rule.title}` : `${memberName(b.userId)} hat eine Regel nicht eingehalten: ${rule.title}`,
          body: [rule.penalty ? `Strafe: ${rule.penalty}` : '', b.note ?? ''].filter(Boolean).join(' · '),
          link: `/regeln?r=${id}`,
          dedupe: `rule-break:${bid}`,
        });
      }
    })();
    emit(['rules']);
    return breakDto(getBreak(bid)!);
  });

  /** Strafe erledigt (oder doch noch offen) */
  app.post('/api/rules/breaks/:id/settle', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const { done } = parse(z.object({ done: z.boolean().default(true) }), req.body ?? {});
    const cur = getBreak(id);
    if (!cur) throw notFound();
    if (!!cur.settled_at === done) return breakDto(cur);
    const by = actor(req);
    const now = nowIso();
    tx(() => {
      db().prepare('UPDATE rule_breaks SET settled_at = ?, settled_by = ? WHERE id = ?').run(done ? now : null, done ? by : null, id);
      logActivity(req, 'rule', cur.rule_id, 'settle', `Strafe ${done ? 'erledigt' : 'wieder offen'}${cur.penalty ? `: ${cur.penalty}` : ''} (${memberName(cur.user_id)})`);
      if (done)
        for (const uid of memberIds())
          if (uid !== by)
            notify({
              userId: uid,
              type: 'rule',
              title: `Strafe erledigt${cur.penalty ? `: ${cur.penalty}` : ''}`,
              body: `${memberName(cur.user_id)} · ${cur.rule_title}`,
              link: `/regeln?r=${cur.rule_id}`,
              dedupe: `rule-settle:${id}:${now}`,
            });
    })();
    emit(['rules']);
    return breakDto(getBreak(id)!);
  });

  app.delete('/api/rules/breaks/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const cur = getBreak(id);
    if (!cur) throw notFound();
    tx(() => {
      db().prepare('DELETE FROM rule_breaks WHERE id = ?').run(id);
      logActivity(req, 'rule', cur.rule_id, 'unbreak', `Eintrag entfernt (${memberName(cur.user_id)})`);
    })();
    emit(['rules']);
    return { ok: true };
  });
}
