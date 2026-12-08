/**
 * Sicherungen.
 *  - Täglich automatisch: Datenbank-Schnappschuss (gzip) in DATA_DIR/backups, ältere werden nach N Tagen gelöscht.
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

export interface BackupInfo {
  name: string;
  size: number;
  createdAt: string;
}

const NAME_RE = /^zweisam-\d{8}-\d{6}(-[a-z]+)?\.db\.gz$/;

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
  return { name: path.basename(file), size: gz.length, createdAt: nowIso() };
}

export function listBackups(): BackupInfo[] {
  if (!fs.existsSync(config.backupDir)) return [];
  return fs
    .readdirSync(config.backupDir)
    .filter((n) => NAME_RE.test(n))
    .map((n) => {
      const st = fs.statSync(path.join(config.backupDir, n));
      return { name: n, size: st.size, createdAt: st.mtime.toISOString() };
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
  // Immer mindestens die letzten 3 behalten
  for (const b of all.slice(3)) if (Date.parse(b.createdAt) < limit) fs.rmSync(path.join(config.backupDir, b.name), { force: true });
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
