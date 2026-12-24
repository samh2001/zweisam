/**
 * Chat zwischen den beiden Personen: Text, Bilder, Videos, Zeichnungen. Nur in der persönlichen App
 * (Wandtablet sieht nichts). Live über SSE-Thema `chat`, Push an die andere Person – außer sie schaut gerade rein.
 */
import { spicyExists } from './spicy';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { emit, emitTo } from '../lib/bus';
import { badRequest, forbidden, idParam, notFound, parse, requireUser, zId } from '../lib/http';
import { memberIds, memberName, partnerOf } from '../lib/auth';
import { CHAT_MAX, fileInfo, storeMediaStream } from '../lib/files';
import { notify } from '../services/notify';
import type { ChatMessage, ChatPoll, ChatRef, ChatRefType } from '@shared/types';
import { REF_TYPES, refLabel, resolveRef } from '../services/chatRefs';

interface Row {
  id: string;
  from_user: string;
  kind: ChatMessage['kind'];
  text: string | null;
  file_id: string | null;
  reply_to: string | null;
  reactions: string;
  ref_type: ChatRefType | null;
  ref_id: string | null;
  poll: string | null;
  meta: string | null;
  pinned_at: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

function json<T>(s: string | null, fb: T): T {
  if (!s) return fb;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fb;
  }
}

export function chatDto(r: Row, viewer: string): ChatMessage {
  const f = r.file_id && !r.deleted_at ? fileInfo(r.file_id) : undefined;
  const meta = json<{ title?: string; lat?: number; lon?: number; accuracy?: number | null; duration?: number; spicy?: string }>(r.meta, {});
  const del = !!r.deleted_at;
  return {
    id: r.id,
    from: r.from_user,
    kind: r.kind,
    text: del ? null : r.text,
    file: f ? { id: f.id, mime: f.mime, size: f.size } : null,
    replyTo: r.reply_to,
    reactions: json<Record<string, string>>(r.reactions, {}),
    ref: !del && r.ref_type && r.ref_id ? resolveRef(r.ref_type, r.ref_id, viewer, meta.title) : null,
    poll: !del && r.poll ? json<ChatPoll | null>(r.poll, null) : null,
    location: !del && r.kind === 'location' && typeof meta.lat === 'number' && typeof meta.lon === 'number' ? { lat: meta.lat, lon: meta.lon, accuracy: meta.accuracy ?? null } : null,
    spicy: !del && r.kind === 'spicy' && meta.spicy ? { id: meta.spicy, gone: !spicyExists(meta.spicy) } : null,
    duration: r.kind === 'audio' ? (meta.duration ?? null) : null,
    pinnedAt: del ? null : r.pinned_at,
    createdAt: r.created_at,
    editedAt: r.edited_at,
    deletedAt: r.deleted_at,
  };
}

const get = (id: string) => db().prepare('SELECT * FROM chat_messages WHERE id = ?').get(id) as Row | undefined;
export const getChatMessage = (id: string, viewer: string) => {
  const r = get(id);
  return r ? chatDto(r, viewer) : null;
};

const PREVIEW: Record<ChatMessage['kind'], string> = {
  text: '',
  image: 'Bild',
  video: 'Video',
  drawing: 'Zeichnung',
  audio: 'Sprachnachricht',
  ref: '',
  poll: 'Abstimmung:',
  location: 'Standort',
  // steht auf dem Sperrbildschirm – nichts verraten
  spicy: 'Neue Nachricht',
};

export const zChatPost = z.object({
  id: zId,
  kind: z.enum(['text', 'image', 'video', 'drawing', 'audio', 'ref', 'poll', 'location', 'spicy']),
  spicyId: z.string().regex(/^[a-f0-9]{32}$/).nullable().optional(),
  text: z.string().trim().max(4000).nullable().optional(),
  fileId: z.string().regex(/^[a-f0-9]{32}$/).nullable().optional(),
  replyTo: zId.nullable().optional(),
  ref: z.object({ type: z.enum(REF_TYPES as [ChatRefType, ...ChatRefType[]]), id: z.string().min(1).max(420) }).nullable().optional(),
  poll: z
    .object({
      question: z.string().trim().min(1, 'Frage fehlt').max(300),
      options: z.array(z.string().trim().min(1).max(80)).min(2, 'Mindestens zwei Antworten').max(6),
    })
    .nullable()
    .optional(),
  location: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100000).nullable().optional() }).nullable().optional(),
  duration: z.number().min(0).max(3600).nullable().optional(),
});
export type ChatPost = z.infer<typeof zChatPost>;

