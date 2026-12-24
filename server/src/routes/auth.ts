import { QUICK_KEYS, type QuickKey } from '@shared/quick';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { db, nowIso, tx } from '../db/db';
import {
  createSession,
  clearCookie,
  destroySession,
  isMember,
  limitFail,
  limitHit,
  limitReset,
  limitUndo,
  members,
  memberIds,
  MAX_MEMBERS,
  wallSettings,
} from '../lib/auth';
import { newTotpSecret, verifyTotp } from '../lib/totp';
import { notify } from '../services/notify';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  hashPin,
  passwordProblem,
  randomToken,
  safeEqual,
  secretHash,
  shortCode,
  uuid,
  verifyPassword,
  verifyPin,
} from '../lib/crypto';
import { AppError, auth, badRequest, forbidden, notFound, parse, requireUser, tooMany, unauthorized, zColor, zIcon, zId, zName } from '../lib/http';
import { getHousehold, setHousehold, getMeta, setMeta, integrations, userDesign, userStartPage, userHidden } from '../lib/settings';
import { dropSession, emit } from '../lib/bus';
import { logActivity } from '../lib/activity';
import { BAR_MAX, MODULES, type ModuleKey } from '@shared/settings';
import { assertFile } from '../lib/files';
import { seedHousehold } from '../services/seed';
import { vapidPublicKey } from '../services/push';
import { localOcrAvailable } from '../services/ocr';
import { defaultWall, mergeDefaults, type WallSettings } from '@shared/settings';
import { isValidTimeZone as isValidTz } from '@shared/dates';
import type { Me } from '@shared/types';

const PERSON_COLORS = ['#e8684a', '#3f7fe0', '#2f9e6b', '#9b59d0', '#d9468a', '#d08a1c'];

const pending2fa = new Map<string, { secret: string; until: number }>();

let generatedSetupToken: string | null = null;
export function setupToken(): string {
  if (config.setupToken) return config.setupToken;
  if (!generatedSetupToken) {
    generatedSetupToken = getMeta('setup_token');
    if (!generatedSetupToken) {
      generatedSetupToken = shortCode(10);
      setMeta('setup_token', generatedSetupToken);
    }
  }
  return generatedSetupToken;
}

export function isSetUp(): boolean {
  return !!db().prepare('SELECT 1 FROM users LIMIT 1').get();
}

const zUsername = z
  .string()
  .trim()
  .min(2, 'mindestens 2 Zeichen')
  .max(40)
  .regex(/^[A-Za-z0-9._@-]+$/, 'nur Buchstaben, Ziffern und . _ - @');

const zProfile = z.object({
  name: zName(40),
  color: zColor,
  accent: zColor.optional(),
  icon: zIcon.optional(),
  emoji: z.string().max(16).nullable().optional(),
  avatar: z.string().max(64).nullable().optional(),
  glyphs: z.enum(['icons', 'hybrid', 'emoji']).optional(),
  navBar: z.array(z.enum(Object.keys(MODULES) as [ModuleKey, ...ModuleKey[]])).min(1).max(BAR_MAX).nullable().optional(),
  quick: z.array(z.enum(QUICK_KEYS as [QuickKey, ...QuickKey[]])).min(1).max(QUICK_KEYS.length).nullable().optional(),
});

export function buildMe(req: FastifyRequest): Me {
  const a = auth(req);
  const ms = members();
  const user = a.kind === 'user' ? (ms.find((m) => m.id === a.userId) ?? null) : null;
  const ig = integrations();
  return {
    kind: a.kind,
    user,
    device: a.kind === 'wall' && a.deviceId ? deviceDto(a.deviceId) : null,
    members: ms,
    household: getHousehold(),
    design: a.kind === 'user' && a.userId ? userDesign(a.userId) : null,
    startPage: a.kind === 'user' && a.userId ? userStartPage(a.userId) : null,
    hidden: a.kind === 'user' && a.userId ? userHidden(a.userId) : [],
    twoFactor: a.kind === 'user' && a.userId ? hasTotp(a.userId) : false,
    features: {
      google: !!(ig.google.clientId && ig.google.clientSecret),
      whatsapp: !!(ig.whatsapp.phoneNumberId && ig.whatsapp.token),
      push: !!vapidPublicKey(),
      receiptsClaude: !!ig.anthropic.apiKey,
      receiptsOpenai: !!ig.openai.apiKey,
      receiptsLocal: localOcrAvailable(),
      publicUrl: config.publicUrl,
    },
    elevated: [...a.elevated],
    version: config.version,
    serverTime: nowIso(),
  };
}

