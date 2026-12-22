import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { logActivity, activityFor } from '../lib/activity';
import { memberIds, memberName } from '../lib/auth';
import { assertFile, setFilePrivacy } from '../lib/files';
import {
  actor,
  auth,
  badRequest,
  canSeePrivate,
  conflict,
  forbidden,
  idParam,
  notFound,
  parse,
  requireSensitive,
  zDate,
  zId,
  zRule,
  zTime,
} from '../lib/http';
import { partnerDid, taskAssigned } from '../services/activity';
import { doneParts, getTaskRow, spawnNext, taskDto, unspawn, type TaskRow } from '../services/tasks';
import { cancelPending, notify } from '../services/notify';
import { householdTz } from '../lib/settings';
import { addDays, fmtDate, todayIn } from '@shared/dates';
import { validateRule } from '@shared/recurrence';

const zAssignee = z.union([zId, z.literal('both'), z.null()]);
const zRepeat = z
  .object({
    rule: zRule,
    basis: z.enum(['schedule', 'completion']).default('schedule'),
    rotation: z.array(zId).max(4).nullable().optional(),
  })
  .nullable();

const zTaskFields = z.object({
  title: z.string().trim().min(1, 'Titel fehlt').max(200),
  description: z.string().max(5000).optional(),
  category: z.string().trim().max(60).nullable().optional(),
  priority: z.number().int().min(0).max(3).optional(),
  dueDate: zDate.nullable().optional(),
  dueTime: zTime.nullable().optional(),
  assignee: zAssignee.optional(),
  visibility: z.enum(['shared', 'private']).optional(),
  photo: z.string().max(64).nullable().optional(),
  remind: z.boolean().optional(),
  subtasks: z.array(z.object({ id: zId.optional(), title: z.string().trim().min(1).max(200), done: z.boolean().optional() })).max(50).optional(),
  repeat: zRepeat.optional(),
  needPhoto: z.boolean().optional(),
  needNote: z.boolean().optional(),
  afterTask: zId.nullable().optional(),
});

/** Nachweis beim Abhaken: kurze Notiz und/oder Foto (Datei-ID aus /api/files) */
const zProof = z.object({
  note: z.string().trim().max(500).nullable().optional(),
  photo: z.string().max(64).nullable().optional(),
  file: z.string().max(64).nullable().optional(),
  /** gemeinsame Aufgabe: nur den eigenen Teil („me“) oder für beide abhaken (Standard) */
  scope: z.enum(['me', 'both']).optional(),
});

/** „Erst nach …“ prüfen: Aufgabe gibt es, ist sichtbar, kein Kreis (A nach B nach A) */
function checkAfter(req: FastifyRequest, id: string, after: string | null | undefined) {
  if (!after) return;
  if (after === id) throw badRequest('Eine Aufgabe kann nicht auf sich selbst warten');
  let cur: string | null = after;
  for (let i = 0; cur && i < 30; i++) {
    const r = getTaskRow(cur);
    if (!r || r.deleted_at || (i === 0 && !visible(req, r))) throw badRequest('Aufgabe zum Abwarten nicht gefunden');
    if (r.after_task === id) throw badRequest('Die Aufgaben würden aufeinander warten');
    cur = r.after_task ?? null;
  }
}

/** Aufgaben, die auf diese gewartet haben: jetzt dran → Hinweis an die Zuständigen */
function releaseWaiting(done: TaskRow, by: string | null) {
  const waiting = db().prepare("SELECT * FROM tasks WHERE after_task = ? AND status = 'open' AND deleted_at IS NULL").all(done.id) as TaskRow[];
  for (const w of waiting) {
    const to = w.assignee === 'both' || !w.assignee ? memberIds() : [w.assignee];
    for (const uid of to) {
      if (uid === by) continue;
      if (w.visibility === 'private' && uid !== w.owner_id) continue;
      notify({
        userId: uid,
        type: 'task',
        title: `Jetzt dran: ${w.title}`,
        body: `„${done.visibility === 'private' ? 'Vorherige Aufgabe' : done.title}“ ist erledigt`,
        link: `/aufgaben?t=${w.id}`,
        dedupe: `after:${w.id}:${done.id}:${done.done_at ?? ''}`,
        reduced: { title: 'Aufgabe ist jetzt dran', body: '' },
      });
    }
  }
}

