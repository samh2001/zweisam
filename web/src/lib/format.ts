/** Anzeigehilfen (deutsch, Zeitzone des Haushalts). */
import { fmtDate, relDay, todayIn, zonedParts, type DateStr } from '@shared/dates';
import { formatMoney, type Cents } from '@shared/money';

let tz = 'Europe/Berlin';
export function setTz(z: string) {
  tz = z;
}
export const householdTz = () => tz;
export const today = () => todayIn(tz);

export function timeOf(iso: string): string {
  return zonedParts(iso, tz).time;
}
export function dateOf(iso: string): DateStr {
  return zonedParts(iso, tz).date;
}

/** „heute 14:20“, „gestern 09:10“, „12. März 14:20“ */
export function when(iso: string): string {
  const d = dateOf(iso);
  const t = timeOf(iso);
  const rel = relDay(d, today());
  if (['heute', 'gestern', 'morgen'].includes(rel)) return `${rel} ${t}`;
  return `${fmtDate(d, { short: true })} ${t}`;
}

/** „vor 3 Min.“, „vor 2 Std.“ oder Datum */
export function ago(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 50) return 'gerade eben';
  if (s < 3600) return `vor ${Math.round(s / 60)} Min.`;
  if (s < 6 * 3600) return `vor ${Math.round(s / 3600)} Std.`;
  return when(iso);
}

/** Datum relativ: „heute“, „morgen“, „Freitag“, „12. März“ */
export function dayLabel(d: DateStr, opts: { weekday?: boolean } = {}): string {
  const r = relDay(d, today());
  if (['heute', 'morgen', 'übermorgen', 'gestern'].includes(r)) return r[0].toUpperCase() + r.slice(1);
  const n = Math.abs((Date.parse(d) - Date.parse(today())) / 86400000);
  if (n < 7 && !r.startsWith('vor')) return r;
  return fmtDate(d, { weekday: opts.weekday, short: true });
}

export const money = (c: Cents, sign = false) => formatMoney(c, { sign });

/** Passendes Emoji zur Tageszeit */
export function greetingEmoji(): string {
  const h = zonedParts(Date.now(), tz).hh;
  if (h < 5) return '🌙';
  if (h < 11) return '☀️';
  if (h < 14) return '🍝';
  if (h < 18) return '🌤️';
  return '🌆';
}

export function greeting(): string {
  const h = zonedParts(Date.now(), tz).hh;
  if (h < 5) return 'Gute Nacht';
  if (h < 11) return 'Guten Morgen';
  if (h < 14) return 'Mahlzeit';
  if (h < 18) return 'Hallo';
  return 'Guten Abend';
}

export function initials(name: string): string {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? '') + (p.length > 1 ? (p[p.length - 1][0] ?? '') : '')).toUpperCase() || '?';
}

export function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2).replace('.', ',')} GB`;
}
