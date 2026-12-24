/**
 * Kurze Rückmeldungen mit optionalem „Rückgängig“.
 * Immer nur eine auf einmal (die neueste ersetzt die vorige, gleiche Meldung wird nur verlängert) –
 * mit dem Bereich, zu dem sie gehört (Symbol + Name), damit klar ist, worum es geht.
 */
import { useSyncExternalStore } from 'react';
import { MODULES, type ModuleKey } from '@shared/settings';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  /** Bereich (Aufgaben, Einkauf …) – sonst der Bereich der offenen Seite */
  area: ModuleKey | null;
  action?: { label: string; run: () => void };
  /** zweite, kleine Aktion als Symbol (z. B. Foto zur erledigten Aufgabe) */
  extra?: { label: string; icon: string; run: () => void };
  ms: number;
}

let list: Toast[] = [];
let n = 0;
let timer = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Bereich aus den Themen einer Aktion (act) */
const TOPIC_AREA: Record<string, ModuleKey> = {
  tasks: 'tasks',
  shopping: 'shopping',
  products: 'shopping',
  dishes: 'meals',
  meals: 'meals',
  calendar: 'calendar',
  finance: 'finance',
  cases: 'office',
  forms: 'office',
  pins: 'board',
  countdowns: 'board',
  documents: 'office',
  stars: 'stars',
  rules: 'rules',
  goals: 'goals',
  smoke: 'smoke',
  waste: 'waste',
  chat: 'chat',
  location: 'location',
};
export const areaOfTopics = (topics?: readonly string[]): ModuleKey | null => {
  for (const t of topics ?? []) if (TOPIC_AREA[t]) return TOPIC_AREA[t];
  return null;
};
function areaOfPage(): ModuleKey | null {
  const p = location.pathname;
  let best: ModuleKey | null = null;
  for (const [k, m] of Object.entries(MODULES) as Array<[ModuleKey, (typeof MODULES)[ModuleKey]]>) {
    if (k === 'dashboard' || !m.path || m.path === '/') continue;
    if (p === m.path || p.startsWith(`${m.path}/`)) best = k;
  }
  return best;
}

export function toast(
  text: string,
  opts: { kind?: 'info' | 'error'; area?: ModuleKey | null; action?: Toast['action']; extra?: Toast['extra']; ms?: number } = {},
) {
  const kind = opts.kind ?? 'info';
  const ms = opts.ms ?? (opts.action || opts.extra ? 6000 : kind === 'error' ? 5000 : 2600);
  const cur = list[0];
  // gleiche Meldung kurz hintereinander: nicht neu aufpoppen, nur länger stehen lassen
  const same = cur && cur.text === text && cur.kind === kind && !opts.action && !opts.extra;
  const t: Toast = same ? { ...cur, ms } : { id: ++n, text, kind, area: opts.area === undefined ? areaOfPage() : opts.area, action: opts.action, extra: opts.extra, ms };
  list = [t];
  emit();
  window.clearTimeout(timer);
  timer = window.setTimeout(() => dismiss(t.id), ms);
  return t.id;
}
export const toastError = (text: string) => toast(text, { kind: 'error' });

export function dismiss(id: number) {
  if (!list.some((t) => t.id === id)) return;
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
