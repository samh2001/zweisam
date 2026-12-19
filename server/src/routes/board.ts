import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, nowIso } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { actor, auth, badRequest, canSeePrivate, conflict, forbidden, idParam, notFound, parse, requireSensitive, zColor, zDate, zIcon, zId, zName } from '../lib/http';
import { assertFile, fileInfo, setFilePrivacy } from '../lib/files';
import { isMember, memberIds, memberName } from '../lib/auth';
import { getHousehold, householdTz } from '../lib/settings';
import { logActivity } from '../lib/activity';
import { notify } from '../services/notify';
import { linksOf } from './links';
import { todayIn } from '@shared/dates';
import type { Countdown, DocumentItem, Pin } from '@shared/types';

interface PinRow {
  id: string;
  text: string;
  color: string;
  photo_file: string | null;
  pinned: number;
  expires_at: string | null;
  author_id: string | null;
  for_user: string | null;
  created_at: string;
  version: number;
  deleted_at: string | null;
}
interface CdRow {
  id: string;
  title: string;
  date: string;
  kind: Countdown['kind'];
  yearly: number;
  icon: string;
  color: string;
  person_id: string | null;
}
interface DocRow {
  id: string;
  title: string;
  category: string;
  file_id: string;
  visibility: 'shared' | 'private';
  owner_id: string | null;
  note: string | null;
  valid_until: string | null;
  created_at: string;
  deleted_at: string | null;
}

const pinDto = (r: PinRow): Pin => ({
  id: r.id,
  text: r.text,
  color: r.color,
  photo: r.photo_file,
  pinned: !!r.pinned,
  expiresAt: r.expires_at,
  authorId: r.author_id,
  forUser: r.for_user,
  createdAt: r.created_at,
  version: r.version,
});
const cdDto = (r: CdRow): Countdown => ({
  id: r.id,
  title: r.title,
  date: r.date,
  kind: r.kind,
  yearly: !!r.yearly,
  icon: r.icon,
  color: r.color,
  personId: r.person_id,
});
function docDto(r: DocRow): DocumentItem {
  const f = fileInfo(r.file_id);
  return {
    id: r.id,
    title: r.title,
    category: r.category,
    file: r.file_id,
    mime: f?.mime ?? 'application/octet-stream',
    size: f?.size ?? 0,
    visibility: r.visibility,
    ownerId: r.owner_id,
    note: r.note,
    validUntil: r.valid_until,
    createdAt: r.created_at,
  };
}

const zPin = z.object({
  text: z.string().trim().max(1000),
  color: z.string().regex(/^[a-z]{3,12}$/).default('yellow'),
  photo: z.string().regex(/^[0-9a-f]{32}$/).nullable().optional(),
  pinned: z.boolean().optional(),
  expiresAt: zDate.nullable().optional(),
  forUser: zId.nullable().optional(),
});

function docsEnabled() {
  if (!getHousehold().documents.enabled) throw forbidden('Dokumentenbereich ist ausgeschaltet', 'documents_off');
}

function docVisible(req: FastifyRequest, r: DocRow) {
  return r.visibility === 'shared' || canSeePrivate(req, r.owner_id);
}

