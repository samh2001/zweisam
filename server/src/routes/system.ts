import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { z } from 'zod';
import { config } from '../config';
import { db } from '../db/db';
import { addClient } from '../lib/bus';
import { activityFor } from '../lib/activity';
import { auth, canSeePrivate, forbidden, notFound, parse, unauthorized } from '../lib/http';
import { fileInfo, filePath, isOfficeMime, storeFile } from '../lib/files';
import { geocode, weatherFor } from '../services/weather';
import { getHousehold } from '../lib/settings';
import { isSetUp } from './auth';
import { limitHit } from '../lib/auth';

export async function systemRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => {
    db().prepare('SELECT 1').get();
    return { ok: true, version: config.version };
  });

  /** Absturz einer Seite im Browser → ins Serverprotokoll (für die Fehlersuche, ohne Inhalte) */
  app.post('/api/client-error', async (req) => {
    if (!req.auth || limitHit(`clienterr:${req.ip}`, 20, 10 * 60_000)) return { ok: true };
    const b = parse(z.object({ message: z.string().max(500), stack: z.string().max(2000).optional(), path: z.string().max(200).optional() }), req.body);
    req.log.warn({ clientError: b }, 'Seite im Browser abgestürzt');
    return { ok: true };
  });

  app.get('/api/version', async () => ({ version: config.version, setUp: isSetUp() }));

  // ------------------------------------------------------------ Live-Kanal
  app.get('/api/stream', (req, reply) => {
    if (!req.auth) throw unauthorized();
    const a = req.auth;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: 3000\n`);
    res.write(`event: hello\ndata: ${JSON.stringify({ version: config.version })}\n\n`);
    const remove = addClient(reply, a.sessionId, a.kind === 'user' ? a.userId : null);
    req.raw.on('close', remove);
  });

  // ------------------------------------------------------------ Dateien
  app.post('/api/files', async (req) => {
    const a = auth(req);
    const part = await req.file();
    if (!part) throw notFound('Keine Datei');
    const buf = await part.toBuffer();
    const priv = (part.fields?.private as { value?: string } | undefined)?.value === 'true';
    const f = storeFile(buf, { name: part.filename, ownerId: a.acting, private: priv && !!a.acting });
    return f;
  });

  app.get('/api/files/:id', async (req, reply) => {
    const a = auth(req);
    const { id } = parse(z.object({ id: z.string().regex(/^[a-f0-9]{32}$/) }), req.params);
    const f = fileInfo(id);
    if (!f) throw notFound();
    if (f.private && f.owner_id) {
      const allowed = a.kind === 'user' ? a.userId === f.owner_id : a.elevated.has(f.owner_id);
      if (!allowed) throw forbidden('Privates Dokument');
    }
    const p = filePath(id);
    if (!fs.existsSync(p)) throw notFound();
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    reply.header('Content-Type', f.mime.startsWith('text/') ? `${f.mime}; charset=utf-8` : f.mime);
    reply.header('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    const q = req.query as { download?: string };
    const name = (f.name || `datei-${id.slice(0, 8)}`).replace(/[^\w.\- äöüÄÖÜß()]/g, '_');
    reply.header('Content-Disposition', `${q.download || isOfficeMime(f.mime) ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.header('Accept-Ranges', 'bytes');
    // Videos (v. a. iPhone/Safari) laden nur in Teilen – Range-Anfragen bedienen
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    const size = fs.statSync(p).size;
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) {
        reply.code(416).header('Content-Range', `bytes */${size}`);
        return reply.send();
      }
      start = Math.max(0, start);
      end = Math.max(start, end);
      reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`).header('Content-Length', String(end - start + 1));
      return reply.send(fs.createReadStream(p, { start, end }));
    }
    reply.header('Content-Length', String(size));
    return reply.send(fs.createReadStream(p));
  });

  // ------------------------------------------------------------ Historie
  app.get('/api/activity/:type/:id', async (req) => {
    auth(req);
    const p = parse(z.object({ type: z.string().max(30), id: z.string().max(80) }), req.params);
    // Verlauf privater Aufgaben (mit Nachweis-Notiz/Foto) nur für die Besitzerin bzw. den Besitzer
    if (p.type === 'task') {
      const t = db().prepare('SELECT visibility, owner_id FROM tasks WHERE id = ?').get(p.id) as { visibility: string; owner_id: string | null } | undefined;
      if (t && t.visibility === 'private' && !canSeePrivate(req, t.owner_id)) throw notFound();
    }
    return activityFor(p.type, p.id);
  });

  // ------------------------------------------------------------ Wetter
  app.get('/api/weather', async (req) => {
    auth(req);
    const h = getHousehold();
    if (!h.weatherEnabled || !h.location) return { enabled: false };
    try {
      return { enabled: true, location: h.location.name, ...(await weatherFor(h.location.lat, h.location.lon)) };
    } catch {
      return { enabled: true, location: h.location.name, error: 'Wetterdienst gerade nicht erreichbar' };
    }
  });

  app.get('/api/geocode', async (req) => {
    auth(req);
    const { q } = parse(z.object({ q: z.string().trim().min(2).max(80) }), req.query);
    return geocode(q);
  });
}
