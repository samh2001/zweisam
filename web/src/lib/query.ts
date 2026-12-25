/** Datenstand im Browser: TanStack Query + gespeicherter Stand für den Offline-Betrieb. */
import { QueryClient, useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import { ApiError, get } from './api';

export const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      gcTime: 1000 * 60 * 60 * 24 * 7,
      networkMode: 'offlineFirst',
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      retry: (n, e) => !(e instanceof ApiError) && n < 2,
    },
    mutations: { networkMode: 'always' },
  },
});

/** Welche Abfragen ein Live-Ereignis betrifft (Server meldet nur Bereiche, nie Inhalte). */
const TOPICS: Record<string, string[][]> = {
  // Verknüpfungen: erledigte Aufgaben zeigt auch der Termin
  tasks: [['tasks'], ['activity'], ['dash'], ['chat', 'list'], ['trash'], ['links']],
  shopping: [['shopping'], ['dash'], ['chat', 'list'], ['trash']],
  products: [['products']],
  scans: [['scans']],
  waste: [['waste'], ['dash']],
  meals: [['meals'], ['dishes'], ['chat', 'list'], ['trash']],
  stars: [['stars']],
  rules: [['rules'], ['chat', 'list'], ['trash']],
  goals: [['goals'], ['chat', 'list'], ['trash']],
  cases: [['cases'], ['activity'], ['chat', 'list'], ['trash']],
  forms: [['forms']],
  finance: [['finance'], ['trash']],
  pins: [['pins'], ['countdowns'], ['chat', 'list'], ['trash']],
  documents: [['documents'], ['trash']],
  calendar: [['calendar'], ['chat', 'list'], ['trash']],
  notifications: [['notifications']],
  me: [['me'], ['notify']],
  settings: [['me'], ['settings']],
  users: [['me']],
  layouts: [['layouts']],
  devices: [['devices'], ['me']],
  location: [['location']],
};

export function keysFor(topics: string[]): string[][] {
  const seen = new Map<string, string[]>();
  for (const t of topics) for (const key of TOPICS[t] ?? [[t]]) seen.set(key.join('/'), key);
  return [...seen.values()];
}

/** Gesammelt neu laden: eigene Antwort und Live-Ereignis kommen fast gleichzeitig – einmal laden reicht. */
const due = new Set<string>();
let dueTimer = 0;
/** Sofort gezeigte Änderungen, die der Server noch nicht bestätigt hat: bis dahin nicht mit altem Stand überschreiben */
let writing = 0;

function reload() {
  dueTimer = 0;
  if (writing > 0 || !due.size) return;
  const topics = [...due];
  due.clear();
  if (topics.includes('all')) return void qc.invalidateQueries();
  for (const queryKey of keysFor(topics)) void qc.invalidateQueries({ queryKey });
}
export function invalidateTopics(topics: string[]) {
  topics.forEach((t) => due.add(t));
  if (!dueTimer) dueTimer = window.setTimeout(reload, 25);
}
/** Neuladen kurz zurückhalten; Rückgabe gibt es wieder frei (spätestens nach 5 Sekunden von selbst) */
export function holdReload(): () => void {
  writing++;
  let over = false;
  const free = () => {
    if (over) return;
    over = true;
    window.clearTimeout(t);
    if (!--writing && due.size && !dueTimer) dueTimer = window.setTimeout(reload, 25);
  };
  const t = window.setTimeout(free, 5000);
  return free;
}

/** Sensible Bereiche werden am Wandtablet nicht auf dem Gerät gespeichert. */
const SENSITIVE = ['finance', 'notifications', 'documents', 'notify', 'settings', 'backups', 'sessions'];

export function makePersister() {
  return createSyncStoragePersister({ storage: window.localStorage, key: 'zw.cache.v1', throttleTime: 1500 });
}

export function shouldPersist(key: readonly unknown[], wall: boolean): boolean {
  const first = String(key[0]);
  // Spicy bleibt nie auf dem Gerät liegen – auch nicht verschlüsselt
  if (first === 'spicy') return false;
  if (wall && SENSITIVE.includes(first)) return false;
  return !['me-check', 'scan-test'].includes(first);
}

/** Kurzform für GET-Abfragen */
export function useApi<T>(key: readonly unknown[], url: string | null, opts: Partial<UseQueryOptions<T, Error, T, readonly unknown[]>> = {}) {
  return useQuery<T, Error, T, readonly unknown[]>({
    queryKey: key,
    queryFn: ({ signal }) => get<T>(url!, { signal }),
    enabled: !!url && (opts.enabled ?? true),
    ...opts,
  });
}

/** Optimistische Änderung eines Listeneintrags (wird durch das Live-Ereignis bestätigt bzw. korrigiert) */
export function patchInList<T extends { id: string }>(key: readonly unknown[], id: string, patch: Partial<T> | ((t: T) => T)) {
  qc.setQueriesData<T[]>({ queryKey: key }, (old) =>
    Array.isArray(old) ? old.map((x) => (x.id === id ? (typeof patch === 'function' ? patch(x) : { ...x, ...patch }) : x)) : old,
  );
}
export function addToList<T>(key: readonly unknown[], item: T, atStart = false) {
  qc.setQueryData<T[]>(key, (old) => (Array.isArray(old) ? (atStart ? [item, ...old] : [...old, item]) : old));
}
export function removeFromList<T extends { id: string }>(key: readonly unknown[], id: string) {
  qc.setQueriesData<T[]>({ queryKey: key }, (old) => (Array.isArray(old) ? old.filter((x) => x.id !== id) : old));
}
