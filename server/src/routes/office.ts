import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, json, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { activityFor, logActivity } from '../lib/activity';
import { actor, auth, badRequest, conflict, idParam, notFound, parse, requireActing, requireSensitive, zColor, zDate, zIcon, zId } from '../lib/http';
import { isMember, memberIds, memberName, partnerOf } from '../lib/auth';
import { assertFile } from '../lib/files';
import { getHousehold, householdTz } from '../lib/settings';
import { cancelPending, notify } from '../services/notify';
import { giveStar } from './stars';
import { addDays, todayIn } from '@shared/dates';
import { caseTitle, validateCaseData, validateFormDef, type FormDef } from '@shared/forms';
import type { Case, FormType } from '@shared/types';

interface TypeRow {
  id: string;
  key: string | null;
  version: number;
  active: number;
  def: string;
  sort: number;
}
export interface CaseRow {
  id: string;
  number: number;
  type_id: string;
  type_version: number;
  title: string;
  data: string;
  from_user: string | null;
  to_user: string;
  assignee: string | null;
  status: string;
  deadline: string | null;
  rem_enabled: number;
  rem_interval: number;
  rem_max: number;
  rem_count: number;
  rem_next_at: string | null;
  rem_paused_until: string | null;
  star_id: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  version: number;
  deleted_at: string | null;
}

const zField = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/i),
  label: z.string().trim().min(1).max(80),
  type: z.enum(['text', 'textarea', 'number', 'date', 'select', 'checkbox', 'person', 'photo', 'file']),
  required: z.boolean().optional(),
  options: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  placeholder: z.string().max(120).optional(),
});
const zStatus = z.object({
  key: z.string().regex(/^[a-z0-9_-]{1,40}$/i),
  label: z.string().trim().min(1).max(40),
  kind: z.enum(['open', 'progress', 'closed']),
  stamp: z.string().trim().max(20).nullable().optional(),
  color: zColor,
});
const zDef = z.object({
  name: z.string().trim().min(1).max(60),
  icon: zIcon,
  color: zColor,
  description: z.string().max(300).optional(),
  fields: z.array(zField).min(1).max(30),
  statuses: z.array(zStatus).min(2).max(12),
  defaultAssignee: z.enum(['recipient', 'creator', 'none']),
  deadlineDays: z.number().int().min(0).max(365).nullable().optional(),
  reminder: z.object({
    enabled: z.boolean(),
    firstAfterHours: z.number().int().min(1).max(24 * 60),
    intervalHours: z.number().int().min(1).max(24 * 60),
    maxCount: z.number().int().min(1).max(50),
  }),
  starField: z.string().max(40).nullable().optional(),
  titleField: z.string().max(40).nullable().optional(),
});

function typeDto(r: TypeRow): FormType {
  const n = (db().prepare('SELECT COUNT(*) AS n FROM cases WHERE type_id = ? AND deleted_at IS NULL').get(r.id) as { n: number }).n;
  return { id: r.id, key: r.key, version: r.version, active: !!r.active, def: json<FormDef>(r.def, {} as FormDef), sort: r.sort, caseCount: n };
}

export function defOf(typeId: string, version: number): FormDef {
  const v = db().prepare('SELECT def FROM form_type_versions WHERE type_id = ? AND version = ?').get(typeId, version) as { def: string } | undefined;
  if (v) return JSON.parse(v.def);
  const t = db().prepare('SELECT def FROM form_types WHERE id = ?').get(typeId) as { def: string };
  return JSON.parse(t.def);
}

export function caseDto(r: CaseRow): Case {
  const def = defOf(r.type_id, r.type_version);
  const st = def.statuses.find((s) => s.key === r.status);
  const comments = db().prepare('SELECT * FROM case_comments WHERE case_id = ? ORDER BY at').all(r.id) as Array<{
    id: string;
    user_id: string | null;
    text: string;
    files: string;
    at: string;
  }>;
  return {
    id: r.id,
    number: r.number,
    typeId: r.type_id,
    typeVersion: r.type_version,
    def,
    title: r.title,
    data: json(r.data, {}),
    fromUser: r.from_user,
    to: r.to_user,
    assignee: r.assignee,
    status: r.status,
    statusKind: st?.kind ?? 'open',
    deadline: r.deadline,
    reminder: {
      enabled: !!r.rem_enabled,
      intervalHours: r.rem_interval,
      pausedUntil: r.rem_paused_until,
      nextAt: r.rem_next_at,
      count: r.rem_count,
      maxCount: r.rem_max,
    },
    starId: r.star_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    closedAt: r.closed_at,
    comments: comments.map((c) => ({ id: c.id, userId: c.user_id, text: c.text, files: json(c.files, []), at: c.at })),
    version: r.version,
  };
}

