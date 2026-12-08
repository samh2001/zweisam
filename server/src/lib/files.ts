import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { db, nowIso } from '../db/db';
import { sha256, uuid } from './crypto';
import { badRequest } from './http';

export const ALLOWED_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};
export const MAX_FILE = 15 * 1024 * 1024;

export function filePath(id: string) {
  return path.join(config.filesDir, id.slice(0, 2), id);
}

/** Magische Bytes prüfen – kein Vertrauen in den angegebenen Typ. */
export function sniffMime(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return null;
}

export interface StoredFile {
  id: string;
  mime: string;
  size: number;
  sha256: string;
  name: string | null;
}

export function storeFile(buf: Buffer, opts: { name?: string | null; ownerId?: string | null; private?: boolean }): StoredFile {
  if (buf.length > MAX_FILE) throw badRequest('Datei ist größer als 15 MB', 'file_too_large');
  const mime = sniffMime(buf);
  if (!mime) throw badRequest('Nur Bilder (JPG, PNG, WebP, GIF) und PDF sind erlaubt', 'file_type');
  const id = uuid().replace(/-/g, '');
  const p = filePath(id);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, buf, { mode: 0o600 });
  const hash = sha256(buf);
  const name = opts.name ? path.basename(opts.name).slice(0, 160) : null;
  db()
    .prepare('INSERT INTO files (id, name, mime, size, sha256, owner_id, private, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, name, mime, buf.length, hash, opts.ownerId ?? null, opts.private ? 1 : 0, nowIso());
  return { id, mime, size: buf.length, sha256: hash, name };
}

export function fileInfo(id: string) {
  return db().prepare('SELECT * FROM files WHERE id = ?').get(id) as
    | { id: string; name: string | null; mime: string; size: number; sha256: string; owner_id: string | null; private: number }
    | undefined;
}

export function setFilePrivacy(id: string | null | undefined, ownerId: string | null, priv: boolean) {
  if (!id) return;
  db().prepare('UPDATE files SET owner_id = ?, private = ? WHERE id = ?').run(ownerId, priv ? 1 : 0, id);
}

export function assertFile(id: string | null | undefined) {
  if (!id) return;
  if (!fileInfo(id)) throw badRequest('Datei nicht gefunden – bitte erneut hochladen', 'file_missing');
}

export function readFileBuf(id: string): Buffer | null {
  try {
    return fs.readFileSync(filePath(id));
  } catch {
    return null;
  }
}
