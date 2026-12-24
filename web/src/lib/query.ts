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

export function invalidateTopics(topics: string[]) {
  if (topics.includes('all')) {
    void qc.invalidateQueries();
    return;
  }
  const seen = new Set<string>();
  for (const t of topics)
    for (const key of TOPICS[t] ?? [[t]]) {
      const k = key.join('/');
      if (seen.has(k)) continue;
      seen.add(k);
      void qc.invalidateQueries({ queryKey: key });
    }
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
