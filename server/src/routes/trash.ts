/**
 * Papierkorb: alles, was in den letzten 30 Tagen gelöscht wurde, an einer Stelle.
 * Wiederherstellen läuft über die vorhandenen `…/restore`-Routen der Bereiche (gleiche Prüfungen und Folgen).
 * Hier nur Auflisten und endgültig Löschen. Privates der anderen Person taucht nie auf.
 * Nach `TRASH_DAYS` räumt der Scheduler (`cleanup`) endgültig auf.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, tx } from '../db/db';
import { emit } from '../lib/bus';
import { notFound, parse, requireSensitive, requireUser } from '../lib/http';
import { logActivity } from '../lib/activity';
import { formatMoney } from '@shared/money';
import type { ModuleKey } from '@shared/settings';
import type { TrashItem, TrashType } from '@shared/types';

export const TRASH_DAYS = 30;

const TYPES = ['task', 'event', 'dish', 'shopping', 'pin', 'countdown', 'doc', 'case', 'tx', 'receipt', 'rule', 'aim'] as const satisfies readonly TrashType[];

const AREA: Record<TrashType, ModuleKey> = {
  task: 'tasks',
  event: 'calendar',
  dish: 'meals',
  shopping: 'shopping',
  pin: 'board',
  countdown: 'board',
  doc: 'office',
  case: 'office',
  tx: 'finance',
  receipt: 'finance',
  rule: 'rules',
  aim: 'goals',
};

/** Themen, die nach einer Änderung neu geladen werden */
const TOPICS: Record<TrashType, string[]> = {
  task: ['tasks'],
  event: ['calendar'],
  dish: ['meals'],
  shopping: ['shopping'],
  pin: ['pins'],
  countdown: ['pins'],
  doc: ['documents'],
  case: ['cases'],
  tx: ['finance'],
  receipt: ['finance'],
  rule: ['rules'],
  aim: ['goals'],
};

interface Row {
  id: string;
  title: string | null;
  sub?: string | null;
  deleted_at: string;
}

/** Abfrage je Art: nur Gelöschtes, nur was die Person sehen darf. `@cut` = Stichtag, `@me` = Person */
const LIST: Record<TrashType, string> = {
  task: `SELECT id, title, due_date AS sub, deleted_at FROM tasks
         WHERE deleted_at > @cut AND source IS NULL AND (visibility <> 'private' OR owner_id IS NULL OR owner_id = @me)`,
  event: `SELECT id, title, start_date AS sub, deleted_at FROM local_events
          WHERE deleted_at > @cut AND series_id IS NULL AND (private = 0 OR owner_id IS NULL OR owner_id = @me)`,
  dish: `SELECT id, name AS title, deleted_at FROM dishes WHERE deleted_at > @cut`,
  shopping: `SELECT id, name AS title, deleted_at FROM shopping_items WHERE deleted_at > @cut`,
  pin: `SELECT id, text AS title, deleted_at FROM pins WHERE deleted_at > @cut`,
  countdown: `SELECT id, title, date AS sub, deleted_at FROM countdowns WHERE deleted_at > @cut`,
  doc: `SELECT id, title, deleted_at FROM documents
        WHERE deleted_at > @cut AND (visibility <> 'private' OR owner_id IS NULL OR owner_id = @me)`,
  case: `SELECT id, '#' || number || ' ' || title AS title, deleted_at FROM cases WHERE deleted_at > @cut`,
  tx: `SELECT id, description AS title, amount AS sub, deleted_at FROM fin_tx
       WHERE deleted_at > @cut AND (visibility <> 'private' OR owner_id IS NULL OR owner_id = @me)`,
  receipt: `SELECT r.id, COALESCE(r.merchant, 'Beleg') AS title, r.date AS sub, r.deleted_at FROM fin_receipts r
            LEFT JOIN fin_tx t ON t.id = r.tx_id
            WHERE r.deleted_at > @cut AND (t.id IS NULL OR t.visibility <> 'private' OR t.owner_id IS NULL OR t.owner_id = @me)`,
  rule: `SELECT id, title, deleted_at FROM rules WHERE deleted_at > @cut`,
  aim: `SELECT id, title, until AS sub, deleted_at FROM life_goals WHERE deleted_at > @cut`,
};

const TABLE: Record<TrashType, string> = {
  task: 'tasks',
  event: 'local_events',
  dish: 'dishes',
  shopping: 'shopping_items',
  pin: 'pins',
  countdown: 'countdowns',
  doc: 'documents',
  case: 'cases',
  tx: 'fin_tx',
  receipt: 'fin_receipts',
  rule: 'rules',
  aim: 'life_goals',
};

