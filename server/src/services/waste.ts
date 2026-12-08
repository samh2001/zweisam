import { db, json } from '../db/db';
import { memberIds } from '../lib/auth';
import { getHousehold } from '../lib/settings';
import { addDays, type DateStr } from '@shared/dates';
import { computePickups, type Pickup, type WasteException, type WasteSchedule } from '@shared/waste';
import type { Rule } from '@shared/recurrence';
import type { Assignee, WasteTypeFull } from '@shared/types';

export interface WasteTypeRow {
  id: string;
  name: string;
  color: string;
  icon: string;
  active: number;
  sort: number;
  responsible: string;
  auto_task: number;
  reminders: string;
  created_at: string;
}

export function typeDto(r: WasteTypeRow): WasteTypeFull {
  return {
    id: r.id,
    name: r.name,
    color: r.color,
    icon: r.icon,
    active: !!r.active,
    sort: r.sort,
    responsible: json(r.responsible, { mode: 'none' as const, userId: null, order: [] as string[] }),
    autoTask: !!r.auto_task,
    reminders: json(r.reminders, { eve: true, day: false, custom: [] as Array<{ daysBefore: number; time: string }> }),
  };
}

export function loadWaste() {
  const types = (db().prepare('SELECT * FROM waste_types ORDER BY sort, name').all() as WasteTypeRow[]).map(typeDto);
  const schedules: WasteSchedule[] = (
    db().prepare('SELECT * FROM waste_schedules ORDER BY created_at').all() as Array<{ id: string; type_id: string; rule: string | null; dates: string }>
  ).map((s) => ({ id: s.id, typeId: s.type_id, rule: json<Rule | null>(s.rule, null), dates: json<string[]>(s.dates, []) }));
  const exceptions: WasteException[] = (
    db().prepare('SELECT * FROM waste_exceptions ORDER BY date').all() as Array<{
      id: string;
      type_id: string | null;
      date: string;
      kind: WasteException['kind'];
      to_date: string | null;
      note: string | null;
    }>
  ).map((e) => ({ id: e.id, typeId: e.type_id, date: e.date, kind: e.kind, to: e.to_date, note: e.note }));
  return { types, schedules, exceptions };
}

export function pickupsBetween(from: DateStr, to: DateStr, data = loadWaste()): Pickup[] {
  const active = new Set(data.types.filter((t) => t.active).map((t) => t.id));
  return computePickups({ schedules: data.schedules, exceptions: data.exceptions, shift: getHousehold().waste.shift, activeTypes: active }, from, to);
}

/** Zuständigkeit je Abholung (fest, beide, abwechselnd). Abwechselnd zählt Abholungen seit dem Anlegen der Müllart. */
export function responsibleFor(type: WasteTypeFull, date: DateStr, anchor: DateStr, data = loadWaste()): Assignee {
  const r = type.responsible;
  const ids = memberIds();
  if (r.mode === 'fixed' && r.userId && ids.includes(r.userId)) return r.userId;
  if (r.mode === 'both') return 'both';
  if (r.mode === 'rotate') {
    const order = (r.order?.length ? r.order : ids).filter((u) => ids.includes(u));
    if (!order.length) return null;
    const before = computePickups(
      { schedules: data.schedules.filter((s) => s.typeId === type.id), exceptions: data.exceptions, shift: getHousehold().waste.shift },
      anchor,
      addDays(date, -1),
    ).length;
    return order[before % order.length];
  }
  return null;
}

export function isDone(typeId: string, date: DateStr): boolean {
  return !!db().prepare('SELECT 1 FROM waste_done WHERE type_id = ? AND date = ?').get(typeId, date);
}

export function anchorOf(type: WasteTypeFull, data = loadWaste()): DateStr {
  const starts = data.schedules
    .filter((s) => s.typeId === type.id)
    .flatMap((s) => [s.rule?.start, ...(s.dates || [])])
    .filter(Boolean) as string[];
  return starts.sort()[0] ?? '2020-01-01';
}
