/**
 * Live-Verbindung zum Server (Server-Sent Events).
 * - Meldet nur geänderte Bereiche → betroffene Abfragen neu laden
 * - Wachhund: bleibt der Herzschlag aus (Standby, WLAN-Wechsel), wird neu verbunden
 * - Nach jeder Wiederverbindung: alles neu laden und Warteschlange senden
 */
import { useSyncExternalStore } from 'react';
import { onTypingEvent } from './typing';
import { invalidateTopics, qc } from './query';
import { isHeld } from './hold';
import { emitLive } from './live';
import { flushOutbox, setOutboxSavedHandler, outboxEntries } from './outbox';

export type Conn = 'connecting' | 'online' | 'offline';

export interface Celebration {
  kind: 'star' | 'stamp';
  to?: string;
  from?: string | null;
  id?: string;
  /** Zwischenziel, das dieser Stern erreicht hat */
  milestone?: string | null;
}

let state: Conn = 'connecting';
let es: EventSource | null = null;
let lastBeat = 0;
let watchdog: ReturnType<typeof setInterval> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let backoff = 1000;
let started = false;
let everConnected = false;
let serverVersion: string | null = null;
const subs = new Set<() => void>();
const celebrateSubs = new Set<(c: Celebration) => void>();
let lastSeen = Date.now();
let hiddenAt = 0;
/** neue Version auf dem Server, Neuladen steht noch aus */
let reloadDue = false;

function reloadIfFree() {
  if (reloadDue && !isHeld() && !outboxEntries().length) window.location.reload();
}

function set(s: Conn) {
  if (s === state) return;
  state = s;
  subs.forEach((f) => f());
}

export function useConn(): Conn {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state,
  );
}
export const connState = () => state;

export function onCelebrate(fn: (c: Celebration) => void) {
  celebrateSubs.add(fn);
  return () => {
    celebrateSubs.delete(fn);
  };
}
export function celebrate(c: Celebration) {
  celebrateSubs.forEach((f) => f(c));
}

function open() {
  if (es) es.close();
  set(state === 'online' ? 'online' : 'connecting');
  es = new EventSource('/api/stream');
  es.addEventListener('hello', (ev) => {
    lastBeat = Date.now();
    backoff = 1000;
    const wasOffline = state !== 'online';
    set('online');
    try {
      const v = JSON.parse((ev as MessageEvent).data).version as string;
      if (serverVersion && v !== serverVersion) {
        // Neue Version auf dem Server: neu laden, sobald nichts aussteht (offene Kamera, Hochladen, Warteschlange)
        reloadDue = true;
        reloadIfFree();
      }
      serverVersion = v;
    } catch {
      /* egal */
    }
    if (everConnected || wasOffline) {
      // Verpasste Änderungen nachholen
      invalidateTopics(['all']);
    }
    everConnected = true;
    void flushOutbox();
  });
  es.addEventListener('ping', () => {
    lastBeat = Date.now();
  });
  es.onmessage = (ev) => {
    lastBeat = Date.now();
    try {
      const m = JSON.parse(ev.data) as { t: string[]; reload?: boolean; celebrate?: Celebration; typing?: string; active?: boolean; call?: string; locPing?: boolean };
      if (m.typing) onTypingEvent(m.typing, m.active !== false);
      if (m.call || m.locPing) emitLive(m);
      if (m.reload) {
        qc.clear();
        window.location.reload();
        return;
      }
      invalidateTopics(m.t);
      if (m.celebrate) celebrate(m.celebrate);
    } catch {
      /* unlesbar → ignorieren */
    }
  };
  es.onerror = () => {
    // EventSource versucht es selbst erneut; bei dauerhaften Fehlern (401, Server weg) selbst übernehmen
    if (es?.readyState === EventSource.CLOSED) scheduleReconnect();
    else if (Date.now() - lastBeat > 10_000) set('offline');
  };
}

/** Sofort neu verbinden (ohne Wartezeit); das „hello“ des Servers lädt dann Verpasstes nach */
function reconnectNow() {
  backoff = 1000;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  lastBeat = Date.now();
  open();
}

function scheduleReconnect() {
  set('offline');
  es?.close();
  es = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (navigator.onLine !== false) open();
    else scheduleReconnect();
  }, backoff);
  backoff = Math.min(backoff * 2, 30_000);
}

/** Startet die Live-Verbindung (einmal nach Anmeldung). */
export function startSync() {
  if (started) return;
  started = true;
  setOutboxSavedHandler((topics) => invalidateTopics(topics));
  open();
  lastBeat = Date.now();
  watchdog = setInterval(() => {
    const now = Date.now();
    reloadIfFree();
    // Gerät war im Standby (Timer standen still) → sofort neu verbinden
    const slept = now - lastSeen > 20_000;
    lastSeen = now;
    if (slept || (now - lastBeat > 35_000 && state !== 'connecting')) {
      backoff = 1000;
      scheduleReconnect();
    }
  }, 5000);
  window.addEventListener('online', () => {
    backoff = 1000;
    if (state !== 'online') scheduleReconnect();
    void flushOutbox();
  });
  window.addEventListener('offline', () => set('offline'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    const away = Date.now() - hiddenAt;
    // Im Hintergrund friert das Handy die Verbindung oft ein, ohne sie zu schließen → im Zweifel neu
    if (away > 15_000 || Date.now() - lastBeat > 25_000) reconnectNow();
    else if (away > 2_000) invalidateTopics(['notifications', 'chat', 'tasks', 'shopping', 'calendar']);
  });
  // Push angekommen, während die App offen ist → gleich nachladen, auch wenn die Live-Verbindung gerade schläft
  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent) => {
    if (e.data?.type !== 'push') return;
    if (Date.now() - lastBeat > 25_000) reconnectNow();
    else invalidateTopics(['notifications']);
  });
}

export function stopSync() {
  started = false;
  es?.close();
  es = null;
  if (watchdog) clearInterval(watchdog);
  if (retryTimer) clearTimeout(retryTimer);
  watchdog = null;
}
