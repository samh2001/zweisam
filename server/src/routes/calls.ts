/**
 * Anrufe (Ton/Video) zwischen den beiden Personen. Bild und Ton laufen per WebRTC Ende-zu-Ende verschlüsselt von Gerät zu
 * Gerät; der Server lässt es nur klingeln und reicht die Verbindungsdaten weiter. Alles liegt nur im Arbeitsspeicher –
 * höchstens ein Anruf gleichzeitig. Jeder Anruf gehört genau einem Gerät (Sitzung) je Seite.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { emitPersonal } from '../lib/bus';
import { uuid } from '../lib/crypto';
import { auth, badRequest, conflict, forbidden, notFound, parse, requireUser, tooMany } from '../lib/http';
import { limitFail, limitHit, memberName, partnerOf } from '../lib/auth';
import { notifyPrefs } from '../lib/settings';
import { notify, quietUntil } from '../services/notify';
import { sendPush } from '../services/push';
import { iceServers } from '../services/turn';
import type { CallEnd, CallInfo, CallState } from '@shared/types';

export const RING_MS = 45_000;
/** Klingel-Push so oft wiederholen: iPhones zeigen nur eine Mitteilung je Push, Android legt die App dazwischen schlafen */
export const RING_AGAIN_MS = 5000;
/** so lange darf ein Gerät still sein, bevor der Anruf als abgerissen gilt */
export const SILENT_MS = 60_000;

interface Call {
  id: string;
  from: string;
  to: string;
  video: boolean;
  state: CallState;
  end: CallEnd | null;
  createdAt: number;
  sess: { from: string; to: string | null };
  seen: { from: number; to: number };
  /** Nachrichten an die jeweilige Seite (Verbindungsdaten) */
  box: { from: string[]; to: string[] };
}
type Side = 'from' | 'to';

let current: Call | null = null;

function finish(c: Call, end: CallEnd) {
  if (c.state === 'ended') return;
  const rang = c.state === 'ringing';
  c.state = 'ended';
  c.end = end;
  emitPersonal(c.from, { call: c.id });
  emitPersonal(c.to, { call: c.id });
  if (rang && (end === 'missed' || end === 'cancelled'))
    notify({ userId: c.to, type: 'nudge', title: `Verpasster ${c.video ? 'Videoanruf' : 'Anruf'} von ${memberName(c.from)}`, body: '', link: '/chat', dedupe: `call:${c.id}` });
}

/** Zeitüberschreitungen – läuft alle paar Sekunden und vor jeder Abfrage */
export function sweepCalls(now = Date.now()) {
  const c = current;
  if (!c) return;
  if (c.state === 'ringing' && (now - c.createdAt > RING_MS || now - c.seen.from > 25_000)) finish(c, 'missed');
  else if (c.state === 'active' && (now - c.seen.from > SILENT_MS || now - c.seen.to > SILENT_MS)) finish(c, 'lost');
  if (c.state === 'ended' && now - c.createdAt > RING_MS && now - Math.max(c.seen.from, c.seen.to) > 5 * 60_000) current = null;
}

function dto(c: Call, uid: string): CallInfo {
  return { id: c.id, from: c.from, to: c.to, video: c.video, state: c.state, end: c.end, role: c.from === uid ? 'caller' : 'callee' };
}

/** Anruf, an dem genau dieses Gerät beteiligt ist */
function mine(req: FastifyRequest): { c: Call; side: Side; uid: string } {
  const uid = requireUser(req);
  const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
  sweepCalls();
  if (!current || current.id !== id || (current.from !== uid && current.to !== uid)) throw notFound('Anruf ist beendet');
  const side: Side = current.from === uid ? 'from' : 'to';
  return { c: current, side, uid };
}
function assertDevice(req: FastifyRequest, c: Call, side: Side) {
  if (c.sess[side] !== auth(req).sessionId) throw conflict('Der Anruf läuft auf einem anderen Gerät');
}

function pushAllowed(uid: string): boolean {
  const p = notifyPrefs(uid);
  if (!p.types.chat?.enabled || !p.types.chat.channels.push) return false;
  if (p.muteUntil && Date.parse(p.muteUntil) > Date.now()) return false;
  return !quietUntil(uid);
}

/** Klingeln über Push, bis angenommen, abgelehnt oder vorbei */
function ring(c: Call) {
  const title = `${memberName(c.from)} ruft an`;
  const go = () => {
    sweepCalls();
    if (c.state !== 'ringing') return;
    void sendPush(
      c.to,
      { title, body: c.video ? 'Videoanruf' : 'Anruf', link: '/chat', group: `call-${c.id}`, strong: true, call: c.id },
      Math.max(5, Math.round((c.createdAt + RING_MS - Date.now()) / 1000)),
      // „Topic“ erlaubt höchstens 32 Zeichen
      `call${c.id.replaceAll('-', '').slice(0, 24)}`,
    ).catch(() => {});
    setTimeout(go, RING_AGAIN_MS).unref();
  };
  go();
}

