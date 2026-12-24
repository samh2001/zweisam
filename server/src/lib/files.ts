import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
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

/** Büro-Dokumente: nur über Dateiendung + passenden Container (ZIP bzw. altes Office-Format) erkannt */
const OFFICE: Record<string, { mime: string; kind: 'zip' | 'ole' | 'text' | 'rtf' }> = {
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'zip' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'zip' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'zip' },
  odt: { mime: 'application/vnd.oasis.opendocument.text', kind: 'zip' },
  ods: { mime: 'application/vnd.oasis.opendocument.spreadsheet', kind: 'zip' },
  odp: { mime: 'application/vnd.oasis.opendocument.presentation', kind: 'zip' },
  doc: { mime: 'application/msword', kind: 'ole' },
  xls: { mime: 'application/vnd.ms-excel', kind: 'ole' },
  ppt: { mime: 'application/vnd.ms-powerpoint', kind: 'ole' },
  rtf: { mime: 'application/rtf', kind: 'rtf' },
  txt: { mime: 'text/plain', kind: 'text' },
  csv: { mime: 'text/csv', kind: 'text' },
};
/** Dateien, die nie im Browser angezeigt, sondern nur heruntergeladen werden */
export const isOfficeMime = (mime: string) => Object.values(OFFICE).some((o) => o.mime === mime);

export function sniffDoc(buf: Buffer, name: string | null | undefined): string | null {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(name ?? '')?.[1]?.toLowerCase();
  const o = ext ? OFFICE[ext] : undefined;
  if (!o || buf.length < 4) return null;
  if (o.kind === 'zip') return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04 ? o.mime : null;
  if (o.kind === 'ole') return buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) ? o.mime : null;
  if (o.kind === 'rtf') return buf.subarray(0, 5).toString('ascii') === '{\\rtf' ? o.mime : null;
  if (buf.includes(0)) return null;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
  return o.mime;
}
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
  const mime = sniffMime(buf) ?? sniffDoc(buf, opts.name);
  if (!mime) throw badRequest('Nur Bilder, PDF und Office-Dokumente (Word, Excel, PowerPoint, OpenOffice, Text) sind erlaubt', 'file_type');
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

// ---------------------------------------------------------------- Chat: Bilder, Zeichnungen, Videos (größer, gestreamt)

/** Höchstgröße für Chat-Videos (MB, Umgebung `CHAT_MAX_MB`, Standard 100) */
export const CHAT_MAX = Math.max(5, Number(process.env.CHAT_MAX_MB) || 100) * 1024 * 1024;

/** Wie `sniffMime`, zusätzlich Videos (MP4/MOV/WebM) */
export function sniffMedia(buf: Buffer): string | null {
  const m = sniffMime(buf);
  if (m && m !== 'application/pdf') return m;
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'M4A ' || brand === 'M4B ') return 'audio/mp4';
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm';
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav';
  return null;
}

/** Sprachnachricht: Container (WebM/MP4) als Ton speichern, damit Browser ihn als Audio abspielen */
function asAudio(mime: string): string | null {
  if (mime.startsWith('audio/')) return mime;
  if (mime === 'video/webm') return 'audio/webm';
  if (mime === 'video/mp4' || mime === 'video/quicktime') return 'audio/mp4';
  return null;
}

/** Upload direkt auf die Platte schreiben (kein ganzer Puffer im Speicher), Typ an den ersten Bytes prüfen. */
export async function storeMediaStream(
  stream: NodeJS.ReadableStream & { truncated?: boolean },
  opts: { name?: string | null; ownerId?: string | null; audio?: boolean },
): Promise<StoredFile> {
  const id = uuid().replace(/-/g, '');
  const p = filePath(id);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.part`;
  const hash = createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
    }
    await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
    if (stream.truncated) throw badRequest(`Datei ist größer als ${Math.round(CHAT_MAX / 1024 / 1024)} MB`, 'file_too_large');
    const sniffed = sniffMedia(head);
    const mime = opts.audio ? (sniffed ? asAudio(sniffed) : null) : sniffed?.startsWith('audio/') ? null : sniffed;
    if (!mime) throw badRequest(opts.audio ? 'Sprachnachricht hat ein unbekanntes Format' : 'Nur Bilder (JPG, PNG, WebP, GIF) und Videos (MP4, MOV, WebM)', 'file_type');
    if (mime.startsWith('image/') && size > MAX_FILE) throw badRequest('Bild ist größer als 15 MB', 'file_too_large');
    fs.renameSync(tmp, p);
    const name = opts.name ? path.basename(opts.name).slice(0, 160) : null;
    const sha = hash.digest('hex');
    db()
      .prepare('INSERT INTO files (id, name, mime, size, sha256, owner_id, private, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
      .run(id, name, mime, size, sha, opts.ownerId ?? null, nowIso());
    return { id, mime, size, sha256: sha, name };
  } catch (e) {
    out.destroy();
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* egal */
    }
    if ((e as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE')
      throw badRequest(`Datei ist größer als ${Math.round(CHAT_MAX / 1024 / 1024)} MB`, 'file_too_large');
    throw e;
  }
}
