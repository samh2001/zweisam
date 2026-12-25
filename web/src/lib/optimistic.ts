/**
 * Änderungen sofort zeigen, bevor der Server geantwortet hat. Aus Methode + Adresse + Inhalt wird abgeleitet, was sich im
 * Zwischenspeicher ändert; danach lädt der Bereich ohnehin neu und korrigiert Abgeleitetes. Schlägt es fehl, kommt der alte Stand zurück.
 * Übernommen wird nur, was es im Eintrag schon gibt und dieselbe Form hat – so kann die Anzeige nie an halben Daten scheitern.
 */
import type { Me } from '@shared/types';
import { keysFor, qc } from './query';

type Obj = Record<string, unknown>;
const plain = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const simple = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const SKIP = new Set(['id', 'version', 'baseVersion', 'createdAt']);

function fits(old: unknown, next: unknown): boolean {
  if (old === null || next === null) return simple(old) && simple(next);
  if (simple(old)) return typeof old === typeof next;
  return Array.isArray(old) && Array.isArray(next) && [...old, ...next].every((x) => typeof x === 'string');
}
function merge(o: Obj, p: Obj): Obj {
  let out = o;
  for (const [k, v] of Object.entries(p)) {
    if (SKIP.has(k) || !(k in o) || v === undefined || Object.is(o[k], v) || !fits(o[k], v)) continue;
    if (out === o) out = { ...o };
    out[k] = v;
  }
  return out;
}
/** wie merge, aber auch in Untergruppen (Einstellungen) */
function deep<T>(o: T, p: unknown): T {
  if (!plain(o) || !plain(p)) return o;
  const out: Obj = { ...o };
  for (const [k, v] of Object.entries(p)) {
    if (!(k in out) || v === undefined) continue;
    if (plain(out[k]) && plain(v)) out[k] = deep(out[k], v);
    else if (Array.isArray(out[k]) === Array.isArray(v) && !plain(v) && !plain(out[k])) out[k] = v;
  }
  return out as T;
}

const isIt = (v: unknown, id: string) => plain(v) && (v.id === id || v.key === id);
/** Eintrag überall im Baum ändern (fn) oder aus Listen nehmen (fn = null); Unverändertes bleibt dasselbe Objekt */
function walk(v: unknown, id: string, fn: ((o: Obj) => Obj) | null, depth = 0): unknown {
  if (depth > 5) return v;
  if (Array.isArray(v)) {
    let changed = false;
    const out: unknown[] = [];
    for (const x of v) {
      if (!fn && isIt(x, id)) {
        changed = true;
        continue;
      }
      const y = walk(x, id, fn, depth + 1);
      if (y !== x) changed = true;
      out.push(y);
    }
    return changed ? out : v;
  }
  if (!plain(v)) return v;
  if (fn && isIt(v, id)) return fn(v);
  let out = v;
  for (const [k, x] of Object.entries(v)) {
    if (typeof x !== 'object' || x === null) continue;
    const y = walk(x, id, fn, depth + 1);
    if (y === x) continue;
    if (out === v) out = { ...v };
    out[k] = y;
  }
  return out;
}

type Change = (data: unknown) => unknown;
/** auf alle geladenen Abfragen dieser Schlüssel anwenden → Rückweg (oder null, wenn nichts betroffen war) */
function apply(keys: readonly (readonly unknown[])[], change: Change): (() => void) | null {
  const done: Array<{ key: readonly unknown[]; before: unknown; after: unknown }> = [];
  const seen = new Set<string>();
  for (const queryKey of keys)
    for (const q of qc.getQueryCache().findAll({ queryKey })) {
      if (seen.has(q.queryHash) || q.state.data === undefined) continue;
      seen.add(q.queryHash);
      const before = q.state.data;
      const after = change(before);
      if (after === before) continue;
      // eine laufende Abfrage brächte noch den alten Stand
      void qc.cancelQueries({ queryKey: q.queryKey, exact: true }, { silent: true });
      qc.setQueryData(q.queryKey, after);
      done.push({ key: q.queryKey, before, after: qc.getQueryData(q.queryKey) });
    }
  if (!done.length) return null;
  return () => {
    for (const d of done) if (qc.getQueryData(d.key) === d.after) qc.setQueryData(d.key, d.before);
  };
}