function deviceDto(id: string) {
  const d = db().prepare('SELECT id, name FROM devices WHERE id = ?').get(id) as { id: string; name: string } | undefined;
  if (!d) return null;
  return { id: d.id, name: d.name, settings: wallSettings(id) };
}

// ---------------------------------------------------------------- Anmeldung prüfen

const hasTotp = (uid: string) => !!(db().prepare('SELECT totp_secret FROM users WHERE id = ?').get(uid) as { totp_secret: string | null } | undefined)?.totp_secret;

/** Zweiter Faktor: Code aus der Authenticator-App (jeder nur einmal) oder ein Notfallcode (danach verbraucht) */
function checkSecondFactor(uid: string, raw: string): boolean {
  return tx(() => {
    const u = db().prepare('SELECT totp_secret, totp_step, totp_recovery FROM users WHERE id = ?').get(uid) as {
      totp_secret: string | null;
      totp_step: number;
      totp_recovery: string | null;
    };
    const secret = decryptSecret(u.totp_secret);
    const code = raw.replace(/[\s-]/g, '').toUpperCase();
    if (secret && /^\d{6}$/.test(code)) {
      const step = verifyTotp(secret, code, u.totp_step);
      if (step === null) return false;
      db().prepare('UPDATE users SET totp_step = ? WHERE id = ?').run(step, uid);
      return true;
    }
    const list = JSON.parse(u.totp_recovery || '[]') as string[];
    const h = secretHash(`recovery:${code}`);
    if (!list.includes(h)) return false;
    db().prepare('UPDATE users SET totp_recovery = ? WHERE id = ?').run(JSON.stringify(list.filter((x) => x !== h)), uid);
    return true;
  })();
}

/**
 * Anmeldename + Passwort (+ zweiter Faktor) prüfen. Versuche werden VOR der Prüfung gezählt – so hilft es auch nicht,
 * viele Anfragen gleichzeitig zu schicken.
 */
async function checkLogin(req: FastifyRequest, b: { username: string; password: string; code?: string }): Promise<string> {
  const keyU = `login:${b.username.toLowerCase()}`;
  const keyIp = `loginip:${req.ip}`;
  if (limitHit(keyU, 8) || limitHit(keyIp, 30)) throw tooMany('Zu viele Fehlversuche – bitte 15 Minuten warten');
  limitFail(keyU, 8);
  limitFail(keyIp, 30);
  const u = db().prepare('SELECT id, password_hash, disabled FROM users WHERE username = ?').get(b.username) as
    | { id: string; password_hash: string; disabled: number }
    | undefined;
  const ok = u && !u.disabled ? await verifyPassword(b.password, u.password_hash) : (await hashPassword('x'), false);
  if (!ok || !u) throw unauthorized('Anmeldename oder Passwort falsch');
  if (hasTotp(u.id)) {
    if (!b.code) {
      // Passwort stimmt, Code fehlt noch → kein Fehlversuch
      limitUndo(keyU);
      limitUndo(keyIp);
      throw new AppError(401, 'code_required', 'Code aus der Authenticator-App eingeben');
    }
    if (!checkSecondFactor(u.id, b.code)) throw new AppError(401, 'bad_code', 'Code stimmt nicht');
  }
  limitReset(keyU);
  limitUndo(keyIp);
  return u.id;
}

/** Eigenes Passwort zur Bestätigung (mit Begrenzung) */
export async function confirmOwnPassword(uid: string, password: string) {
  const key = `pw:${uid}`;
  if (limitHit(key, 6)) throw tooMany();
  limitFail(key, 6);
  const u = db().prepare('SELECT password_hash FROM users WHERE id = ?').get(uid) as { password_hash: string };
  if (!(await verifyPassword(password, u.password_hash))) throw forbidden('Passwort stimmt nicht', 'bad_password');
  limitReset(key);
}

function deviceLabel(ua: string | undefined): string {
  const s = ua ?? '';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows' : /Mac OS/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : 'Unbekanntes Gerät';
  const br = /Edg\//.test(s) ? 'Edge' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : null;
  return br ? `${os}, ${br}` : os;
}

