/** Gesetzliche Feiertage in Deutschland (bundesweit + je Bundesland). */
import { addDays, toDateStr, type DateStr } from './dates';

export const STATES: Record<string, string> = {
  BW: 'Baden-Württemberg',
  BY: 'Bayern',
  BE: 'Berlin',
  BB: 'Brandenburg',
  HB: 'Bremen',
  HH: 'Hamburg',
  HE: 'Hessen',
  MV: 'Mecklenburg-Vorpommern',
  NI: 'Niedersachsen',
  NW: 'Nordrhein-Westfalen',
  RP: 'Rheinland-Pfalz',
  SL: 'Saarland',
  SN: 'Sachsen',
  ST: 'Sachsen-Anhalt',
  SH: 'Schleswig-Holstein',
  TH: 'Thüringen',
};

/** Ostersonntag (Gauß/Anonymer gregorianischer Algorithmus) */
export function easterSunday(year: number): DateStr {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toDateStr(year, month, day);
}

const cache = new Map<string, Map<DateStr, string>>();

export function holidays(year: number, state?: string | null): Map<DateStr, string> {
  const key = `${year}:${state ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const e = easterSunday(year);
  const list: Array<[DateStr, string, string[] | null]> = [
    [toDateStr(year, 1, 1), 'Neujahr', null],
    [toDateStr(year, 1, 6), 'Heilige Drei Könige', ['BW', 'BY', 'ST']],
    [toDateStr(year, 3, 8), 'Internationaler Frauentag', ['BE', 'MV']],
    [addDays(e, -2), 'Karfreitag', null],
    [addDays(e, 1), 'Ostermontag', null],
    [toDateStr(year, 5, 1), 'Tag der Arbeit', null],
    [addDays(e, 39), 'Christi Himmelfahrt', null],
    [addDays(e, 50), 'Pfingstmontag', null],
    [addDays(e, 60), 'Fronleichnam', ['BW', 'BY', 'HE', 'NW', 'RP', 'SL']],
    [toDateStr(year, 8, 15), 'Mariä Himmelfahrt', ['SL']],
    [toDateStr(year, 9, 20), 'Weltkindertag', ['TH']],
    [toDateStr(year, 10, 3), 'Tag der Deutschen Einheit', null],
    [toDateStr(year, 10, 31), 'Reformationstag', ['BB', 'MV', 'SN', 'ST', 'TH', 'HB', 'HH', 'NI', 'SH']],
    [toDateStr(year, 11, 1), 'Allerheiligen', ['BW', 'BY', 'NW', 'RP', 'SL']],
    [bussUndBettag(year), 'Buß- und Bettag', ['SN']],
    [toDateStr(year, 12, 25), '1. Weihnachtstag', null],
    [toDateStr(year, 12, 26), '2. Weihnachtstag', null],
  ];
  const map = new Map<DateStr, string>();
  for (const [d, name, states] of list) {
    if (!states || (state && states.includes(state))) map.set(d, name);
  }
  cache.set(key, map);
  return map;
}

function bussUndBettag(year: number): DateStr {
  // Mittwoch vor dem 23. November
  const nov23 = toDateStr(year, 11, 23);
  const wd = new Date(nov23 + 'T00:00:00Z').getUTCDay(); // 0 = So
  const back = (wd - 3 + 7) % 7 || 7;
  return addDays(nov23, -back);
}

export function holidayName(d: DateStr, state?: string | null): string | null {
  return holidays(Number(d.slice(0, 4)), state).get(d) ?? null;
}
