/**
 * Wiederholungsregeln für Aufgaben, Müllabholungen, Fixkosten und lokale Termine.
 * Gerechnet wird ausschließlich mit Kalendertagen (DateStr) – Uhrzeiten hängen die Module an.
 */
import {
  addDays,
  addMonths,
  daysInMonth,
  diffDays,
  isoWeekday,
  parseDate,
  startOfWeek,
  toDateStr,
  WEEKDAYS_SHORT,
  WEEKDAYS_LONG,
  MONTHS_LONG,
  type DateStr,
} from './dates';

export type Freq = 'day' | 'week' | 'month' | 'year';

export interface Rule {
  freq: Freq;
  /** alle n Tage/Wochen/Monate/Jahre (≥ 1) */
  interval: number;
  /** nur bei 'week': ISO-Wochentage 1–7; leer = Wochentag des Starts */
  weekdays?: number[];
  /** nur bei 'month': 'day' = Tag des Monats wie Start, 'nth' = n-ter Wochentag */
  monthMode?: 'day' | 'nth';
  /** bei monthMode 'nth': 1–4 oder -1 (= letzter) */
  nth?: number;
  /** bei monthMode 'nth': ISO-Wochentag */
  nthWeekday?: number;
  /** erster möglicher Termin (Anker) */
  start: DateStr;
  until?: DateStr | null;
  count?: number | null;
}

/** n-ter Wochentag eines Monats (nth = -1 → letzter). null, wenn es ihn nicht gibt (z. B. 5. Montag). */
export function nthWeekdayOfMonth(y: number, m: number, weekday: number, nth: number): DateStr | null {
  if (nth === -1) {
    const last = toDateStr(y, m, daysInMonth(y, m));
    const back = (isoWeekday(last) - weekday + 7) % 7;
    return addDays(last, -back);
  }
  const first = toDateStr(y, m, 1);
  const fwd = (weekday - isoWeekday(first) + 7) % 7;
  const d = addDays(first, fwd + (nth - 1) * 7);
  return parseDate(d).m === m ? d : null;
}

/**
 * Alle Termine im Bereich [from, to] (beide inklusive), höchstens `limit`.
 * `count` zählt ab dem Start, auch wenn `from` später liegt.
 */
export function occurrences(rule: Rule, from: DateStr, to: DateStr, limit = 1000): DateStr[] {
  const out: DateStr[] = [];
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  const end = rule.until && rule.until < to ? rule.until : to;
  if (end < rule.start) return out;
  let counted = 0;
  const maxCount = rule.count && rule.count > 0 ? rule.count : Infinity;
  const push = (d: DateStr): boolean => {
    if (d < rule.start) return true;
    if (d > end) return false;
    counted++;
    if (counted > maxCount) return false;
    if (d >= from) out.push(d);
    return out.length < limit;
  };

  // Sicherheitsgrenze gegen Endlosschleifen
  let guard = 0;
  const MAX_ITER = 20000;

  switch (rule.freq) {
    case 'day': {
      // Bei großem Abstand ohne count direkt zum Bereichsanfang springen
      let d = rule.start;
      if (maxCount === Infinity && from > rule.start) {
        const skip = Math.floor(diffDays(rule.start, from) / interval) * interval;
        d = addDays(rule.start, skip);
      }
      while (d <= end && guard++ < MAX_ITER) {
        if (!push(d)) break;
        d = addDays(d, interval);
      }
      break;
    }
    case 'week': {
      const days = (rule.weekdays && rule.weekdays.length ? [...new Set(rule.weekdays)] : [isoWeekday(rule.start)]).sort(
        (a, b) => a - b,
      );
      let week = startOfWeek(rule.start);
      if (maxCount === Infinity && from > rule.start) {
        const weeks = Math.floor(diffDays(week, startOfWeek(from)) / 7);
        week = addDays(week, Math.floor(weeks / interval) * interval * 7);
      }
      outer: while (week <= end && guard++ < MAX_ITER) {
        for (const wd of days) {
          const d = addDays(week, wd - 1);
          if (!push(d)) break outer;
        }
        week = addDays(week, interval * 7);
      }
      break;
    }
    case 'month': {
      const s = parseDate(rule.start);
      let i = 0;
      if (maxCount === Infinity && from > rule.start) {
        const f = parseDate(from);
        const months = (f.y - s.y) * 12 + (f.m - s.m) - 1;
        if (months > 0) i = Math.floor(months / interval) * interval;
      }
      while (guard++ < MAX_ITER) {
        const base = addMonths(toDateStr(s.y, s.m, 1), i);
        const b = parseDate(base);
        let d: DateStr | null;
        if (rule.monthMode === 'nth') {
          d = nthWeekdayOfMonth(b.y, b.m, rule.nthWeekday ?? isoWeekday(rule.start), rule.nth ?? 1);
        } else {
          d = toDateStr(b.y, b.m, Math.min(s.d, daysInMonth(b.y, b.m)));
        }
        if (base > end) break;
        if (d && !push(d)) break;
        i += interval;
      }
      break;
    }
    case 'year': {
      const s = parseDate(rule.start);
      let y = s.y;
      if (maxCount === Infinity && from > rule.start) {
        const fy = parseDate(from).y - 1;
        if (fy > y) y = s.y + Math.floor((fy - s.y) / interval) * interval;
      }
      while (guard++ < MAX_ITER) {
        const d = toDateStr(y, s.m, Math.min(s.d, daysInMonth(y, s.m)));
        if (d > end) break;
        if (!push(d)) break;
        y += interval;
      }
      break;
    }
  }
  return out;
}