const getCase = (id: string) => db().prepare('SELECT * FROM cases WHERE id = ?').get(id) as CaseRow | undefined;

function recipients(r: CaseRow): string[] {
  const ids = memberIds();
  const list = r.to_user === 'both' ? ids : [r.to_user];
  return list.filter((u) => u !== r.from_user && ids.includes(u));
}

/** Wer soll erinnert werden? Zuständige Person, sonst Empfänger. */
export function reminderTargets(r: CaseRow): string[] {
  if (r.assignee && isMember(r.assignee)) return [r.assignee];
  const rec = recipients(r);
  return rec.length ? rec : memberIds();
}

function nextReminderAt(hours: number): string {
  return new Date(Date.now() + hours * 3600000).toISOString();
}

function fileIdsOf(def: FormDef, data: Record<string, unknown>) {
  for (const f of def.fields) {
    if ((f.type === 'photo' || f.type === 'file') && data[f.id]) {
      const v = data[f.id];
      for (const id of Array.isArray(v) ? v : [v]) assertFile(String(id));
    }
    if (f.type === 'person' && data[f.id] && !isMember(String(data[f.id]))) throw badRequest(`„${f.label}“: unbekannte Person`);
  }
}

function maybeStar(req: FastifyRequest | null, r: CaseRow, def: FormDef) {
  if (!def.starField || r.star_id) return;
  const data = json<Record<string, unknown>>(r.data, {});
  if (data[def.starField] !== true || !getHousehold().stars.praiseStars) return;
  const to = r.to_user === 'both' ? partnerOf(r.from_user) : r.to_user;
  if (!to || to === r.from_user) return;
  const res = giveStar({ from: r.from_user, to, reason: `Lobmeldung: ${r.title}`, source: `praise:${r.id}` });
  db().prepare('UPDATE cases SET star_id = ? WHERE id = ?').run(res.star.id, r.id);
  if (res.created && req) logActivity(req, 'case', r.id, 'star', `Stern im Gute Nudel Board für ${memberName(to)} vergeben`);
}