/** Bescheid auf den schon angemeldeten Geräten – wer sich fremd anmeldet, fällt sofort auf */
function tellNewLogin(req: FastifyRequest, uid: string) {
  notify({
    userId: uid,
    type: 'security',
    title: 'Neue Anmeldung',
    body: `${deviceLabel(req.headers['user-agent'])} – warst du das nicht, hier abmelden und Passwort ändern`,
    link: '/einstellungen/sitzungen',
    dedupe: `login:${uid}:${Date.now()}`,
  });
}

export async function authRoutes(app: FastifyInstance) {
  app.get('/api/setup/status', async () => ({ setUp: isSetUp(), needsToken: true }));

  // ------------------------------------------------------------ Ersteinrichtung
  app.post('/api/setup', async (req, reply) => {
    if (isSetUp()) throw forbidden('Der Haushalt ist bereits eingerichtet', 'already_setup');
    const b = parse(
      z.object({
        token: z.string().trim().min(1),
        household: z.string().trim().min(1).max(60),
        timezone: z.string().max(60).default('Europe/Berlin'),
        username: zUsername,
        password: z.string().min(1).max(200),
        profile: zProfile,
      }),
      req.body,
    );
    const ip = req.ip;
    if (limitHit(`setup:${ip}`, 10)) throw tooMany();
    if (!safeEqual(b.token.toUpperCase(), setupToken().toUpperCase())) {
      limitFail(`setup:${ip}`, 10);
      throw forbidden('Einrichtungscode stimmt nicht', 'bad_setup_token');
    }
    const prob = passwordProblem(b.password, b.username);
    if (prob) throw badRequest(prob, 'weak_password');
    if (!isValidTz(b.timezone)) throw badRequest('Unbekannte Zeitzone');
    const hash = await hashPassword(b.password);
    const id = uuid();
    tx(() => {
      if (isSetUp()) throw forbidden('Der Haushalt ist bereits eingerichtet', 'already_setup');
      const now = nowIso();
      db()
        .prepare(
          `INSERT INTO users (id, username, password_hash, name, color, accent, icon, emoji, role, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'owner', ?, ?)`,
        )
        .run(id, b.username, hash, b.profile.name, b.profile.color, b.profile.accent ?? b.profile.color, b.profile.icon ?? 'smile', b.profile.emoji ?? null, now, now);
      const h = getHousehold();
      h.name = b.household;
      h.timezone = b.timezone;
      setHousehold(h);
      seedHousehold();
    })();
    createSession(reply, 'user', id, null, req.headers['user-agent']);
    req.auth = { sessionId: '', kind: 'user', userId: id, deviceId: null, acting: id, wall: null, elevated: new Set() };
    return buildMe(req);
  });

  // ------------------------------------------------------------ Anmeldung
  app.post('/api/auth/login', async (req, reply) => {
    const b = parse(z.object({ username: z.string().trim().min(1).max(80), password: z.string().min(1).max(200), code: z.string().trim().max(40).optional() }), req.body);
    const u = { id: await checkLogin(req, b) };
    tellNewLogin(req, u.id);
    createSession(reply, 'user', u.id, null, req.headers['user-agent']);
    req.auth = { sessionId: '', kind: 'user', userId: u.id, deviceId: null, acting: u.id, wall: null, elevated: new Set() };
    return buildMe(req);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.auth) {
      dropSession(req.auth.sessionId);
      destroySession(req);
    }
    clearCookie(reply);
    return { ok: true };
  });

  app.get('/api/me', async (req) => buildMe(req));

  // ------------------------------------------------------------ Einladung der zweiten Person
  app.post('/api/invites', async (req) => {
    const uid = requireUser(req);
    if (memberIds().length >= MAX_MEMBERS) throw badRequest('Der Haushalt hat bereits zwei Personen', 'household_full');
    const code = randomToken(18);
    const now = Date.now();
    tx(() => {
      db().prepare('DELETE FROM invites WHERE used_at IS NULL').run();
      db()
        .prepare('INSERT INTO invites (id, code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(uuid(), secretHash(code), uid, new Date(now).toISOString(), new Date(now + 7 * 86400000).toISOString());
    })();
    return { code, url: `${config.publicUrl}/einladung/${code}`, expiresAt: new Date(now + 7 * 86400000).toISOString() };
  });

  app.get('/api/invites/:code', async (req) => {
    const { code } = parse(z.object({ code: z.string().min(10).max(80) }), req.params);
    const inv = findInvite(code);
    return { valid: !!inv, household: inv ? getHousehold().name : null, inviter: inv ? members()[0]?.name : null };
  });

  app.post('/api/invites/:code/accept', async (req, reply) => {
    const { code } = parse(z.object({ code: z.string().min(10).max(80) }), req.params);
    const b = parse(z.object({ username: zUsername, password: z.string().min(1).max(200), profile: zProfile }), req.body);
    if (limitHit(`invite:${req.ip}`, 10)) throw tooMany();
    const inv = findInvite(code);
    if (!inv) {
      limitFail(`invite:${req.ip}`, 10);
      throw forbidden('Einladung ist ungültig oder abgelaufen', 'invite_invalid');
    }
    const prob = passwordProblem(b.password, b.username);
    if (prob) throw badRequest(prob, 'weak_password');
    if (db().prepare('SELECT 1 FROM users WHERE username = ?').get(b.username))
      throw badRequest('Dieser Anmeldename ist schon vergeben', 'username_taken');
    const hash = await hashPassword(b.password);
    const id = uuid();
    tx(() => {
      if (memberIds().length >= MAX_MEMBERS) throw badRequest('Der Haushalt hat bereits zwei Personen', 'household_full');
      const fresh = db().prepare('SELECT used_at FROM invites WHERE id = ?').get(inv.id) as { used_at: string | null };
      if (fresh.used_at) throw forbidden('Einladung wurde bereits verwendet', 'invite_invalid');
      const now = nowIso();
      db()
        .prepare(
          `INSERT INTO users (id, username, password_hash, name, color, accent, icon, emoji, avatar_file, role, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'member', ?, ?)`,
        )
        .run(id, b.username, hash, b.profile.name, b.profile.color, b.profile.accent ?? b.profile.color, b.profile.icon ?? 'smile', b.profile.emoji ?? null, b.profile.avatar ?? null, now, now);
      db().prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?').run(now, id, inv.id);
    })();
    createSession(reply, 'user', id, null, req.headers['user-agent']);
    req.auth = { sessionId: '', kind: 'user', userId: id, deviceId: null, acting: id, wall: null, elevated: new Set() };
    emit(['users']);
    return buildMe(req);
  });

  // ------------------------------------------------------------ Profil
  app.patch('/api/me/profile', async (req) => {
    const uid = requireUser(req);
    const b = parse(zProfile.partial(), req.body);
    if (b.avatar) assertFile(b.avatar);
    const cur = db().prepare('SELECT * FROM users WHERE id = ?').get(uid) as Record<string, string | null>;
    db()
      .prepare('UPDATE users SET name = ?, color = ?, accent = ?, icon = ?, emoji = ?, avatar_file = ?, glyphs = ?, nav_bar = ?, quick_actions = ?, updated_at = ? WHERE id = ?')
      .run(
        b.name ?? cur.name,
        b.color ?? cur.color,
        b.accent ?? cur.accent,
        b.icon ?? cur.icon,
        b.emoji !== undefined ? b.emoji : cur.emoji,
        b.avatar !== undefined ? b.avatar : cur.avatar_file,
        b.glyphs ?? cur.glyphs ?? 'hybrid',
        b.navBar !== undefined ? (b.navBar ? JSON.stringify([...new Set(b.navBar)]) : null) : cur.nav_bar,
        b.quick !== undefined ? (b.quick ? JSON.stringify([...new Set(b.quick)]) : null) : cur.quick_actions,
        nowIso(),
        uid,
      );
    emit(['users']);
    return buildMe(req);
  });

  app.post('/api/me/password', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ current: z.string().min(1), next: z.string().min(1).max(200) }), req.body);
    const u = db().prepare('SELECT username, password_hash FROM users WHERE id = ?').get(uid) as {
      username: string;
      password_hash: string;
    };
    if (limitHit(`pw:${uid}`, 6)) throw tooMany();
    limitFail(`pw:${uid}`, 6);
    if (!(await verifyPassword(b.current, u.password_hash))) {
      throw forbidden('Aktuelles Passwort stimmt nicht', 'bad_password');
    }
    limitReset(`pw:${uid}`);
    const prob = passwordProblem(b.next, u.username);
    if (prob) throw badRequest(prob, 'weak_password');
    const hash = await hashPassword(b.next);
    db().prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), uid);
    // andere persönliche Sitzungen beenden
    const sid = auth(req).sessionId;
    const others = db().prepare("SELECT id FROM sessions WHERE user_id = ? AND kind = 'user' AND id <> ?").all(uid, sid) as Array<{ id: string }>;
    for (const o of others) dropSession(o.id);
    db().prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'user' AND id <> ?").run(uid, sid);
    return { ok: true, endedSessions: others.length };
  });

  app.post('/api/me/pin', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ pin: z.string().regex(/^\d{4,8}$/, '4–8 Ziffern').nullable(), password: z.string().min(1) }), req.body);
    await confirmOwnPassword(uid, b.password);
    const hash = b.pin ? await hashPin(b.pin) : null;
    db().prepare('UPDATE users SET pin_hash = ?, pin_fails = 0, pin_locked_until = NULL, updated_at = ? WHERE id = ?').run(hash, nowIso(), uid);
    emit(['users']);
    return { ok: true };
  });

  // ------------------------------------------------------------ Zwei-Faktor-Anmeldung
  /** Schritt 1: Schlüssel erzeugen (gilt erst nach Bestätigung; 10 Minuten nur im Arbeitsspeicher) */
  app.post('/api/me/2fa/start', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ password: z.string().min(1).max(200) }), req.body);
    await confirmOwnPassword(uid, b.password);
    if (hasTotp(uid)) throw badRequest('Zwei-Faktor-Anmeldung ist schon an');
    const secret = newTotpSecret();
    pending2fa.set(uid, { secret, until: Date.now() + 10 * 60_000 });
    const name = (db().prepare('SELECT username FROM users WHERE id = ?').get(uid) as { username: string }).username;
    return { secret, uri: `otpauth://totp/${encodeURIComponent(`Zweisam:${name}`)}?secret=${secret}&issuer=Zweisam` };
  });

  /** Schritt 2: ersten Code bestätigen → an; Antwort enthält einmalig die Notfallcodes */
  app.post('/api/me/2fa/confirm', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ code: z.string().trim().regex(/^\d{3}\s?\d{3}$/, '6 Ziffern') }), req.body);
    const p = pending2fa.get(uid);
    if (!p || p.until < Date.now()) throw badRequest('Bitte neu beginnen', 'expired');
    if (limitHit(`2fa:${uid}`, 10)) throw tooMany();
    limitFail(`2fa:${uid}`, 10);
    const step = verifyTotp(p.secret, b.code.replace(/\s/g, ''), 0);
    if (step === null) throw badRequest('Code stimmt nicht', 'bad_code');
    limitReset(`2fa:${uid}`);
    pending2fa.delete(uid);
    const codes = Array.from({ length: 8 }, () => shortCode(10));
    db()
      .prepare('UPDATE users SET totp_secret = ?, totp_step = ?, totp_recovery = ?, updated_at = ? WHERE id = ?')
      .run(encryptSecret(p.secret), step, JSON.stringify(codes.map((c) => secretHash(`recovery:${c}`))), nowIso(), uid);
    emit(['me']);
    return { recovery: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) };
  });

  app.post('/api/me/2fa/off', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ password: z.string().min(1).max(200) }), req.body);
    await confirmOwnPassword(uid, b.password);
    db().prepare('UPDATE users SET totp_secret = NULL, totp_step = 0, totp_recovery = NULL, updated_at = ? WHERE id = ?').run(nowIso(), uid);
    emit(['me']);
    return { ok: true };
  });

  // ------------------------------------------------------------ Sitzungen & Geräte
  app.get('/api/sessions', async (req) => {
    const uid = requireUser(req);
    const sid = auth(req).sessionId;
    const rows = db()
      .prepare(
        `SELECT s.id, s.kind, s.user_id, s.created_at, s.last_seen, s.user_agent, s.label, d.name AS device_name, d.id AS device_id
         FROM sessions s LEFT JOIN devices d ON d.id = s.device_id
         WHERE s.user_id = ? OR s.kind = 'wall' ORDER BY s.last_seen DESC`,
      )
      .all(uid) as Array<Record<string, string>>;
    return rows.map((r) => ({
      id: r.id.slice(0, 12),
      kind: r.kind,
      current: r.id === sid,
      createdAt: r.created_at,
      lastSeen: r.last_seen,
      userAgent: r.user_agent,
      deviceName: r.device_name ?? null,
      deviceId: r.device_id ?? null,
    }));
  });

  app.delete('/api/sessions/:id', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(z.object({ id: z.string().min(6).max(20) }), req.params);
    const rows = db()
      .prepare("SELECT id, device_id FROM sessions WHERE (user_id = ? OR kind = 'wall') AND substr(id, 1, 12) = ?")
      .all(uid, id) as Array<{ id: string; device_id: string | null }>;
    for (const r of rows) {
      dropSession(r.id);
      db().prepare('DELETE FROM sessions WHERE id = ?').run(r.id);
    }
    return { ok: true, ended: rows.length };
  });

  /** Dieses Gerät als Wandtablet einrichten (ersetzt die persönliche Sitzung auf diesem Gerät). */
  app.post('/api/wall/setup', async (req, reply) => {
    const uid = requireUser(req);
    const b = parse(z.object({ name: zName(40).default('Wandtablet') }), req.body);
    const id = uuid();
    const settings = { ...defaultWall(), name: b.name };
    db()
      .prepare('INSERT INTO devices (id, name, settings, created_by, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, b.name, JSON.stringify(settings), uid, nowIso(), nowIso());
    destroySession(req);
    createSession(reply, 'wall', null, id, req.headers['user-agent'], b.name);
    logActivity(req, 'device', id, 'create', `Wandtablet „${b.name}“ eingerichtet`);
    req.auth = { sessionId: '', kind: 'wall', userId: null, deviceId: id, acting: null, wall: settings, elevated: new Set() };
    return buildMe(req);
  });

  app.get('/api/devices', async (req) => {
    auth(req);
    const rows = db().prepare('SELECT id, name, created_at, last_seen FROM devices ORDER BY created_at').all() as Array<
      Record<string, string>
    >;
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastSeen: r.last_seen, settings: wallSettings(r.id) }));
  });

  app.put('/api/devices/:id/settings', async (req) => {
    const a = auth(req);
    const { id } = parse(z.object({ id: zId }), req.params);
    if (a.kind === 'wall') {
      if (a.deviceId !== id) throw forbidden();
      if (a.wall?.pinFor.settings && !(a.acting && a.elevated.has(a.acting)))
        throw forbidden('PIN-Bestätigung erforderlich', 'pin_required');
    }
    const dev = db().prepare('SELECT settings FROM devices WHERE id = ?').get(id) as { settings: string } | undefined;
    if (!dev) throw notFound();
    const b = parse(z.record(z.string(), z.unknown()), req.body);
    const merged: WallSettings = mergeDefaults(wallSettings(id), b);
    sanitizeWall(merged);
    db().prepare('UPDATE devices SET settings = ?, name = ? WHERE id = ?').run(JSON.stringify(merged), merged.name, id);
    emit(['devices']);
    return { id, settings: merged };
  });

  app.delete('/api/devices/:id', async (req) => {
    requireUser(req);
    const { id } = parse(z.object({ id: zId }), req.params);
    const sess = db().prepare('SELECT id FROM sessions WHERE device_id = ?').all(id) as Array<{ id: string }>;
    for (const s of sess) dropSession(s.id);
    tx(() => {
      db().prepare('DELETE FROM sessions WHERE device_id = ?').run(id);
      db().prepare('DELETE FROM elevations WHERE device_id = ?').run(id);
      db().prepare('DELETE FROM devices WHERE id = ?').run(id);
    })();
    emit(['devices']);
    return { ok: true };
  });

  /** Wandtablet: PIN einer Person bestätigen → für kurze Zeit sensible Aktionen/Inhalte erlaubt. */
  app.post('/api/wall/elevate', async (req) => {
    const a = auth(req);
    if (a.kind !== 'wall' || !a.deviceId) throw forbidden('Nur am Wandtablet');
    const b = parse(z.object({ userId: zId, pin: z.string().regex(/^\d{4,8}$/) }), req.body);
    if (!isMember(b.userId)) throw notFound();
    const u = db().prepare('SELECT pin_hash, pin_fails, pin_locked_until FROM users WHERE id = ?').get(b.userId) as {
      pin_hash: string | null;
      pin_fails: number;
      pin_locked_until: string | null;
    };
    if (!u.pin_hash) throw badRequest('Für diese Person ist noch keine PIN festgelegt (Einstellungen → Profil am Handy)', 'no_pin');
    if (u.pin_locked_until && Date.parse(u.pin_locked_until) > Date.now())
      throw tooMany('PIN gesperrt – bitte in ein paar Minuten erneut versuchen');
    if (!(await verifyPin(b.pin, u.pin_hash))) {
      const fails = u.pin_fails + 1;
      const lock = fails >= 5 ? new Date(Date.now() + 5 * 60000).toISOString() : null;
      db().prepare('UPDATE users SET pin_fails = ?, pin_locked_until = ? WHERE id = ?').run(lock ? 0 : fails, lock, b.userId);
      throw forbidden(lock ? 'PIN 5× falsch – für 5 Minuten gesperrt' : 'PIN stimmt nicht', 'bad_pin');
    }
    const until = new Date(Date.now() + 3 * 60000).toISOString();
    db().prepare('UPDATE users SET pin_fails = 0, pin_locked_until = NULL WHERE id = ?').run(b.userId);
    db()
      .prepare('INSERT INTO elevations (device_id, user_id, until) VALUES (?, ?, ?) ON CONFLICT(device_id, user_id) DO UPDATE SET until = excluded.until')
      .run(a.deviceId, b.userId, until);
    return { ok: true, until };
  });

  app.post('/api/wall/lock', async (req) => {
    const a = auth(req);
    if (a.kind !== 'wall' || !a.deviceId) return { ok: true };
    db().prepare('DELETE FROM elevations WHERE device_id = ?').run(a.deviceId);
    return { ok: true };
  });

  /** Wandtablet wieder in eine persönliche Sitzung umwandeln (Anmeldung erforderlich). */
  app.post('/api/wall/leave', async (req, reply) => {
    const a = auth(req);
    if (a.kind !== 'wall') throw badRequest('Kein Wandtablet');
    const b = parse(z.object({ username: z.string().min(1), password: z.string().min(1), code: z.string().trim().max(40).optional(), removeDevice: z.boolean().default(false) }), req.body);
    const u = { id: await checkLogin(req, b) };
    destroySession(req);
    if (b.removeDevice && a.deviceId) {
      db().prepare('DELETE FROM sessions WHERE device_id = ?').run(a.deviceId);
      db().prepare('DELETE FROM devices WHERE id = ?').run(a.deviceId);
    }
    createSession(reply, 'user', u.id, null, req.headers['user-agent']);
    req.auth = { sessionId: '', kind: 'user', userId: u.id, deviceId: null, acting: u.id, wall: null, elevated: new Set() };
    return buildMe(req);
  });
}

