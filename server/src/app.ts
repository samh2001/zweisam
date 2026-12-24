import { spicyRoutes } from './routes/spicy';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { db, nowIso } from './db/db';
import { resolveAuth } from './lib/auth';
import { AppError } from './lib/http';
import { MAX_FILE } from './lib/files';
import { authRoutes } from './routes/auth';
import { systemRoutes } from './routes/system';
import { taskRoutes } from './routes/tasks';
import { shoppingRoutes } from './routes/shopping';
import { tripRoutes } from './routes/trip';
import { wasteRoutes } from './routes/waste';
import { mealRoutes } from './routes/meals';
import { chatRoutes } from './routes/chat';
import { callRoutes } from './routes/calls';
import { locationRoutes } from './routes/location';
import { nudgeRoutes } from './routes/nudges';
import { ruleRoutes } from './routes/rules';
import { goalRoutes } from './routes/goals';
import { smokeRoutes } from './routes/smoke';
import { starRoutes } from './routes/stars';
import { officeRoutes } from './routes/office';
import { financeRoutes } from './routes/finance';
import { boardRoutes } from './routes/board';
import { calendarRoutes } from './routes/calendar';
import { linkRoutes } from './routes/links';
import { trashRoutes } from './routes/trash';
import { notificationRoutes } from './routes/notifications';
import { settingsRoutes } from './routes/settings';
import { internalAuth, mcpRoutes } from './routes/mcp';

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const inflight = new Set<string>();

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.isTest
      ? false
      : {
          level: config.logLevel,
          // keine Query-Strings im Log (Einladungscodes, OAuth-Codes)
          serializers: { req: (r) => ({ method: r.method, url: (r.url || '').split('?')[0] }) },
        },
    trustProxy: config.trustProxy as boolean,
    // Beim Beenden auch offene Live-Verbindungen (SSE) sofort schließen – sonst dauert jedes Update lange
    forceCloseConnections: true,
    bodyLimit: 2 * 1024 * 1024,
    routerOptions: { maxParamLength: 300 },
  });

  db(); // Migrationen vor dem ersten Request

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_FILE, files: 1, fields: 20 } });

  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self), payment=()');
    if (config.publicUrl.startsWith('https://')) reply.header('Strict-Transport-Security', 'max-age=31536000');
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/')) {
      reply.header('Content-Security-Policy', CSP);
      return;
    }
    reply.header('Cache-Control', 'no-store');

    // CSRF: schreibende Anfragen nur von der eigenen Seite (Webhooks ausgenommen)
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (unsafe && !url.startsWith('/api/whatsapp/webhook')) {
      const site = req.headers['sec-fetch-site'];
      const origin = req.headers.origin;
      const okSite = !site || site === 'same-origin' || site === 'none';
      const okOrigin = !origin || origin === config.publicUrl || sameHost(origin, req.headers.host);
      if (!okSite || !okOrigin) throw new AppError(403, 'csrf', 'Anfrage von fremder Seite abgelehnt');
    }
    req.auth = resolveAuth(req, reply) ?? internalAuth(req);
    // Spicy ist für KI-Zugänge ganz gesperrt – hier noch einmal für alle Routen, egal wie der Pfad geschrieben ist
    if (req.auth?.sessionId.startsWith('mcp:') && `${req.routeOptions.url ?? ''}`.startsWith('/api/spicy')) throw new AppError(404, 'not_found', 'Nicht gefunden');
    // Zweite Sicherung: Ohne Anmeldung sind nur wenige Routen erreichbar – auch wenn eine Route die Prüfung vergisst
    if (!req.auth && !isPublicApi(req.method, url)) throw new AppError(401, 'unauthorized', 'Bitte anmelden');
  });

  // Idempotenz: wiederholte Anfrage (z. B. nach Verbindungsabbruch) liefert dieselbe Antwort, ohne doppelt zu speichern
  app.addHook('preHandler', async (req, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !key || key.length > 120 || !req.auth) return;
    const k = `${req.auth.sessionId.slice(0, 16)}:${key}`;
    const row = db().prepare('SELECT status, body FROM idempotency WHERE key = ?').get(k) as
      | { status: number; body: string | null }
      | undefined;
    if (row) {
      reply.header('Idempotent-Replay', 'true');
      reply.code(row.status).type('application/json').send(row.body ?? '{}');
      return reply;
    }
    if (inflight.has(k)) throw new AppError(409, 'in_progress', 'Wird bereits verarbeitet');
    inflight.add(k);
    req.idemKey = k;
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if (req.idemKey) {
      inflight.delete(req.idemKey);
      if (reply.statusCode >= 200 && reply.statusCode < 300 && !holdsSecret(req.url)) {
        try {
          db()
            .prepare('INSERT OR IGNORE INTO idempotency (key, status, body, created_at) VALUES (?, ?, ?, ?)')
            .run(req.idemKey, reply.statusCode, typeof payload === 'string' ? payload : null, nowIso());
        } catch {
          /* Speichern der Wiederholungsantwort ist best effort */
        }
      }
    }
    return payload;
  });
  app.addHook('onError', async (req) => {
    if (req.idemKey) inflight.delete(req.idemKey);
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (req.idemKey) inflight.delete(req.idemKey);
    if (err instanceof AppError) {
      return reply.code(err.status).send({ error: err.code, message: err.message, details: err.details ?? null });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.code === 'FST_REQ_FILE_TOO_LARGE' || e.code === 'FST_FILES_LIMIT')
      return reply.code(413).send({ error: 'file_too_large', message: 'Datei ist größer als 15 MB' });
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500)
      return reply.code(e.statusCode).send({ error: e.code || 'bad_request', message: 'Ungültige Anfrage' });
    req.log.error(err);
    return reply.code(500).send({ error: 'internal', message: 'Interner Fehler – bitte erneut versuchen' });
  });

  await app.register(systemRoutes);
  await app.register(authRoutes);
  await app.register(settingsRoutes);
  await app.register(taskRoutes);
  await app.register(shoppingRoutes);
  await app.register(tripRoutes);
  await app.register(wasteRoutes);
  await app.register(mealRoutes);
  await app.register(starRoutes);
  await app.register(nudgeRoutes);
  await app.register(ruleRoutes);
  await app.register(goalRoutes);
  await app.register(smokeRoutes);
  await app.register(officeRoutes);
  await app.register(financeRoutes);
  await app.register(boardRoutes);
  await app.register(calendarRoutes);
  await app.register(linkRoutes);
  await app.register(trashRoutes);
  await app.register(notificationRoutes);
  await app.register(chatRoutes);
  await app.register(locationRoutes);
  await app.register(callRoutes);
  await app.register(spicyRoutes);
  await mcpRoutes(app);

  // Oberfläche
  const indexFile = path.join(config.webDist, 'index.html');
  if (fs.existsSync(indexFile)) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      wildcard: false,
      index: false,
      setHeaders(res, p) {
        if (p.includes(`${path.sep}assets${path.sep}`)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else res.header('Cache-Control', 'no-cache');
      },
    });
    app.get('/*', (req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found', message: 'Nicht gefunden' });
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
      const full = path.join(config.webDist, rel);
      if (rel && full.startsWith(config.webDist) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        return reply.sendFile(rel);
      }
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html');
    });
  }
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: 'not_found', message: 'Nicht gefunden' });
  });

  return app;
}

/** Antworten mit einmalig gezeigten Geheimnissen nie für Wiederholungen speichern (sie stünden sonst im Klartext in der Datenbank) */
function holdsSecret(url: string): boolean {
  return /^\/api\/(me\/2fa|location\/sender|ai\/tokens|invites|spicy)(\/|\?|$)/.test(url);
}

function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** API-Routen, die ohne Anmeldung erreichbar sein müssen (Einrichtung, Anmeldung, Einladung, Rückrufe externer Dienste). */
function isPublicApi(method: string, url: string): boolean {
  if (method === 'GET' && ['/api/health', '/api/version', '/api/setup/status', '/api/google/callback', '/api/whatsapp/webhook'].includes(url)) return true;
  if (method === 'POST' && ['/api/setup', '/api/auth/login', '/api/auth/logout', '/api/whatsapp/webhook', '/api/location/track'].includes(url)) return true;
  if (method === 'GET' && /^\/api\/invites\/[^/]+$/.test(url)) return true;
  if (method === 'POST' && /^\/api\/invites\/[^/]+\/accept$/.test(url)) return true;
  return false;
}
