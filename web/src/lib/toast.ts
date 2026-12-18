/** Kurze Rückmeldungen mit optionalem „Rückgängig“. */
import { useSyncExternalStore } from 'react';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  action?: { label: string; run: () => void };
  /** zweite, kleine Aktion als Symbol (z. B. Foto zur erledigten Aufgabe) */
  extra?: { label: string; icon: string; run: () => void };
  ms: number;
}

let list: Toast[] = [];
let n = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function toast(text: string, opts: { kind?: 'info' | 'error'; action?: Toast['action']; extra?: Toast['extra']; ms?: number } = {}) {
  const t: Toast = { id: ++n, text, kind: opts.kind ?? 'info', action: opts.action, extra: opts.extra, ms: opts.ms ?? (opts.action ? 6500 : 3200) };
  list = [...list.slice(-2), t];
  emit();
  setTimeout(() => dismiss(t.id), t.ms);
  return t.id;
}
export const toastError = (text: string) => toast(text, { kind: 'error', ms: 5000 });

export function dismiss(id: number) {
  list = list.filter((t) => t.id !== id);
  emit();
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => list,
  );
}
