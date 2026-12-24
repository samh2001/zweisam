import { QUICK_ACTIONS, type QuickKey } from '@shared/quick';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { db, nowIso, json } from '../db/db';
import { randomToken, secretHash, uuid } from './crypto';
import type { AuthContext } from './http';
import { MODULES, defaultWall, mergeDefaults, type ModuleKey, type WallSettings } from '@shared/settings';
import type { Person } from '@shared/types';

export const COOKIE = 'zw_session';
const DAY = 86400000;
/** Sitzungsdauer (gleitend): Handy 180 Tage, Wandtablet 400 Tage */
const TTL = { user: 180 * DAY, wall: 400 * DAY };

interface SessionRow {
  id: string;
  kind: 'user' | 'wall';
  user_id: string | null;
  device_id: string | null;
  expires_at: string;
  last_seen: string;
}

export function createSession(
  reply: FastifyReply,
  kind: 'user' | 'wall',
  userId: string | null,
  deviceId: string | null,
  ua: string | undefined,
  label?: string,
): string {
  const token = randomToken(32);
  const now = Date.now();
  db()
    .prepare(
      `INSERT INTO sessions (id, kind, user_id, device_id, created_at, last_seen, expires_at, user_agent, label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      secretHash(token),
      kind,
      userId,
      deviceId,
      new Date(now).toISOString(),
      new Date(now).toISOString(),
      new Date(now + TTL[kind]).toISOString(),
      (ua || '').slice(0, 300),
      label ?? null,
    );
  setCookie(reply, token, TTL[kind]);
  return token;
}

export function setCookie(reply: FastifyReply, token: string, ttlMs: number) {
  reply.setCookie(COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: Math.floor(ttlMs / 1000),
  });
}

export function clearCookie(reply: FastifyReply) {
  reply.clearCookie(COOKIE, { path: '/' });
}

export function destroySession(req: FastifyRequest) {
  if (req.auth) db().prepare('DELETE FROM sessions WHERE id = ?').run(req.auth.sessionId);
}

export function wallSettings(deviceId: string): WallSettings {
  const row = db().prepare('SELECT settings FROM devices WHERE id = ?').get(deviceId) as { settings: string } | undefined;
  return mergeDefaults(defaultWall(), json(row?.settings, {}));
}

/** Sitzung aus Cookie auflösen, gleitend verlängern und Anmeldekontext bauen. */
export function resolveAuth(req: FastifyRequest, reply: FastifyReply): AuthContext | null {
  const token = req.cookies?.[COOKIE];
  if (!token) return null;
  const id = secretHash(token);
  const s = db().prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
  if (!s) return null;
  const now = Date.now();
  if (Date.parse(s.expires_at) < now) {
    db().prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return null;
  }
  if (s.kind === 'user') {
    const u = db().prepare('SELECT disabled FROM users WHERE id = ?').get(s.user_id) as { disabled: number } | undefined;
    if (!u || u.disabled) return null;
  }
  // höchstens alle 10 Minuten verlängern (schont die Datenbank)
  if (now - Date.parse(s.last_seen) > 10 * 60000) {
    const ttl = TTL[s.kind];
    db()
      .prepare('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id = ?')
      .run(new Date(now).toISOString(), new Date(now + ttl).toISOString(), id);
    if (s.device_id) db().prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(new Date(now).toISOString(), s.device_id);
    setCookie(reply, token, ttl);
  }

  let wall: WallSettings | null = null;
  let acting: string | null = s.user_id;
  const elevated = new Set<string>();
  if (s.kind === 'wall' && s.device_id) {
    const dev = db().prepare('SELECT id FROM devices WHERE id = ?').get(s.device_id);
    if (!dev) return null;
    wall = wallSettings(s.device_id);
    const hdr = req.headers['x-acting-user'];
    const want = typeof hdr === 'string' && hdr ? hdr : null;
    acting = want && isMember(want) ? want : null;
    const rows = db()
      .prepare('SELECT user_id FROM elevations WHERE device_id = ? AND until > ?')
      .all(s.device_id, new Date(now).toISOString()) as Array<{ user_id: string }>;
    for (const r of rows) elevated.add(r.user_id);
  }
  return { sessionId: id, kind: s.kind, userId: s.user_id, deviceId: s.device_id, acting, wall, elevated };
}

// ---------------------------------------------------------------- Personen

interface UserRow {
  id: string;
  username: string;
  name: string;
  color: string;
  accent: string;
  icon: string;
  emoji: string | null;
  avatar_file: string | null;
  role: 'owner' | 'member';
  pin_hash: string | null;
  disabled: number;
  glyphs?: string;
  nav_bar?: string | null;
  quick_actions?: string | null;
}

/** Gespeicherte Auswahl (JSON-Liste); unbekannte Schlüssel fallen weg */
function parseKeys<K extends string>(v: string | null | undefined, known: object): K[] | null {
  if (!v) return null;
  try {
    const l = JSON.parse(v);
    return Array.isArray(l) ? (l.filter((k) => typeof k === 'string' && k in known) as K[]) : null;
  } catch {
    return null;
  }
}

export function personDto(u: UserRow): Person {
  return {
    id: u.id,
    username: u.username,
    name: u.name,
    color: u.color,
    accent: u.accent,
    icon: u.icon,
    emoji: u.emoji,
    avatar: u.avatar_file,
    role: u.role,
    hasPin: !!u.pin_hash,
    glyphs: u.glyphs === 'icons' || u.glyphs === 'emoji' ? u.glyphs : 'hybrid',
    navBar: parseKeys<ModuleKey>(u.nav_bar, MODULES),
    quick: parseKeys<QuickKey>(u.quick_actions, QUICK_ACTIONS),
  };
}

export function members(): Person[] {
  const rows = db().prepare('SELECT * FROM users WHERE disabled = 0 ORDER BY created_at').all() as UserRow[];
  return rows.map(personDto);
}

export function memberIds(): string[] {
  return (db().prepare('SELECT id FROM users WHERE disabled = 0 ORDER BY created_at').all() as Array<{ id: string }>).map(
    (r) => r.id,
  );
}

export function isMember(id: string | null | undefined): boolean {
  if (!id) return false;
  return !!db().prepare('SELECT 1 FROM users WHERE id = ? AND disabled = 0').get(id);
}

export function memberName(id: string | null | undefined): string {
  if (!id) return 'Haushalt';
  const r = db().prepare('SELECT name FROM users WHERE id = ?').get(id) as { name: string } | undefined;
  return r?.name ?? 'Unbekannt';
}

/** Die jeweils andere Person (Haushalt mit zwei Personen). */
export function partnerOf(id: string | null): string | null {
  if (!id) return null;
  return memberIds().find((m) => m !== id) ?? null;
}

export const MAX_MEMBERS = 2;

// ---------------------------------------------------------------- einfache Begrenzung von Anmeldeversuchen

const attempts = new Map<string, { n: number; until: number; first: number }>();

export function limitHit(key: string, max = 8, windowMs = 15 * 60000): boolean {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now - a.first > windowMs) return false;
  return a.n >= max && now < a.until;
}

export function limitFail(key: string, max = 8, windowMs = 15 * 60000) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now - a.first > windowMs) attempts.set(key, { n: 1, first: now, until: now + windowMs });
  else {
    a.n++;
    a.until = now + windowMs;
  }
}

/** Vorab gezählten Versuch zurücknehmen (war erfolgreich) */
export function limitUndo(key: string) {
  const a = attempts.get(key);
  if (a && --a.n <= 0) attempts.delete(key);
}

export function limitReset(key: string) {
  attempts.delete(key);
}

export function resetAllLimits() {
  attempts.clear();
}

export function newId() {
  return uuid();
}

export { nowIso };
