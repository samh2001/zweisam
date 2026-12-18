/**
 * „schreibt …“ der anderen Person – app-weit (Chat-Seite und Chat-Symbol in der Leiste).
 * Kommt als Live-Ereignis (`zw-typing`, nur an die andere Person, ohne Inhalt). Hört nach 6 s ohne neues Zeichen von selbst auf,
 * sofort bei „aufgehört“ (Feld geleert) oder wenn ihre Nachricht ankommt.
 */
import { useSyncExternalStore } from 'react';

let who: string | null = null;
let timer = 0;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());

function set(next: string | null) {
  window.clearTimeout(timer);
  if (next) timer = window.setTimeout(() => set(null), 6000);
  if (next === who) return;
  who = next;
  notify();
}

/** Ereignis vom Server verarbeiten (lib/sync) */
export function onTypingEvent(from: string, active: boolean) {
  if (active) set(from);
  else if (who === from) set(null);
}

/** Nachricht der Person ist angekommen → nicht mehr „schreibt“ */
export function clearTyping(from?: string) {
  if (!from || who === from) set(null);
}

/** Schreibt die Person gerade? */
export function useTyping(personId: string | null | undefined): boolean {
  const cur = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => who,
  );
  return !!personId && cur === personId;
}