export async function officeRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------ Formulartypen
  app.get('/api/forms', async (req) => {
    auth(req);
    return (db().prepare('SELECT * FROM form_types ORDER BY active DESC, sort, rowid').all() as TypeRow[]).map(typeDto);
  });

  app.post('/api/forms', async (req) => {
    requireSensitive(req, 'settings');
    const b = parse(z.object({ def: zDef, active: z.boolean().default(true) }), req.body);
    const err = validateFormDef(b.def as FormDef);
    if (err) throw badRequest(err);
    const id = uuid();
    const now = nowIso();
    const sort = (db().prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM form_types').get() as { n: number }).n;
    tx(() => {
      db()
        .prepare('INSERT INTO form_types (id, key, version, active, def, sort, created_at, updated_at) VALUES (?, NULL, 1, ?, ?, ?, ?, ?)')
        .run(id, b.active ? 1 : 0, JSON.stringify(b.def), sort, now, now);
      db().prepare('INSERT INTO form_type_versions (type_id, version, def, created_at) VALUES (?, 1, ?, ?)').run(id, JSON.stringify(b.def), now);
      logActivity(req, 'form', id, 'create', `Formular „${b.def.name}“ angelegt`);
    })();
    emit(['forms']);
    return typeDto(db().prepare('SELECT * FROM form_types WHERE id = ?').get(id) as TypeRow);
  });

  /** Vorlage ändern → neue Version; bestehende Vorgänge behalten ihre Version. */
  app.put('/api/forms/:id', async (req) => {
    requireSensitive(req, 'settings');
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ def: zDef, baseVersion: z.number().int().optional() }), req.body);
    const cur = db().prepare('SELECT * FROM form_types WHERE id = ?').get(id) as TypeRow | undefined;
    if (!cur) throw notFound();
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Formular wurde inzwischen geändert', typeDto(cur));
    const err = validateFormDef(b.def as FormDef);
    if (err) throw badRequest(err);
    const v = cur.version + 1;
    tx(() => {
      db().prepare('UPDATE form_types SET def = ?, version = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(b.def), v, nowIso(), id);
      db().prepare('INSERT INTO form_type_versions (type_id, version, def, created_at) VALUES (?, ?, ?, ?)').run(id, v, JSON.stringify(b.def), nowIso());
      logActivity(req, 'form', id, 'update', `Formular „${b.def.name}“ geändert (Version ${v})`);
    })();
    emit(['forms']);
    return typeDto(db().prepare('SELECT * FROM form_types WHERE id = ?').get(id) as TypeRow);
  });

  app.post('/api/forms/:id/active', async (req) => {
    requireSensitive(req, 'settings');
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ active: z.boolean() }), req.body);
    db().prepare('UPDATE form_types SET active = ?, updated_at = ? WHERE id = ?').run(b.active ? 1 : 0, nowIso(), id);
    emit(['forms']);
    return { ok: true };
  });

  app.delete('/api/forms/:id', async (req) => {
    requireSensitive(req, 'settings');
    const { id } = parse(idParam, req.params);
    const n = (db().prepare('SELECT COUNT(*) AS n FROM cases WHERE type_id = ?').get(id) as { n: number }).n;
    if (n) throw badRequest('Es gibt Vorgänge dieses Typs – bitte stattdessen deaktivieren', 'in_use');
    tx(() => {
      db().prepare('DELETE FROM form_type_versions WHERE type_id = ?').run(id);
      db().prepare('DELETE FROM form_types WHERE id = ? AND key IS NULL').run(id);
    })();
    emit(['forms']);
    return { ok: true };
  });

  // ------------------------------------------------------------ Vorgänge
  app.get('/api/cases', async (req) => {
    auth(req);
    const rows = db().prepare('SELECT * FROM cases WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 500').all() as CaseRow[];
    return rows.map(caseDto);
  });

  app.get('/api/cases/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const r = getCase(id);
    if (!r || r.deleted_at) throw notFound('Vorgang nicht gefunden');
    return { case: caseDto(r), history: activityFor('case', id) };
  });

  app.post('/api/cases', async (req) => {
    auth(req);
    const from = requireActing(req, 'Bitte auswählen, wer den Antrag stellt');
    const b = parse(
      z.object({
        id: zId.optional(),
        typeId: zId,
        data: z.record(z.string(), z.unknown()),
        to: z.union([zId, z.literal('both')]),
        assignee: zId.nullable().optional(),
        deadline: zDate.nullable().optional(),
      }),
      req.body,
    );
    const id = b.id ?? uuid();
    const prev = getCase(id);
    if (prev) return caseDto(prev);
    const t = db().prepare('SELECT * FROM form_types WHERE id = ?').get(b.typeId) as TypeRow | undefined;
    if (!t || !t.active) throw notFound('Formular nicht verfügbar');
    const def = JSON.parse(t.def) as FormDef;
    if (b.to !== 'both' && !isMember(b.to)) throw badRequest('Unbekannter Empfänger');
    const err = validateCaseData(def, b.data);
    if (err) throw badRequest(err, 'validation');
    fileIdsOf(def, b.data);
    if (b.assignee && !isMember(b.assignee)) throw badRequest('Unbekannte zuständige Person');
    const assignee =
      b.assignee !== undefined
        ? b.assignee
        : def.defaultAssignee === 'recipient'
          ? b.to === 'both'
            ? null
            : b.to
          : def.defaultAssignee === 'creator'
            ? from
            : null;
    const deadline = b.deadline !== undefined ? b.deadline : def.deadlineDays ? addDays(todayIn(householdTz()), def.deadlineDays) : null;
    const now = nowIso();
    const title = caseTitle(def, b.data).slice(0, 200);
    tx(() => {
      const number = (db().prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM cases').get() as { n: number }).n;
      db()
        .prepare(
          `INSERT INTO cases (id, number, type_id, type_version, title, data, from_user, to_user, assignee, status, deadline,
             rem_enabled, rem_interval, rem_max, rem_count, rem_next_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          id,
          number,
          t.id,
          t.version,
          title,
          JSON.stringify(b.data),
          from,
          b.to,
          assignee,
          def.statuses[0].key,
          deadline,
          def.reminder.enabled ? 1 : 0,
          def.reminder.intervalHours,
          def.reminder.maxCount,
          def.reminder.enabled ? nextReminderAt(def.reminder.firstAfterHours) : null,
          now,
          now,
        );
      logActivity(req, 'case', id, 'create', `${def.name} eingereicht von ${memberName(from)}`);
      const row = getCase(id)!;
      maybeStar(req, row, def);
      for (const u of recipients(row))
        notify({
          userId: u,
          type: 'case',
          title: `Neu im Haushaltsbüro: ${def.name}`,
          body: `${memberName(from)}: ${title}`,
          reduced: { title: `Neu im Haushaltsbüro: ${def.name}`, body: `von ${memberName(from)}` },
          link: `/buero/${id}`,
          dedupe: `case:${id}:new`,
        });
    })();
    emit(['cases', 'stars']);
    return caseDto(getCase(id)!);
  });

  app.patch('/api/cases/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({
        data: z.record(z.string(), z.unknown()).optional(),
        to: z.union([zId, z.literal('both')]).optional(),
        assignee: zId.nullable().optional(),
        deadline: zDate.nullable().optional(),
        baseVersion: z.number().int().optional(),
      }),
      req.body,
    );
    const cur = getCase(id);
    if (!cur || cur.deleted_at) throw notFound();
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Vorgang wurde inzwischen geändert', caseDto(cur));
    const def = defOf(cur.type_id, cur.type_version);
    if (b.data) {
      const err = validateCaseData(def, b.data);
      if (err) throw badRequest(err, 'validation');
      fileIdsOf(def, b.data);
    }
    if (b.assignee && !isMember(b.assignee)) throw badRequest('Unbekannte Person');
    if (b.to && b.to !== 'both' && !isMember(b.to)) throw badRequest('Unbekannter Empfänger');
    const changes: string[] = [];
    if (b.data) changes.push('Angaben');
    if (b.assignee !== undefined && b.assignee !== cur.assignee) changes.push(`Zuständig: ${b.assignee ? memberName(b.assignee) : 'niemand'}`);
    if (b.deadline !== undefined && b.deadline !== cur.deadline) changes.push(`Frist: ${b.deadline ?? 'keine'}`);
    if (b.to && b.to !== cur.to_user) changes.push('Empfänger');
    tx(() => {
      db()
        .prepare('UPDATE cases SET data = ?, title = ?, to_user = ?, assignee = ?, deadline = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(
          b.data ? JSON.stringify(b.data) : cur.data,
          b.data ? caseTitle(def, b.data).slice(0, 200) : cur.title,
          b.to ?? cur.to_user,
          b.assignee !== undefined ? b.assignee : cur.assignee,
          b.deadline !== undefined ? b.deadline : cur.deadline,
          nowIso(),
          id,
        );
      if (changes.length) logActivity(req, 'case', id, 'update', changes.join(' · '));
      if (b.assignee && b.assignee !== cur.assignee && b.assignee !== actor(req))
        notify({
          userId: b.assignee,
          type: 'case',
          title: 'Dir wurde ein Vorgang zugewiesen',
          body: `${def.name}: ${cur.title}`,
          link: `/buero/${id}`,
          dedupe: `case:${id}:assign:${b.assignee}:${Date.now()}`,
        });
    })();
    emit(['cases']);
    return caseDto(getCase(id)!);
  });

  app.post('/api/cases/:id/status', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ status: z.string().max(40), comment: z.string().trim().max(2000).optional() }), req.body);
    const cur = getCase(id);
    if (!cur || cur.deleted_at) throw notFound();
    const def = defOf(cur.type_id, cur.type_version);
    const st = def.statuses.find((s) => s.key === b.status);
    if (!st) throw badRequest('Status gibt es für dieses Formular nicht');
    if (cur.status === b.status && !b.comment) return caseDto(cur);
    const who = actor(req);
    const closing = st.kind === 'closed';
    tx(() => {
      db()
        .prepare(
          `UPDATE cases SET status = ?, closed_at = ?, rem_next_at = CASE WHEN ? THEN NULL ELSE COALESCE(rem_next_at, ?) END,
           version = version + 1, updated_at = ? WHERE id = ?`,
        )
        .run(
          b.status,
          closing ? (cur.closed_at ?? nowIso()) : null,
          closing ? 1 : 0,
          cur.rem_enabled && !closing ? nextReminderAt(cur.rem_interval) : null,
          nowIso(),
          id,
        );
      if (b.comment) db().prepare('INSERT INTO case_comments (id, case_id, user_id, text, files, at) VALUES (?, ?, ?, ?, ?, ?)').run(uuid(), id, who, b.comment, '[]', nowIso());
      logActivity(req, 'case', id, 'status', `Status: ${st.label}${b.comment ? ` – „${b.comment.slice(0, 80)}“` : ''}`);
      const targets = [cur.from_user, ...recipients(cur)].filter((u): u is string => !!u && u !== who);
      for (const u of [...new Set(targets)])
        notify({
          userId: u,
          type: 'case',
          title: `${def.name}: ${st.label}`,
          body: cur.title,
          link: `/buero/${id}`,
          dedupe: `case:${id}:status:${b.status}:${Date.now()}`,
        });
    })();
    if (closing) cancelPending(`case:${id}:rem:`);
    emit(['cases'], closing ? { celebrate: { kind: 'stamp', id } } : {});
    return caseDto(getCase(id)!);
  });

  app.post('/api/cases/:id/comments', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ id: zId.optional(), text: z.string().trim().max(2000), files: z.array(z.string().max(64)).max(10).default([]) }), req.body);
    if (!b.text && !b.files.length) throw badRequest('Kommentar ist leer');
    const cur = getCase(id);
    if (!cur || cur.deleted_at) throw notFound();
    b.files.forEach(assertFile);
    const cid = b.id ?? uuid();
    if (db().prepare('SELECT 1 FROM case_comments WHERE id = ?').get(cid)) return caseDto(cur);
    const who = actor(req);
    tx(() => {
      db().prepare('INSERT INTO case_comments (id, case_id, user_id, text, files, at) VALUES (?, ?, ?, ?, ?, ?)').run(cid, id, who, b.text, JSON.stringify(b.files), nowIso());
      db().prepare('UPDATE cases SET version = version + 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
      logActivity(req, 'case', id, 'comment', `Kommentar${b.files.length ? ` mit ${b.files.length} Anhang/Anhängen` : ''}`);
      const targets = [cur.from_user, ...recipients(cur), cur.assignee].filter((u): u is string => !!u && u !== who);
      for (const u of [...new Set(targets)])
        notify({
          userId: u,
          type: 'case',
          title: `Neuer Kommentar: ${cur.title}`,
          body: b.text.slice(0, 200) || 'Anhang',
          reduced: { title: 'Neuer Kommentar im Haushaltsbüro', body: '' },
          link: `/buero/${id}`,
          dedupe: `case:${id}:comment:${cid}`,
        });
    })();
    emit(['cases']);
    return caseDto(getCase(id)!);
  });

  /** Erinnerungen: aktivieren, Intervall, pausieren, verschieben, deaktivieren */
  app.post('/api/cases/:id/reminder', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({
        enabled: z.boolean().optional(),
        intervalHours: z.number().int().min(1).max(24 * 60).optional(),
        maxCount: z.number().int().min(1).max(50).optional(),
        pausedUntil: z.string().datetime().nullable().optional(),
        snoozeHours: z.number().int().min(1).max(24 * 30).optional(),
      }),
      req.body,
    );
    const cur = getCase(id);
    if (!cur || cur.deleted_at) throw notFound();
    const def = defOf(cur.type_id, cur.type_version);
    const closed = def.statuses.find((s) => s.key === cur.status)?.kind === 'closed';
    const enabled = b.enabled ?? !!cur.rem_enabled;
    const interval = b.intervalHours ?? cur.rem_interval;
    let next = cur.rem_next_at;
    if (!enabled || closed) next = null;
    else if (b.snoozeHours) next = nextReminderAt(b.snoozeHours);
    else if (!next || b.enabled || b.intervalHours) next = nextReminderAt(interval);
    db()
      .prepare(
        'UPDATE cases SET rem_enabled = ?, rem_interval = ?, rem_max = ?, rem_paused_until = ?, rem_next_at = ?, rem_count = CASE WHEN ? THEN 0 ELSE rem_count END, version = version + 1, updated_at = ? WHERE id = ?',
      )
      .run(
        enabled ? 1 : 0,
        interval,
        b.maxCount ?? cur.rem_max,
        b.pausedUntil !== undefined ? b.pausedUntil : cur.rem_paused_until,
        next,
        b.enabled === true && !cur.rem_enabled ? 1 : 0,
        nowIso(),
        id,
      );
    const what = !enabled
      ? 'Erinnerungen deaktiviert'
      : b.snoozeHours
        ? `Erinnerung um ${b.snoozeHours} h verschoben`
        : b.pausedUntil
          ? 'Erinnerungen pausiert'
          : b.pausedUntil === null
            ? 'Erinnerungen fortgesetzt'
            : `Erinnerung alle ${interval} h`;
    logActivity(req, 'case', id, 'reminder', what);
    if (!enabled) cancelPending(`case:${id}:rem:`);
    emit(['cases']);
    return caseDto(getCase(id)!);
  });

  app.post('/api/cases/:id/star', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const cur = getCase(id);
    if (!cur) throw notFound();
    const def = defOf(cur.type_id, cur.type_version);
    if (!def.starField) throw badRequest('Nur bei Lobmeldungen');
    const data = json<Record<string, unknown>>(cur.data, {});
    data[def.starField] = true;
    tx(() => {
      db().prepare('UPDATE cases SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
      maybeStar(req, getCase(id)!, def);
    })();
    emit(['cases', 'stars']);
    return caseDto(getCase(id)!);
  });

  app.delete('/api/cases/:id', async (req) => {
    requireSensitive(req, 'delete');
    const { id } = parse(idParam, req.params);
    const cur = getCase(id);
    if (!cur) throw notFound();
    db().prepare('UPDATE cases SET deleted_at = ?, rem_next_at = NULL WHERE id = ?').run(nowIso(), id);
    cancelPending(`case:${id}:`);
    logActivity(req, 'case', id, 'delete', 'Vorgang gelöscht');
    emit(['cases']);
    return { ok: true };
  });

  app.post('/api/cases/:id/restore', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const cur = getCase(id);
    if (!cur) throw notFound();
    const def = defOf(cur.type_id, cur.type_version);
    const closed = def.statuses.find((s) => s.key === cur.status)?.kind === 'closed';
    db()
      .prepare('UPDATE cases SET deleted_at = NULL, rem_next_at = ? WHERE id = ?')
      .run(cur.rem_enabled && !closed ? nextReminderAt(cur.rem_interval) : null, id);
    emit(['cases']);
    return caseDto(getCase(id)!);
  });
}

/** Scheduler: fällige Erinnerungen offener Vorgänge versenden. Abgeschlossene werden nie erinnert. */
export function runCaseReminders(now = Date.now()) {
  const iso = new Date(now).toISOString();
  const rows = db()
    .prepare(
      `SELECT * FROM cases WHERE deleted_at IS NULL AND rem_enabled = 1 AND rem_next_at IS NOT NULL AND rem_next_at <= ?
       AND (rem_paused_until IS NULL OR rem_paused_until <= ?)`,
    )
    .all(iso, iso) as CaseRow[];
  for (const r of rows) {
    const def = defOf(r.type_id, r.type_version);
    const st = def.statuses.find((s) => s.key === r.status);
    if (!st || st.kind === 'closed' || r.rem_count >= r.rem_max) {
      db().prepare('UPDATE cases SET rem_next_at = NULL WHERE id = ?').run(r.id);
      continue;
    }
    const n = r.rem_count + 1;
    for (const u of reminderTargets(r)) {
      notify({
        userId: u,
        type: 'case_reminder',
        title: `Erinnerung: ${def.name} offen`,
        body: `${r.title}${r.deadline ? ` · Frist ${r.deadline.split('-').reverse().join('.')}` : ''} · Status: ${st.label}`,
        reduced: { title: `Erinnerung: ${def.name} offen`, body: `Status: ${st.label}` },
        link: `/buero/${r.id}`,
        dedupe: `case:${r.id}:rem:${n}`,
      });
    }
    db()
      .prepare('UPDATE cases SET rem_count = ?, rem_next_at = ? WHERE id = ?')
      .run(n, n >= r.rem_max ? null : new Date(now + r.rem_interval * 3600000).toISOString(), r.id);
    logActivity(null, 'case', r.id, 'reminded', `Erinnerung ${n}/${r.rem_max} versendet`, undefined, null);
  }
  if (rows.length) emitCases();
}

function emitCases() {
  emit(['cases']);
}

export { zDef, recipients };
