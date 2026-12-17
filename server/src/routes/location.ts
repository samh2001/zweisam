/**
 * Standort („Wo seid ihr?“): jede Person schaltet das Teilen selbst ein. Gespeichert wird nur die letzte Position
 * (kein Verlauf). Eine PWA kann den Standort nur senden, während die App offen ist – „Wo bist du?“ schickt deshalb
 * einen Push, der die App beim anderen öffnet und die Position frisch meldet.
 * Kartenkacheln laufen über den eigenen Server (Zwischenspeicher, keine Drittanfragen von den Handys).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { db, nowIso } from '../db/db';
import { emit } from '../lib/bus';
import { badRequest, forbidden, notFound, parse, requireUser } from '../lib/http';
import { limitHit, memberIds, memberName, partnerOf } from '../lib/auth';
import { getUserSetting, setUserSetting } from '../lib/settings';
import { notify } from '../services/notify';
import type { PersonLocation } from '@shared/types';

interface LocRow {
  user_id: string;
  lat: number;
  lon: number;
  accuracy: number | null;
  battery: number | null;
  charging: number | null;
  at: string;
}

const sharing = (uid: string) => getUserSetting(uid, 'location', { sharing: false }).sharing;

const TILE_URL = process.env.MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_MAX_AGE = 14 * 86400_000;
const tilesDir = path.join(config.dataDir, 'tiles');

export async function locationRoutes(app: FastifyInstance) {
  app.get('/api/location', async (req) => {
    const uid = requireUser(req);
    const people: PersonLocation[] = memberIds().map((id) => {
      const on = sharing(id);
      const r = id === uid || on ? (db().prepare('SELECT * FROM locations WHERE user_id = ?').get(id) as LocRow | undefined) : undefined;
      return {
        userId: id,
        sharing: on,
        position: r ? { lat: r.lat, lon: r.lon, accuracy: r.accuracy, battery: r.battery, charging: r.charging == null ? null : !!r.charging, at: r.at } : null,
      };
    });
    return { people };
  });

  app.put('/api/location/sharing', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ on: z.boolean() }), req.body);
    setUserSetting(uid, 'location', { sharing: b.on });
    if (!b.on) db().prepare('DELETE FROM locations WHERE user_id = ?').run(uid);
    emit(['location']);
    return { ok: true };
  });

  app.post('/api/location', async (req) => {
    const uid = requireUser(req);
    if (!sharing(uid)) throw forbidden('Standort teilen ist aus', 'not_sharing');
    const b = parse(
      z.object({
        lat: z.number().min(-90).max(90),
        lon: z.number().min(-180).max(180),
        accuracy: z.number().min(0).max(100000).nullable().optional(),
        battery: z.number().min(0).max(1).nullable().optional(),
        charging: z.boolean().nullable().optional(),
      }),
      req.body,
    );
    db()
      .prepare(
        `INSERT INTO locations (user_id, lat, lon, accuracy, battery, charging, at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, accuracy = excluded.accuracy,
           battery = excluded.battery, charging = excluded.charging, at = excluded.at`,
      )
      .run(uid, b.lat, b.lon, b.accuracy ?? null, b.battery ?? null, b.charging == null ? null : b.charging ? 1 : 0, nowIso());
    emit(['location']);
    return { ok: true };
  });

  /** „Wo bist du?“ – Push an die andere Person; Antippen öffnet die App und meldet den Standort */
  app.post('/api/location/ask', async (req) => {
    const uid = requireUser(req);
    const to = partnerOf(uid);
    if (!to) throw notFound('Niemand zum Fragen');
    if (limitHit(`locask:${uid}`, 6, 10 * 60_000)) throw badRequest('Gerade erst gefragt – kurz warten', 'too_often');
    const on = sharing(to);
    notify({
      userId: to,
      type: 'location',
      title: `📍 ${memberName(uid)} möchte wissen, wo du bist`,
      body: on ? 'Antippen, um deinen Standort zu senden' : 'Antippen, um Standort teilen einzuschalten',
      link: '/standort?senden=1',
      dedupe: `locask:${uid}:${Date.now()}`,
      force: true,
    });
    return { ok: true, sharing: on };
  });

  // ------------------------------------------------------------ Kartenkacheln (OpenStreetMap, zwischengespeichert)
  app.get('/api/tiles/:z/:x/:y', async (req, reply) => {
    requireUser(req);
    const p = parse(z.object({ z: z.coerce.number().int().min(0).max(19), x: z.coerce.number().int().min(0), y: z.string().regex(/^\d+\.png$/) }), req.params);
    const y = Number(p.y.slice(0, -4));
    const n = 2 ** p.z;
    if (p.x >= n || y >= n) throw notFound();
    const file = path.join(tilesDir, String(p.z), String(p.x), `${y}.png`);
    let buf: Buffer | null = null;
    try {
      const st = fs.statSync(file);
      if (Date.now() - st.mtimeMs < TILE_MAX_AGE) buf = fs.readFileSync(file);
    } catch {
      /* nicht im Speicher */
    }
    if (!buf) {
      const url = TILE_URL.replace('{z}', String(p.z)).replace('{x}', String(p.x)).replace('{y}', String(y));
      try {
        const r = await fetch(url, { headers: { 'User-Agent': 'Zweisam/1.0 (private Haushalts-App)' }, signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error(String(r.status));
        buf = Buffer.from(await r.arrayBuffer());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf);
      } catch {
        // offline: alte Kachel besser als keine
        try {
          buf = fs.readFileSync(file);
        } catch {
          throw notFound('Karte gerade nicht erreichbar');
        }
      }
    }
    reply.header('Content-Type', 'image/png');
    reply.header('Cache-Control', 'private, max-age=604800');
    return reply.send(buf);
  });
}