/** Eintrag für den gemeinsamen Chat auflösen – nur, was es gibt und was beide sehen dürfen */
export function shareableRef(uid: string, type: ChatRefType, id: string): ChatRef {
  const r = resolveRef(type, id, uid);
  if (!r || r.state === 'gone' || r.state === 'hidden') throw notFound(`${r ? refLabel(r.type) : 'Eintrag'} nicht gefunden`);
  if (memberIds().some((m) => m !== uid && resolveRef(type, id, m)?.state === 'hidden'))
    throw badRequest(`${refLabel(r.type)} ist privat – nur du siehst sie`, 'ref_private');
  return r;
}

/** Nachricht anlegen (Chat-Seite, „Im Chat teilen“, KI-Anbindung). Idempotent über die ID. */
export function postChat(uid: string, b: ChatPost): ChatMessage {
  const prev = get(b.id);
  if (prev) return chatDto(prev, uid);
  const meta: Record<string, unknown> = {};
  let poll: ChatPoll | null = null;
  if (b.kind === 'text' && !b.text) throw badRequest('Leere Nachricht');
  if (b.kind === 'image' || b.kind === 'video' || b.kind === 'drawing' || b.kind === 'audio') {
    const f = b.fileId ? fileInfo(b.fileId) : undefined;
    if (!f) throw badRequest('Datei fehlt – bitte erneut senden', 'file_missing');
    const ok =
      b.kind === 'audio' ? f.mime.startsWith('audio/') : b.kind === 'video' ? f.mime.startsWith('video/') : f.mime.startsWith('image/');
    if (!ok) throw badRequest('Dateityp passt nicht', 'file_type');
    if (b.kind === 'audio' && b.duration) meta.duration = Math.round(b.duration * 10) / 10;
  }
  if (b.kind === 'ref') {
    if (!b.ref) throw badRequest('Verweis fehlt');
    meta.title = shareableRef(uid, b.ref.type, b.ref.id).title;
  }
  if (b.kind === 'poll') {
    if (!b.poll) throw badRequest('Frage fehlt');
    const opts = b.poll.options.map((o) => o.trim()).filter(Boolean);
    if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) throw badRequest('Antworten doppelt');
    poll = { question: b.poll.question, options: opts, votes: {}, closedAt: null };
  }
  if (b.kind === 'location') {
    if (!b.location) throw badRequest('Standort fehlt');
    Object.assign(meta, { lat: b.location.lat, lon: b.location.lon, accuracy: b.location.accuracy ?? null });
  }
  if (b.kind === 'spicy') {
    if (!b.spicyId || !spicyExists(b.spicyId)) throw badRequest('Inhalt ist nicht mehr da', 'spicy_gone');
    if (b.text) throw badRequest('Text wäre nicht verschlüsselt', 'spicy_text');
    meta.spicy = b.spicyId;
  }
  if (b.replyTo && !get(b.replyTo)) throw badRequest('Nachricht zum Antworten nicht gefunden');
  const now = nowIso();
  tx(() => {
    db()
      .prepare(
        'INSERT INTO chat_messages (id, from_user, kind, text, file_id, reply_to, ref_type, ref_id, poll, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        b.id,
        uid,
        b.kind,
        b.text || null,
        ['image', 'video', 'drawing', 'audio'].includes(b.kind) ? b.fileId : null,
        b.replyTo ?? null,
        b.kind === 'ref' ? b.ref!.type : null,
        b.kind === 'ref' ? b.ref!.id : null,
        poll ? JSON.stringify(poll) : null,
        Object.keys(meta).length ? JSON.stringify(meta) : null,
        now,
      );
    // eigene Nachricht = alles davor gelesen
    db()
      .prepare('INSERT INTO chat_reads (user_id, last_read_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at')
      .run(uid, now);
  })();
  emit(['chat']);
  const to = partnerOf(uid);
  if (to && !watching(to, now)) {
    const extra = b.kind === 'ref' ? `${refLabel(b.ref!.type)}: ${String(meta.title ?? '')}` : b.kind === 'poll' ? poll!.question : '';
    const body = [PREVIEW[b.kind], extra, b.text ?? ''].filter(Boolean).join(' ');
    notify({
      userId: to,
      type: 'chat',
      title: memberName(uid),
      body: body.slice(0, 300),
      link: '/chat',
      dedupe: `chat:${b.id}`,
      reduced: { title: memberName(uid), body: 'Neue Nachricht' },
      // Chat hat eigene Ungelesen-Zahl – nicht zusätzlich in der Hinweis-Liste stapeln
      channels: { app: false },
    });
  }
  return chatDto(get(b.id)!, uid);
}