const onMe = (fn: (m: Me) => Me) => apply([['me']], (d) => fn(d as Me));
const now = () => new Date().toISOString();

/** Aktionen auf einen Eintrag: /api/…/:id/<aktion> */
const ACTIONS: Record<string, (b: Obj, o: Obj) => Obj> = {
  progress: (b) => ({ value: b.value }),
  done: (b) => ({ doneAt: b.done ? now() : null }),
  settle: (b) => ({ settledAt: b.done === false ? null : now() }),
  check: (b) => ({ status: b.done ? 'done' : 'open', doneAt: b.done ? now() : null }),
  reopen: () => ({ status: 'open', doneAt: null, doneBy: null }),
  postpone: (b) => ({ dueDate: b.to }),
  revoke: () => ({ revokedAt: now() }),
  restore: () => ({ revokedAt: null }),
};
/** beantwortet/gesehen = nicht mehr offen */
const GONE = new Set(['answer', 'seen', 'dismiss']);

export function guess(method: string, url: string, body: unknown, topics: string[]): (() => void) | null {
  const path = url.split('?')[0];
  const seg = path.split('/').slice(2).map(decodeURIComponent);
  const b = plain(body) ? body : {};
  switch (`${method} ${path}`) {
    case 'PATCH /api/settings/household':
      return onMe((m) => ({ ...m, household: deep(m.household, b) }));
    case 'PATCH /api/me/profile':
      return onMe((m) => ({ ...m, user: m.user && deep(m.user, b), members: m.members.map((x) => (x.id === m.user?.id ? deep(x, b) : x)) }));
    case 'PUT /api/me/hidden':
      return onMe((m) => ({ ...m, hidden: b.hidden as string[] }));
    case 'PUT /api/me/start':
      return onMe((m) => ({ ...m, startPage: b.page as Me['startPage'] }));
    case 'PUT /api/me/design':
      return onMe((m) => ({ ...m, design: b.design as Me['design'] }));
    case 'PUT /api/goals/popup':
      return apply([['goals']], (d) => (plain(d) ? merge(d, { popup: b.mode }) : d));
    case 'PUT /api/location/sharing': {
      const uid = qc.getQueryData<Me>(['me'])?.user?.id;
      return apply([['location']], (d) => (plain(d) && Array.isArray(d.people) ? { ...d, people: (d.people as Obj[]).map((p) => (p.userId === uid ? { ...p, sharing: b.on } : p)) } : d));
    }
    case 'DELETE /api/notifications':
      return apply([['notifications', 'list']], (d) => (plain(d) ? { ...d, items: [], unread: 0 } : d));
  }
  if (seg[0] === 'rules' && seg[2] === 'keep') {
    const ids = b.userIds as string[];
    const day = new Date().toLocaleDateString('sv', { timeZone: qc.getQueryData<Me>(['me'])?.household.timezone });
    return apply([['rules']], (d) =>
      walk(d, seg[1], (r) => {
        const kept = { ...(r.kept as Record<string, { n: number; last: string }>) };
        for (const u of ids) {
          if (b.kept) kept[u] = { n: (kept[u]?.n ?? 0) + 1, last: day };
          else if (kept[u]) kept[u] = { n: Math.max(0, kept[u].n - 1), last: '' };
        }
        return { ...r, kept };
      }),
    );
  }
  const keys = keysFor(topics);
  const last = seg[seg.length - 1] ?? '';
  // nur echte Kennungen (enthalten Ziffern), keine festen Wörter wie „popup“
  const isId = seg.length > 1 && last.length > 5 && /\d/.test(last);
  if (method === 'DELETE' && isId) return apply(keys, (d) => walk(d, last, null));
  if ((method === 'PATCH' || method === 'PUT') && isId) return apply(keys, (d) => walk(d, last, (o) => merge(o, b)));
  if (method === 'POST' && seg.length > 2) {
    const id = seg[seg.length - 2];
    if (GONE.has(last)) return apply(keys, (d) => walk(d, id, null));
    const a = ACTIONS[last];
    if (a) return apply(keys, (d) => walk(d, id, (o) => merge(o, a(b, o))));
  }
  return null;
}
