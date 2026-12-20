/**
 * Anstupsen & Anfragen: kurze Nachricht an die andere Person, die dort sofort aufpoppt (Live-Ereignis) und
 * per Push mehrmals vibriert. Anfragen („Essen holen?“) beantwortet die andere Person mit Ja / Später / Nein –
 * die Antwort poppt dann beim Absender auf. Offen bleibt ein Eintrag 12 Stunden.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { emitTo } from '../lib/bus';
import { uuid } from '../lib/crypto';
import { badRequest, forbidden, notFound, parse, requireUser } from '../lib/http';
import { limitFail, limitHit, memberName, partnerOf } from '../lib/auth';
import { notifyPrefs } from '../lib/settings';
import { notify, quietUntil } from '../services/notify';
import { sendPush } from '../services/push';
import type { Nudge, NudgeAnswer } from '@shared/types';

interface Row {
  id: string;
  from_user: string;
  to_user: string;
  kind: 'nudge' | 'request';
  emoji: string | null;
  text: string;
  answer: NudgeAnswer | null;
  created_at: string;
  answered_at: string | null;
  seen_by_sender: number;
}
const dto = (r: Row): Nudge => ({
  id: r.id,
  from: r.from_user,
  to: r.to_user,
  kind: r.kind,
  emoji: r.emoji,
  text: r.text,
  answer: r.answer,
  createdAt: r.created_at,
  answeredAt: r.answered_at,
});
const OPEN_MS = 12 * 3600_000;
const ANSWER_DE: Record<NudgeAnswer, string> = { yes: 'Ja! 👍', later: 'Später ⏳', no: 'Nein 🙅', seen: 'Gesehen 👀' };

/** Push nur, wenn gewollt, nicht stummgeschaltet und keine Ruhezeit */
function pushAllowed(uid: string): boolean {
  const p = notifyPrefs(uid);
  if (!p.types.nudge?.enabled || !p.types.nudge.channels.push) return false;
  if (p.muteUntil && Date.parse(p.muteUntil) > Date.now()) return false;
  return !quietUntil(uid);
}

export async function nudgeRoutes(app: FastifyInstance) {
  /** Offenes für mich (eingegangen, unbeantwortet) + Antworten auf meine Anfragen, die ich noch nicht gesehen habe */
  app.get('/api/nudges', async (req) => {
    const uid = requireUser(req);
    const since = new Date(Date.now() - OPEN_MS).toISOString();
    const incoming = db()
      .prepare('SELECT * FROM nudges WHERE to_user = ? AND answer IS NULL AND created_at > ? ORDER BY created_at')
      .all(uid, since) as Row[];
    const answers = db()
      .prepare('SELECT * FROM nudges WHERE from_user = ? AND kind = ? AND answer IS NOT NULL AND seen_by_sender = 0 AND created_at > ? ORDER BY answered_at')
      .all(uid, 'request', since) as Row[];
    const sent = db()
      .prepare('SELECT * FROM nudges WHERE from_user = ? AND created_at > ? ORDER BY created_at DESC LIMIT 10')
      .all(uid, since) as Row[];
    return { incoming: incoming.map(dto), answers: answers.map(dto), sent: sent.map(dto) };
  });

  app.post('/api/nudges', async (req) => {
    const uid = requireUser(req);
    const b = parse(
      z.object({
        id: z.string().uuid().optional(),
        kind: z.enum(['nudge', 'request']),
        emoji: z.string().max(16).nullable().optional(),
        text: z.string().trim().max(200).default(''),
      }),
      req.body,
    );
    const to = partnerOf(uid);
    if (!to) throw notFound('Niemand zum Anstupsen');
    if (b.kind === 'request' && !b.text) throw badRequest('Was möchtest du fragen?');
    const key = `nudge:${uid}`;
    if (limitHit(key, 12, 10 * 60_000)) throw badRequest('Genug gestupst – kurz warten', 'too_often');
    limitFail(key, 12, 10 * 60_000);
    const id = b.id ?? uuid();
    const existing = db().prepare('SELECT * FROM nudges WHERE id = ?').get(id) as Row | undefined;
    if (existing) {
      if (existing.from_user !== uid) throw forbidden();
      return dto(existing);
    }
    const now = nowIso();
    const name = memberName(uid);
    const text = b.text || (b.kind === 'nudge' ? 'Stups!' : '');
    const emoji = b.emoji || (b.kind === 'nudge' ? '👉' : '🙋');
    const title = b.kind === 'nudge' ? `${emoji} ${name} stupst dich an` : `${emoji} ${name} fragt`;
    tx(() => {
      db()
        .prepare('INSERT INTO nudges (id, from_user, to_user, kind, emoji, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, uid, to, b.kind, emoji, text, now);
      // im Hinweis-Verlauf festhalten; Push kommt unten sofort und vibriert mehrmals
      notify({ userId: to, type: 'nudge', title, body: text, link: `/?stups=${id}`, dedupe: `nudge:${id}`, channels: { push: false, whatsapp: false } });
    })();
    emitTo(to, ['nudges'], { nudge: id });
    emitTo(uid, ['nudges']);
    if (pushAllowed(to))
      void sendPush(to, { title, body: text, link: `/?stups=${id}`, group: `nudge-${id}`, area: 'Anstupsen', emoji, strong: true }).catch(() => {});
    return dto(db().prepare('SELECT * FROM nudges WHERE id = ?').get(id) as Row);
  });

  app.post('/api/nudges/:id/answer', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const b = parse(z.object({ answer: z.enum(['yes', 'later', 'no', 'seen']) }), req.body);
    const r = db().prepare('SELECT * FROM nudges WHERE id = ? AND to_user = ?').get(id, uid) as Row | undefined;
    if (!r) throw notFound('Nicht gefunden');
    if (r.answer) return dto(r);
    const answer: NudgeAnswer = r.kind === 'nudge' ? 'seen' : b.answer;
    tx(() => {
      db().prepare('UPDATE nudges SET answer = ?, answered_at = ? WHERE id = ?').run(answer, nowIso(), id);
    })();
    emitTo(r.from_user, ['nudges'], { nudgeAnswer: id });
    emitTo(uid, ['nudges']);
    if (r.kind === 'request') {
      const title = `${memberName(uid)}: ${ANSWER_DE[answer]}`;
      const body = `${r.emoji ?? ''} ${r.text}`.trim();
      notify({ userId: r.from_user, type: 'nudge', title, body, link: '/', dedupe: `nudge-answer:${id}`, channels: { push: false, whatsapp: false } });
      if (pushAllowed(r.from_user)) void sendPush(r.from_user, { title, body, link: '/', group: `nudge-${id}`, area: 'Anfrage', emoji: r.emoji ?? '🙋' }).catch(() => {});
    }
    return dto(db().prepare('SELECT * FROM nudges WHERE id = ?').get(id) as Row);
  });

  /** Absender hat die Antwort gesehen → nicht erneut aufpoppen */
  app.post('/api/nudges/:id/seen', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const r = db().prepare('UPDATE nudges SET seen_by_sender = 1 WHERE id = ? AND from_user = ?').run(id, uid);
    if (!r.changes) throw notFound('Nicht gefunden');
    return { ok: true };
  });
}
