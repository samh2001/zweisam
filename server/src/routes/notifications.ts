import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, nowIso } from '../db/db';
import { emitTo } from '../lib/bus';
import { auth, badRequest, forbidden, idParam, parse, requireSensitive, requireUser, zTime } from '../lib/http';
import { notifyPrefs, setUserSetting, integrations } from '../lib/settings';
import { logActivity } from '../lib/activity';
import { notify, applyWhatsAppStatus, processDeliveries, PUSH_AREA, typesOfModule } from '../services/notify';
import { removeSubscription, saveSubscription, subscriptionCount, vapidPublicKey } from '../services/push';
import { normalizePhone, verifySignature, whatsappConfigured } from '../services/whatsapp';
import { NOTIF_TYPES, defaultNotifyPrefs, mergeDefaults, type NotifType, type NotifyPrefs } from '@shared/settings';
import { isValidTimeZone } from '@shared/dates';
import type { NotificationItem } from '@shared/types';

interface NRow {
  id: string;
  type: NotificationItem['type'];
  title: string;
  body: string;
  title_reduced: string | null;
  body_reduced: string | null;
  link: string | null;
  created_at: string;
  read_at: string | null;
}

/** Persönliche Benachrichtigungen: in der App immer, am Wandtablet nur mit PIN der Person. */
function whose(req: FastifyRequest): string {
  const a = auth(req);
  if (a.kind === 'user') return a.userId!;
  const uid = requireSensitive(req, 'private');
  if (!uid) throw forbidden('Bitte zuerst eine Person auswählen', 'person_required');
  return uid;
}

function dto(r: NRow, wall: boolean): NotificationItem {
  const del = db()
    .prepare('SELECT channel, status, error, updated_at FROM deliveries WHERE notification_id = ? ORDER BY channel')
    .all(r.id) as Array<{ channel: 'push' | 'whatsapp'; status: string; error: string | null; updated_at: string }>;
  const reduce = wall && r.title_reduced;
  return {
    id: r.id,
    type: r.type,
    title: reduce ? r.title_reduced! : r.title,
    body: reduce ? (r.body_reduced ?? '') : r.body,
    link: r.link,
    createdAt: r.created_at,
    readAt: r.read_at,
    deliveries: del.map((d) => ({ channel: d.channel, status: d.status, error: d.error, updatedAt: d.updated_at })),
  };
}

const zChannels = z.object({ app: z.boolean(), push: z.boolean(), whatsapp: z.boolean() });
const zTypePref = z.object({
  enabled: z.boolean(),
  channels: zChannels,
  leadMinutes: z.number().int().min(0).max(10080).optional(),
  repeatHours: z.number().int().min(1).max(168).nullable().optional(),
  maxRepeats: z.number().int().min(1).max(50).optional(),
});
const zPrefs = z.object({
  types: z.record(z.string(), zTypePref),
  quiet: z.object({ enabled: z.boolean(), from: zTime, to: zTime }),
  muteUntil: z.string().datetime().nullable(),
  digest: z.object({
    enabled: z.boolean(),
    time: zTime,
    channels: zChannels,
    include: z.object({ calendar: z.boolean(), waste: z.boolean(), tasks: z.boolean(), cases: z.boolean(), meals: z.boolean() }),
  }),
  reduceSensitive: z.boolean(),
  bundle: z.boolean(),
  timezone: z.string().max(64).nullable(),
});

