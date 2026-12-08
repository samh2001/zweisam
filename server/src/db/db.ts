import { normalizeName } from '@shared/shopping';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { MIGRATIONS } from './schema';

let instance: Database.Database | null = null;

export function dbPath() {
  return path.join(config.dataDir, 'zweisam.db');
}

export function db(): Database.Database {
  if (!instance) instance = open();
  return instance;
}

function open(): Database.Database {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const d = new Database(dbPath());
  d.pragma('journal_mode = WAL');
  d.pragma('synchronous = NORMAL');
  d.pragma('foreign_keys = ON');
  d.pragma('busy_timeout = 5000');
  // SQLite kennt lower() nur für ASCII – für „Äpfel“ = „äpfel“ eigene Funktion
  d.function('norm', { deterministic: true }, (s: unknown) => (typeof s === 'string' ? normalizeName(s) : null));
  migrate(d);
  return d;
}

export function schemaVersion(d = db()): number {
  return (d.pragma('user_version', { simple: true }) as number) || 0;
}

function migrate(d: Database.Database) {
  const cur = schemaVersion(d);
  if (cur > MIGRATIONS.length) {
    throw new Error(`Datenbank hat neuere Schemaversion (${cur}) als dieses Programm (${MIGRATIONS.length}).`);
  }
  for (let i = cur; i < MIGRATIONS.length; i++) {
    d.transaction(() => {
      d.exec(MIGRATIONS[i]);
      d.pragma(`user_version = ${i + 1}`);
    })();
  }
}

/** Datenbank schließen (Tests, Wiederherstellung). */
export function closeDb() {
  if (instance) {
    try {
      instance.close();
    } catch {
      /* bereits geschlossen */
    }
    instance = null;
  }
}

/** Transaktion bauen – Aufruf mit nachgestelltem (): tx(() => …)() */
export function tx<T>(fn: () => T): () => T {
  return db().transaction(fn) as unknown as () => T;
}

export const nowIso = () => new Date().toISOString();

export function json<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
