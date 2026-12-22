/** Ziele: Fortschritt als Text/Prozent und wann erinnert wird. */
import { isoWeekday, parseDate, type DateStr } from './dates';
import type { LifeGoal } from './types';

/** 3 → „3“, 2.5 → „2,5“ */
export const goalNum = (n: number) => String(Math.round(n * 100) / 100).replace('.', ',');

/** „4 von 12 Büchern“ – null, wenn das Ziel nicht zählbar ist */
export function progressText(g: { target: number | null; unit: string | null; value: number }): string | null {
  if (!g.target) return null;
  return `${goalNum(g.value)} von ${goalNum(g.target)}${g.unit ? ` ${g.unit}` : ''}`;
}

export function goalPercent(g: Pick<LifeGoal, 'target' | 'value' | 'doneAt'>): number {
  if (g.doneAt) return 100;
  if (!g.target) return 0;
  return Math.max(0, Math.min(100, Math.round((g.value / g.target) * 100)));
}

/** Ist an diesem Tag eine Erinnerung dran? */
export function remindsOn(g: Pick<LifeGoal, 'remind' | 'remindDay'>, date: DateStr): boolean {
  if (g.remind === 'daily') return true;
  if (g.remind === 'weekly') return isoWeekday(date) === g.remindDay;
  if (g.remind === 'monthly') return parseDate(date).d === g.remindDay;
  return false;
}
