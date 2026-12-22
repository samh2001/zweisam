/** Finanzen: gemeinsame Abfragen und Helfer. */
import type { FinCategory, Goal, Receipt, Recurring, Tx } from '@shared/types';
import type { Cents } from '@shared/money';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';

export interface Owes {
  from: string;
  to: string;
  amount: Cents;
}
export interface Summary {
  hidden: boolean;
  month?: string;
  spent?: Cents;
  /** Gesamtbudget im Monat (null = keins) */
  total?: Cents | null;
  budgets?: Array<{ categoryId: string; name: string; color: string; budget: Cents; spent: Cents }>;
  net?: Record<string, Cents>;
  owes?: Owes | null;
}
export interface Balance {
  net: Record<string, Cents>;
  owes: Owes | null;
  settlements: Tx[];
}
export interface Report {
  year: number;
  months: Array<{ month: string; spent: Cents; income: Cents; byCategory: Record<string, Cents>; byPerson: Record<string, Cents> }>;
  byCategory: Record<string, Cents>;
  total: Cents;
  income: Cents;
  previousYearTotal: Cents;
}
export interface GoalEntry {
  id: string;
  userId: string | null;
  amount: Cents;
  date: string;
  note: string | null;
  createdAt: string;
}

/** Am Wandtablet nur sichtbar, wenn freigegeben oder die gewählte Person ihre PIN bestätigt hat */
export function useFinVisible(): boolean {
  const { isWall, wall, acting, elevated } = useSession();
  if (!isWall) return true;
  if (wall?.financeAmounts) return true;
  return !!acting && elevated(acting);
}

export function useSummary() {
  return useApi<Summary>(['finance', 'summary'], '/api/finance/summary');
}
export function useCategories(enabled = true) {
  return useApi<FinCategory[]>(['finance', 'categories'], enabled ? '/api/finance/categories' : null);
}
export function useBalance(enabled = true) {
  return useApi<Balance>(['finance', 'balance'], enabled ? '/api/finance/balance' : null);
}
export function useTxList(enabled = true, from?: string, to?: string) {
  const qs = from ? `?from=${from}&to=${to ?? '9999-12-31'}` : '?limit=1000';
  return useApi<Tx[]>(['finance', 'tx', from ?? 'all', to ?? ''], enabled ? `/api/finance/tx${qs}` : null);
}
export function useReceipts(enabled = true) {
  return useApi<Receipt[]>(['finance', 'receipts'], enabled ? '/api/finance/receipts' : null);
}
export function useRecurring(enabled = true) {
  return useApi<Recurring[]>(['finance', 'recurring'], enabled ? '/api/finance/recurring' : null);
}
export function useGoals(enabled = true) {
  return useApi<Goal[]>(['finance', 'goals'], enabled ? '/api/finance/goals' : null);
}
export function useReport(year: number, enabled = true) {
  return useApi<Report>(['finance', 'report', year], enabled ? `/api/finance/report?year=${year}` : null);
}

export const KIND_LABEL: Record<Tx['kind'], string> = {
  expense: 'Ausgabe',
  income: 'Einnahme',
  refund: 'Erstattung',
  settlement: 'Ausgleich',
};
