import { forgetSpicy } from './spicy';
import fs from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { zipSync, strToU8 } from 'fflate';
import { db, json, nowIso, tx } from '../db/db';
import { verifyPassword } from '../lib/crypto';
import { emit, emitTo } from '../lib/bus';
import { auth, badRequest, conflict, forbidden, parse, requireSensitive, requireUser, tooMany, unauthorized, zColor, zTime } from '../lib/http';
import { OPENAI_MODELS, getHousehold, getMeta, getSecret, integrations, setHousehold, setMeta, setSecret, setUserSetting } from '../lib/settings';
import { balanceNow } from './finance';
import { limitFail, limitHit, limitReset, memberIds } from '../lib/auth';
import { logActivity } from '../lib/activity';
import { MAX_FILE } from '../lib/files';
import { backupPath, backupSlots, createBackup, createFullBackup, fullBackupZip, listBackups, pruneBackups, restoreFrom, testOffsite, uploadOffsite } from '../services/backup';
import { localOcrAvailable } from '../services/ocr';
import { redirectUri } from '../services/google';
import { whatsappConfigured } from '../services/whatsapp';
import { config } from '../config';
import { BACKGROUNDS, FONT_KEYS, MODULES, MODULE_ORDER, PALETTES, defaultHousehold, mergeDefaults, type HouseholdSettings, type ModuleKey } from '@shared/settings';
import { WIDGETS, defaultLayout, normalizeLayout, type DashboardLayout } from '@shared/widgets';
import { HIDE_KEYS, cleanHidden } from '@shared/hide';
import { STATES } from '@shared/holidays';
import { addDays, isValidTimeZone, nowIn, zonedToUtc } from '@shared/dates';

// ---------------------------------------------------------------- Haushalt-Einstellungen

const zModule = z.enum(MODULE_ORDER as [ModuleKey, ...ModuleKey[]]);
const zStrList = (max: number, len = 40) => z.array(z.string().trim().min(1).max(len)).max(max);

export const zDesign = z.object({
  theme: z.enum(['light', 'dark', 'system', 'time']),
  darkFrom: zTime,
  darkTo: zTime,
  palette: z.enum(Object.keys(PALETTES) as [string, ...string[]]),
  accent: zColor.nullable(),
  background: z.enum(BACKGROUNDS),
  cardStyle: z.enum(['soft', 'flat', 'outline']),
  fontScale: z.number().min(0.8).max(1.4),
  font: z.enum(FONT_KEYS).optional(),
  density: z.enum(['compact', 'normal', 'comfy']),
  animations: z.enum(['full', 'reduced', 'off']),
  sounds: z.boolean(),
});