const since = (now = Date.now()) => new Date(now - TRASH_DAYS * 86400_000).toISOString();

function firstLine(s: string | null) {
  const t = (s ?? '').split('\n').find((l) => l.trim())?.trim() ?? '';
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

export function listTrash(userId: string, now = Date.now()): TrashItem[] {
  const out: TrashItem[] = [];
  const cut = since(now);
  for (const type of TYPES) {
    const rows = db().prepare(LIST[type]).all({ cut, me: userId }) as Row[];
    for (const r of rows) {
      const sub = type === 'tx' && r.sub != null ? formatMoney(Number(r.sub)) : (r.sub ?? null);
      out.push({ type, id: r.id, title: firstLine(r.title) || 'Ohne Titel', sub: sub ? String(sub) : null, deletedAt: r.deleted_at, area: AREA[type] });
    }
  }
  return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

/** Verknüpfungen eines Eintrags entfernen (lokale Termine stehen als `l:<id>` darin) */
function dropLinks(type: TrashType, id: string) {
  const key = type === 'event' ? `l:${id}` : id;
  db().prepare('DELETE FROM links WHERE (a_type = @t AND a_id = @k) OR (b_type = @t AND b_id = @k)').run({ t: type, k: key });
}

/** Einen gelöschten Eintrag samt Anhängseln endgültig entfernen */
export function purge(type: TrashType, id: string) {
  const d = db();
  if (type === 'task') d.prepare('DELETE FROM subtasks WHERE task_id = ?').run(id);
  if (type === 'event') d.prepare('DELETE FROM local_events WHERE series_id = ?').run(id);
  if (type === 'dish') d.prepare('UPDATE meals SET dish_id = NULL WHERE dish_id = ?').run(id);
  if (type === 'case') d.prepare('DELETE FROM case_comments WHERE case_id = ?').run(id);
  if (type === 'tx') d.prepare('UPDATE fin_receipts SET tx_id = NULL WHERE tx_id = ?').run(id);
  if (type === 'receipt') d.prepare('UPDATE fin_tx SET receipt_id = NULL WHERE receipt_id = ?').run(id);
  if (type === 'rule') {
    d.prepare('DELETE FROM rule_breaks WHERE rule_id = ?').run(id);
    d.prepare('DELETE FROM rule_keeps WHERE rule_id = ?').run(id);
  }
  dropLinks(type, id);
  d.prepare(`DELETE FROM ${TABLE[type]} WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
}

/** Scheduler: was länger als `TRASH_DAYS` im Papierkorb liegt, endgültig entfernen */
export function purgeExpired(now = Date.now()) {
  const cut = since(now);
  tx(() => {
    for (const type of TYPES) {
      const extra = type === 'task' ? ' AND source IS NULL' : type === 'event' ? ' AND series_id IS NULL' : '';
      const ids = db().prepare(`SELECT id FROM ${TABLE[type]} WHERE deleted_at < ?${extra}`).all(cut) as { id: string }[];
      for (const { id } of ids) purge(type, id);
    }
    // einzeln gelöschte Abweichungen einer weiterlaufenden Serie
    db().prepare('DELETE FROM local_events WHERE deleted_at < ? AND series_id IS NOT NULL').run(cut);
  })();
}

const zItem = z.object({ type: z.enum(TYPES), id: z.string().min(1).max(64) });

export async function trashRoutes(app: FastifyInstance) {
  app.get('/api/trash', async (req) => {
    const me = requireUser(req);
    return { items: listTrash(me), days: TRASH_DAYS };
  });

  app.delete('/api/trash/:type/:id', async (req) => {
    const me = requireUser(req);
    requireSensitive(req, 'delete');
    const { type, id } = parse(zItem, req.params);
    const hit = listTrash(me).find((i) => i.type === type && i.id === id);
    if (!hit) throw notFound('Nicht im Papierkorb');
    tx(() => {
      purge(type, id);
      logActivity(req, type, id, 'purge', `Endgültig gelöscht: ${hit.title}`);
    })();
    emit(['trash', 'links', ...TOPICS[type]]);
    return { ok: true };
  });

  app.delete('/api/trash', async (req) => {
    const me = requireUser(req);
    requireSensitive(req, 'delete');
    const items = listTrash(me);
    tx(() => {
      for (const i of items) purge(i.type, i.id);
      if (items.length) logActivity(req, 'trash', me, 'purge', `Papierkorb geleert (${items.length})`);
    })();
    emit(['trash', 'links', ...new Set(items.flatMap((i) => TOPICS[i.type]))]);
    return { ok: true, count: items.length };
  });
}