export async function callRoutes(app: FastifyInstance) {
  const timer = setInterval(() => sweepCalls(), 5000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    current = null;
  });

  app.get('/api/calls/ice', async (req) => {
    requireUser(req);
    return { iceServers: iceServers() };
  });

  /** Klingelt es gerade für mich? */
  app.get('/api/calls/current', async (req) => {
    const uid = requireUser(req);
    sweepCalls();
    const c = current;
    return { call: c && c.state === 'ringing' && c.to === uid ? dto(c, uid) : null };
  });

  app.post('/api/calls', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ video: z.boolean() }), req.body);
    const to = partnerOf(uid);
    if (!to) throw notFound('Niemand zum Anrufen');
    sweepCalls();
    const sid = auth(req).sessionId;
    const now = Date.now();
    if (current && current.state !== 'ended') {
      // beide rufen gleichzeitig an → direkt verbinden
      if (current.state === 'ringing' && current.to === uid) {
        current.state = 'active';
        current.sess.to = sid;
        current.seen.to = now;
        emitPersonal(current.from, { call: current.id });
        emitPersonal(current.to, { call: current.id });
        return dto(current, uid);
      }
      if (current.from !== uid || current.state === 'active') throw badRequest('Es läuft schon ein Anruf', 'busy');
      finish(current, 'cancelled');
    }
    const key = `call:${uid}`;
    if (limitHit(key, 15, 10 * 60_000)) throw tooMany();
    limitFail(key, 15, 10 * 60_000);
    const c: Call = {
      id: uuid(),
      from: uid,
      to,
      video: b.video,
      state: 'ringing',
      end: null,
      createdAt: now,
      sess: { from: sid, to: null },
      seen: { from: now, to: now },
      box: { from: [], to: [] },
    };
    current = c;
    emitPersonal(to, { call: c.id });
    if (pushAllowed(to)) ring(c);
    return dto(c, uid);
  });

  app.post('/api/calls/:id/accept', async (req) => {
    const { c, side, uid } = mine(req);
    if (side !== 'to') throw forbidden();
    const sid = auth(req).sessionId;
    if (c.state === 'ended') throw notFound('Anruf ist beendet');
    if (c.state === 'active' && c.sess.to !== sid) throw conflict('Auf einem anderen Gerät angenommen');
    c.state = 'active';
    c.sess.to = sid;
    c.seen.to = Date.now();
    emitPersonal(c.from, { call: c.id });
    emitPersonal(c.to, { call: c.id });
    // das Angebot des Anrufers liegt schon bereit: gleich mitgeben spart einen Weg
    return { ...dto(c, uid), signals: c.box.to, next: c.box.to.length };
  });

  app.post('/api/calls/:id/end', async (req) => {
    const { c, side } = mine(req);
    if (c.state === 'ringing') finish(c, side === 'from' ? 'cancelled' : 'declined');
    else if (c.state === 'active') {
      assertDevice(req, c, side);
      finish(c, 'hangup');
    }
    return { ok: true };
  });

  /** Verbindungsdaten an die andere Seite. Der Anrufer darf sie schon beim Klingeln ablegen – heraus gibt es sie erst nach dem Annehmen. */
  app.post('/api/calls/:id/signal', async (req) => {
    const { c, side } = mine(req);
    assertDevice(req, c, side);
    const early = c.state === 'ringing' && side === 'from';
    if (c.state !== 'active' && !early) throw badRequest('Anruf ist nicht verbunden', 'not_active');
    const b = parse(z.object({ data: z.string().min(2).max(60_000) }), req.body);
    const other: Side = side === 'from' ? 'to' : 'from';
    if (c.box[other].length >= 1500) throw tooMany();
    c.box[other].push(b.data);
    if (!early) emitPersonal(c[other], { call: c.id });
    return { ok: true };
  });

  /** Stand + neue Nachrichten ab `after`; zugleich Lebenszeichen dieses Geräts */
  app.get('/api/calls/:id', async (req) => {
    const { c, side, uid } = mine(req);
    const { after } = parse(z.object({ after: z.coerce.number().int().min(0).default(0) }), req.query);
    const own = c.sess[side] === auth(req).sessionId;
    if (own) c.seen[side] = Date.now();
    // auf einem anderen Gerät angenommen → hier nur aufhören zu klingeln
    if (!own && c.state === 'active') return { call: { ...dto(c, uid), state: 'ended', end: 'elsewhere' } as CallInfo, signals: [], next: 0 };
    return { call: dto(c, uid), signals: own ? c.box[side].slice(after) : [], next: own ? c.box[side].length : 0 };
  });
}