function watching(uid: string, now: string): boolean {
  const r = db().prepare('SELECT active_until FROM chat_reads WHERE user_id = ?').get(uid) as { active_until: string | null } | undefined;
  return !!(r?.active_until && r.active_until > now);
}

/** Abstimmen (null = Stimme zurücknehmen) */
export function votePoll(uid: string, id: string, option: number | null): ChatMessage {
  const m = get(id);
  if (!m || m.deleted_at || !m.poll) throw notFound('Abstimmung nicht gefunden');
  const poll = json<ChatPoll | null>(m.poll, null);
  if (!poll) throw notFound('Abstimmung nicht gefunden');
  if (poll.closedAt) throw badRequest('Abstimmung ist beendet', 'poll_closed');
  if (option !== null && (option < 0 || option >= poll.options.length)) throw badRequest('Antwort gibt es nicht');
  const before = poll.votes[uid];
  if (option === null) delete poll.votes[uid];
  else poll.votes[uid] = option;
  db().prepare('UPDATE chat_messages SET poll = ? WHERE id = ?').run(JSON.stringify(poll), id);
  emit(['chat']);
  if (option !== null && option !== before && m.from_user !== uid && !watching(m.from_user, nowIso())) {
    notify({
      userId: m.from_user,
      type: 'chat',
      title: `${memberName(uid)} hat abgestimmt`,
      body: `${poll.question} → ${poll.options[option]}`.slice(0, 300),
      link: '/chat',
      dedupe: `vote:${id}:${uid}:${option}`,
      reduced: { title: 'Neue Stimme', body: 'In der App ansehen' },
      channels: { app: false },
    });
  }
  return chatDto(get(id)!, uid);
}

