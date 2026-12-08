/** Müllkalender: Abholtermine aus Regeln, Einzelterminen, Ausnahmen und Feiertagsverschiebung berechnen. */
import { addDays, diffDays, isoWeekday, startOfWeek, type DateStr } from './dates';
import { holidayName } from './holidays';
import { occurrences, type Rule } from './recurrence';

export interface WasteType {
  id: string;
  name: string;
  color: string;
  icon: string;
  active: boolean;
  sort: number;
}

export interface WasteSchedule {
  id: string;
  typeId: string;
  /** Regel (wöchentlich, alle X Wochen, monatlich …) – oder null, wenn nur Einzeltermine */
  rule: Rule | null;
  /** zusätzliche Einzeltermine (auch aus Kalenderimport) */
  dates: DateStr[];
}

export interface WasteException {
  id: string;
  /** null = gilt für alle Müllarten an diesem Tag */
  typeId: string | null;
  /** ursprünglicher Abholtag (bei skip/move) bzw. Sondertermin (bei extra) */
  date: DateStr;
  kind: 'skip' | 'move' | 'extra';
  to?: DateStr | null;
  note?: string | null;
}

export interface HolidayShift {
  enabled: boolean;
  /** Bundesland für Landesfeiertage */
  state: string | null;
  /** 'week': jede Abholung ab einem Feiertag in derselben Woche rückt einen Tag nach hinten; 'day': nur am Feiertag selbst */
  mode: 'week' | 'day';
}

export interface Pickup {
  date: DateStr;
  typeId: string;
  /** ursprünglicher Termin, wenn verschoben */
  original?: DateStr;
  reason?: 'holiday' | 'moved' | 'extra';
  holiday?: string;
  note?: string;
}

function holidayShiftDays(d: DateStr, shift: HolidayShift): { days: number; name?: string } {
  if (!shift.enabled) return { days: 0 };
  if (shift.mode === 'day') {
    let days = 0;
    let name: string | undefined;
    let cur = d;
    while (days < 3) {
      const h = holidayName(cur, shift.state);
      if (!h && isoWeekday(cur) !== 7) break;
      name = name ?? h ?? undefined;
      days++;
      cur = addDays(cur, 1);
    }
    return { days, name };
  }
  // 'week': Feiertage Mo–Fr dieser Woche bis einschließlich Abholtag
  const mon = startOfWeek(d);
  let days = 0;
  let name: string | undefined;
  for (let i = 0; i <= diffDays(mon, d) && i < 5; i++) {
    const day = addDays(mon, i);
    const h = holidayName(day, shift.state);
    if (h) {
      days++;
      name = name ?? h;
    }
  }
  let target = addDays(d, days);
  if (days && isoWeekday(target) === 7) target = addDays(target, 1);
  return { days: diffDays(d, target), name };
}

export function computePickups(
  input: { schedules: WasteSchedule[]; exceptions: WasteException[]; shift: HolidayShift; activeTypes?: Set<string> },
  from: DateStr,
  to: DateStr,
): Pickup[] {
  const margin = 21;
  const wFrom = addDays(from, -margin);
  const wTo = addDays(to, margin);
  const base = new Map<string, { date: DateStr; typeId: string }>();
  for (const s of input.schedules) {
    if (input.activeTypes && !input.activeTypes.has(s.typeId)) continue;
    const dates = new Set<DateStr>();
    if (s.rule) for (const d of occurrences(s.rule, wFrom, wTo, 2000)) dates.add(d);
    for (const d of s.dates || []) if (d >= wFrom && d <= wTo) dates.add(d);
    for (const d of dates) base.set(`${s.typeId}|${d}`, { date: d, typeId: s.typeId });
  }

  const excFor = (typeId: string, date: DateStr) =>
    input.exceptions.find((e) => e.kind !== 'extra' && e.date === date && e.typeId === typeId) ??
    input.exceptions.find((e) => e.kind !== 'extra' && e.date === date && e.typeId === null);

  const result = new Map<string, Pickup>();
  for (const b of base.values()) {
    const exc = excFor(b.typeId, b.date);
    if (exc?.kind === 'skip') continue;
    if (exc?.kind === 'move' && exc.to) {
      result.set(`${b.typeId}|${exc.to}`, {
        date: exc.to,
        typeId: b.typeId,
        original: b.date,
        reason: 'moved',
        note: exc.note ?? undefined,
      });
      continue;
    }
    const sh = holidayShiftDays(b.date, input.shift);
    if (sh.days > 0) {
      const d = addDays(b.date, sh.days);
      result.set(`${b.typeId}|${d}`, { date: d, typeId: b.typeId, original: b.date, reason: 'holiday', holiday: sh.name });
    } else if (!result.has(`${b.typeId}|${b.date}`)) {
      result.set(`${b.typeId}|${b.date}`, { date: b.date, typeId: b.typeId });
    }
  }
  for (const e of input.exceptions) {
    if (e.kind !== 'extra' || !e.typeId) continue;
    if (input.activeTypes && !input.activeTypes.has(e.typeId)) continue;
    result.set(`${e.typeId}|${e.date}`, { date: e.date, typeId: e.typeId, reason: 'extra', note: e.note ?? undefined });
  }
  return [...result.values()]
    .filter((p) => p.date >= from && p.date <= to)
    .sort((a, b) => (a.date === b.date ? a.typeId.localeCompare(b.typeId) : a.date < b.date ? -1 : 1));
}

/** Vorlagen für die Einrichtung */
export const WASTE_PRESETS: Array<{ name: string; color: string; icon: string; keywords: string[] }> = [
  { name: 'Restmüll', color: '#5b6472', icon: 'trash-2', keywords: ['rest', 'hausmüll', 'grau', 'schwarz'] },
  { name: 'Biomüll', color: '#6b8e3a', icon: 'leaf', keywords: ['bio', 'grün', 'kompost', 'organ'] },
  { name: 'Papier', color: '#3d74c5', icon: 'newspaper', keywords: ['papier', 'pappe', 'blau', 'karton', 'ppk'] },
  { name: 'Gelber Sack', color: '#e0b000', icon: 'recycle', keywords: ['gelb', 'wertstoff', 'verpackung', 'lvp', 'gelbe'] },
  { name: 'Glas', color: '#2f9e8f', icon: 'wine', keywords: ['glas'] },
  { name: 'Sperrmüll', color: '#9a6b4f', icon: 'sofa', keywords: ['sperr'] },
  { name: 'Grünschnitt', color: '#3f8f5a', icon: 'trees', keywords: ['grünschnitt', 'garten', 'baum', 'weihnachtsbaum'] },
];

/** Ordnet einen Kalendertitel (ICS-Import) einer Müllart zu. */
export function matchWasteType(summary: string, types: Array<{ id: string; name: string }>): string | null {
  const s = summary.toLowerCase();
  for (const t of types) if (s.includes(t.name.toLowerCase())) return t.id;
  for (const p of WASTE_PRESETS) {
    if (p.keywords.some((k) => s.includes(k))) {
      const t = types.find((x) => x.name.toLowerCase() === p.name.toLowerCase());
      if (t) return t.id;
      const t2 = types.find((x) => p.keywords.some((k) => x.name.toLowerCase().includes(k)));
      if (t2) return t2.id;
    }
  }
  return null;
}