export async function boardRoutes(app: FastifyInstance) {
  // ---------- Notizen
  app.get('/api/pins', async (req) => {
    auth(req);
    const q = parse(z.object({ expired: z.coerce.boolean().optional() }), req.query);
    const today = todayIn(householdTz());
    const rows = db()
      .prepare('SELECT * FROM pins WHERE deleted_at IS NULL ORDER BY pinned DESC, created_at DESC LIMIT 300')
      .all() as PinRow[];
    const viewer = actor(req) ?? '';
    // verknüpfte Termine/Aufgaben … direkt an der Notiz zeigen
    return rows
      .filter((r) => q.expired || !r.expires_at || r.expires_at >= today)
      .map((r) => ({ ...pinDto(r), links: linksOf('pin', r.id, viewer).map((l) => l.ref).slice(0, 4) }));
  });

  app.post('/api/pins', async (req) => {
    auth(req);
    const b = parse(zPin.extend({ id: zId.optional() }), req.body);
    if (!b.text && !b.photo) throw badRequest('Text oder Foto angeben');
    if (b.forUser && !isMember(b.forUser)) throw badRequest('Unbekannte Person');
    if (b.photo) assertFile(b.photo);
    const id = b.id ?? uuid();
    const prev = db().prepare('SELECT * FROM pins WHERE id = ?').get(id) as PinRow | undefined;
    if (prev) return pinDto(prev);
    const by = actor(req);
    const now = nowIso();
    db()
      .prepare(
        'INSERT INTO pins (id, text, color, photo_file, pinned, expires_at, author_id, for_user, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, b.text, b.color, b.photo ?? null, b.pinned ? 1 : 0, b.expiresAt ?? null, by, b.forUser ?? null, now, now);
    if (b.photo) setFilePrivacy(b.photo, by, false);
    logActivity(req, 'pin', id, 'create', `Notiz: ${b.text.slice(0, 60) || 'Foto'}`);
    for (const uid of memberIds()) {
      if (uid === by) continue;
      if (b.forUser && b.forUser !== uid) continue;
      notify({
        userId: uid,
        type: 'board',
        title: `📌 Neue Notiz${by ? ` von ${memberName(by)}` : ''}`,
        body: b.text.slice(0, 140) || 'Foto an der Pinnwand',
        reduced: { title: '📌 Neue Notiz an der Pinnwand', body: 'In der App ansehen' },
        link: '/pinnwand',
        dedupe: `pin:${id}`,
      });
    }
    emit(['pins']);
    return pinDto(db().prepare('SELECT * FROM pins WHERE id = ?').get(id) as PinRow);
  });

  app.patch('/api/pins/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zPin.partial().extend({ baseVersion: z.number().int().optional() }), req.body);
    const cur = db().prepare('SELECT * FROM pins WHERE id = ? AND deleted_at IS NULL').get(id) as PinRow | undefined;
    if (!cur) throw notFound();
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Notiz wurde inzwischen geändert', pinDto(cur));
    if (b.photo) assertFile(b.photo);
    if (b.forUser && !isMember(b.forUser)) throw badRequest('Unbekannte Person');
    db()
      .prepare('UPDATE pins SET text = ?, color = ?, photo_file = ?, pinned = ?, expires_at = ?, for_user = ?, version = version + 1, updated_at = ? WHERE id = ?')
      .run(
        b.text ?? cur.text,
        b.color ?? cur.color,
        b.photo !== undefined ? b.photo : cur.photo_file,
        b.pinned === undefined ? cur.pinned : b.pinned ? 1 : 0,
        b.expiresAt !== undefined ? b.expiresAt : cur.expires_at,
        b.forUser !== undefined ? b.forUser : cur.for_user,
        nowIso(),
        id,
      );
    emit(['pins']);
    return pinDto(db().prepare('SELECT * FROM pins WHERE id = ?').get(id) as PinRow);
  });

  app.delete('/api/pins/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('UPDATE pins SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
    emit(['pins']);
    return { ok: true };
  });
  app.post('/api/pins/:id/restore', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('UPDATE pins SET deleted_at = NULL WHERE id = ?').run(id);
    emit(['pins']);
    return { ok: true };
  });

  // ---------- Countdowns
  const zCd = z.object({
    title: zName(80),
    date: zDate,
    kind: z.enum(['birthday', 'anniversary', 'vacation', 'custom']).default('custom'),
    yearly: z.boolean().default(false),
    icon: zIcon.default('party-popper'),
    color: zColor.default('#e8684a'),
    personId: zId.nullable().optional(),
  });
  app.get('/api/countdowns', async (req) => {
    auth(req);
    return (db().prepare('SELECT * FROM countdowns WHERE deleted_at IS NULL ORDER BY date').all() as CdRow[]).map(cdDto);
  });
  app.post('/api/countdowns', async (req) => {
    auth(req);
    const b = parse(zCd.extend({ id: zId.optional() }), req.body);
    if (b.personId && !isMember(b.personId)) throw badRequest('Unbekannte Person');
    const id = b.id ?? uuid();
    if (!db().prepare('SELECT 1 FROM countdowns WHERE id = ?').get(id))
      db()
        .prepare('INSERT INTO countdowns (id, title, date, kind, yearly, icon, color, person_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.title, b.date, b.kind, b.yearly ? 1 : 0, b.icon, b.color, b.personId ?? null, nowIso());
    emit(['pins']);
    return cdDto(db().prepare('SELECT * FROM countdowns WHERE id = ?').get(id) as CdRow);
  });
  app.put('/api/countdowns/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zCd, req.body);
    const r = db()
      .prepare('UPDATE countdowns SET title = ?, date = ?, kind = ?, yearly = ?, icon = ?, color = ?, person_id = ? WHERE id = ? AND deleted_at IS NULL')
      .run(b.title, b.date, b.kind, b.yearly ? 1 : 0, b.icon, b.color, b.personId ?? null, id);
    if (!r.changes) throw notFound();
    emit(['pins']);
    return cdDto(db().prepare('SELECT * FROM countdowns WHERE id = ?').get(id) as CdRow);
  });
  app.delete('/api/countdowns/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('UPDATE countdowns SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
    emit(['pins']);
    return { ok: true };
  });
  app.post('/api/countdowns/:id/restore', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('UPDATE countdowns SET deleted_at = NULL WHERE id = ?').run(id);
    emit(['pins']);
    return { ok: true };
  });

  // ---------- Dokumente (optional)
  const zDoc = z.object({
    title: zName(120),
    category: z.string().trim().min(1).max(40).default('Allgemein'),
    fileId: z.string().regex(/^[0-9a-f]{32}$/),
    visibility: z.enum(['shared', 'private']).default('shared'),
    note: z.string().trim().max(1000).nullable().optional(),
    validUntil: zDate.nullable().optional(),
  });
  app.get('/api/documents', async (req) => {
    auth(req);
    docsEnabled();
    const rows = db().prepare('SELECT * FROM documents WHERE deleted_at IS NULL ORDER BY category, title').all() as DocRow[];
    return rows.filter((r) => docVisible(req, r)).map(docDto);
  });
  app.post('/api/documents', async (req) => {
    auth(req);
    docsEnabled();
    const b = parse(zDoc.extend({ id: zId.optional() }), req.body);
    assertFile(b.fileId);
    let owner: string | null = null;
    if (b.visibility === 'private') {
      owner = requireSensitive(req, 'private');
      if (!owner) throw forbidden('Private Dokumente nur mit ausgewählter Person', 'person_required');
    }
    const id = b.id ?? uuid();
    if (!db().prepare('SELECT 1 FROM documents WHERE id = ?').get(id)) {
      db()
        .prepare('INSERT INTO documents (id, title, category, file_id, visibility, owner_id, note, valid_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.title, b.category, b.fileId, b.visibility, owner, b.note ?? null, b.validUntil ?? null, nowIso());
      setFilePrivacy(b.fileId, owner ?? actor(req), b.visibility === 'private');
    }
    emit(['documents']);
    return docDto(db().prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocRow);
  });
  app.patch('/api/documents/:id', async (req) => {
    auth(req);
    docsEnabled();
    const { id } = parse(idParam, req.params);
    const b = parse(zDoc.omit({ fileId: true }).partial(), req.body);
    const cur = db().prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(id) as DocRow | undefined;
    if (!cur || !docVisible(req, cur)) throw notFound();
    let owner = cur.owner_id;
    const vis = b.visibility ?? cur.visibility;
    if (vis === 'private' && !owner) {
      owner = requireSensitive(req, 'private');
      if (!owner) throw forbidden('Private Dokumente nur mit ausgewählter Person', 'person_required');
    }
    db()
      .prepare('UPDATE documents SET title = ?, category = ?, visibility = ?, owner_id = ?, note = ?, valid_until = ? WHERE id = ?')
      .run(b.title ?? cur.title, b.category ?? cur.category, vis, vis === 'private' ? owner : null, b.note !== undefined ? b.note : cur.note, b.validUntil !== undefined ? b.validUntil : cur.valid_until, id);
    setFilePrivacy(cur.file_id, owner, vis === 'private');
    emit(['documents']);
    return docDto(db().prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocRow);
  });
  app.delete('/api/documents/:id', async (req) => {
    auth(req);
    requireSensitive(req, 'delete');
    const { id } = parse(idParam, req.params);
    const cur = db().prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocRow | undefined;
    if (!cur || !docVisible(req, cur)) throw notFound();
    db().prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
    emit(['documents']);
    return { ok: true };
  });
  app.post('/api/documents/:id/restore', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const cur = db().prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocRow | undefined;
    if (!cur || !docVisible(req, cur)) throw notFound();
    db().prepare('UPDATE documents SET deleted_at = NULL WHERE id = ?').run(id);
    emit(['documents']);
    return { ok: true };
  });
}
