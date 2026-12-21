/** Einkaufsmodus: zusammen einkaufen oder nach Kategorien aufteilen (läuft für den ganzen Haushalt) */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { actor, auth, notFound, parse } from '../lib/http';
import { logActivity } from '../lib/activity';
import { memberIds, memberName } from '../lib/auth';
import { notify } from '../services/notify';
import type { ShoppingTrip } from '@shared/types';

interface TripRow {
  id: string;
  mode: ShoppingTrip['mode'];
  split: string | null;
  started_by: string | null;
  started_at: string;
  ended_at: string | null;
}

function current(): TripRow | undefined {
  return db().prepare('SELECT * FROM shopping_trips WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1').get() as TripRow | undefined;
}

function tripDto(r: TripRow): ShoppingTrip {
  let split: Record<string, string> = {};
  try {
    split = r.split ? (JSON.parse(r.split) as Record<string, string>) : {};
  } catch {
    split = {};
  }
  return { id: r.id, mode: r.mode, split, startedBy: r.started_by, startedAt: r.started_at };
}

const zSplit = z.record(z.string().trim().min(1).max(60), z.string().min(6).max(64)).refine((s) => Object.keys(s).length <= 60, 'zu viele Kategorien');

/** Nur Personen des Haushalts dürfen zugeteilt werden */
function cleanSplit(s: Record<string, string>): Record<string, string> {
  const ids = new Set(memberIds());
  return Object.fromEntries(Object.entries(s).filter(([, u]) => ids.has(u)));
}

export async function tripRoutes(app: FastifyInstance) {
  app.get('/api/shopping/trip', async (req) => {
    auth(req);
    const t = current();
    return { trip: t ? tripDto(t) : null };
  });

  app.post('/api/shopping/trip', async (req) => {
    auth(req);
    const b = parse(z.object({ mode: z.enum(['together', 'split']), split: zSplit.optional() }), req.body);
    const by = actor(req);
    const split = b.mode === 'split' ? cleanSplit(b.split ?? {}) : {};
    const id = uuid();
    const now = nowIso();
    tx(() => {
      db().prepare('UPDATE shopping_trips SET ended_at = ? WHERE ended_at IS NULL').run(now);
      db()
        .prepare('INSERT INTO shopping_trips (id, mode, split, started_by, started_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, b.mode, JSON.stringify(split), by, now);
      logActivity(req, 'shopping', id, 'trip', b.mode === 'split' ? 'Einkauf aufgeteilt' : 'Gemeinsamer Einkauf gestartet');
    })();
    for (const uid of memberIds()) {
      if (uid === by) continue;
      const mine = Object.entries(split)
        .filter(([, u]) => u === uid)
        .map(([c]) => c);
      notify({
        userId: uid,
        type: 'shopping',
        title: b.mode === 'split' ? `🛒 ${memberName(by)} hat den Einkauf aufgeteilt` : `🛒 ${memberName(by)} startet den Einkauf`,
        body: b.mode === 'split' ? (mine.length ? `Du übernimmst: ${mine.join(', ')}` : 'Alles übernimmt die andere Person') : 'Gemeinsame Liste ist offen',
        link: '/einkauf',
        dedupe: `trip:${id}`,
      });
    }
    emit(['shopping']);
    return { trip: tripDto(current()!) };
  });

  app.patch('/api/shopping/trip', async (req) => {
    auth(req);
    const b = parse(z.object({ mode: z.enum(['together', 'split']).optional(), split: zSplit.optional() }), req.body);
    const t = current();
    if (!t) throw notFound('Kein Einkauf aktiv');
    const split = b.split ? cleanSplit(b.split) : tripDto(t).split;
    tx(() => {
      db().prepare('UPDATE shopping_trips SET mode = ?, split = ? WHERE id = ?').run(b.mode ?? t.mode, JSON.stringify(split), t.id);
    })();
    emit(['shopping']);
    return { trip: tripDto(current()!) };
  });

  app.post('/api/shopping/trip/end', async (req) => {
    auth(req);
    const t = current();
    if (!t) return { ok: true };
    tx(() => {
      db().prepare('UPDATE shopping_trips SET ended_at = ? WHERE id = ?').run(nowIso(), t.id);
      logActivity(req, 'shopping', t.id, 'trip-end', 'Einkauf beendet');
    })();
    emit(['shopping']);
    return { ok: true };
  });
}
