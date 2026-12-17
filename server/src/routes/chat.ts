/**
 * Chat zwischen den beiden Personen: Text, Bilder, Videos, Zeichnungen. Nur in der persönlichen App
 * (Wandtablet sieht nichts). Live über SSE-Thema `chat`, Push an die andere Person – außer sie schaut gerade rein.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { emit } from '../lib/bus';
import { badRequest, forbidden, idParam, notFound, parse, requireUser, zId } from '../lib/http';
import { memberName, partnerOf } from '../lib/auth';
import { CHAT_MAX, fileInfo, storeMediaStream } from '../lib/files';
import { notify } from '../services/notify';
import type { ChatMessage } from '@shared/types';

interface Row {
  id: string;
  from_user: string;
  kind: ChatMessage['kind'];
  text: string | null;
  file_id: string | null;
  reply_to: string | null;
  reactions: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

function dto(r: Row): ChatMessage {
  const f = r.file_id && !r.deleted_at ? fileInfo(r.file_id) : undefined;
  let reactions: Record<string, string> = {};
  try {
    reactions = JSON.parse(r.reactions || '{}');
  } catch {
    /* leer */
  }
  return {
    id: r.id,
    from: r.from_user,
    kind: r.kind,
    text: r.deleted_at ? null : r.text,
    file: f ? { id: f.id, mime: f.mime, size: f.size } : null,
    replyTo: r.reply_to,
    reactions,
    createdAt: r.created_at,
    editedAt: r.edited_at,
    deletedAt: r.deleted_at,
  };
}

const get = (id: string) => db().prepare('SELECT * FROM chat_messages WHERE id = ?').get(id) as Row | undefined;

const PREVIEW: Record<ChatMessage['kind'], string> = { text: '', image: '📷 Bild', video: '🎬 Video', drawing: '🎨 Zeichnung' };