function visible(req: FastifyRequest, r: TaskRow) {
  return r.visibility !== 'private' || canSeePrivate(req, r.owner_id);
}

function loadVisible(req: FastifyRequest, id: string): TaskRow {
  auth(req);
  const r = getTaskRow(id);
  if (!r || r.deleted_at) throw notFound('Aufgabe nicht gefunden');
  if (!visible(req, r)) throw notFound('Aufgabe nicht gefunden');
  return r;
}

function checkAssignee(a: string | null | undefined) {
  if (a && a !== 'both' && !memberIds().includes(a)) throw badRequest('Unbekannte Person');
}

function replaceSubtasks(taskId: string, list: Array<{ id?: string; title: string; done?: boolean }>) {
  db().prepare('DELETE FROM subtasks WHERE task_id = ?').run(taskId);
  list.forEach((s, i) =>
    db()
      .prepare('INSERT INTO subtasks (id, task_id, title, done, sort) VALUES (?, ?, ?, ?, ?)')
      .run(s.id && /^[A-Za-z0-9_-]{6,64}$/.test(s.id) ? s.id : uuid(), taskId, s.title, s.done ? 1 : 0, i),
  );
}

function upsertSeries(seriesId: string | null, repeat: NonNullable<z.infer<typeof zRepeat>>): string {
  const err = validateRule(repeat.rule);
  if (err) throw badRequest(err);
  const rotation = repeat.rotation?.filter((u) => memberIds().includes(u)) ?? null;
  if (seriesId) {
    db()
      .prepare('UPDATE task_series SET rule = ?, basis = ?, rotation = ?, active = 1 WHERE id = ?')
      .run(JSON.stringify(repeat.rule), repeat.basis, rotation?.length ? JSON.stringify(rotation) : null, seriesId);
    return seriesId;
  }
  const id = uuid();
  db()
    .prepare('INSERT INTO task_series (id, rule, basis, rotation, rotation_index, active, created_at) VALUES (?, ?, ?, ?, 0, 1, ?)')
    .run(id, JSON.stringify(repeat.rule), repeat.basis, rotation?.length ? JSON.stringify(rotation) : null, nowIso());
  return id;
}

