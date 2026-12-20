import { db, json, nowIso } from '../db/db';
import { uuid } from '../lib/crypto';
import { memberIds } from '../lib/auth';
import { fileInfo } from '../lib/files';
import { householdTz } from '../lib/settings';
import { maxDate, todayIn } from '@shared/dates';
import { nextFromCompletion, nextOccurrence, type Rule } from '@shared/recurrence';
import type { Assignee, Task, TaskSeries } from '@shared/types';

export interface TaskRow {
  id: string;
  title: string;
  description: string;
  category: string | null;
  priority: number;
  due_date: string | null;
  due_time: string | null;
  assignee: string | null;
  visibility: 'shared' | 'private';
  owner_id: string | null;
  photo_file: string | null;
  series_id: string | null;
  status: 'open' | 'done';
  done_at: string | null;
  done_by: string | null;
  remind: number;
  source: string | null;
  spawned_task_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  deleted_at: string | null;
  declined_by?: string | null;
  declined_at?: string | null;
  decline_reason?: string | null;
  done_note?: string | null;
  done_photo?: string | null;
  done_file?: string | null;
  done_parts?: string | null;
  need_photo?: number;
  need_note?: number;
  after_task?: string | null;
  postponed?: number;
}

interface SeriesRow {
  id: string;
  rule: string;
  basis: 'schedule' | 'completion';
  rotation: string | null;
  rotation_index: number;
  active: number;
}

export function seriesDto(s: SeriesRow | undefined): TaskSeries | null {
  if (!s) return null;
  return {
    id: s.id,
    rule: json<Rule>(s.rule, { freq: 'week', interval: 1, start: '2026-01-01' }),
    basis: s.basis,
    rotation: json<string[] | null>(s.rotation, null),
    active: !!s.active,
  };
}

export function taskDto(r: TaskRow): Task {
  const subs = db().prepare('SELECT id, title, done FROM subtasks WHERE task_id = ? ORDER BY sort, rowid').all(r.id) as Array<{
    id: string;
    title: string;
    done: number;
  }>;
  const series = r.series_id ? (db().prepare('SELECT * FROM task_series WHERE id = ?').get(r.series_id) as SeriesRow | undefined) : undefined;
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    category: r.category,
    priority: Math.max(0, Math.min(3, r.priority)) as Task['priority'],
    dueDate: r.due_date,
    dueTime: r.due_time,
    assignee: r.assignee as Assignee,
    visibility: r.visibility,
    ownerId: r.owner_id,
    photo: r.photo_file,
    series: seriesDto(series),
    status: r.status,
    doneAt: r.done_at,
    doneBy: r.done_by,
    subtasks: subs.map((s) => ({ id: s.id, title: s.title, done: !!s.done })),
    remind: !!r.remind,
    source: r.source,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
    declined: r.declined_by && r.declined_at ? { by: r.declined_by, at: r.declined_at, reason: r.decline_reason ?? null } : null,
    needPhoto: !!r.need_photo,
    needNote: !!r.need_note,
    doneNote: r.done_note ?? null,
    donePhoto: r.done_photo ?? null,
    doneFile: doneFileDto(r.done_file ?? null),
    doneParts: r.status === 'open' && r.assignee === 'both' ? doneParts(r) : [],
    after: afterDto(r.after_task ?? null),
    postponed: r.postponed ?? 0,
  };
}

/** Gemeinsame Aufgabe: wer seinen Teil schon abgehakt hat */
export function doneParts(r: TaskRow): Array<{ by: string; at: string }> {
  const ids = memberIds();
  return json<Array<{ by: string; at: string }>>(r.done_parts ?? null, []).filter((p) => ids.includes(p.by));
}

function doneFileDto(id: string | null): Task['doneFile'] {
  if (!id) return null;
  const f = fileInfo(id);
  return f ? { id, name: f.name ?? 'Dokument', mime: f.mime } : null;
}

/** „Erst nach …“: die Aufgabe, auf die gewartet wird (Privates ohne Titel) */
function afterDto(id: string | null): Task['after'] {
  if (!id) return null;
  const a = db().prepare('SELECT title, status, visibility, deleted_at FROM tasks WHERE id = ?').get(id) as
    | { title: string; status: string; visibility: string; deleted_at: string | null }
    | undefined;
  if (!a || a.deleted_at) return null;
  return { id, title: a.visibility === 'private' ? 'Private Aufgabe' : a.title, done: a.status === 'done' };
}

export function getTaskRow(id: string): TaskRow | undefined {
  return db().prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
}

