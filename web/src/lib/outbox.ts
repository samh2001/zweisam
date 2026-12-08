/**
 * Offline-Warteschlange: Änderungen ohne Verbindung werden hier gespeichert (auf dem Gerät) und gesendet,
 * sobald der Server wieder erreichbar ist. Die Oberfläche zeigt sie ehrlich als „wartet“ – nie als gespeichert.
 * Dank Idempotency-Key ist erneutes Senden immer sicher.
 */
import { api, ApiError, OfflineError, uuid } from './api';

export interface OutboxEntry {
  id: string;
  label: string;
  method: string;
  url: string;
  body?: unknown;
  idem: string;
  acting: string | null;
  topics: string[];
  createdAt: number;
  tries: number;
  /** Dauerhafter Fehler (z. B. Konflikt) – Person entscheidet */
  error?: string;
}

const KEY = 'zw.outbox.v1';
let entries: OutboxEntry[] = load();
const subs = new Set<() => void>();
let flushing: Promise<void> | null = null;
let onSaved: (topics: string[]) => void = () => undefined;

function load(): OutboxEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
  } catch {
    return [];
  }
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    /* Speicher voll – bleibt im Arbeitsspeicher */
  }
  subs.forEach((f) => f());
}

export function outboxEntries(): OutboxEntry[] {
  return entries;
}
export function subscribeOutbox(fn: () => void) {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}
export function setOutboxSavedHandler(fn: (topics: string[]) => void) {
  onSaved = fn;
}
/** Steht für diese ID noch etwas aus? (für „wartet“-Markierung an Einträgen) */
export function isPending(id: string): boolean {
  return entries.some((e) => e.url.includes(id) || (e.body && JSON.stringify(e.body).includes(id)));
}

export function enqueue(e: Omit<OutboxEntry, 'id' | 'createdAt' | 'tries'>) {
  entries = [...entries, { ...e, id: uuid(), createdAt: Date.now(), tries: 0 }];
  save();
}

export function discard(id: string) {
  entries = entries.filter((e) => e.id !== id);
  save();
}

export function clearOutbox() {
  entries = [];
  save();
}

/** Alles Ausstehende der Reihe nach senden. */
export function flushOutbox(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    try {
      for (const e of [...entries]) {
        if (e.error) continue;
        try {
          await api(e.method, e.url, e.body, { idem: e.idem, acting: e.acting });
          entries = entries.filter((x) => x.id !== e.id);
          save();
          onSaved(e.topics);
        } catch (err) {
          if (err instanceof OfflineError) break;
          const msg = err instanceof ApiError ? err.message : 'Fehler beim Senden';
          entries = entries.map((x) => (x.id === e.id ? { ...x, tries: x.tries + 1, error: err instanceof ApiError && err.status >= 500 && x.tries < 5 ? undefined : msg } : x));
          save();
        }
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

export function retryEntry(id: string) {
  entries = entries.map((x) => (x.id === id ? { ...x, error: undefined } : x));
  save();
  return flushOutbox();
}
