/**
 * Heimnetz mit eigener Zertifizierungsstelle: Ist das Zertifikat auf dem Gerät nicht installiert,
 * lädt die Seite zwar (nach „Trotzdem fortfahren“), aber App-Installation, Offline und Push gehen nicht.
 * Erkennbar daran, dass der Browser den Service Worker mit einem Zertifikatsfehler ablehnt.
 */
import { useSyncExternalStore } from 'react';

let problem = false;
const subs = new Set<() => void>();

export function reportServiceWorkerError(e: unknown) {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  if (/SSL|certificate|Zertifikat/i.test(msg)) {
    problem = true;
    subs.forEach((f) => f());
  }
}

export function useCertProblem(): boolean {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => problem,
  );
}
