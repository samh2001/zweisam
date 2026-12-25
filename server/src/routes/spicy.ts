/**
 * Spicy – Tresor für die beiden Personen, Ende-zu-Ende verschlüsselt. Der Server bekommt den Schlüssel nie: Bilder, Videos,
 * Beschriftungen, Wünsche und Antworten kommen hier schon unlesbar an (AES-256-GCM, web/src/lib/spicy.ts).
 *
 * PIN: Der Schlüssel liegt nur auf dem Handy, verpackt mit PIN + einem Zufallsteil („share“), den der Server erst nach der
 * richtigen PIN herausgibt und nach MAX_FAILS falschen Versuchen vernichtet. Mit dem Handy allein lässt sich die PIN deshalb nicht
 * durchprobieren, und mit den Serverdaten allein gibt es nichts zu entschlüsseln.
 * Nie am Wandtablet, nie über den KI-Zugang, nichts davon im Aktivitätsprotokoll oder im Klartext in Mitteilungen.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { emit } from '../lib/bus';
import { encryptSecret, decryptSecret, safeEqual, secretHash } from '../lib/crypto';
import { auth, badRequest, conflict, forbidden, idParam, notFound, parse, requireUser, tooMany, zId } from '../lib/http';
import { limitFail, limitHit, limitReset, memberName, partnerOf } from '../lib/auth';
import { CHAT_MAX, filePath } from '../lib/files';
import { notify } from '../services/notify';
import { confirmOwnPassword } from './auth';
import type { SpicyCats, SpicyItem, SpicyState, SpicyWish } from '@shared/types';

export const MAX_FAILS = 10;
/** 3 Minuten Video in voller Qualität */
const ITEM_MAX = Math.max(CHAT_MAX, 220 * 1024 * 1024);
/** Dateikennung wie bei anderen Dateien (32 Hex) – so sind sie in jeder vollständigen Sicherung dabei */
const zFileId = z.string().regex(/^[a-f0-9]{32}$/, 'ungültige ID');
const box = (max: number) => z.string().min(24).max(max).regex(/^[A-Za-z0-9+/]+=*$/, 'nicht verschlüsselt');
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const zDevice = z.object({ id: zId, auth: hex, share: hex });

interface ItemRow { id: string; by_user: string; size: number; meta: string; thumb: string | null; created_at: string }
interface WishRow { id: string; by_user: string; body: string; reply: string | null; done_at: string | null; created_at: string }
interface DeviceRow { id: string; user_id: string; auth_hash: string; share: string; fails: number }

const itemDto = (r: ItemRow): SpicyItem => ({ id: r.id, by: r.by_user, size: r.size, metaBox: r.meta, thumbBox: r.thumb, createdAt: r.created_at });
const wishDto = (r: WishRow): SpicyWish => ({ id: r.id, by: r.by_user, bodyBox: r.body, replyBox: r.reply, doneAt: r.done_at, createdAt: r.created_at });

/** Nur die persönliche App – auch nicht der KI-Zugang */
function person(req: FastifyRequest): string {
  const uid = requireUser(req);
  if (auth(req).sessionId.startsWith('mcp:')) throw forbidden();
  return uid;
}
const vault = () => db().prepare('SELECT check_box FROM spicy_vault WHERE id = 1').get() as { check_box: string } | undefined;
function needVault() {
  if (!vault()) throw badRequest('Der Tresor ist noch nicht eingerichtet', 'no_vault');
}
const item = (id: string) => db().prepare('SELECT * FROM spicy_items WHERE id = ?').get(id) as ItemRow | undefined;
export const spicyExists = (id: string) => !!item(id);
const removeFile = (id: string) => fs.rmSync(filePath(id), { force: true });

