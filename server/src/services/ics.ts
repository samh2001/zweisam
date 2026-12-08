/** Kleiner iCalendar-Leser für Abfuhrkalender (VEVENT mit DTSTART, SUMMARY, optional RRULE/EXDATE). */
import { addDays, type DateStr } from '@shared/dates';
import { occurrences, type Rule } from '@shared/recurrence';

export interface IcsEntry {
  date: DateStr;
  summary: string;
}

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function icsDate(v: string): DateStr | null {
  const m = v.match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function unescape(s: string) {
  return s.replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim();
}

const BYDAY: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };

function ruleFrom(rrule: string, start: DateStr): Rule | null {
  const p = Object.fromEntries(rrule.split(';').map((kv) => kv.split('=') as [string, string]));
  const freq = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' }[p.FREQ] as Rule['freq'] | undefined;
  if (!freq) return null;
  const rule: Rule = { freq, interval: Number(p.INTERVAL || 1), start };
  if (p.UNTIL) rule.until = icsDate(p.UNTIL);
  if (p.COUNT) rule.count = Number(p.COUNT);
  if (p.BYDAY && freq === 'week') rule.weekdays = p.BYDAY.split(',').map((d: string) => BYDAY[d.slice(-2)]).filter(Boolean);
  if (p.BYDAY && freq === 'month') {
    const m = p.BYDAY.match(/^(-?\d)?([A-Z]{2})$/);
    if (m) {
      rule.monthMode = 'nth';
      rule.nth = Number(m[1] || 1);
      rule.nthWeekday = BYDAY[m[2]];
    }
  }
  return rule;
}

/** Liefert Einzeltermine im Bereich [from, from+horizon] – Serien werden aufgelöst. */
export function parseIcs(text: string, from: DateStr, horizonDays = 500): IcsEntry[] {
  const lines = unfold(text);
  const out: IcsEntry[] = [];
  let ev: Record<string, string[]> | null = null;
  const to = addDays(from, horizonDays);
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') ev = {};
    else if (line === 'END:VEVENT' && ev) {
      const start = icsDate(ev.DTSTART?.[0] ?? '');
      const summary = unescape(ev.SUMMARY?.[0] ?? '');
      if (start && summary) {
        const ex = new Set((ev.EXDATE ?? []).flatMap((v) => v.split(',')).map(icsDate).filter(Boolean) as string[]);
        const rule = ev.RRULE?.[0] ? ruleFrom(ev.RRULE[0], start) : null;
        const dates = rule ? occurrences(rule, from, to, 400) : start >= from && start <= to ? [start] : [];
        for (const d of dates) if (!ex.has(d)) out.push({ date: d, summary });
      }
      ev = null;
    } else if (ev) {
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      const name = line.slice(0, idx).split(';')[0].toUpperCase();
      (ev[name] ??= []).push(line.slice(idx + 1));
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.summary.localeCompare(b.summary)));
}
