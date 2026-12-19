/**
 * Verknüpfungen zwischen Einträgen (Aufgabe ↔ Termin, Notiz ↔ Termin, Rezept ↔ Aufgabe …).
 * Ungerichtet, je Paar einmal. Arten und Auflösung wie die Verweise im Chat (`services/chatRefs.ts`):
 * jede Person sieht nur, was sie sehen darf – Privates der anderen Person und Gelöschtes werden ausgelassen.
 * Lokale Termine werden am Termin (bzw. an der Serie) verknüpft, nicht an einem einzelnen Tag.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { actor, auth, badRequest, idParam, notFound, parse } from '../lib/http';
import { logActivity } from '../lib/activity';
import { REF_TYPES, refLabel, resolveRef } from '../services/chatRefs';
import type { ChatRef, ChatRefType, LinkItem } from '@shared/types';

/** Arten, die man verknüpfen kann (der ganze Einkaufszettel nicht) */
export const LINK_TYPES = REF_TYPES.filter((t) => t !== 'list') as ChatRefType[];
const zRef = z.object({ type: z.enum(LINK_TYPES as [ChatRefType, ...ChatRefType[]]), id: z.string().min(1).max(420) });

interface LinkRow {
  id: string;
  a_type: ChatRefType;
  a_id: string;
  b_type: ChatRefType;
  b_id: string;
  created_at: string;
}

/** gleicher Eintrag = gleicher Schlüssel (lokaler Termin ohne Tag) */
export function linkKey(type: ChatRefType, id: string): string {
  return type === 'event' && id.startsWith('l:') ? `l:${id.split(':')[1]}` : id;
}

const viewerOf = (req: FastifyRequest) => actor(req) ?? '';

function visible(type: ChatRefType, id: string, viewer: string): ChatRef | null {
  const r = resolveRef(type, id, viewer);
  return r && r.state !== 'hidden' && r.state !== 'gone' ? r : null;
}

/** Verknüpfungen eines Eintrags, aufgelöst für die Person (für Listen wie die Pinnwand) */
export function linksOf(type: ChatRefType, id: string, viewer: string): LinkItem[] {
  const key = linkKey(type, id);
  const rows = db()
    .prepare('SELECT * FROM links WHERE (a_type = ? AND a_id = ?) OR (b_type = ? AND b_id = ?) ORDER BY created_at')
    .all(type, key, type, key) as LinkRow[];
  const out: LinkItem[] = [];
  for (const r of rows) {
    const other = r.a_type === type && r.a_id === key ? { type: r.b_type, id: r.b_id } : { type: r.a_type, id: r.a_id };
    const ref = visible(other.type, other.id, viewer);
    if (ref) out.push({ id: r.id, ref });
  }
  return out;
}

/** Verknüpfung anlegen (auch für andere Routen, z. B. Notiz mit neuem Termin). Gibt die ID zurück. */
export function addLink(req: FastifyRequest, from: { type: ChatRefType; id: string }, to: { type: ChatRefType; id: string }, id = uuid()): { id: string; ref: ChatRef } {
  const viewer = viewerOf(req);
  const a = visible(from.type, from.id, viewer);
  const b = visible(to.type, to.id, viewer);
  if (!a || !b) throw notFound('Eintrag nicht gefunden');
  const ka = { type: from.type, id: linkKey(from.type, from.id) };
  const kb = { type: to.type, id: linkKey(to.type, to.id) };
  if (ka.type === kb.type && ka.id === kb.id) throw badRequest('Ein Eintrag kann nicht mit sich selbst verknüpft werden');
  const [x, y] = `${ka.type}:${ka.id}` < `${kb.type}:${kb.id}` ? [ka, kb] : [kb, ka];
  const prev = db().prepare('SELECT id FROM links WHERE a_type = ? AND a_id = ? AND b_type = ? AND b_id = ?').get(x.type, x.id, y.type, y.id) as { id: string } | undefined;
  if (prev) return { id: prev.id, ref: b };
  db()
    .prepare('INSERT INTO links (id, a_type, a_id, b_type, b_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, x.type, x.id, y.type, y.id, actor(req), nowIso());
  logActivity(req, from.type, ka.id, 'link', `Verknüpft mit ${refLabel(to.type)}: ${b.title}`);
  logActivity(req, to.type, kb.id, 'link', `Verknüpft mit ${refLabel(from.type)}: ${a.title}`);
  return { id, ref: b };
}

export async function linkRoutes(app: FastifyInstance) {
  app.get('/api/links', async (req) => {
    auth(req);
    const q = parse(zRef, req.query);
    if (!visible(q.type, q.id, viewerOf(req))) throw notFound();
    return { items: linksOf(q.type, q.id, viewerOf(req)) };
  });

  app.post('/api/links', async (req) => {
    auth(req);
    const b = parse(z.object({ from: zRef, to: zRef, id: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/).optional() }), req.body);
    const res = tx(() => addLink(req, b.from, b.to, b.id))();
    emit(['links', 'pins']);
    return res;
  });

  app.delete('/api/links/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const r = db().prepare('SELECT * FROM links WHERE id = ?').get(id) as LinkRow | undefined;
    if (!r) throw notFound();
    const viewer = viewerOf(req);
    // lösen darf, wer beide Seiten sieht (Gelöschtes zählt als sichtbar)
    const seen = (t: ChatRefType, i: string) => resolveRef(t, i, viewer)?.state !== 'hidden';
    if (!seen(r.a_type, r.a_id) || !seen(r.b_type, r.b_id)) throw notFound();
    tx(() => {
      db().prepare('DELETE FROM links WHERE id = ?').run(id);
      logActivity(req, r.a_type, r.a_id, 'unlink', `Verknüpfung gelöst: ${refLabel(r.b_type)}`);
      logActivity(req, r.b_type, r.b_id, 'unlink', `Verknüpfung gelöst: ${refLabel(r.a_type)}`);
    })();
    emit(['links', 'pins']);
    return { ok: true };
  });
}