export async function notificationRoutes(app: FastifyInstance) {
  app.get('/api/notifications', async (req) => {
    const uid = whose(req);
    // all=1: auch reine Push-Hinweise (z. B. Chat), die nicht in der Liste stehen
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(300).default(100), all: z.enum(['0', '1']).optional() }), req.query);
    const rows = db()
      .prepare(`SELECT * FROM notifications WHERE user_id = ?${q.all === '1' ? '' : ' AND in_app = 1'} ORDER BY created_at DESC LIMIT ?`)
      .all(uid, q.limit) as NRow[];
    const unread = (db().prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND in_app = 1 AND read_at IS NULL').get(uid) as { n: number }).n;
    return { items: rows.map((r) => dto(r, auth(req).kind === 'wall')), unread };
  });

  app.get('/api/notifications/unread', async (req) => {
    const a = auth(req);
    const uid = a.kind === 'user' ? a.userId : a.acting;
    if (!uid) return { unread: 0, byModule: {} };
    const rows = db()
      .prepare('SELECT type, COUNT(*) AS n FROM notifications WHERE user_id = ? AND in_app = 1 AND read_at IS NULL GROUP BY type')
      .all(uid) as Array<{ type: string; n: number }>;
    // je Bereich (Bubble an Leiste/Mehr); Neuigkeiten, Anstupsen, System nur unter „Hinweise“
    const byModule: Record<string, number> = {};
    let unread = 0;
    for (const r of rows) {
      unread += r.n;
      const m = PUSH_AREA[r.type];
      if (m && m !== 'partner' && m !== 'system' && m !== 'chat') byModule[m] = (byModule[m] ?? 0) + r.n;
    }
    return { unread, byModule };
  });

  /** Bereich geöffnet → seine Hinweise sind gesehen */
  app.post('/api/notifications/read-module', async (req) => {
    const uid = whose(req);
    const b = parse(z.object({ module: z.string().max(30) }), req.body ?? {});
    const types = typesOfModule(b.module);
    if (!types.length) return { ok: true, changed: 0 };
    const r = db()
      .prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND type IN (${types.map(() => '?').join(',')})`)
      .run(nowIso(), uid, ...types);
    if (r.changes) emitTo(uid, ['notifications']);
    return { ok: true, changed: r.changes };
  });

  app.post('/api/notifications/:id/read', async (req) => {
    const uid = whose(req);
    const { id } = parse(z.object({ id: z.string().min(6).max(64) }), req.params);
    db().prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?').run(nowIso(), id, uid);
    emitTo(uid, ['notifications']);
    return { ok: true };
  });

  /** Alle (oder die gezeigten) als gelesen – passiert automatisch beim Öffnen der Liste */
  app.post('/api/notifications/read-all', async (req) => {
    const uid = whose(req);
    const b = parse(z.object({ ids: z.array(z.string().min(6).max(64)).max(300).optional() }), req.body ?? {});
    const now = nowIso();
    if (b.ids) {
      const up = db().prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL');
      db().transaction(() => b.ids!.forEach((id) => up.run(now, id, uid)))();
    } else db().prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now, uid);
    emitTo(uid, ['notifications']);
    return { ok: true };
  });

  /** Liste leeren (nur die eigene) */
  app.delete('/api/notifications', async (req) => {
    const uid = whose(req);
    db().transaction(() => {
      db().prepare('DELETE FROM deliveries WHERE notification_id IN (SELECT id FROM notifications WHERE user_id = ? AND in_app = 1)').run(uid);
      db().prepare('DELETE FROM notifications WHERE user_id = ? AND in_app = 1').run(uid);
    })();
    emitTo(uid, ['notifications']);
    return { ok: true };
  });

  // ---------- Einstellungen je Person
  app.get('/api/notify/prefs', async (req) => {
    const uid = whose(req);
    return notifyPrefs(uid);
  });

  app.put('/api/notify/prefs', async (req) => {
    const uid = auth(req).kind === 'user' ? requireUser(req) : whose(req);
    const b = parse(zPrefs, req.body);
    if (b.timezone && !isValidTimeZone(b.timezone)) throw badRequest('Unbekannte Zeitzone');
    const types = Object.fromEntries(Object.entries(b.types).filter(([k]) => k in NOTIF_TYPES)) as NotifyPrefs['types'];
    const merged = mergeDefaults(defaultNotifyPrefs(), { ...b, types });
    setUserSetting(uid, 'notify', merged);
    emitTo(uid, ['me']);
    return merged;
  });

  /** Kurz stummschalten (z. B. „1 Stunde“, „bis morgen früh“) */
  app.post('/api/notify/mute', async (req) => {
    const uid = whose(req);
    const b = parse(z.object({ until: z.string().datetime().nullable() }), req.body);
    const p = notifyPrefs(uid);
    p.muteUntil = b.until;
    setUserSetting(uid, 'notify', p);
    emitTo(uid, ['me']);
    return p;
  });

  // ---------- Kanäle
  app.get('/api/notify/channels', async (req) => {
    const uid = whose(req);
    const u = db().prepare('SELECT phone, whatsapp_consent_at, whatsapp_verified_at FROM users WHERE id = ?').get(uid) as {
      phone: string | null;
      whatsapp_consent_at: string | null;
      whatsapp_verified_at: string | null;
    };
    const failed = db()
      .prepare(
        `SELECT d.channel, d.error, d.updated_at FROM deliveries d JOIN notifications n ON n.id = d.notification_id
         WHERE n.user_id = ? AND d.status = 'failed' ORDER BY d.updated_at DESC LIMIT 5`,
      )
      .all(uid);
    return {
      push: { available: !!vapidPublicKey(), devices: subscriptionCount(uid), publicKey: vapidPublicKey() },
      whatsapp: {
        available: whatsappConfigured(),
        phone: u.phone,
        consent: u.whatsapp_consent_at,
        verified: u.whatsapp_verified_at,
      },
      recentFailures: failed,
    };
  });

  app.post('/api/push/subscribe', async (req) => {
    const uid = requireUser(req);
    const b = parse(
      z.object({
        endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'nur https'),
        keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
      }),
      req.body,
    );
    saveSubscription(uid, b, String(req.headers['user-agent'] ?? '').slice(0, 200));
    return { ok: true, devices: subscriptionCount(uid) };
  });

  app.post('/api/push/unsubscribe', async (req) => {
    requireUser(req);
    const b = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    removeSubscription(b.endpoint);
    return { ok: true };
  });

  app.put('/api/me/whatsapp', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ phone: z.string().max(30).nullable(), consent: z.boolean() }), req.body);
    let phone: string | null = null;
    if (b.phone) {
      phone = normalizePhone(b.phone);
      if (!phone) throw badRequest('Telefonnummer bitte mit Ländervorwahl, z. B. +49 151 …');
    }
    if (phone && !b.consent) throw badRequest('Für WhatsApp-Nachrichten ist deine Einwilligung nötig', 'consent_required');
    const cur = db().prepare('SELECT phone, whatsapp_consent_at FROM users WHERE id = ?').get(uid) as { phone: string | null; whatsapp_consent_at: string | null };
    const changed = cur.phone !== phone;
    db()
      .prepare('UPDATE users SET phone = ?, whatsapp_consent_at = ?, whatsapp_verified_at = CASE WHEN ? THEN NULL ELSE whatsapp_verified_at END WHERE id = ?')
      .run(phone, phone && b.consent ? (cur.whatsapp_consent_at && !changed ? cur.whatsapp_consent_at : nowIso()) : null, changed ? 1 : 0, uid);
    logActivity(req, 'user', uid, 'whatsapp', phone ? 'WhatsApp-Einwilligung erteilt' : 'WhatsApp-Einwilligung widerrufen');
    emitTo(uid, ['me']);
    return { ok: true, phone };
  });

  /** Testnachricht über einen Kanal – Status kommt ehrlich zurück (zugestellt erst nach Bestätigung). */
  app.post('/api/notify/test', async (req) => {
    const uid = whose(req);
    const b = parse(z.object({ channel: z.enum(['app', 'push', 'whatsapp']) }), req.body);
    if (b.channel === 'push' && !subscriptionCount(uid)) throw badRequest('Auf diesem Konto ist noch kein Gerät für Push angemeldet', 'no_push');
    if (b.channel === 'whatsapp' && !whatsappConfigured()) throw badRequest('WhatsApp ist nicht eingerichtet', 'no_whatsapp');
    const r = notify({
      userId: uid,
      type: 'system',
      title: 'Testnachricht 👋',
      body: b.channel === 'whatsapp' ? 'So sehen Hinweise von Zweisam auf WhatsApp aus.' : 'Benachrichtigungen funktionieren.',
      link: '/einstellungen/benachrichtigungen',
      dedupe: `test:${b.channel}:${Date.now()}`,
      force: true,
      channels: { app: b.channel === 'app', push: b.channel === 'push', whatsapp: b.channel === 'whatsapp' },
    });
    await processDeliveries();
    const row = db().prepare('SELECT * FROM notifications WHERE id = ?').get(r.id) as NRow;
    return dto(row, false);
  });

  app.get('/api/notifications/:id', async (req) => {
    const uid = whose(req);
    const { id } = parse(idParam, req.params);
    const row = db().prepare('SELECT * FROM notifications WHERE id = ? AND user_id = ?').get(id, uid) as NRow | undefined;
    if (!row) throw badRequest('Nicht gefunden');
    return dto(row, auth(req).kind === 'wall');
  });

  // ---------- WhatsApp-Webhook (Meta): Prüfung + Zustellstatus
  await app.register(async (sub) => {
    sub.removeContentTypeParser('application/json');
    sub.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 1024 * 1024 }, (req, body, done) => {
      (req as FastifyRequest & { rawBody?: string }).rawBody = body as string;
      try {
        done(null, body ? JSON.parse(body as string) : {});
      } catch {
        done(null, {});
      }
    });

    sub.get('/api/whatsapp/webhook', async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      const token = integrations().whatsapp.verifyToken;
      if (q['hub.mode'] === 'subscribe' && token && q['hub.verify_token'] === token) {
        reply.header('Content-Type', 'text/plain');
        return String(q['hub.challenge'] ?? '');
      }
      reply.code(403);
      return 'forbidden';
    });

    sub.post('/api/whatsapp/webhook', async (req, reply) => {
      const raw = (req as FastifyRequest & { rawBody?: string }).rawBody ?? '';
      if (!verifySignature(raw, req.headers['x-hub-signature-256'] as string | undefined)) {
        reply.code(401);
        return { error: 'signature' };
      }
      const body = req.body as {
        entry?: Array<{ changes?: Array<{ value?: { statuses?: Array<{ id: string; status: string; errors?: Array<{ title?: string; message?: string; code?: number }> }> } }> }>;
      };
      for (const e of body.entry ?? [])
        for (const c of e.changes ?? [])
          for (const s of c.value?.statuses ?? []) {
            const err = s.errors?.[0];
            applyWhatsAppStatus(s.id, s.status, err ? `${err.title ?? err.message ?? 'Fehler'}${err.code ? ` (${err.code})` : ''}` : null);
            if (s.status === 'delivered' || s.status === 'read') {
              const u = db()
                .prepare('SELECT n.user_id FROM deliveries d JOIN notifications n ON n.id = d.notification_id WHERE d.provider_id = ?')
                .get(s.id) as { user_id: string } | undefined;
              if (u) db().prepare('UPDATE users SET whatsapp_verified_at = COALESCE(whatsapp_verified_at, ?) WHERE id = ?').run(nowIso(), u.user_id);
            }
          }
      return { ok: true };
    });
  });
}

export type { NotifType };