const zHousehold = z.object({
  name: z.string().trim().min(1).max(60),
  timezone: z.string().refine(isValidTimeZone, 'Unbekannte Zeitzone'),
  location: z.object({ name: z.string().max(120), lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).nullable(),
  weatherEnabled: z.boolean(),
  design: zDesign,
  nav: z.object({ order: z.array(zModule).max(20), highlight: z.array(zModule).max(5) }),
  tasks: z.object({ categories: zStrList(30) }),
  shopping: z.object({ categories: zStrList(40), scanRule: z.enum(['increment', 'ignore', 'separate']), productLookup: z.boolean() }),
  waste: z.object({
    shift: z.object({ enabled: z.boolean(), state: z.string().nullable().refine((s) => !s || s in STATES, 'Unbekanntes Bundesland'), mode: z.enum(['week', 'day']) }),
    reminderTimes: z.object({ eve: zTime, day: zTime }),
  }),
  meals: z.object({ slots: z.array(z.enum(['breakfast', 'lunch', 'dinner'])).max(3), useSlots: z.boolean() }),
  stars: z.object({
    boardStyle: z.enum(['cork', 'felt', 'chalk', 'linen', 'night']),
    starColor: z.enum(['gold', 'rose', 'silver', 'rainbow']),
    monthlyGoal: z.number().int().min(1).max(500).nullable(),
    quickReasons: zStrList(12, 60),
    confetti: z.boolean(),
    sound: z.boolean(),
    praiseStars: z.boolean(),
    milestones: z.array(z.object({ at: z.number().int().min(1).max(9999), label: z.string().trim().min(1).max(80) })).max(12),
    milestoneScope: z.enum(['month', 'total']),
  }),
  finance: z.object({
    categoriesSeeded: z.boolean(),
    jointWeights: z.record(z.string(), z.number().min(0).max(100)).nullable(),
    defaultSplit: z.enum(['equal', 'percent']),
    defaultPercent: z.record(z.string(), z.number().min(0).max(100)).nullable(),
  }),
  receipts: z.object({ engine: z.enum(['local', 'claude', 'openai', 'off']) }),
  documents: z.object({ enabled: z.boolean() }),
  calendar: z.object({
    categories: z
      .array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), name: z.string().trim().min(1).max(40), color: zColor, icon: z.string().max(40) }))
      .max(24)
      .refine((l) => new Set(l.map((c) => c.id)).size === l.length, 'Kategorie doppelt'),
  }),
  backup: z.object({
    auto: z.boolean(),
    every: z.enum(['daily', 'twice', 'weekly']),
    time: zTime,
    keepDays: z.number().int().min(3).max(365),
    withFiles: z.enum(['off', 'weekly', 'monthly']),
    offsite: z.object({
      enabled: z.boolean(),
      url: z.string().trim().max(400).refine((u) => !u || /^https:\/\/[^\s]+$/i.test(u), 'Adresse muss mit https:// beginnen'),
      user: z.string().trim().max(120),
    }),
  }),
});

/** Geänderte Bereiche einzeln übernehmen (andere Person ändert gleichzeitig etwas anderes → kein Überschreiben). */
function patchHousehold(patch: Record<string, unknown>): HouseholdSettings {
  const cur = getHousehold();
  const next = mergeDefaults(cur, patch) as HouseholdSettings;
  // Listen/Objekte mit freien Schlüsseln vollständig ersetzen
  for (const k of ['location'] as const) if (k in patch) (next as unknown as Record<string, unknown>)[k] = patch[k];
  if (patch.finance && typeof patch.finance === 'object') {
    const f = patch.finance as Record<string, unknown>;
    if ('jointWeights' in f) next.finance.jointWeights = f.jointWeights as HouseholdSettings['finance']['jointWeights'];
    if ('defaultPercent' in f) next.finance.defaultPercent = f.defaultPercent as HouseholdSettings['finance']['defaultPercent'];
  }
  const r = zHousehold.safeParse(next);
  if (!r.success) {
    const i = r.error.issues[0];
    throw badRequest(`${i.path.join('.')}: ${i.message}`, 'invalid_settings');
  }
  if (next.finance.defaultSplit === 'percent') {
    const p = next.finance.defaultPercent ?? {};
    const sum = memberIds().reduce((s, m) => s + (p[m] ?? 0), 0);
    if (Math.abs(sum - 100) > 0.01) throw badRequest('Prozente müssen zusammen 100 ergeben');
  }
  // Fehlende Module wieder anhängen (Navigation darf nichts verlieren)
  for (const m of MODULE_ORDER) if (!next.nav.order.includes(m)) next.nav.order.push(m);
  return next;
}

// ---------------------------------------------------------------- Layouts

interface LayoutRow {
  scope: string;
  json: string;
  updated_at: string;
  version: number;
}

function layoutKind(scope: string): 'wall' | 'phone' {
  return scope === 'wall' ? 'wall' : 'phone';
}

function readLayout(scope: string): { layout: DashboardLayout; version: number; custom: boolean } {
  const r = db().prepare('SELECT * FROM layouts WHERE scope = ?').get(scope) as LayoutRow | undefined;
  if (!r) return { layout: defaultLayout(layoutKind(scope)), version: 0, custom: false };
  return { layout: normalizeLayout(json<DashboardLayout | null>(r.json, null), layoutKind(scope)), version: r.version, custom: true };
}