function findInvite(code: string) {
  const inv = db().prepare('SELECT id, expires_at, used_at FROM invites WHERE code_hash = ?').get(secretHash(code)) as
    | { id: string; expires_at: string; used_at: string | null }
    | undefined;
  if (!inv || inv.used_at || Date.parse(inv.expires_at) < Date.now()) return null;
  if (memberIds().length >= MAX_MEMBERS) return null;
  return inv;
}

function sanitizeWall(w: WallSettings) {
  w.name = String(w.name || 'Wandtablet').slice(0, 40);
  if (!['hide', 'busy', 'show'].includes(w.privateVisibility)) w.privateVisibility = 'busy';
  w.scanner.interval = Math.min(2000, Math.max(150, Number(w.scanner.interval) || 350));
  w.scanner.cooldown = Math.min(30, Math.max(1, Number(w.scanner.cooldown) || 3));
  w.night.dim = Math.min(0.9, Math.max(0, Number(w.night.dim) || 0.35));
  w.idleReturnMinutes = Math.min(120, Math.max(0, Number(w.idleReturnMinutes) || 0));
  w.personTimeoutSec = Math.min(600, Math.max(15, Number(w.personTimeoutSec) || 90));
  if (!/^\d{2}:\d{2}$/.test(w.night.from)) w.night.from = '22:30';
  if (!/^\d{2}:\d{2}$/.test(w.night.to)) w.night.to = '06:00';
}

export { PERSON_COLORS };
