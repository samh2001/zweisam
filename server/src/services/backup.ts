/**
 * Sicherungen.
 *  - Automatisch nach Plan (Einstellungen → Daten & Sicherung): Datenbank-Schnappschuss (gzip) in DATA_DIR/backups,
 *    wöchentlich/monatlich zusätzlich eine vollständige Sicherung mit allen Dateien (ZIP); ältere werden nach N Tagen gelöscht.
 *  - Optional eine Kopie auf einen zweiten Speicher (WebDAV, z. B. Hetzner Storage Box oder Nextcloud).
 *  - Auf Wunsch: vollständige Sicherung als ZIP (Datenbank + alle hochgeladenen Dateien) zum Herunterladen.
 *  - Wiederherstellen aus .db, .db.gz oder .zip (Prüfung: eigene App, Schema nicht neuer als dieses Programm).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { config } from '../config';
import { closeDb, db, dbPath, nowIso } from '../db/db';
import { MIGRATIONS } from '../db/schema';
import { isoWeekday, parseTime } from '@shared/dates';
import type { BackupSettings } from '@shared/settings';

/** Zeitpunkte (Minuten des Tages) der automatischen Sicherung heute */
export function backupSlots(b: BackupSettings, date: string): number[] {
  if (!b.auto) return [];
  const t = /^\d{2}:\d{2}$/.test(b.time) ? parseTime(b.time) : 210;
  if (b.every === 'weekly') return isoWeekday(date) === 7 ? [t] : [];
  if (b.every === 'twice') return [t, (t + 720) % 1440].sort((x, y) => x - y);
  return [t];
}

export interface BackupInfo {
  name: string;
  size: number;
  createdAt: string;
  /** mit allen Dateien (ZIP) */
  full: boolean;
}

const NAME_RE = /^zweisam-\d{8}-\d{6}(-[a-z]+)?\.(db\.gz|zip)$/;
const isFull = (n: string) => n.endsWith('.zip');

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/** Konsistenter Schnappschuss der laufenden Datenbank (Online-Backup-API von SQLite). */
async function snapshot(target: string) {
  await db().backup(target);
}

export async function createBackup(label = ''): Promise<BackupInfo> {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const base = `zweisam-${stamp()}${label ? `-${label}` : ''}`;
  const tmp = path.join(config.backupDir, `${base}.tmp`);
  await snapshot(tmp);
  const gz = zlib.gzipSync(fs.readFileSync(tmp), { level: 6 });
  fs.unlinkSync(tmp);
  const file = path.join(config.backupDir, `${base}.db.gz`);
  fs.writeFileSync(file, gz, { mode: 0o600 });
  return { name: path.basename(file), size: gz.length, createdAt: nowIso(), full: false };
}

/** Vollständige Sicherung (Datenbank + Dateien) als ZIP auf dem Server ablegen */
export async function createFullBackup(label = ''): Promise<BackupInfo> {
  const buf = await fullBackupZip();
  const file = path.join(config.backupDir, `zweisam-${stamp()}${label ? `-${label}` : ''}.zip`);
  fs.writeFileSync(file, buf, { mode: 0o600 });
  return { name: path.basename(file), size: buf.length, createdAt: nowIso(), full: true };
}