/** Nächster Fälligkeitstag einer Serie nach Erledigung. */
export function nextDue(series: TaskSeries, current: string | null, completedOn: string): string | null {
  if (series.basis === 'completion') return nextFromCompletion(series.rule, completedOn);
  const after = current ? maxDate(current, completedOn) : completedOn;
  return nextOccurrence(series.rule, after);
}

/**
 * Nach Erledigung die nächste Instanz anlegen (genau eine; eindeutiger Index series_id+due_date verhindert Duplikate).
 * Gibt die neue Aufgabe zurück oder null.
 */
export function spawnNext(done: TaskRow, actor: string | null): TaskRow | null {
  if (!done.series_id) return null;
  const sRow = db().prepare('SELECT * FROM task_series WHERE id = ?').get(done.series_id) as SeriesRow | undefined;
  const series = seriesDto(sRow);
  if (!series || !series.active || !sRow) return null;
  // Bereits eine offene Instanz dieser Serie? Dann keine weitere.
  const open = db()
    .prepare("SELECT * FROM tasks WHERE series_id = ? AND status = 'open' AND deleted_at IS NULL AND id <> ?")
    .get(done.series_id, done.id) as TaskRow | undefined;
  if (open) return null;
  const today = todayIn(householdTz());
  const due = nextDue(series, done.due_date, today);
  if (!due) return null;
  if (series.rule.until && due > series.rule.until) return null;
  const existing = db()
    .prepare('SELECT * FROM tasks WHERE series_id = ? AND due_date = ? AND deleted_at IS NULL')
    .get(done.series_id, due) as TaskRow | undefined;
  if (existing) return existing.status === 'open' ? existing : null;

  let assignee = done.assignee;
  let rotationIndex = sRow.rotation_index;
  const rotation = (series.rotation || []).filter((u) => memberIds().includes(u));
  if (rotation.length > 1) {
    rotationIndex = (sRow.rotation_index + 1) % rotation.length;
    assignee = rotation[rotationIndex];
  }
  const id = uuid();
  const now = nowIso();
  db()
    .prepare(
      `INSERT INTO tasks (id, title, description, category, priority, due_date, due_time, assignee, visibility, owner_id, photo_file,
        series_id, status, remind, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
    )
    .run(
      id,
      done.title,
      done.description,
      done.category,
      done.priority,
      due,
      done.due_time,
      assignee,
      done.visibility,
      done.owner_id,
      done.photo_file,
      done.series_id,
      done.remind,
      actor,
      now,
      now,
    );
  // Teilaufgaben übernehmen (unerledigt)
  const subs = db().prepare('SELECT title, sort FROM subtasks WHERE task_id = ? ORDER BY sort, rowid').all(done.id) as Array<{
    title: string;
    sort: number;
  }>;
  for (const s of subs) db().prepare('INSERT INTO subtasks (id, task_id, title, done, sort) VALUES (?, ?, ?, 0, ?)').run(uuid(), id, s.title, s.sort);
  db().prepare('UPDATE tasks SET need_photo = ?, need_note = ? WHERE id = ?').run(done.need_photo ?? 0, done.need_note ?? 0, id);
  db().prepare('UPDATE task_series SET rotation_index = ? WHERE id = ?').run(rotationIndex, done.series_id);
  db().prepare('UPDATE tasks SET spawned_task_id = ? WHERE id = ?').run(id, done.id);
  return getTaskRow(id)!;
}

/** Rückgängig: automatisch erzeugte Folgeaufgabe entfernen, solange sie unverändert ist. */
export function unspawn(t: TaskRow): string | null {
  if (!t.spawned_task_id) return null;
  const next = getTaskRow(t.spawned_task_id);
  db().prepare('UPDATE tasks SET spawned_task_id = NULL WHERE id = ?').run(t.id);
  if (!next || next.deleted_at || next.status !== 'open' || next.version > 1) return null;
  db().prepare('DELETE FROM subtasks WHERE task_id = ?').run(next.id);
  db().prepare('DELETE FROM tasks WHERE id = ?').run(next.id);
  if (t.series_id) {
    const s = db().prepare('SELECT rotation, rotation_index FROM task_series WHERE id = ?').get(t.series_id) as
      | { rotation: string | null; rotation_index: number }
      | undefined;
    const rot = json<string[] | null>(s?.rotation, null);
    if (s && rot && rot.length > 1) {
      db().prepare('UPDATE task_series SET rotation_index = ? WHERE id = ?').run((s.rotation_index - 1 + rot.length) % rot.length, t.series_id);
    }
  }
  return next.id;
}

/** Wer ist für eine Aufgabe zuständig (für Erinnerungen)? */
export function responsibleUsers(assignee: string | null): string[] {
  const ids = memberIds();
  if (assignee && assignee !== 'both' && ids.includes(assignee)) return [assignee];
  return ids;
}