export async function taskRoutes(app: FastifyInstance) {
  app.get('/api/tasks', async (req) => {
    auth(req);
    const q = parse(z.object({ doneDays: z.coerce.number().int().min(0).max(3650).default(30) }), req.query);
    const since = new Date(Date.now() - q.doneDays * 86400000).toISOString();
    const rows = db()
      .prepare(
        `SELECT * FROM tasks WHERE deleted_at IS NULL AND (status = 'open' OR done_at >= ?)
         ORDER BY status, CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date, due_time, priority DESC, created_at`,
      )
      .all(since) as TaskRow[];
    return rows.filter((r) => visible(req, r)).map(taskDto);
  });

  app.get('/api/tasks/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const r = loadVisible(req, id);
    return { task: taskDto(r), history: activityFor('task', id) };
  });

  app.post('/api/tasks', async (req) => {
    const a = auth(req);
    const b = parse(zTaskFields.extend({ id: zId.optional() }), req.body);
    const id = b.id ?? uuid();
    // Wiederholte Anlage mit derselben ID (Offline-Warteschlange) → vorhandene zurückgeben
    const existing = getTaskRow(id);
    if (existing) return taskDto(existing);
    checkAssignee(b.assignee);
    if (b.photo) assertFile(b.photo);
    checkAfter(req, id, b.afterTask);
    const owner = a.acting;
    if (b.visibility === 'private' && !owner) throw forbidden('Für private Aufgaben bitte eine Person auswählen', 'person_required');
    const now = nowIso();
    let due = b.dueDate ?? null;
    let assignee = b.assignee ?? null;
    tx(() => {
      let seriesId: string | null = null;
      if (b.repeat) {
        if (!due) due = b.repeat.rule.start;
        b.repeat.rule.start = b.repeat.rule.start || due;
        seriesId = upsertSeries(null, b.repeat);
        const rot = b.repeat.rotation?.filter((u) => memberIds().includes(u));
        if (rot && rot.length > 1 && !b.assignee) assignee = rot[0];
      }
      db()
        .prepare(
          `INSERT INTO tasks (id, title, description, category, priority, due_date, due_time, assignee, visibility, owner_id, photo_file,
            series_id, status, remind, created_by, created_at, updated_at, need_photo, need_note, after_task)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          b.title,
          b.description ?? '',
          b.category ?? null,
          b.priority ?? 0,
          due,
          b.dueTime ?? null,
          assignee,
          b.visibility ?? 'shared',
          owner,
          b.photo ?? null,
          seriesId,
          b.remind === false ? 0 : 1,
          owner,
          now,
          now,
          b.needPhoto ? 1 : 0,
          b.needNote ? 1 : 0,
          b.afterTask ?? null,
        );
      if (b.subtasks?.length) replaceSubtasks(id, b.subtasks);
      if (b.photo) setFilePrivacy(b.photo, owner, b.visibility === 'private');
      logActivity(req, 'task', id, 'create', `Aufgabe „${b.title}“ angelegt`);
    })();
    emit(['tasks']);
    taskAssigned(owner, { id, title: b.title, private: b.visibility === 'private' }, assignee);
    return taskDto(getTaskRow(id)!);
  });

  app.patch('/api/tasks/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(zTaskFields.partial().extend({ baseVersion: z.number().int().optional() }), req.body);
    const cur = loadVisible(req, id);
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version)
      throw conflict('Diese Aufgabe wurde inzwischen geändert', taskDto(cur));
    checkAssignee(b.assignee);
    if (b.photo) assertFile(b.photo);
    checkAfter(req, id, b.afterTask);
    if (b.visibility === 'private' && cur.visibility !== 'private' && !actor(req))
      throw forbidden('Für private Aufgaben bitte eine Person auswählen', 'person_required');
    if (cur.visibility === 'private') requireSensitive(req, 'private');
    const changes: string[] = [];
    tx(() => {
      const fields: Array<[string, unknown, string]> = [
        ['title', b.title, 'Titel'],
        ['description', b.description, 'Beschreibung'],
        ['category', b.category, 'Kategorie'],
        ['priority', b.priority, 'Priorität'],
        ['due_date', b.dueDate, 'Fälligkeit'],
        ['due_time', b.dueTime, 'Uhrzeit'],
        ['assignee', b.assignee, 'Zuständigkeit'],
        ['visibility', b.visibility, 'Sichtbarkeit'],
        ['photo_file', b.photo, 'Foto'],
        ['remind', b.remind === undefined ? undefined : b.remind ? 1 : 0, 'Erinnerung'],
        ['need_photo', b.needPhoto === undefined ? undefined : b.needPhoto ? 1 : 0, 'Foto beim Abhaken'],
        ['need_note', b.needNote === undefined ? undefined : b.needNote ? 1 : 0, 'Notiz beim Abhaken'],
        ['after_task', b.afterTask, 'Erst nach'],
      ];
      for (const [col, val, label] of fields) {
        if (val === undefined) continue;
        if ((cur as unknown as Record<string, unknown>)[col] === val) continue;
        db().prepare(`UPDATE tasks SET ${col} = ? WHERE id = ?`).run(val, id);
        changes.push(label);
      }
      if (b.visibility === 'private' && !cur.owner_id) db().prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run(actor(req), id);
      // neu vergeben → Ablehnung ist erledigt
      if (b.assignee !== undefined && b.assignee !== cur.assignee)
        db().prepare('UPDATE tasks SET declined_by = NULL, declined_at = NULL, decline_reason = NULL WHERE id = ?').run(id);
      if (b.subtasks) {
        replaceSubtasks(id, b.subtasks);
        changes.push('Teilaufgaben');
      }
      if (b.repeat !== undefined) {
        if (b.repeat === null) {
          if (cur.series_id) db().prepare('UPDATE task_series SET active = 0 WHERE id = ?').run(cur.series_id);
          db().prepare('UPDATE tasks SET series_id = NULL WHERE id = ?').run(id);
          changes.push('Wiederholung beendet');
        } else {
          if (!b.repeat.rule.start) b.repeat.rule.start = b.dueDate ?? cur.due_date ?? todayIn(householdTz());
          const sid = upsertSeries(cur.series_id, b.repeat);
          db().prepare('UPDATE tasks SET series_id = ? WHERE id = ?').run(sid, id);
          if (!cur.due_date && !b.dueDate) db().prepare('UPDATE tasks SET due_date = ? WHERE id = ?').run(b.repeat.rule.start, id);
          changes.push('Wiederholung');
        }
      }
      db().prepare('UPDATE tasks SET version = version + 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
      if (changes.length) logActivity(req, 'task', id, 'update', `Geändert: ${changes.join(', ')}`);
    })();
    const row = getTaskRow(id)!;
    if (row.photo_file) setFilePrivacy(row.photo_file, row.owner_id, row.visibility === 'private');
    emit(['tasks']);
    if (b.assignee !== undefined && b.assignee !== cur.assignee) taskAssigned(actor(req), { id, title: row.title, private: row.visibility === 'private' }, row.assignee, row.version);
    return taskDto(row);
  });

  /**
   * Ablehnen: Wer die Aufgabe bekommen hat, gibt sie zurück – an die Person, die sie angelegt hat, bzw. bei
   * „beide“ an die andere Person. Die bekommt einen Hinweis mit Grund.
   */
  app.post('/api/tasks/:id/decline', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ reason: z.string().trim().max(300).nullable().optional() }), req.body ?? {});
    const cur = loadVisible(req, id);
    const who = actor(req);
    if (!who) throw forbidden('Bitte auswählen, wer ablehnt', 'person_required');
    if (cur.status === 'done') throw badRequest('Aufgabe ist schon erledigt');
    if (cur.assignee !== who && cur.assignee !== 'both') throw forbidden('Ablehnen kann nur, wer die Aufgabe bekommen hat', 'not_assignee');
    const other = memberIds().find((m) => m !== who) ?? null;
    const back = cur.assignee === 'both' ? other : cur.created_by && cur.created_by !== who ? cur.created_by : other;
    const now = nowIso();
    tx(() => {
      db()
        .prepare('UPDATE tasks SET assignee = ?, declined_by = ?, declined_at = ?, decline_reason = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(back, who, now, b.reason || null, now, id);
      logActivity(req, 'task', id, 'update', `Abgelehnt von ${memberName(who)}${b.reason ? `: ${b.reason}` : ''}`);
    })();
    emit(['tasks']);
    if (back && back !== who && cur.visibility !== 'private')
      notify({
        userId: back,
        type: 'assigned',
        title: `${memberName(who)} hat eine Aufgabe abgelehnt`,
        body: `${cur.title}${b.reason ? ` – „${b.reason}“` : ''}`,
        reduced: { title: 'Aufgabe abgelehnt', body: 'In der App ansehen' },
        link: `/aufgaben?t=${id}`,
        dedupe: `declined:${id}:${now}`,
        force: true,
      });
    return taskDto(getTaskRow(id)!);
  });

  /**
   * Abhaken – optional mit Nachweis (Notiz/Foto). Verlangt die Aufgabe einen Nachweis, fehlt er aber → 400 proof_required.
   * Schon erledigt + Nachweis → Nachweis nachreichen (z. B. Foto nach dem schnellen Abhaken).
   */
  app.post('/api/tasks/:id/complete', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(zProof, req.body ?? {});
    const cur = loadVisible(req, id);
    const note = b.note?.trim() || null;
    const photo = b.photo || null;
    const file = b.file || null;
    if (photo) assertFile(photo);
    if (file) assertFile(file);
    const who = actor(req);
    const proofLine = [note ? `„${note}“` : '', photo ? 'mit Foto' : '', file ? 'mit Dokument' : ''].filter(Boolean).join(' · ');
    const proof = note || photo || file ? { proof: { note, photo, ...(file ? { file } : {}) } } : undefined;
    const keepPrivate = () => {
      for (const f of [photo, file]) if (f) setFilePrivacy(f, cur.owner_id, cur.visibility === 'private');
    };
    if (cur.status === 'done') {
      if (note || photo || file) {
        tx(() => {
          db()
            .prepare(
              'UPDATE tasks SET done_note = COALESCE(?, done_note), done_photo = COALESCE(?, done_photo), done_file = COALESCE(?, done_file), version = version + 1, updated_at = ? WHERE id = ?',
            )
            .run(note, photo, file, nowIso(), id);
          keepPrivate();
          logActivity(req, 'task', id, 'proof', `Nachweis ergänzt${who ? ` von ${memberName(who)}` : ''}: ${proofLine}`, proof);
        })();
        emit(['tasks']);
      }
      const done = getTaskRow(id)!;
      return { task: taskDto(done), next: done.spawned_task_id ? taskDto(getTaskRow(done.spawned_task_id)!) : null };
    }
    if ((cur.need_photo && !photo) || (cur.need_note && !note)) {
      const what = cur.need_photo && cur.need_note ? 'ein Foto und eine kurze Notiz' : cur.need_photo ? 'ein Foto' : 'eine kurze Notiz';
      throw badRequest(`Zum Abhaken bitte ${what} hinzufügen`, 'proof_required');
    }
    // Gemeinsame Aufgabe, nur der eigene Teil: bleibt offen, bis die andere Person ihren Teil auch abhakt
    const parts = doneParts(cur);
    if (cur.assignee === 'both' && b.scope === 'me' && who && !parts.some((p) => p.by !== who)) {
      tx(() => {
        const next = [...parts.filter((p) => p.by !== who), { by: who, at: nowIso() }];
        db()
          .prepare(
            'UPDATE tasks SET done_parts = ?, done_note = COALESCE(?, done_note), done_photo = COALESCE(?, done_photo), done_file = COALESCE(?, done_file), version = version + 1, updated_at = ? WHERE id = ?',
          )
          .run(JSON.stringify(next), note, photo, file, nowIso(), id);
        keepPrivate();
        logActivity(req, 'task', id, 'part', `Eigenen Teil erledigt: ${memberName(who)}${proofLine ? ` · ${proofLine}` : ''}`, proof);
      })();
      if (cur.visibility !== 'private') partnerDid(who, 'done', `${cur.title} (eigener Teil)`);
      emit(['tasks']);
      return { task: taskDto(getTaskRow(id)!), next: null, partial: true };
    }
    let next: TaskRow | null = null;
    tx(() => {
      db()
        .prepare(
          "UPDATE tasks SET status = 'done', done_at = ?, done_by = ?, done_note = COALESCE(?, done_note), done_photo = COALESCE(?, done_photo), done_file = COALESCE(?, done_file), done_parts = NULL, version = version + 1, updated_at = ? WHERE id = ? AND status = 'open'",
        )
        .run(nowIso(), who, note, photo, file, nowIso(), id);
      keepPrivate();
      const fresh = getTaskRow(id)!;
      next = spawnNext(fresh, who);
      if (fresh.source?.startsWith('waste:')) {
        const [, typeId, date] = fresh.source.split(':');
        db().prepare('INSERT OR IGNORE INTO waste_done (type_id, date, user_id, at) VALUES (?, ?, ?, ?)').run(typeId, date, who, nowIso());
      }
      const both = cur.assignee === 'both' && (b.scope === 'both' || parts.length > 0) ? ' (gemeinsam)' : '';
      logActivity(req, 'task', id, 'complete', `Erledigt${who ? ` von ${memberName(who)}` : ''}${both}${proofLine ? `: ${proofLine}` : ''}`, proof);
    })();
    cancelPending(`task:${id}:`);
    releaseWaiting(getTaskRow(id)!, who);
    if (cur.visibility !== 'private')
      partnerDid(
        who,
        cur.source?.startsWith('waste:') ? 'waste' : 'done',
        `${cur.title}${note ? ` („${note.slice(0, 80)}“)` : ''}${photo ? ' · mit Foto' : ''}${file ? ' · mit Dokument' : ''}`,
      );
    emit(next || cur.source ? ['tasks', 'waste'] : ['tasks']);
    const n = next as TaskRow | null;
    return { task: taskDto(getTaskRow(id)!), next: n ? taskDto(n) : null };
  });

  /** Aufschieben: neues Fälligkeitsdatum (Tage ab heute oder fester Tag), wird gezählt und protokolliert */
  app.post('/api/tasks/:id/postpone', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ days: z.number().int().min(1).max(366).optional(), to: zDate.optional(), baseVersion: z.number().int().optional() }), req.body ?? {});
    const cur = loadVisible(req, id);
    if (cur.status !== 'open') throw badRequest('Die Aufgabe ist schon erledigt');
    if (cur.visibility === 'private') requireSensitive(req, 'private');
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Diese Aufgabe wurde inzwischen geändert', taskDto(cur));
    const t0 = todayIn(householdTz());
    const to = b.to ?? addDays(t0, b.days ?? 1);
    if (to < t0) throw badRequest('Das Datum liegt in der Vergangenheit');
    if (to === cur.due_date) return taskDto(cur);
    if (cur.series_id && db().prepare('SELECT 1 FROM tasks WHERE series_id = ? AND due_date = ? AND id <> ? AND deleted_at IS NULL').get(cur.series_id, to, id))
      throw badRequest('An dem Tag steht diese Aufgabe schon an');
    const label = fmtDate(to, { weekday: true, short: true });
    tx(() => {
      db()
        .prepare('UPDATE tasks SET due_date = ?, postponed = postponed + 1, version = version + 1, updated_at = ? WHERE id = ?')
        .run(to, nowIso(), id);
      logActivity(req, 'task', id, 'postpone', `Aufgeschoben auf ${label}${cur.due_date ? ` (war ${fmtDate(cur.due_date, { weekday: true, short: true })})` : ''}`);
    })();
    // alte Erinnerungen dieses Termins fallen weg, die neuen kommen zum neuen Tag
    cancelPending(`task:${id}:`);
    emit(['tasks']);
    return taskDto(getTaskRow(id)!);
  });

  app.post('/api/tasks/:id/reopen', async (req) => {
    const { id } = parse(idParam, req.params);
    const cur = loadVisible(req, id);
    if (cur.status === 'open') {
      // Gemeinsame Aufgabe: eigenen Teil zurücknehmen
      const who = actor(req);
      const parts = doneParts(cur);
      if (who && parts.some((p) => p.by === who)) {
        tx(() => {
          const rest = parts.filter((p) => p.by !== who);
          db()
            .prepare('UPDATE tasks SET done_parts = ?, version = version + 1, updated_at = ? WHERE id = ?')
            .run(rest.length ? JSON.stringify(rest) : null, nowIso(), id);
          if (!rest.length) db().prepare('UPDATE tasks SET done_note = NULL, done_photo = NULL, done_file = NULL WHERE id = ?').run(id);
          logActivity(req, 'task', id, 'reopen', `Eigenen Teil zurückgenommen: ${memberName(who)}`);
        })();
        emit(['tasks']);
        return { task: taskDto(getTaskRow(id)!), removedNext: null };
      }
      return { task: taskDto(cur), removedNext: null };
    }
    let removed: string | null = null;
    tx(() => {
      removed = unspawn(cur);
      db()
        .prepare("UPDATE tasks SET status = 'open', done_at = NULL, done_by = NULL, done_note = NULL, done_photo = NULL, done_file = NULL, done_parts = NULL, version = version + 1, updated_at = ? WHERE id = ?")
        .run(nowIso(), id);
      if (cur.source?.startsWith('waste:')) {
        const [, typeId, date] = cur.source.split(':');
        db().prepare('DELETE FROM waste_done WHERE type_id = ? AND date = ?').run(typeId, date);
      }
      logActivity(req, 'task', id, 'reopen', 'Wieder geöffnet');
    })();
    emit(['tasks', 'waste']);
    return { task: taskDto(getTaskRow(id)!), removedNext: removed };
  });

  app.post('/api/tasks/:id/subtasks/:sid/toggle', async (req) => {
    const p = parse(z.object({ id: zId, sid: zId }), req.params);
    const cur = loadVisible(req, p.id);
    const s = db().prepare('SELECT done, title FROM subtasks WHERE id = ? AND task_id = ?').get(p.sid, p.id) as
      | { done: number; title: string }
      | undefined;
    if (!s) throw notFound();
    db().prepare('UPDATE subtasks SET done = ? WHERE id = ?').run(s.done ? 0 : 1, p.sid);
    db().prepare('UPDATE tasks SET version = version + 1, updated_at = ? WHERE id = ?').run(nowIso(), cur.id);
    emit(['tasks']);
    return taskDto(getTaskRow(cur.id)!);
  });

  app.delete('/api/tasks/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const q = parse(z.object({ series: z.enum(['0', '1']).optional() }), req.query);
    const cur = loadVisible(req, id);
    if (cur.visibility === 'private') requireSensitive(req, 'private');
    requireSensitive(req, 'delete');
    tx(() => {
      db().prepare('UPDATE tasks SET deleted_at = ?, version = version + 1 WHERE id = ?').run(nowIso(), id);
      if (q.series === '1' && cur.series_id) db().prepare('UPDATE task_series SET active = 0 WHERE id = ?').run(cur.series_id);
      logActivity(req, 'task', id, 'delete', `Aufgabe „${cur.title}“ gelöscht`);
    })();
    cancelPending(`task:${id}:`);
    emit(['tasks']);
    return { ok: true };
  });

  app.post('/api/tasks/:id/restore', async (req) => {
    const { id } = parse(idParam, req.params);
    const cur = getTaskRow(id);
    if (!cur || !visible(req, cur)) throw notFound();
    if (!cur.deleted_at) return taskDto(cur);
    tx(() => {
      // Kollision mit einer neuen Instanz derselben Serie vermeiden
      const clash =
        cur.series_id &&
        db().prepare('SELECT 1 FROM tasks WHERE series_id = ? AND due_date = ? AND deleted_at IS NULL AND id <> ?').get(cur.series_id, cur.due_date, id);
      if (clash) throw badRequest('Für diesen Tag gibt es schon eine Aufgabe dieser Serie');
      db().prepare('UPDATE tasks SET deleted_at = NULL, version = version + 1 WHERE id = ?').run(id);
      if (cur.series_id) db().prepare('UPDATE task_series SET active = 1 WHERE id = ?').run(cur.series_id);
      logActivity(req, 'task', id, 'restore', 'Wiederhergestellt');
    })();
    emit(['tasks']);
    return taskDto(getTaskRow(id)!);
  });

  /** Verlauf erledigter Aufgaben (für „Erledigt“-Ansicht mit älteren Einträgen) */
  app.get('/api/tasks-history', async (req) => {
    auth(req);
    const q = parse(z.object({ before: zDate.optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
    const before = q.before ? `${addDays(q.before, 1)}T00:00:00.000Z` : '9999';
    const rows = db()
      .prepare("SELECT * FROM tasks WHERE deleted_at IS NULL AND status = 'done' AND done_at < ? ORDER BY done_at DESC LIMIT ?")
      .all(before, q.limit) as TaskRow[];
    return rows.filter((r) => visible(req, r)).map(taskDto);
  });
}