export function listBackups(): BackupInfo[] {
  if (!fs.existsSync(config.backupDir)) return [];
  return fs
    .readdirSync(config.backupDir)
    .filter((n) => NAME_RE.test(n))
    .map((n) => {
      const st = fs.statSync(path.join(config.backupDir, n));
      return { name: n, size: st.size, createdAt: st.mtime.toISOString(), full: isFull(n) };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

export function backupPath(name: string): string | null {
  if (!NAME_RE.test(name)) return null;
  const p = path.join(config.backupDir, name);
  return fs.existsSync(p) ? p : null;
}

export function pruneBackups(keepDays = config.backupKeepDays) {
  const limit = Date.now() - keepDays * 86400_000;
  const all = listBackups();
  // Immer mindestens die letzten 3 Datenbank- und die letzten 2 vollständigen Sicherungen behalten
  const dbs = all.filter((b) => !b.full);
  const zips = all.filter((b) => b.full);
  for (const b of [...dbs.slice(3), ...zips.slice(2)]) if (Date.parse(b.createdAt) < limit) fs.rmSync(path.join(config.backupDir, b.name), { force: true });
}

// ---------------------------------------------------------------- Kopie auf zweiten Speicher (WebDAV)

export interface Offsite {
  url: string;
  user: string;
  pass: string;
}

function davUrl(base: string, name: string) {
  return `${base.replace(/\/+$/, '')}/${encodeURIComponent(name)}`;
}
function davHeaders(o: Offsite): Record<string, string> {
  return o.user || o.pass ? { Authorization: `Basic ${Buffer.from(`${o.user}:${o.pass}`).toString('base64')}` } : {};
}
function davError(status: number) {
  if (status === 401 || status === 403) return 'Zugangsdaten abgelehnt';
  if (status === 404 || status === 409) return 'Ordner nicht gefunden – bitte zuerst auf dem Speicher anlegen';
  if (status === 507) return 'Speicher voll';
  return `Speicher antwortet mit Fehler ${status}`;
}

/** Datei hochladen (PUT). Wirft mit verständlicher Meldung. */
export async function uploadOffsite(o: Offsite, file: string) {
  const name = path.basename(file);
  const body = fs.readFileSync(file);
  let r: Response;
  try {
    r = await fetch(davUrl(o.url, name), {
      method: 'PUT',
      headers: { ...davHeaders(o), 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length) },
      body,
      signal: AbortSignal.timeout(10 * 60_000),
    });
  } catch (e) {
    throw new Error(`Speicher nicht erreichbar (${(e as Error).message})`);
  }
  if (!r.ok) throw new Error(davError(r.status));
}

/** Verbindung prüfen: kleine Testdatei schreiben und wieder löschen */
export async function testOffsite(o: Offsite) {
  const url = davUrl(o.url, '.zweisam-test');
  let r: Response;
  try {
    r = await fetch(url, { method: 'PUT', headers: { ...davHeaders(o), 'Content-Type': 'text/plain' }, body: 'ok', signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new Error(`Speicher nicht erreichbar (${(e as Error).message})`);
  }
  if (!r.ok) throw new Error(davError(r.status));
  await fetch(url, { method: 'DELETE', headers: davHeaders(o), signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
}

/** Vollständige Sicherung (Datenbank + Dateien) als ZIP-Puffer. */
export async function fullBackupZip(): Promise<Buffer> {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const tmp = path.join(config.backupDir, `export-${stamp()}.tmp`);
  await snapshot(tmp);
  const files: Zippable = { 'zweisam.db': [new Uint8Array(fs.readFileSync(tmp)), { level: 6 }] };
  fs.unlinkSync(tmp);
  if (fs.existsSync(config.filesDir)) {
    for (const dir of fs.readdirSync(config.filesDir)) {
      const d = path.join(config.filesDir, dir);
      if (!fs.statSync(d).isDirectory()) continue;
      for (const f of fs.readdirSync(d)) files[`files/${dir}/${f}`] = [new Uint8Array(fs.readFileSync(path.join(d, f))), { level: 0 }];
    }
  }
  files['LIESMICH.txt'] = new TextEncoder().encode(
    'Zweisam – vollständige Sicherung\n\nzweisam.db: Datenbank\nfiles/: hochgeladene Fotos, Belege und Dokumente\n\nWiederherstellen: Einstellungen → Daten & Sicherung → Wiederherstellen,\noder auf dem Server: node dist/server/cli.js restore <Datei>\n',
  );
  return Buffer.from(zipSync(files));
}

/** Prüft eine Datenbankdatei. Gibt eine Fehlermeldung zurück oder null. */
function checkDb(file: string): string | null {
  let d: Database.Database | null = null;
  try {
    d = new Database(file, { readonly: true, fileMustExist: true });
    const v = (d.pragma('user_version', { simple: true }) as number) || 0;
    if (v > MIGRATIONS.length) return `Sicherung stammt von einer neueren Version (Schema ${v}) – bitte zuerst die App aktualisieren`;
    const ok = d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'users', 'tasks')").all();
    if (ok.length < 3) return 'Datei ist keine Zweisam-Sicherung';
    const integrity = d.pragma('quick_check', { simple: true });
    if (integrity !== 'ok') return 'Sicherung ist beschädigt';
    return null;
  } catch {
    return 'Datei ist keine gültige Sicherung';
  } finally {
    d?.close();
  }
}

/**
 * Wiederherstellen. Vorher wird automatisch eine Sicherung des aktuellen Stands angelegt.
 * Dateien aus einer ZIP-Sicherung werden ergänzt (vorhandene bleiben erhalten).
 */
export async function restoreFrom(buf: Buffer, name: string): Promise<{ files: number }> {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const tmp = path.join(config.backupDir, `restore-${stamp()}.tmp`);
  let fileEntries: Array<[string, Uint8Array]> = [];
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  const isGz = buf[0] === 0x1f && buf[1] === 0x8b;
  if (isZip) {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(buf));
    } catch {
      throw new Error('ZIP-Datei ist beschädigt');
    }
    const dbEntry = entries['zweisam.db'];
    if (!dbEntry) throw new Error('In der ZIP-Datei fehlt zweisam.db');
    fs.writeFileSync(tmp, dbEntry);
    fileEntries = Object.entries(entries).filter(([k]) => /^files\/[0-9a-f]{2}\/[0-9a-f]{32}$/.test(k));
  } else if (isGz) {
    fs.writeFileSync(tmp, zlib.gunzipSync(buf));
  } else {
    fs.writeFileSync(tmp, buf);
  }
  const err = checkDb(tmp);
  if (err) {
    fs.rmSync(tmp, { force: true });
    throw new Error(err);
  }
  await createBackup('vorher');
  closeDb();
  const target = dbPath();
  for (const ext of ['-wal', '-shm']) fs.rmSync(target + ext, { force: true });
  fs.renameSync(tmp, target);
  for (const [k, v] of fileEntries) {
    const p = path.join(config.filesDir, k.slice('files/'.length));
    if (fs.existsSync(p)) continue;
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, v, { mode: 0o600 });
  }
  db(); // neu öffnen + ggf. migrieren
  void name;
  return { files: fileEntries.length };
}
