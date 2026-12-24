/** Live-Ereignisse nur für dieses Gerät (Anruf, „Standort jetzt melden“) – kommen über die Live-Verbindung (`sync.ts`) */
type LiveEvent = { call?: string; locPing?: boolean };
const subs = new Set<(e: LiveEvent) => void>();

export function onLive(fn: (e: LiveEvent) => void) {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}
export function emitLive(e: LiveEvent) {
  subs.forEach((f) => f(e));
}
