/**
 * Standort („Wo seid ihr?“): jede Person schaltet das Teilen selbst ein. Gespeichert wird die letzte Position; der Verlauf
 * („Route“) nur, wenn die Person ihn selbst einschaltet (ROUTE_DAYS Tage). Eine PWA kann den Standort nur senden, während die
 * App offen ist (dort laufend). Für „immer live“ sendet die App OwnTracks im Hintergrund an `/api/location/track`
 * (eigener Schlüssel je Person, kann ausschließlich Positionen melden).
 * Kartenkacheln laufen über den eigenen Server (Zwischenspeicher, keine Drittanfragen von den Handys).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { db, nowIso, tx } from '../db/db';
import { emit, emitPersonal } from '../lib/bus';
import { randomToken, secretHash } from '../lib/crypto';
import { badRequest, forbidden, notFound, parse, requireUser, tooMany, unauthorized, zDate } from '../lib/http';
import { limitFail, limitHit, memberIds, memberName, partnerOf } from '../lib/auth';
import { getUserSetting, householdTz, setUserSetting } from '../lib/settings';
import { notify } from '../services/notify';
import { addDays, zonedToUtc } from '@shared/dates';
import { distanceM } from '@shared/geo';
import { ROUTE_DAYS, type PersonLocation, type RoutePoint } from '@shared/types';

interface LocRow {
  user_id: string;
  lat: number;
  lon: number;
  accuracy: number | null;
  battery: number | null;
  charging: number | null;
  at: string;
}

const prefs = (uid: string) => getUserSetting(uid, 'location', { sharing: false, history: false });
const sharing = (uid: string) => prefs(uid).sharing;

interface Fix {
  lat: number;
  lon: number;
  accuracy?: number | null;
  battery?: number | null;
  charging?: boolean | null;
}

/** Position übernehmen: letzte Position (nur wenn neuer) und – falls eingeschaltet – die Route */
function savePosition(uid: string, b: Fix, at = nowIso()) {
  tx(() => {
    db()
      .prepare(
        `INSERT INTO locations (user_id, lat, lon, accuracy, battery, charging, at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, accuracy = excluded.accuracy,
           battery = COALESCE(excluded.battery, battery), charging = COALESCE(excluded.charging, charging), at = excluded.at
         WHERE excluded.at >= locations.at`,
      )
      .run(uid, b.lat, b.lon, b.accuracy ?? null, b.battery ?? null, b.charging == null ? null : b.charging ? 1 : 0, at);
    // zu ungenau (Funkzelle) → würde Zacken in die Route malen
    if (!prefs(uid).history || (b.accuracy ?? 0) > 200) return;
    const last = db().prepare('SELECT * FROM location_points WHERE user_id = ? AND at <= ? ORDER BY at DESC, id DESC LIMIT 1').get(uid, at) as
      | { id: number; lat: number; lon: number; until: string }
      | undefined;
    // noch an derselben Stelle → Aufenthalt verlängern statt neuer Punkt
    if (last && distanceM(last, b) < Math.max(30, Math.min(b.accuracy ?? 0, 100))) {
      if (at > last.until) db().prepare('UPDATE location_points SET until = ? WHERE id = ?').run(at, last.id);
      return;
    }
    db().prepare('INSERT INTO location_points (user_id, lat, lon, accuracy, at, until) VALUES (?, ?, ?, ?, ?, ?)').run(uid, b.lat, b.lon, b.accuracy ?? null, at, at);
  })();
  emit(['location']);
}

const TILE_URL = process.env.MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_MAX_AGE = 14 * 86400_000;
const tilesDir = path.join(config.dataDir, 'tiles');

