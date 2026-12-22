import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { auth, badRequest, forbidden, idParam, notFound, parse, requireActing, zDate, zId } from '../lib/http';
import { isMember, memberName } from '../lib/auth';
import { getHousehold, householdTz } from '../lib/settings';
import { sortMilestones, type StarMilestone } from '@shared/settings';
import { logActivity } from '../lib/activity';
import { notify } from '../services/notify';
import { todayIn } from '@shared/dates';
import type { Star } from '@shared/types';

interface StarRow {
  id: string;
  from_user: string | null;
  to_user: string;
  reason: string | null;
  message: string | null;
  given_at: string;
  date: string;
  source: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  revoke_note: string | null;
}

export const starDto = (r: StarRow): Star => ({
  id: r.id,
  fromUser: r.from_user,
  toUser: r.to_user,
  reason: r.reason,
  message: r.message,
  givenAt: r.given_at,
  date: r.date,
  source: r.source,
  revokedAt: r.revoked_at,
  revokedBy: r.revoked_by,
  revokeNote: r.revoke_note,
});

/**
 * Stern vergeben. `source` macht die Vergabe idempotent (z. B. 'praise:<vorgang>' → höchstens ein Stern je Lobmeldung).
 */
export function giveStar(input: {
  id?: string;
  from: string | null;
  to: string;
  reason?: string | null;
  message?: string | null;
  date?: string | null;
  source?: string | null;
}): { star: StarRow; created: boolean; milestone?: StarMilestone & { count: number } } {
  if (input.source) {
    const prev = db().prepare('SELECT * FROM stars WHERE source = ?').get(input.source) as StarRow | undefined;
    if (prev) return { star: prev, created: false };
  }
  const id = input.id ?? uuid();
  const prev = db().prepare('SELECT * FROM stars WHERE id = ?').get(id) as StarRow | undefined;
  if (prev) return { star: prev, created: false };
  db()
    .prepare('INSERT INTO stars (id, from_user, to_user, reason, message, given_at, date, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, input.from, input.to, input.reason ?? null, input.message ?? null, nowIso(), input.date ?? todayIn(householdTz()), input.source ?? null);
  const star = db().prepare('SELECT * FROM stars WHERE id = ?').get(id) as StarRow;
  notify({
    userId: input.to,
    type: 'star',
    title: input.from ? `${memberName(input.from)} hat dir einen Stern gegeben` : 'Du hast einen Stern bekommen',
    body: input.reason || input.message || 'Einfach so – weil du eine gute Nudel bist.',
    link: '/sterne',
    dedupe: `star:${id}`,
  });
  const milestone = reachedMilestone(star);
  if (milestone) {
    for (const uid of [input.to, input.from].filter((x): x is string => !!x))
      notify({
        userId: uid,
        type: 'star',
        title: `${milestone.at} Sterne für ${memberName(input.to)}!`,
        body: milestone.label,
        link: '/sterne',
        dedupe: `milestone:${input.to}:${star.date.slice(0, 7)}:${milestone.at}:${uid}`,
      });
  }
  return { star, created: true, milestone: milestone ?? undefined };
}

/** Hat dieser Stern genau ein Zwischenziel erreicht? (zählt je Monat oder insgesamt) */
export function reachedMilestone(star: StarRow): (StarMilestone & { count: number }) | null {
  const s = getHousehold().stars;
  const ms = sortMilestones(s.milestones ?? []);
  if (!ms.length) return null;
  const { n } = (
    s.milestoneScope === 'total'
      ? db().prepare('SELECT COUNT(*) AS n FROM stars WHERE to_user = ? AND revoked_at IS NULL').get(star.to_user)
      : db()
          .prepare("SELECT COUNT(*) AS n FROM stars WHERE to_user = ? AND revoked_at IS NULL AND substr(date, 1, 7) = ?")
          .get(star.to_user, star.date.slice(0, 7))
  ) as { n: number };
  const hit = ms.find((m) => m.at === n);
  return hit ? { ...hit, count: n } : null;
}

export async function starRoutes(app: FastifyInstance) {
  app.get('/api/stars', async (req) => {
    auth(req);
    const q = parse(z.object({ from: zDate.optional(), to: zDate.optional() }), req.query);
    const rows = (
      q.from
        ? db()
            .prepare('SELECT * FROM stars WHERE date BETWEEN ? AND ? ORDER BY given_at DESC')
            .all(q.from, q.to ?? '9999-12-31')
        : db().prepare('SELECT * FROM stars ORDER BY given_at DESC LIMIT 2000').all()
    ) as StarRow[];
    const totals = db()
      .prepare(
        "SELECT to_user, COUNT(*) AS n FROM stars WHERE revoked_at IS NULL GROUP BY to_user",
      )
      .all() as Array<{ to_user: string; n: number }>;
    return { stars: rows.map(starDto), totals: Object.fromEntries(totals.map((t) => [t.to_user, t.n])) };
  });

  app.post('/api/stars', async (req) => {
    auth(req);
    const from = requireActing(req, 'Bitte auswählen, wer den Stern vergibt');
    const b = parse(
      z.object({
        id: zId.optional(),
        to: zId,
        reason: z.string().trim().max(120).nullable().optional(),
        message: z.string().trim().max(500).nullable().optional(),
        date: zDate.nullable().optional(),
      }),
      req.body,
    );
    if (!isMember(b.to)) throw badRequest('Unbekannte Person');
    if (b.to === from) throw forbidden('Sterne gibt es nur für die andere Person 😉', 'self_star');
    const res = tx(() => {
      const r = giveStar({ id: b.id, from, to: b.to, reason: b.reason, message: b.message, date: b.date });
      if (r.created) logActivity(req, 'star', r.star.id, 'give', `Stern für ${memberName(b.to)}${b.reason ? `: ${b.reason}` : ''}`);
      return r;
    })();
    emit(['stars'], res.created ? { celebrate: { kind: 'star', to: b.to, from, id: res.star.id, milestone: res.milestone?.label ?? null } } : {});
    return starDto(res.star);
  });

  /** Grund/Nachricht nachträglich ändern */
  app.patch('/api/stars/:id', async (req) => {
    auth(req);
    requireActing(req);
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({
        reason: z.string().trim().max(120).nullable().optional(),
        message: z.string().trim().max(500).nullable().optional(),
      }),
      req.body,
    );
    const s = db().prepare('SELECT * FROM stars WHERE id = ?').get(id) as StarRow | undefined;
    if (!s) throw notFound();
    tx(() => {
      db()
        .prepare('UPDATE stars SET reason = ?, message = ? WHERE id = ?')
        .run(b.reason !== undefined ? b.reason || null : s.reason, b.message !== undefined ? b.message || null : s.message, id);
      logActivity(req, 'star', id, 'update', `Stern geändert${b.reason ? `: ${b.reason}` : ''}`);
    })();
    emit(['stars']);
    return starDto(db().prepare('SELECT * FROM stars WHERE id = ?').get(id) as StarRow);
  });

  /** Falsch vergebenen Stern korrigieren (bleibt in der Historie sichtbar). */
  app.post('/api/stars/:id/revoke', async (req) => {
    auth(req);
    const who = requireActing(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ note: z.string().trim().max(200).nullable().optional() }), req.body);
    const s = db().prepare('SELECT * FROM stars WHERE id = ?').get(id) as StarRow | undefined;
    if (!s) throw notFound();
    if (s.revoked_at) return starDto(s);
    db().prepare('UPDATE stars SET revoked_at = ?, revoked_by = ?, revoke_note = ? WHERE id = ?').run(nowIso(), who, b.note ?? null, id);
    logActivity(req, 'star', id, 'revoke', `Stern korrigiert${b.note ? `: ${b.note}` : ''}`);
    emit(['stars']);
    return starDto(db().prepare('SELECT * FROM stars WHERE id = ?').get(id) as StarRow);
  });

  app.post('/api/stars/:id/restore', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('UPDATE stars SET revoked_at = NULL, revoked_by = NULL, revoke_note = NULL WHERE id = ?').run(id);
    emit(['stars']);
    return { ok: true };
  });
}