const zWidget = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  type: z.enum(Object.keys(WIDGETS) as [string, ...string[]]),
  size: z.enum(['s', 'm', 't', 'w', 'l', 'xl']),
  title: z.string().trim().max(40).nullable().optional(),
  variant: z.enum(['default', 'tinted', 'accent', 'plain']).optional(),
  density: z.enum(['compact', 'normal', 'comfy']).optional(),
  options: z.record(z.string(), z.union([z.string().max(100), z.number(), z.boolean(), z.null()])).optional(),
});
const zLayout = z.object({ widgets: z.array(zWidget).max(40) });

function scopeAllowed(req: FastifyRequest, scope: string, write: boolean): void {
  if (scope === 'wall' || scope === 'phone') {
    if (write) requireSensitive(req, 'settings');
    return;
  }
  const m = scope.match(/^user:([A-Za-z0-9_-]{6,64})$/);
  if (!m) throw badRequest('Unbekannter Bereich');
  const a = auth(req);
  const me = a.kind === 'user' ? a.userId : a.acting;
  if (me !== m[1]) throw forbidden('Nur das eigene Layout');
}

// ---------------------------------------------------------------- Bestätigung per Passwort

async function confirmPassword(uid: string, password: string) {
  if (limitHit(`pw:${uid}`, 6)) throw tooMany();
  limitFail(`pw:${uid}`, 6);
  const u = db().prepare('SELECT password_hash FROM users WHERE id = ?').get(uid) as { password_hash: string } | undefined;
  if (!u || !password || !(await verifyPassword(password, u.password_hash))) throw unauthorized('Passwort stimmt nicht');
  limitReset(`pw:${uid}`);
}

// ---------------------------------------------------------------- Routen