export async function locationRoutes(app: FastifyInstance) {
  app.get('/api/location', async (req) => {
    const uid = requireUser(req);
    const people: PersonLocation[] = memberIds().map((id) => {
      const on = sharing(id);
      const r = id === uid || on ? (db().prepare('SELECT * FROM locations WHERE user_id = ?').get(id) as LocRow | undefined) : undefined;
      const s = db().prepare('SELECT last_at FROM location_senders WHERE user_id = ?').get(id) as { last_at: string | null } | undefined;
      return {
        userId: id,
        sharing: on,
        history: on && prefs(id).history,
        background: s && (id === uid || on) ? { lastAt: s.last_at } : null,
        position: r ? { lat: r.lat, lon: r.lon, accuracy: r.accuracy, battery: r.battery, charging: r.charging == null ? null : !!r.charging, at: r.at } : null,
      };
    });
    return { people };
  });

  app.put('/api/location/sharing', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ on: z.boolean() }), req.body);
    tx(() => {
      setUserSetting(uid, 'location', { ...prefs(uid), sharing: b.on });
      if (!b.on) {
        db().prepare('DELETE FROM locations WHERE user_id = ?').run(uid);
        db().prepare('DELETE FROM location_points WHERE user_id = ?').run(uid);
      }
    })();
    emit(['location']);
    return { ok: true };
  });

  /** Route aufzeichnen – entscheidet jede Person für sich; Ausschalten löscht den Verlauf */
  app.put('/api/location/history', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ on: z.boolean() }), req.body);
    if (b.on && !sharing(uid)) throw forbidden('Standort teilen ist aus', 'not_sharing');
    tx(() => {
      setUserSetting(uid, 'location', { ...prefs(uid), history: b.on });
      if (!b.on) db().prepare('DELETE FROM location_points WHERE user_id = ?').run(uid);
    })();
    emit(['location']);
    return { ok: true };
  });

  /** Route eines Tages (Haushalts-Zeitzone): eigene und die der anderen Person, wenn sie teilt und aufzeichnet */
  app.get('/api/location/route', async (req) => {
    const uid = requireUser(req);
    const { day } = parse(z.object({ day: zDate }), req.query);
    const tz = householdTz();
    const from = zonedToUtc(day, '00:00', tz).toISOString();
    const to = zonedToUtc(addDays(day, 1), '00:00', tz).toISOString();
    const oldest = new Date(Date.now() - ROUTE_DAYS * 86400_000).toISOString();
    const people = memberIds()
      .filter((id) => id === uid || (sharing(id) && prefs(id).history))
      .map((id) => ({
        userId: id,
        points: db()
          .prepare('SELECT lat, lon, at, until FROM location_points WHERE user_id = ? AND until >= ? AND until >= ? AND at < ? ORDER BY at LIMIT 6000')
          .all(id, from, oldest, to) as RoutePoint[],
      }));
    return { day, people };
  });

  /** Karte geöffnet → offene App der anderen Person sofort frisch melden lassen */
  app.post('/api/location/ping', async (req) => {
    const uid = requireUser(req);
    const to = partnerOf(uid);
    return { online: !!to && sharing(to) && emitPersonal(to, { locPing: true }) };
  });

  // ------------------------------------------------------------ Senden im Hintergrund (OwnTracks)
  app.post('/api/location/sender', async (req) => {
    const uid = requireUser(req);
    if (!sharing(uid)) throw forbidden('Standort teilen ist aus', 'not_sharing');
    const token = randomToken(24);
    db()
      .prepare(
        `INSERT INTO location_senders (user_id, token_hash, created_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, last_at = NULL`,
      )
      .run(uid, secretHash(token), nowIso());
    emit(['location']);
    return { url: `${config.publicUrl}/api/location/track`, username: 'zweisam', password: token };
  });

  app.delete('/api/location/sender', async (req) => {
    const uid = requireUser(req);
    db().prepare('DELETE FROM location_senders WHERE user_id = ?').run(uid);
    emit(['location']);
    return { ok: true };
  });

  /** Meldung der App OwnTracks (HTTP-Modus, Basic-Anmeldung mit dem Schlüssel als Passwort). Antwort: leere Liste. */
  app.post('/api/location/track', async (req) => {
    const ipKey = `track:${req.ip}`;
    if (limitHit(ipKey, 20)) throw tooMany();
    const m = /^Basic\s+(\S+)$/i.exec(String(req.headers.authorization ?? ''));
    const pass = m ? Buffer.from(m[1], 'base64').toString('utf8').split(':').slice(1).join(':') : '';
    const s = pass
      ? (db()
          .prepare('SELECT s.user_id FROM location_senders s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND u.disabled = 0')
          .get(secretHash(pass)) as { user_id: string } | undefined)
      : undefined;
    if (!s) {
      limitFail(ipKey, 20);
      throw unauthorized('Zugang ungültig');
    }
    const kind = (req.body as { _type?: unknown } | null)?._type;
    // Teilen aus oder andere Meldungsart: annehmen und verwerfen (sonst sammelt die App sie an)
    if (kind !== 'location' || !sharing(s.user_id)) return [];
    const b = parse(
      z.object({
        lat: z.number().min(-90).max(90),
        lon: z.number().min(-180).max(180),
        acc: z.number().min(0).nullable().optional(),
        batt: z.number().min(0).max(100).nullable().optional(),
        bs: z.number().nullable().optional(),
        tst: z.number().positive(),
      }),
      req.body,
    );
    const now = Date.now();
    const at = Math.min(now, b.tst * 1000);
    // nachgereichte Meldungen (Funkloch) gern, aber nichts Uraltes
    if (now - at > ROUTE_DAYS * 86400_000) return [];
    savePosition(
      s.user_id,
      { lat: b.lat, lon: b.lon, accuracy: b.acc ?? null, battery: b.batt == null ? null : b.batt / 100, charging: b.bs == null ? null : b.bs >= 2 },
      new Date(at).toISOString(),
    );
    db().prepare('UPDATE location_senders SET last_at = ? WHERE user_id = ?').run(nowIso(), s.user_id);
    return [];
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
    savePosition(uid, b);
    return { ok: true };
  });

  /** „Wo bist du?“ – Push an die andere Person; Antippen öffnet die App und meldet den Standort */
  app.post('/api/location/ask', async (req) => {
    const uid = requireUser(req);
    const to = partnerOf(uid);
    if (!to) throw notFound('Niemand zum Fragen');
    if (limitHit(`locask:${uid}`, 6, 10 * 60_000)) throw badRequest('Gerade erst gefragt – kurz warten', 'too_often');
    limitFail(`locask:${uid}`, 6, 10 * 60_000);
    const on = sharing(to);
    notify({
      userId: to,
      type: 'location',
      title: `${memberName(uid)} möchte wissen, wo du bist`,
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