export async function chatRoutes(app: FastifyInstance) {
  app.get('/api/chat', async (req) => {
    const uid = requireUser(req);
    const q = parse(
      z.object({
        before: z.string().max(40).optional(),
        /** alle ab diesem Zeitpunkt (Sprung zu einer gesuchten Nachricht) */
        since: z.string().max(40).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(60),
      }),
      req.query,
    );
    let rows: Row[];
    if (q.since)
      rows = (db()
        .prepare('SELECT * FROM chat_messages WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT ?')
        .all(q.since, q.before ?? '9999', q.limit) as Row[]);
    else if (q.before) rows = db().prepare('SELECT * FROM chat_messages WHERE created_at < ? ORDER BY created_at DESC LIMIT ?').all(q.before, q.limit) as Row[];
    else rows = db().prepare('SELECT * FROM chat_messages ORDER BY created_at DESC LIMIT ?').all(q.limit) as Row[];
    const reads = db().prepare('SELECT user_id, last_read_at FROM chat_reads').all() as Array<{ user_id: string; last_read_at: string }>;
    const pinned = db().prepare('SELECT * FROM chat_messages WHERE pinned_at IS NOT NULL AND deleted_at IS NULL ORDER BY pinned_at DESC LIMIT 10').all() as Row[];
    return {
      messages: rows.reverse().map((r) => chatDto(r, uid)),
      more: rows.length === q.limit,
      reads: Object.fromEntries(reads.map((r) => [r.user_id, r.last_read_at])),
      pinned: pinned.map((r) => chatDto(r, uid)),
    };
  });

  /** Suche in Texten, Bildunterschriften, Abstimmungen und geteilten Einträgen */
  app.get('/api/chat/search', async (req) => {
    const uid = requireUser(req);
    const { q } = parse(z.object({ q: z.string().trim().min(2, 'Mindestens zwei Zeichen').max(100) }), req.query);
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = db()
      .prepare(
        `SELECT * FROM chat_messages WHERE deleted_at IS NULL AND (text LIKE ? ESCAPE '\\' OR poll LIKE ? ESCAPE '\\' OR meta LIKE ? ESCAPE '\\')
         ORDER BY created_at DESC LIMIT 60`,
      )
      .all(like, like, like) as Row[];
    return { results: rows.map((r) => chatDto(r, uid)) };
  });

  /** Vorschau beim Teilen (vor dem Senden, mit denselben Prüfungen) */
  app.get('/api/chat/ref', async (req) => {
    const uid = requireUser(req);
    const q = parse(z.object({ type: z.enum(REF_TYPES as [ChatRefType, ...ChatRefType[]]), id: z.string().min(1).max(420) }), req.query);
    return shareableRef(uid, q.type, q.id);
  });

  app.get('/api/chat/unread', async (req) => {
    const uid = requireUser(req);
    const r = db().prepare('SELECT last_read_at FROM chat_reads WHERE user_id = ?').get(uid) as { last_read_at: string } | undefined;
    const { n } = db()
      .prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE from_user != ? AND deleted_at IS NULL AND created_at > ?')
      .get(uid, r?.last_read_at ?? '') as { n: number };
    return { unread: n };
  });

  /** Bild/Video/Zeichnung/Sprachnachricht hochladen (Videos bis CHAT_MAX_MB, gestreamt) */
  app.post('/api/chat/upload', async (req) => {
    const uid = requireUser(req);
    const { kind } = parse(z.object({ kind: z.enum(['media', 'audio']).default('media') }), req.query);
    const part = await req.file({ limits: { fileSize: CHAT_MAX } });
    if (!part) throw badRequest('Keine Datei');
    return storeMediaStream(part.file, { name: part.filename, ownerId: uid, audio: kind === 'audio' });
  });

  app.post('/api/chat', async (req) => {
    const uid = requireUser(req);
    return postChat(uid, parse(zChatPost, req.body));
  });

  /** „schreibt …“ – nur an die andere Person, ohne Inhalt, nichts gespeichert */
  app.post('/api/chat/typing', async (req) => {
    const uid = requireUser(req);
    const b = parse(z.object({ active: z.boolean().default(true) }), req.body ?? {});
    const to = partnerOf(uid);
    if (to) emitTo(to, [], { typing: uid, active: b.active });
    return { ok: true };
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
    const r = json<Record<string, string>>(m.reactions, {});
    if (b.emoji) r[uid] = b.emoji;
    else delete r[uid];
    db().prepare('UPDATE chat_messages SET reactions = ? WHERE id = ?').run(JSON.stringify(r), id);
    emit(['chat']);
    return chatDto(get(id)!, uid);
  });

  app.post('/api/chat/:id/vote', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ option: z.number().int().min(0).max(5).nullable() }), req.body);
    return votePoll(uid, id, b.option);
  });

  /** Abstimmung beenden bzw. wieder öffnen (nur wer sie gestartet hat) */
  app.post('/api/chat/:id/close', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ closed: z.boolean().default(true) }), req.body ?? {});
    const m = get(id);
    const poll = m && !m.deleted_at ? json<ChatPoll | null>(m.poll, null) : null;
    if (!m || !poll) throw notFound('Abstimmung nicht gefunden');
    if (m.from_user !== uid) throw forbidden('Nur wer gefragt hat, kann die Abstimmung beenden');
    poll.closedAt = b.closed ? nowIso() : null;
    db().prepare('UPDATE chat_messages SET poll = ? WHERE id = ?').run(JSON.stringify(poll), id);
    emit(['chat']);
    return chatDto(get(id)!, uid);
  });

  /** Anheften (für beide sichtbar oben im Chat) */
  app.post('/api/chat/:id/pin', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ pinned: z.boolean() }), req.body);
    const m = get(id);
    if (!m || m.deleted_at) throw notFound();
    db().prepare('UPDATE chat_messages SET pinned_at = ?, pinned_by = ? WHERE id = ?').run(b.pinned ? nowIso() : null, b.pinned ? uid : null, id);
    emit(['chat']);
    return chatDto(get(id)!, uid);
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
    return chatDto(get(id)!, uid);
  });

  app.delete('/api/chat/:id', async (req) => {
    const uid = requireUser(req);
    const { id } = parse(idParam, req.params);
    const m = get(id);
    if (!m) throw notFound();
    if (m.from_user !== uid) throw forbidden('Nur eigene Nachrichten');
    db().prepare("UPDATE chat_messages SET text = NULL, deleted_at = ?, reactions = '{}', pinned_at = NULL WHERE id = ?").run(nowIso(), id);
    emit(['chat']);
    return { ok: true };
  });
}
