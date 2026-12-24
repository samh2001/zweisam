/** Rauchen: Zeiträume, Texte und Auswertung (Server und Web). */
import { addDays, diffDays, startOfMonth, startOfWeek, addMonths, type DateStr } from './dates';
import type { SmokeDay, SmokeKind, SmokePeriod } from './types';

export const SMOKE_KINDS: Record<SmokeKind, { one: string; many: string; icon: string }> = {
  cig: { one: 'Zigarette', many: 'Zigaretten', icon: 'cigarette' },
  joint: { one: 'Joint', many: 'Joints', icon: 'cannabis' },
};

export const periodStart = (period: SmokePeriod, d: DateStr): DateStr => (period === 'day' ? d : period === 'week' ? startOfWeek(d) : startOfMonth(d));
/** erster Tag des nächsten (n = 1) bzw. vorigen (n = -1) Zeitraums */
export const shiftPeriod = (period: SmokePeriod, start: DateStr, n: number): DateStr =>
  period === 'day' ? addDays(start, n) : period === 'week' ? addDays(start, 7 * n) : startOfMonth(addMonths(start, n));

export const countOf = (d: { cig: number; joint: number }, kind: SmokeKind | 'all') => (kind === 'all' ? d.cig + d.joint : d[kind]);

/** Summe eines Zeitraums [from, to) */
export function sumDays(days: SmokeDay[], userId: string, from: DateStr, to: DateStr): { cig: number; joint: number } {
  const out = { cig: 0, joint: 0 };
  for (const d of days)
    if (d.userId === userId && d.date >= from && d.date < to) {
      out.cig += d.cig;
      out.joint += d.joint;
    }
  return out;
}

/** „Rauchfrei“, „Höchstens 5 Zigaretten am Tag“ */
export function smokeGoalTitle(g: { kind: SmokeKind | 'all'; max: number; period: SmokePeriod }): string {
  if (g.max === 0) return g.kind === 'all' ? 'Rauchfrei' : `Keine ${SMOKE_KINDS[g.kind].many}`;
  const what = g.kind === 'all' ? '×' : g.max === 1 ? SMOKE_KINDS[g.kind].one : SMOKE_KINDS[g.kind].many;
  return `Höchstens ${g.max}${g.kind === 'all' ? '' : ' '}${what} ${g.period === 'day' ? 'am Tag' : g.period === 'week' ? 'pro Woche' : 'im Monat'}`;
}

export function streakText(n: number, period: SmokePeriod): string {
  if (!n) return '';
  const unit = period === 'day' ? ['Tag', 'Tage'] : period === 'week' ? ['Woche', 'Wochen'] : ['Monat', 'Monate'];
  return `${n} ${n === 1 ? unit[0] : unit[1]} geschafft`;
}

/** Vergangene Zeit seit der letzten: „gerade eben“, „25 Min.“, „3 Std. 10 Min.“, „4 Tage“ */
export function sinceText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `${min} Min.`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} Std. ${min % 60} Min.` : `${h} Std.`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? 'Tag' : 'Tage'}`;
}

/** rauchfreie Tage in [from, to] – ab dem ersten Eintrag gezählt, der laufende Tag nur, wenn noch nichts war */
export function freeDays(days: SmokeDay[], userId: string, from: DateStr, to: DateStr, first: DateStr | undefined): number {
  const start = !first ? null : first > from ? first : from;
  if (!start || start > to) return 0;
  const smoked = new Set(days.filter((d) => d.userId === userId && d.date >= start && d.date <= to && d.cig + d.joint > 0).map((d) => d.date));
  return diffDays(start, to) + 1 - smoked.size;
}