/** Erster Termin strikt nach `after` (oder ab `after`, wenn inclusive). */
export function nextOccurrence(rule: Rule, after: DateStr, inclusive = false): DateStr | null {
  const from = inclusive ? after : addDays(after, 1);
  // Suchfenster schrittweise vergrößern (Jahresregeln mit großem Intervall)
  for (const span of [62, 400, 3700, 40000]) {
    const list = occurrences(rule, from, addDays(from, span), 1);
    if (list.length) return list[0];
  }
  return null;
}

/** Nächster Termin, gerechnet ab einem Erledigungsdatum („alle 2 Wochen nach Erledigung“). */
export function nextFromCompletion(rule: Rule, completed: DateStr): DateStr {
  const n = Math.max(1, rule.interval || 1);
  switch (rule.freq) {
    case 'day':
      return addDays(completed, n);
    case 'week':
      return addDays(completed, n * 7);
    case 'month':
      return addMonths(completed, n);
    case 'year':
      return addMonths(completed, n * 12);
  }
}

export function validateRule(rule: Rule): string | null {
  if (!rule || !['day', 'week', 'month', 'year'].includes(rule.freq)) return 'Ungültige Wiederholung';
  if (!(rule.interval >= 1 && rule.interval <= 365)) return 'Intervall muss zwischen 1 und 365 liegen';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rule.start)) return 'Startdatum fehlt';
  if (rule.weekdays && rule.weekdays.some((w) => w < 1 || w > 7)) return 'Ungültiger Wochentag';
  if (rule.until && rule.until < rule.start) return 'Ende liegt vor dem Start';
  return null;
}

const NTH = { 1: 'ersten', 2: 'zweiten', 3: 'dritten', 4: 'vierten', [-1]: 'letzten' } as Record<number, string>;

/** Kurzbeschreibung auf Deutsch, z. B. „alle 2 Wochen Mo, Do“. */
export function describeRule(rule: Rule): string {
  const n = Math.max(1, rule.interval || 1);
  let s = '';
  switch (rule.freq) {
    case 'day':
      s = n === 1 ? 'täglich' : `alle ${n} Tage`;
      break;
    case 'week': {
      const days = (rule.weekdays?.length ? [...rule.weekdays].sort() : [isoWeekday(rule.start)]).map(
        (d) => WEEKDAYS_SHORT[d - 1],
      );
      s = n === 1 ? 'wöchentlich' : `alle ${n} Wochen`;
      if (days.length === 1) s = n === 1 ? `jeden ${WEEKDAYS_LONG[(rule.weekdays?.[0] ?? isoWeekday(rule.start)) - 1]}` : `${s} ${days[0]}`;
      else s += ` ${days.join(', ')}`;
      break;
    }
    case 'month':
      s = n === 1 ? 'monatlich' : `alle ${n} Monate`;
      if (rule.monthMode === 'nth')
        s += ` am ${NTH[rule.nth ?? 1] ?? ''} ${WEEKDAYS_LONG[(rule.nthWeekday ?? isoWeekday(rule.start)) - 1]}`;
      else s += ` am ${parseDate(rule.start).d}.`;
      break;
    case 'year': {
      const p = parseDate(rule.start);
      s = n === 1 ? `jährlich am ${p.d}. ${MONTHS_LONG[p.m - 1]}` : `alle ${n} Jahre`;
      break;
    }
  }
  if (rule.until) {
    const u = parseDate(rule.until);
    s += ` bis ${u.d}.${u.m}.${u.y}`;
  } else if (rule.count) s += `, ${rule.count}×`;
  return s;
}