export async function chatRoutes(app: FastifyInstance) {
  app.get('/api/chat', async (req) => {
    requireUser(req);
    const q = parse(z.object({ before: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(60) }), req.query);
    const rows = (
      q.before
        ? db().prepare('SELECT * FROM chat_messages WHERE created_at < ? ORDER BY created_at DESC LIMIT ?').all(q.before, q.limit)
        : db().prepare('SELECT * FROM chat_messages ORDER BY created_at DESC LIMIT ?').all(q.limit)
    ) as Row[];
    const reads = db().prepare('SELECT user_id, last_read_at FROM chat_reads').all() as Array<{ user_id: string; last_read_at: string }>;
    return {
      messages: rows.reverse().map(dto),
      more: rows.length === q.limit,
      reads: Object.fromEntries(reads.map((r) => [r.user_id, r.last_read_at])),
    };
  });

  app.get('/api/chat/unread', async (req) => {
    const uid = requireUser(req);
    const r = db().prepare('SELECT last_read_at FROM chat_reads WHERE user_id = ?').get(uid) as { last_read_at: string } | undefined;
    const { n } = db()
      .prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE from_user != ? AND deleted_at IS NULL AND created_at > ?')
      .get(uid, r?.last_read_at ?? '') as { n: number };
    return { unread: n };
  });

  /** Bild/Video/Zeichnung hochladen (Videos bis CHAT_MAX_MB, gestreamt) */
  app.post('/api/chat/upload', async (req) => {
    const uid = requireUser(req);
    const part = await req.file({ limits: { fileSize: CHAT_MAX } });
    if (!part) throw badRequest('Keine Datei');
    return storeMediaStream(part.file, { name: part.filename, ownerId: uid });
  });

  app.post('/api/chat', async (req) => {
    const uid = requireUser(req);
    const b = parse(
      z.object({
        id: zId,
        kind: z.enum(['text', 'image', 'video', 'drawing']),
        text: z.string().trim().max(4000).nullable().optional(),
        fileId: z.string().regex(/^[a-f0-9]{32}$/).nullable().optional(),
        replyTo: zId.nullable().optional(),
      }),
      req.body,
    );
    const prev = get(b.id);
    if (prev) return dto(prev);
    if (b.kind === 'text' && !b.text) throw badRequest('Leere Nachricht');
    if (b.kind !== 'text') {
      const f = b.fileId ? fileInfo(b.fileId) : undefined;
      if (!f) throw badRequest('Datei fehlt – bitte erneut senden', 'file_missing');
      const video = f.mime.startsWith('video/');
      if ((b.kind === 'video') !== video || f.mime === 'application/pdf') throw badRequest('Dateityp passt nicht', 'file_type');
    }
    const now = nowIso();
    tx(() => {
      db()
        .prepare('INSERT INTO chat_messages (id, from_user, kind, text, file_id, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(b.id, uid, b.kind, b.text || null, b.kind === 'text' ? null : b.fileId, b.replyTo ?? null, now);
      // eigene Nachricht = alles davor gelesen
      db()
        .prepare('INSERT INTO chat_reads (user_id, last_read_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at')
        .run(uid, now);
    })();
    emit(['chat']);
    const to = partnerOf(uid);
    if (to) {
      const r = db().prepare('SELECT active_until FROM chat_reads WHERE user_id = ?').get(to) as { active_until: string | null } | undefined;
      const watching = r?.active_until && r.active_until > now;
      if (!watching) {
        const body = [PREVIEW[b.kind], b.text ?? ''].filter(Boolean).join(' ');
        notify({
          userId: to,
          type: 'chat',
          title: `💬 ${memberName(uid)}`,
          body: body.slice(0, 300),
          link: '/chat',
          dedupe: `chat:${b.id}`,
          reduced: { title: `💬 ${memberName(uid)}`, body: 'Neue Nachricht' },
        });
      }
    }
    return dto(get(b.id)!);
  });

  /** Gelesen bis jetzt; `active` = Chat ist gerade offen (dann kein Push) */
  app.post('/api/chat/read', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ active: z.boolean().default(true) }), req.body ?? {});
    const now = nowIso();
    const until = b.active ? new Date(Date.now() + 45_000).toISOString() : null;
    const prev = db().prepare('SELECT last_read_at FROM chat_reads WHERE user_id = ?').get(uid) as { last_read_at: string } | undefined;
    db()
      .prepare(
        'INSERT INTO chat_reads (user_id, last_read_at, active_until) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at, active_until = excluded.active_until',
      )
      .run(uid, now, until);
    // nur melden, wenn es wirklich neue gelesene Nachrichten gab (sonst Dauerschleife)
    const { n } = db()
      .prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE from_user != ? AND created_at > ?')
      .get(uid, prev?.last_read_at ?? '') as { n: number };
    if (n > 0) emit(['chat']);
    return { ok: true };
  });

  app.post('/api/chat/:id/react', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ emoji: z.string().max(16).nullable() }), req.body);
    const m = get(id);
    if (!m || m.deleted_at) throw notFound();
    const r = dto(m).reactions;
    if (b.emoji) r[uid] = b.emoji;
    else delete r[uid];
    db().prepare('UPDATE chat_messages SET reactions = ? WHERE id = ?').run(JSON.stringify(r), id);
    emit(['chat']);
    return dto(get(id)!);
  });

  app.patch('/api/chat/:id', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ text: z.string().trim().min(1).max(4000) }), req.body);
    const m = get(id);
    if (!m || m.deleted_at) throw notFound();
    if (m.from_user !== uid) throw forbidden('Nur eigene Nachrichten');
    if (m.kind !== 'text') throw badRequest('Nur Text lässt sich ändern');
    db().prepare('UPDATE chat_messages SET text = ?, edited_at = ? WHERE id = ?').run(b.text, nowIso(), id);
    emit(['chat']);
    return dto(get(id)!);
  });

  app.delete('/api/chat/:id', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(idParam, req.params);
    const m = get(id);
    if (!m) throw notFound();
    if (m.from_user !== uid) throw forbidden('Nur eigene Nachrichten');
    db().prepare("UPDATE chat_messages SET text = NULL, deleted_at = ?, reactions = '{}' WHERE id = ?").run(nowIso(), id);
    emit(['chat']);
    return { ok: true };
  });
}