function addDevice(uid: string, d: z.infer<typeof zDevice>) {
  db()
    .prepare('INSERT INTO spicy_devices (id, user_id, auth_hash, share, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(d.id, uid, secretHash(d.auth), encryptSecret(d.share), nowIso());
}

/** Beim Löschen eines Kontos: alles von dieser Person sofort und endgültig weg */
export function forgetSpicy(uid: string) {
  const files = (db().prepare('SELECT id FROM spicy_items WHERE by_user = ?').all(uid) as Array<{ id: string }>).map((r) => r.id);
  for (const t of ['spicy_items', 'spicy_wishes']) db().prepare(`DELETE FROM ${t} WHERE by_user = ?`).run(uid);
  db().prepare('DELETE FROM spicy_devices WHERE user_id = ?').run(uid);
  files.forEach(removeFile);
}

export async function spicyRoutes(app: FastifyInstance) {
  app.get('/api/spicy', async (req): Promise<SpicyState> => {
    person(req);
    const v = vault();
    return { exists: !!v, checkBox: v?.check_box ?? null };
  });

  app.post('/api/spicy/vault', async (req) => {
    const uid = person(req);
    const b = parse(z.object({ checkBox: box(400), device: zDevice }), req.body);
    tx(() => {
      if (vault()) throw conflict('Der Tresor wurde gerade schon eingerichtet – bitte mit dem Code verbinden');
      db().prepare('INSERT INTO spicy_vault (id, check_box, created_by, created_at) VALUES (1, ?, ?, ?)').run(b.checkBox, uid, nowIso());
      addDevice(uid, b.device);
    })();
    emit(['spicy']);
    return { ok: true };
  });

  /** Weiteres Handy bzw. neue PIN – den Code dafür kennt nur das Handy, geprüft wird er dort */
  app.post('/api/spicy/device', async (req) => {
    const uid = person(req);
    needVault();
    const b = parse(z.object({ device: zDevice, replaces: zId.nullable().optional() }), req.body);
    tx(() => {
      if (b.replaces) db().prepare('DELETE FROM spicy_devices WHERE id = ? AND user_id = ?').run(b.replaces, uid);
      const { n } = db().prepare('SELECT COUNT(*) AS n FROM spicy_devices WHERE user_id = ?').get(uid) as { n: number };
      if (n >= 20) db().prepare('DELETE FROM spicy_devices WHERE id = (SELECT id FROM spicy_devices WHERE user_id = ? ORDER BY COALESCE(last_at, created_at) LIMIT 1)').run(uid);
      addDevice(uid, b.device);
    })();
    return { ok: true };
  });

  app.post('/api/spicy/unlock', async (req) => {
    const uid = person(req);
    const b = parse(z.object({ id: zId, auth: hex }), req.body);
    const key = `spicy:${b.id}`;
    // zählt vor der Prüfung – gleichzeitige Versuche bringen nichts
    if (limitHit(key, 5, 60_000)) throw tooMany('Zu viele Versuche – kurz warten');
    limitFail(key, 5, 60_000);
    const d = db().prepare('SELECT * FROM spicy_devices WHERE id = ? AND user_id = ?').get(b.id, uid) as DeviceRow | undefined;
    if (!d) throw notFound('Zugang auf diesem Handy ist abgelaufen');
    if (!safeEqual(secretHash(b.auth), d.auth_hash)) {
      const left = MAX_FAILS - d.fails - 1;
      if (left <= 0) {
        db().prepare('DELETE FROM spicy_devices WHERE id = ?').run(d.id);
        throw forbidden('Zu oft falsch – jetzt geht es nur noch mit dem Code', 'device_gone');
      }
      db().prepare('UPDATE spicy_devices SET fails = fails + 1 WHERE id = ?').run(d.id);
      throw forbidden(left <= 5 ? `PIN stimmt nicht – noch ${left} ${left === 1 ? 'Versuch' : 'Versuche'}` : 'PIN stimmt nicht', 'bad_pin');
    }
    limitReset(key);
    db().prepare('UPDATE spicy_devices SET fails = 0, last_at = ? WHERE id = ?').run(nowIso(), d.id);
    return { share: decryptSecret(d.share) };
  });

  /** Tresor leeren (Code verloren oder Neuanfang) – unwiderruflich, für beide */
  app.post('/api/spicy/wipe', async (req) => {
    const uid = person(req);
    const b = parse(z.object({ password: z.string().min(1).max(200) }), req.body);
    await confirmOwnPassword(uid, b.password);
    const files = (db().prepare('SELECT id FROM spicy_items').all() as Array<{ id: string }>).map((r) => r.id);
    tx(() => {
      for (const t of ['spicy_items', 'spicy_wishes', 'spicy_devices', 'spicy_vault']) db().prepare(`DELETE FROM ${t}`).run();
    })();
    files.forEach(removeFile);
    emit(['spicy', 'chat']);
    return { ok: true };
  });

  // ------------------------------------------------------------ Kategorien
  const cats = (): SpicyCats => (db().prepare('SELECT cats AS box, cats_rev AS rev FROM spicy_vault WHERE id = 1').get() as SpicyCats | undefined) ?? { box: null, rev: 0 };
  app.get('/api/spicy/cats', async (req) => {
    person(req);
    return cats();
  });
  app.put('/api/spicy/cats', async (req) => {
    person(req);
    needVault();
    const b = parse(z.object({ box: box(12_000), rev: z.number().int().min(0) }), req.body);
    const { changes } = db().prepare('UPDATE spicy_vault SET cats = ?, cats_rev = cats_rev + 1 WHERE id = 1 AND cats_rev = ?').run(b.box, b.rev);
    if (!changes) throw conflict('Die Kategorien wurden gerade geändert – bitte nochmal öffnen');
    emit(['spicy']);
    return cats();
  });

  // ------------------------------------------------------------ Bilder & Videos
  app.get('/api/spicy/items', async (req) => {
    person(req);
    return (db().prepare('SELECT * FROM spicy_items ORDER BY created_at DESC').all() as ItemRow[]).map(itemDto);
  });

  app.get('/api/spicy/items/:id', async (req) => {
    person(req);
    const { id } = parse(z.object({ id: zFileId }), req.params);
    const r = item(id);
    if (!r) throw notFound('Nicht mehr da');
    return itemDto(r);
  });

  /** Formular: erst die Textfelder (id, metaBox, thumbBox), dann die verschlüsselte Datei – direkt auf die Platte */
  app.post('/api/spicy/items', async (req) => {
    const uid = person(req);
    needVault();
    const part = await req.file({ limits: { fileSize: ITEM_MAX, fieldSize: 400_000 } });
    if (!part) throw badRequest('Keine Datei');
    const f = (k: string) => (part.fields[k] as { value?: unknown } | undefined)?.value;
    const b = parse(z.object({ id: zFileId, metaBox: box(8000), thumbBox: box(300_000).optional() }), { id: f('id'), metaBox: f('metaBox'), thumbBox: f('thumbBox') });
    const p = filePath(b.id);
    if (fs.existsSync(p) || item(b.id)) throw conflict('Schon gespeichert');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    // eigener Name je Anfrage: dieselbe Aufnahme kann nach dem Wegwischen ein zweites Mal kommen
    const tmp = `${p}.${randomBytes(4).toString('hex')}.part`;
    let size = 0;
    const out = fs.createWriteStream(tmp, { mode: 0o600 });
    try {
      for await (const chunk of part.file as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
      }
      await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
      if (part.file.truncated) throw badRequest(`Größer als ${Math.round(ITEM_MAX / 1024 / 1024)} MB`, 'file_too_large');
      if (size < 29) throw badRequest('Datei ist leer');
      if (item(b.id)) throw conflict('Schon gespeichert');
      fs.renameSync(tmp, p);
      db().prepare('INSERT INTO spicy_items (id, by_user, size, meta, thumb, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(b.id, uid, size, b.metaBox, b.thumbBox ?? null, nowIso());
    } catch (e) {
      out.destroy();
      fs.rmSync(tmp, { force: true });
      if (!item(b.id)) removeFile(b.id);
      throw e;
    }
    emit(['spicy']);
    return itemDto(item(b.id)!);
  });

  app.get('/api/spicy/items/:id/box', async (req, reply) => {
    person(req);
    const { id } = parse(z.object({ id: zFileId }), req.params);
    const r = item(id);
    if (!r || !fs.existsSync(filePath(id))) throw notFound('Nicht mehr da');
    reply.header('Content-Type', 'application/octet-stream').header('Content-Length', fs.statSync(filePath(id)).size);
    return reply.send(fs.createReadStream(filePath(id)));
  });

  /** Titel und Details ändern (beide) – kommt als neu verschlüsselte Angaben */
  app.patch('/api/spicy/items/:id', async (req) => {
    person(req);
    const { id } = parse(z.object({ id: zFileId }), req.params);
    const b = parse(z.object({ metaBox: box(8000) }), req.body);
    if (!item(id)) throw notFound('Nicht mehr da');
    db().prepare('UPDATE spicy_items SET meta = ? WHERE id = ?').run(b.metaBox, id);
    emit(['spicy']);
    return itemDto(item(id)!);
  });

  /** Beide dürfen alles löschen – sofort, ohne Papierkorb */
  app.delete('/api/spicy/items/:id', async (req) => {
    person(req);
    const { id } = parse(z.object({ id: zFileId }), req.params);
    if (!item(id)) return { ok: true };
    db().prepare('DELETE FROM spicy_items WHERE id = ?').run(id);
    removeFile(id);
    emit(['spicy', 'chat']);
    return { ok: true };
  });

  // ------------------------------------------------------------ Ausprobieren
  const wish = (id: string) => db().prepare('SELECT * FROM spicy_wishes WHERE id = ?').get(id) as WishRow | undefined;
  /** Mitteilung verrät nichts – sie steht auf dem Sperrbildschirm */
  const hint = (uid: string, id: string) => {
    const to = partnerOf(uid);
    if (to) notify({ userId: to, type: 'nudge', title: memberName(uid), body: 'Etwas Neues für dich', link: '/spicy', dedupe: id });
  };

  app.get('/api/spicy/wishes', async (req) => {
    person(req);
    return (db().prepare('SELECT * FROM spicy_wishes ORDER BY created_at DESC').all() as WishRow[]).map(wishDto);
  });

  app.post('/api/spicy/wishes', async (req) => {
    const uid = person(req);
    needVault();
    const b = parse(z.object({ id: zId, bodyBox: box(12_000) }), req.body);
    if (!wish(b.id)) {
      db().prepare('INSERT INTO spicy_wishes (id, by_user, body, created_at) VALUES (?, ?, ?, ?)').run(b.id, uid, b.bodyBox, nowIso());
      emit(['spicy']);
      hint(uid, `spicy:${b.id}`);
    }
    return wishDto(wish(b.id)!);
  });

  app.patch('/api/spicy/wishes/:id', async (req) => {
    const uid = person(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ bodyBox: box(12_000).optional(), replyBox: box(2000).nullable().optional(), done: z.boolean().optional() }), req.body);
    const w = wish(id);
    if (!w) throw notFound('Nicht mehr da');
    if (b.bodyBox && w.by_user !== uid) throw forbidden('Ändern kann es nur, wer es geschrieben hat');
    if (b.replyBox !== undefined && w.by_user === uid) throw forbidden('Antworten kann nur die andere Person');
    db()
      .prepare('UPDATE spicy_wishes SET body = ?, reply = ?, done_at = ? WHERE id = ?')
      .run(b.bodyBox ?? w.body, b.replyBox !== undefined ? b.replyBox : w.reply, b.done === undefined ? w.done_at : b.done ? (w.done_at ?? nowIso()) : null, id);
    emit(['spicy']);
    if (b.replyBox && !w.reply) hint(uid, `spicy:${id}:antwort`);
    return wishDto(wish(id)!);
  });

  app.delete('/api/spicy/wishes/:id', async (req) => {
    const uid = person(req);
    const { id } = parse(idParam, req.params);
    const w = wish(id);
    if (w && w.by_user !== uid) throw forbidden('Löschen kann es nur, wer es geschrieben hat');
    db().prepare('DELETE FROM spicy_wishes WHERE id = ?').run(id);
    emit(['spicy']);
    return { ok: true };
  });
}
