/**
 * Datums- und Zeitzonenhelfer ohne Fremdbibliothek.
 * Kalendertage werden als 'YYYY-MM-DD' (DateStr) geführt und immer in UTC gerechnet,
 * damit Sommerzeit keine Tage verschiebt. Uhrzeiten sind 'HH:MM' in der Haushaltszeitzone.
 */
export type DateStr = string;

const pad = (n: number, l = 2) => String(n).padStart(l, '0');

export function isDateStr(s: unknown): s is DateStr {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

export function parseDate(d: DateStr): { y: number; m: number; d: number } {
  const [y, m, dd] = d.split('-').map(Number);
  return { y, m, d: dd };
}

export function toDateStr(y: number, m: number, d: number): DateStr {
  const t = new Date(Date.UTC(y, m - 1, d));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function dateToMs(d: DateStr): number {
  const p = parseDate(d);
  return Date.UTC(p.y, p.m - 1, p.d);
}

export function msToDate(ms: number): DateStr {
  const t = new Date(ms);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function addDays(d: DateStr, n: number): DateStr {
  return msToDate(dateToMs(d) + n * 86400000);
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Monate addieren; Tag wird auf Monatslänge begrenzt (31.01. + 1 Monat = 28./29.02.). */
export function addMonths(d: DateStr, n: number, keepDay?: number): DateStr {
  const p = parseDate(d);
  const idx = p.y * 12 + (p.m - 1) + n;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  const day = Math.min(keepDay ?? p.d, daysInMonth(y, m));
  return `${y}-${pad(m)}-${pad(day)}`;
}

/** Tage von a nach b (b - a). */
export function diffDays(a: DateStr, b: DateStr): number {
  return Math.round((dateToMs(b) - dateToMs(a)) / 86400000);
}

/** Nächster Termin eines jährlichen Datums ab t0 (29.2. → 28.2. in Nicht-Schaltjahren); nicht jährlich → unverändert */
export function nextAnnual(date: DateStr, yearly: boolean, t0: DateStr): DateStr {
  if (!yearly) return date;
  const o = parseDate(date);
  const y0 = parseDate(t0).y;
  for (const y of [y0, y0 + 1]) {
    const d = toDateStr(y, o.m, Math.min(o.d, daysInMonth(y, o.m)));
    if (d >= t0) return d;
  }
  return date;
}

/** ISO-Wochentag: 1 = Montag … 7 = Sonntag */
export function isoWeekday(d: DateStr): number {
  const w = new Date(dateToMs(d)).getUTCDay();
  return w === 0 ? 7 : w;
}

export function startOfWeek(d: DateStr): DateStr {
  return addDays(d, 1 - isoWeekday(d));
}

export function startOfMonth(d: DateStr): DateStr {
  const p = parseDate(d);
  return `${p.y}-${pad(p.m)}-01`;
}

export function endOfMonth(d: DateStr): DateStr {
  const p = parseDate(d);
  return `${p.y}-${pad(p.m)}-${pad(daysInMonth(p.y, p.m))}`;
}

export function maxDate(a: DateStr, b: DateStr) {
  return a > b ? a : b;
}
export function minDate(a: DateStr, b: DateStr) {
  return a < b ? a : b;
}

export function isoWeek(d: DateStr): number {
  const thursday = addDays(d, 4 - isoWeekday(d));
  const yearStart = `${thursday.slice(0, 4)}-01-01`;
  return Math.floor(diffDays(yearStart, thursday) / 7) + 1;
}

// ---------------------------------------------------------------- Zeitzonen

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    fmt(tz);
    return true;
  } catch {
    return false;
  }
}

/** Wandzeit-Bestandteile eines Zeitpunkts in einer Zeitzone. */
export function zonedParts(at: Date | number | string, tz: string) {
  const ms = typeof at === 'number' ? at : new Date(at).getTime();
  const parts: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(new Date(ms))) parts[p.type] = p.value;
  const y = Number(parts.year);
  const m = Number(parts.month);
  const d = Number(parts.day);
  const hh = Number(parts.hour) % 24;
  const mi = Number(parts.minute);
  const ss = Number(parts.second);
  return {
    date: `${y}-${pad(m)}-${pad(d)}` as DateStr,
    time: `${pad(hh)}:${pad(mi)}`,
    minutes: hh * 60 + mi,
    y,
    m,
    d,
    hh,
    mi,
    ss,
  };
}

/** Abstand der Zeitzone zu UTC in Millisekunden zum Zeitpunkt ms. */
export function tzOffsetMs(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mi, p.ss);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * Wandzeit (Datum + 'HH:MM') in einer Zeitzone → UTC-Zeitpunkt.
 * Nicht existierende Zeiten (Umstellung auf Sommerzeit) werden nach vorne geschoben;
 * doppelte Zeiten (Umstellung auf Winterzeit) ergeben eine der beiden gültigen Varianten.
 */
export function zonedToUtc(date: DateStr, time: string, tz: string): Date {
  const { y, m, d } = parseDate(date);
  const [hh, mi] = (time || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mi);
  const off1 = tzOffsetMs(guess - 0, tz);
  let ts = guess - off1;
  const off2 = tzOffsetMs(ts, tz);
  if (off2 !== off1) {
    const alt = guess - off2;
    // Erste gültige Variante wählen
    ts = zonedParts(alt, tz).time === `${pad(hh)}:${pad(mi)}` ? Math.min(alt, ts) : Math.max(alt, ts);
  }
  return new Date(ts);
}

export function todayIn(tz: string, now: Date | number = Date.now()): DateStr {
  return zonedParts(now, tz).date;
}

export function nowIn(tz: string, now: Date | number = Date.now()) {
  return zonedParts(now, tz);
}

export function parseTime(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}

export function minutesToTime(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** Ist die Uhrzeit (Minuten) in einem Zeitfenster [from, to), auch über Mitternacht? */
export function inWindow(minutes: number, from: string, to: string): boolean {
  const f = parseTime(from);
  const t = parseTime(to);
  if (f === t) return false;
  return f < t ? minutes >= f && minutes < t : minutes >= f || minutes < t;
}

// ---------------------------------------------------------------- Anzeige (deutsch)

export const WEEKDAYS_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const WEEKDAYS_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const MONTHS_LONG = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
];
export const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

export function fmtDate(d: DateStr, opts: { weekday?: boolean; year?: boolean; short?: boolean } = {}): string {
  const p = parseDate(d);
  const wd = opts.weekday ? `${(opts.short ? WEEKDAYS_SHORT : WEEKDAYS_LONG)[isoWeekday(d) - 1]}, ` : '';
  const mon = opts.short ? MONTHS_SHORT[p.m - 1] : MONTHS_LONG[p.m - 1];
  return `${wd}${p.d}. ${mon}${opts.year ? ` ${p.y}` : ''}`;
}

export function fmtDateNum(d: DateStr, year = true): string {
  const p = parseDate(d);
  return year ? `${pad(p.d)}.${pad(p.m)}.${p.y}` : `${pad(p.d)}.${pad(p.m)}.`;
}

/** „heute“, „morgen“, „übermorgen“, „gestern“, „in 5 Tagen“, „vor 3 Tagen“ */
export function relDay(d: DateStr, today: DateStr): string {
  const n = diffDays(today, d);
  if (n === 0) return 'heute';
  if (n === 1) return 'morgen';
  if (n === 2) return 'übermorgen';
  if (n === -1) return 'gestern';
  if (n === -2) return 'vorgestern';
  if (n > 0) return n < 7 ? WEEKDAYS_LONG[isoWeekday(d) - 1] : `in ${n} Tagen`;
  return `vor ${-n} Tagen`;
}