export async function settingsRoutes(app: FastifyInstance) {
  app.get('/api/settings/household', async (req) => {
    auth(req);
    return getHousehold();
  });

  app.patch('/api/settings/household', async (req) => {
    requireSensitive(req, 'settings');
    const b = parse(z.record(z.string(), z.unknown()), req.body);
    const allowed = new Set(Object.keys(defaultHousehold()));
    for (const k of Object.keys(b)) if (!allowed.has(k)) throw badRequest(`Unbekannte Einstellung: ${k}`);
    const next = patchHousehold(b);
    setHousehold(next);
    logActivity(req, 'settings', 'household', 'update', `Einstellungen geändert: ${Object.keys(b).join(', ')}`);
    emit(['me', 'settings']);
    return next;
  });

  // ---------- Eigenes Aussehen (je Person; Wandtablet nutzt das des Haushalts)
  app.put('/api/me/design', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ design: zDesign.nullable() }), req.body);
    if (b.design) setUserSetting(uid, 'design', b.design);
    else db().prepare("DELETE FROM user_settings WHERE user_id = ? AND key = 'design'").run(uid);
    emitTo(uid, ['me']);
    return { ok: true };
  });

  // ---------- Startseite (je Person)
  app.put('/api/me/start', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ page: z.enum(Object.keys(MODULES) as [ModuleKey, ...ModuleKey[]]).nullable() }), req.body);
    if (b.page && b.page !== 'dashboard') setUserSetting(uid, 'start', b.page);
    else db().prepare("DELETE FROM user_settings WHERE user_id = ? AND key = 'start'").run(uid);
    emitTo(uid, ['me']);
    return { ok: true };
  });

  /** Ausblenden – nur für die eigene Person, Funktionen bleiben erhalten */
  app.put('/api/me/hidden', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ hidden: z.array(z.enum(HIDE_KEYS as [string, ...string[]])).max(100) }), req.body);
    const list = cleanHidden(b.hidden);
    if (list.length) setUserSetting(uid, 'hidden', list);
    else db().prepare("DELETE FROM user_settings WHERE user_id = ? AND key = 'hidden'").run(uid);
    emitTo(uid, ['me']);
    return { hidden: list };
  });

  // ---------- Dashboard-Layouts
  app.get('/api/layouts', async (req) => {
    const a = auth(req);
    const me = a.kind === 'user' ? a.userId : a.acting;
    const personal = me ? readLayout(`user:${me}`) : null;
    return { wall: readLayout('wall'), phone: readLayout('phone'), personal: personal?.custom ? personal : null };
  });

  app.put('/api/layouts/:scope', async (req) => {
    const { scope } = parse(z.object({ scope: z.string().max(80) }), req.params);
    scopeAllowed(req, scope, true);
    const b = parse(z.object({ layout: zLayout, baseVersion: z.number().int().optional() }), req.body);
    const cur = readLayout(scope);
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Layout wurde inzwischen an einem anderen Gerät geändert', cur);
    const layout = normalizeLayout(b.layout as DashboardLayout, layoutKind(scope));
    db()
      .prepare(
        `INSERT INTO layouts (scope, json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(scope) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at, version = version + 1`,
      )
      .run(scope, JSON.stringify(layout), nowIso());
    emit(['layouts']);
    return readLayout(scope);
  });

  /** Auf Standard zurücksetzen (Daten der Module bleiben unberührt) */
  app.delete('/api/layouts/:scope', async (req) => {
    const { scope } = parse(z.object({ scope: z.string().max(80) }), req.params);
    scopeAllowed(req, scope, true);
    db().prepare('DELETE FROM layouts WHERE scope = ?').run(scope);
    emit(['layouts']);
    return readLayout(scope);
  });

  // ---------- Verbindungen (Google, WhatsApp, Claude) – Geheimnisse werden nie zurückgegeben
  app.get('/api/settings/integrations', async (req) => {
    requireSensitive(req, 'settings');
    const ig = integrations();
    const base = config.publicUrl.replace(/\/$/, '');
    return {
      google: { configured: !!(ig.google.clientId && ig.google.clientSecret), fromEnv: ig.google.fromEnv, clientId: ig.google.clientId, redirectUri: redirectUri() },
      whatsapp: {
        configured: whatsappConfigured(),
        phoneNumberId: ig.whatsapp.phoneNumberId,
        hasToken: !!ig.whatsapp.token,
        hasAppSecret: !!ig.whatsapp.appSecret,
        hasVerifyToken: !!ig.whatsapp.verifyToken,
        templateNotify: ig.whatsapp.templateNotify,
        templateDigest: ig.whatsapp.templateDigest,
        templateLang: ig.whatsapp.templateLang,
        webhookUrl: `${base}/api/whatsapp/webhook`,
      },
      receipts: {
        claudeConfigured: !!ig.anthropic.apiKey,
        fromEnv: ig.anthropic.fromEnv,
        model: ig.anthropic.model,
        openai: { configured: !!ig.openai.apiKey, fromEnv: ig.openai.fromEnv, model: ig.openai.model },
        localAvailable: localOcrAvailable(),
      },
      productLookup: { enabled: getHousehold().shopping.productLookup, offline: config.offline },
      publicUrl: config.publicUrl,
    };
  });

  app.put('/api/settings/integrations/google', async (req) => {
    requireUser(req);
    requireSensitive(req, 'settings');
    const b = parse(z.object({ clientId: z.string().trim().max(200).nullable(), clientSecret: z.string().trim().max(200).nullable().optional() }), req.body);
    if (integrations().google.fromEnv) throw badRequest('Google ist über die Serverkonfiguration eingerichtet');
    if (b.clientId && !/\.apps\.googleusercontent\.com$/.test(b.clientId)) throw badRequest('Client-ID endet normalerweise auf .apps.googleusercontent.com');
    setSecret('google.clientId', b.clientId ?? '');
    if (b.clientSecret !== undefined) setSecret('google.clientSecret', b.clientSecret ?? '');
    logActivity(req, 'settings', 'google', 'update', 'Google-Zugangsdaten geändert');
    emit(['me', 'settings']);
    return { ok: true };
  });

  app.put('/api/settings/integrations/whatsapp', async (req) => {
    requireUser(req);
    requireSensitive(req, 'settings');
    const b = parse(
      z.object({
        phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, 'Telefonnummer-ID besteht nur aus Ziffern').nullable(),
        token: z.string().trim().max(1000).nullable().optional(),
        appSecret: z.string().trim().max(200).nullable().optional(),
        verifyToken: z.string().trim().min(8).max(100).nullable().optional(),
        templateNotify: z.string().trim().regex(/^[a-z0-9_]{1,512}$/).optional(),
        templateDigest: z.string().trim().regex(/^[a-z0-9_]{1,512}$/).optional(),
        templateLang: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/).optional(),
      }),
      req.body,
    );
    const cur = json<Record<string, string | null>>(getSecret('whatsapp'), {});
    const next = {
      ...cur,
      phoneNumberId: b.phoneNumberId,
      ...(b.token !== undefined ? { token: b.token } : {}),
      ...(b.appSecret !== undefined ? { appSecret: b.appSecret } : {}),
      ...(b.verifyToken !== undefined ? { verifyToken: b.verifyToken } : {}),
      ...(b.templateNotify ? { templateNotify: b.templateNotify } : {}),
      ...(b.templateDigest ? { templateDigest: b.templateDigest } : {}),
      ...(b.templateLang ? { templateLang: b.templateLang } : {}),
    };
    setSecret('whatsapp', JSON.stringify(next));
    logActivity(req, 'settings', 'whatsapp', 'update', 'WhatsApp-Zugangsdaten geändert');
    emit(['me', 'settings']);
    return { ok: true };
  });

  app.put('/api/settings/integrations/claude', async (req) => {
    requireUser(req);
    requireSensitive(req, 'settings');
    const b = parse(
      z.object({ apiKey: z.string().trim().max(300).nullable().optional(), model: z.string().trim().regex(/^claude-[a-z0-9.-]{3,60}$/).optional() }),
      req.body,
    );
    if (b.apiKey !== undefined) {
      if (integrations().anthropic.fromEnv) throw badRequest('Schlüssel ist über die Serverkonfiguration gesetzt');
      setSecret('anthropic.apiKey', b.apiKey ?? '');
    }
    if (b.model) setMeta('anthropic.model', b.model);
    logActivity(req, 'settings', 'claude', 'update', 'Belegerkennung (Claude) geändert');
    emit(['me', 'settings']);
    return { ok: true, model: integrations().anthropic.model };
  });

  app.put('/api/settings/integrations/openai', async (req) => {
    requireUser(req);
    requireSensitive(req, 'settings');
    const b = parse(
      z.object({ apiKey: z.string().trim().regex(/^sk-[\w-]{10,290}$/, 'Der Schlüssel beginnt mit „sk-“').nullable().optional(), model: z.enum(OPENAI_MODELS).optional() }),
      req.body,
    );
    if (b.apiKey !== undefined) {
      if (integrations().openai.fromEnv) throw badRequest('Schlüssel ist über die Serverkonfiguration gesetzt');
      setSecret('openai.apiKey', b.apiKey ?? '');
    }
    if (b.model) setMeta('openai.model', b.model);
    logActivity(req, 'settings', 'openai', 'update', 'Belegerkennung (ChatGPT) geändert');
    emit(['me', 'settings']);
    return { ok: true, model: integrations().openai.model };
  });

  // ---------- Sicherung & Wiederherstellung
  app.get('/api/backups', async (req) => {
    requireUser(req);
    requireSensitive(req, 'settings');
    const h = getHousehold().backup;
    return {
      backups: listBackups(),
      keepDays: h.keepDays,
      lastAuto: getMeta('backup.last'),
      lastFull: getMeta('backup.lastFull'),
      error: getMeta('backup.error') || null,
      next: nextBackup(),
      offsite: { last: getMeta('backup.offsite.last'), error: getMeta('backup.offsite.error') || null, hasPassword: !!getSecret('backup.offsite.pass') },
    };
  });

  app.post('/api/backups', async (req) => {
    requireUser(req);
    const { full } = parse(z.object({ full: z.boolean().optional() }), req.body ?? {});
    const b = full ? await createFullBackup('manuell') : await createBackup('manuell');
    if (full) setMeta('backup.lastFull', nowIso());
    pruneBackups(getHousehold().backup.keepDays);
    logActivity(req, 'settings', 'backup', 'create', full ? 'Vollständige Sicherung erstellt' : 'Sicherung erstellt');
    return b;
  });

  /** Passwort für den zweiten Speicher (verschlüsselt abgelegt, wird nie zurückgegeben) */
  app.put('/api/backups/offsite-password', async (req) => {
    requireUser(req);
    requireSensitive(req, 'settings');
    const { password } = parse(z.object({ password: z.string().max(500) }), req.body);
    setSecret('backup.offsite.pass', password || null);
    logActivity(req, 'settings', 'backup', 'update', 'Passwort für Sicherungskopie geändert');
    return { ok: true };
  });

  /** Zweiten Speicher prüfen; mit copy=true wird gleich die neueste Sicherung hinübergeschickt */
  app.post('/api/backups/offsite-test', async (req) => {
    requireUser(req);
    requireSensitive(req, 'settings');
    const { copy } = parse(z.object({ copy: z.boolean().optional() }), req.body ?? {});
    const h = getHousehold().backup.offsite;
    if (!h.url) throw badRequest('Bitte zuerst die Adresse des Speichers eintragen');
    const o = { url: h.url, user: h.user, pass: getSecret('backup.offsite.pass') ?? '' };
    try {
      await testOffsite(o);
      if (copy) {
        const latest = listBackups()[0] ?? (await createBackup('manuell'));
        await uploadOffsite(o, backupPath(latest.name)!);
        setMeta('backup.offsite.last', nowIso());
      }
      setMeta('backup.offsite.error', '');
      return { ok: true };
    } catch (e) {
      setMeta('backup.offsite.error', (e as Error).message);
      throw badRequest((e as Error).message, 'offsite_failed');
    }
  });

  app.get('/api/backups/:name', async (req, reply) => {
    requireUser(req);
    const { name } = parse(z.object({ name: z.string().max(80) }), req.params);
    const p = backupPath(name);
    if (!p) throw badRequest('Sicherung nicht gefunden');
    reply.header('Content-Type', name.endsWith('.zip') ? 'application/zip' : 'application/gzip').header('Content-Disposition', `attachment; filename="${name}"`);
    return fs.createReadStream(p);
  });

  /** Vollständige Sicherung inkl. Fotos/Belege/Dokumente */
  app.get('/api/backup/full', async (req, reply) => {
    requireUser(req);
    const buf = await fullBackupZip();
    logActivity(req, 'settings', 'backup', 'download', 'Vollständige Sicherung heruntergeladen');
    reply.header('Content-Type', 'application/zip').header('Content-Disposition', `attachment; filename="zweisam-sicherung-${new Date().toISOString().slice(0, 10)}.zip"`);
    return buf;
  });

  app.post('/api/backups/restore', async (req) => {
    const uid = requireUser(req);
    let password = '';
    let buf: Buffer | null = null;
    let name = '';
    let server = '';
    for await (const part of req.parts({ limits: { fileSize: 2 * 1024 * 1024 * 1024 } })) {
      if (part.type === 'file') {
        buf = await part.toBuffer();
        name = part.filename;
      } else if (part.fieldname === 'password') password = String(part.value);
      else if (part.fieldname === 'name') server = String(part.value);
    }
    await confirmPassword(uid, password);
    if (!buf && server) {
      const p = backupPath(server);
      if (!p) throw badRequest('Sicherung nicht gefunden');
      buf = fs.readFileSync(p);
      name = server;
    }
    if (!buf) throw badRequest('Bitte eine Sicherungsdatei wählen');
    try {
      const r = await restoreFrom(buf, name);
      emit(['all'], { reload: true });
      return { ok: true, files: r.files };
    } catch (e) {
      throw badRequest((e as Error).message, 'restore_failed');
    }
  });

  // ---------- Datenexport (Datenschutz): alle Daten maschinenlesbar
  app.get('/api/export', async (req, reply) => {
    const uid = requireUser(req);
    const skip = new Set(['sessions', 'elevations', 'secrets', 'idempotency', 'invites', 'job_marks', 'cal_accounts', 'push_subs', 'location_senders', 'api_tokens', 'spicy_vault', 'spicy_devices', 'spicy_items', 'spicy_wishes']);
    const tables = (db().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((t) => t.name);
    const files: Record<string, Uint8Array> = {};
    // Private Einträge der anderen Person (und alles, was auf sie verweist) nicht exportieren
    const ids = (sql: string) => new Set((db().prepare(sql).all(uid) as Array<{ id: string }>).map((r) => r.id));
    const hidden = new Set<string>([
      ...ids("SELECT id FROM tasks WHERE visibility = 'private' AND owner_id IS NOT ?"),
      ...ids("SELECT id FROM fin_tx WHERE visibility = 'private' AND owner_id IS NOT ?"),
      ...ids("SELECT id FROM documents WHERE visibility = 'private' AND owner_id IS NOT ?"),
      ...ids('SELECT id FROM local_events WHERE private = 1 AND owner_id IS NOT ?'),
    ]);
    const hiddenFiles = ids('SELECT id FROM files WHERE private = 1 AND owner_id IS NOT ?');
    const foreignCals = ids("SELECT id FROM calendars WHERE owner_id IS NOT NULL AND owner_id IS NOT ? AND partner_visibility <> 'full'");
    const myNotes = ids('SELECT id FROM notifications WHERE user_id = ?');
    const calOwner = new Map((db().prepare('SELECT id, owner_id FROM calendars').all() as Array<{ id: string; owner_id: string | null }>).map((c) => [c.id, c.owner_id]));
    for (const t of tables) {
      if (skip.has(t)) continue;
      let rows = db().prepare(`SELECT * FROM "${t}"`).all() as Array<Record<string, unknown>>;
      if (t === 'users')
        rows = rows.map(({ password_hash: _p, pin_hash: _q, totp_secret: _t, totp_recovery: _r, ...rest }) =>
          rest.id === uid ? rest : { ...rest, phone: null, whatsapp_consent_at: null, whatsapp_verified_at: null },
        );
      if (['tasks', 'fin_tx', 'documents', 'local_events'].includes(t)) rows = rows.filter((r) => !hidden.has(String(r.id)));
      if (t === 'local_events') rows = rows.filter((r) => !hidden.has(String(r.series_id)));
      if (t === 'subtasks') rows = rows.filter((r) => !hidden.has(String(r.task_id)));
      if (t === 'activity') rows = rows.filter((r) => !hidden.has(String(r.entity_id)));
      if (t === 'files') rows = rows.filter((r) => !hiddenFiles.has(String(r.id)));
      if (t === 'cal_events')
        rows = rows.filter(
          (r) =>
            calOwner.get(String(r.calendar_id)) === uid ||
            (!foreignCals.has(String(r.calendar_id)) && !['private', 'confidential'].includes(String(r.visibility))),
        );
      if (t === 'notifications' || t === 'user_settings') rows = rows.filter((r) => r.user_id === uid);
      if (t === 'deliveries') rows = rows.filter((r) => myNotes.has(String(r.notification_id)));
      if (t === 'settings') rows = rows.filter((r) => r.key === 'household');
      if (t === 'layouts') rows = rows.filter((r) => !String(r.scope).startsWith('user:') || r.scope === `user:${uid}`);
      files[`${t}.json`] = strToU8(JSON.stringify(rows, null, 1));
    }
    files['LIESMICH.txt'] = strToU8('Datenexport von Zweisam (JSON je Tabelle). Passwörter, Sitzungen und Zugangsschlüssel sind nicht enthalten.\n');
    logActivity(req, 'settings', 'export', 'download', 'Datenexport heruntergeladen');
    reply.header('Content-Type', 'application/zip').header('Content-Disposition', `attachment; filename="zweisam-export-${new Date().toISOString().slice(0, 10)}.zip"`);
    return Buffer.from(zipSync(files, { level: 6 }));
  });

  // ---------- Löschen
  /** Eigenes Konto löschen: persönliche Daten weg, gemeinsame Einträge bleiben für die andere Person. */
  app.post('/api/me/delete', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ password: z.string().max(200), confirm: z.literal('LÖSCHEN') }), req.body);
    await confirmPassword(uid, b.password);
    const bal = balanceNow();
    if (bal.owes && bal.owes.amount !== 0) throw badRequest('Bitte vorher die Finanzen ausgleichen – sonst geht der offene Betrag verloren', 'balance_open');
    await createBackup('vor-loeschung');
    tx(() => {
      const d = db();
      d.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      d.prepare('DELETE FROM user_settings WHERE user_id = ?').run(uid);
      d.prepare('DELETE FROM push_subs WHERE user_id = ?').run(uid);
      forgetSpicy(uid);
      d.prepare('DELETE FROM notifications WHERE user_id = ?').run(uid);
      d.prepare("DELETE FROM layouts WHERE scope = ?").run(`user:${uid}`);
      d.prepare('DELETE FROM cal_accounts WHERE user_id = ?').run(uid);
      for (const c of d.prepare("SELECT id FROM calendars WHERE owner_id = ?").all(uid) as Array<{ id: string }>) d.prepare('DELETE FROM cal_events WHERE calendar_id = ?').run(c.id);
      d.prepare('DELETE FROM calendars WHERE owner_id = ?').run(uid);
      d.prepare('DELETE FROM local_events WHERE private = 1 AND owner_id = ?').run(uid);
      d.prepare("DELETE FROM documents WHERE visibility = 'private' AND owner_id = ?").run(uid);
      d.prepare("DELETE FROM fin_tx WHERE visibility = 'private' AND owner_id = ?").run(uid);
      d.prepare('DELETE FROM files WHERE private = 1 AND owner_id = ?').run(uid);
      d.prepare(
        "UPDATE users SET username = ?, password_hash = '!', pin_hash = NULL, phone = NULL, whatsapp_consent_at = NULL, whatsapp_verified_at = NULL, avatar_file = NULL, disabled = 1, updated_at = ? WHERE id = ?",
      ).run(`geloescht-${uid.slice(0, 8)}`, nowIso(), uid);
    })();
    emit(['all'], { reload: true });
    return { ok: true };
  });

  app.get('/api/settings/storage', async (req) => {
    requireSensitive(req, 'settings');
    const f = db().prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM files').get() as { n: number; bytes: number };
    let dbBytes = 0;
    try {
      dbBytes = fs.statSync(`${config.dataDir}/zweisam.db`).size;
    } catch {
      /* noch keine Datei */
    }
    return { files: f.n, fileBytes: f.bytes, dbBytes, maxFile: MAX_FILE };
  });
}

/** Nächste automatische Sicherung (ISO-Zeit) oder null */
function nextBackup(): string | null {
  const b = getHousehold().backup;
  if (!b.auto) return null;
  const tz = getHousehold().timezone;
  const n = nowIn(tz);
  for (let i = 0; i < 8; i++) {
    const date = addDays(n.date, i);
    for (const m of backupSlots(b, date)) {
      if (i === 0 && m <= n.minutes) continue;
      return zonedToUtc(date, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, tz).toISOString();
    }
  }
  return null;
}
