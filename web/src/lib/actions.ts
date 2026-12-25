/**
 * Schreibaktionen mit ehrlicher Rückmeldung:
 * - gespeichert → Bereich neu laden
 * - offline → in die Warteschlange (nur wenn sicher wiederholbar), Hinweis „wartet auf Verbindung“
 * - PIN nötig (Wandtablet) → PIN abfragen und einmal wiederholen
 */
import { api, ApiError, OfflineError, uuid, errorText } from './api';
import { enqueue } from './outbox';
import { sendTopAway } from './away';
import { hold, release } from './hold';
import { guess } from './optimistic';
import { holdReload, invalidateTopics } from './query';
import { areaOfTopics, dismiss, toast, toastError } from './toast';

/** Fragt am Wandtablet nach Person und/oder PIN; true = erneut versuchen */
type PinAsker = (code: 'pin_required' | 'person_required', reason: string) => Promise<boolean>;
let askPin: PinAsker = async () => false;
let currentActing: () => string | null = () => null;
export function setPinAsker(fn: PinAsker) {
  askPin = fn;
}
export function setActingGetter(fn: () => string | null) {
  currentActing = fn;
}

export interface ActOptions {
  /** Bereiche, die danach neu geladen werden */
  topics: string[];
  /** Text in der Warteschlange und bei Offline-Hinweis */
  label: string;
  /** Offline in die Warteschlange legen (nur für sicher wiederholbare Aktionen) */
  queue?: boolean;
  /** Erfolgsmeldung (leer = keine) */
  ok?: string;
  /** Rückgängig-Aktion für die Erfolgsmeldung */
  undo?: () => void;
  /** Fehler nicht als Meldung zeigen (Aufrufer kümmert sich) */
  silent?: boolean;
  /** Danach geht das Blatt zu: gleich wegblenden, im Hintergrund speichern (bei Fehler ist es mit allen Eingaben wieder da); Zahl = so viele Blätter übereinander */
  closes?: boolean | number;
  /** längeres Zeitlimit für langsame Aufrufe (z. B. Belegerkennung) */
  timeoutMs?: number;
}

export type ActResult<T> = { ok: true; data: T; queued?: false } | { ok: false; queued: true } | { ok: false; queued?: false; error: unknown };

export async function act<T = unknown>(method: string, url: string, body: unknown, o: ActOptions): Promise<ActResult<T>> {
  const back = o.closes ? sendTopAway(Number(o.closes)) : null;
  const undo = guess(method, url, body, o.topics);
  // Live-Ereignis und Antwort kommen nacheinander an: erst danach (einmal) neu laden
  const free = holdReload();
  // nicht mitten im Speichern neu laden (Server-Update)
  const key = `act:${uuid()}`;
  hold(key, 60_000);
  let note = 0;
  const slow = back && window.setTimeout(() => (note = toast('Wird gespeichert …', { area: areaOfTopics(o.topics) ?? undefined, ms: 60_000 })), 1500);
  let ok = false;
  try {
    const r = await run<T>(method, url, body, o);
    ok = r.ok || !!r.queued;
    return r;
  } finally {
    if (slow) window.clearTimeout(slow);
    if (note) dismiss(note);
    release(key);
    if (!ok && undo) {
      undo();
      invalidateTopics(o.topics);
    }
    free();
    back?.(ok);
  }
}

async function run<T>(method: string, url: string, body: unknown, o: ActOptions): Promise<ActResult<T>> {
  const idem = uuid();
  const acting = currentActing();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const data = await api<T>(method, url, body, { idem, acting: attempt ? currentActing() : acting, timeoutMs: o.timeoutMs });
      invalidateTopics(o.topics);
      if (o.ok) toast(o.ok, { area: areaOfTopics(o.topics) ?? undefined, action: o.undo ? { label: 'Rückgängig', run: o.undo } : undefined });
      return { ok: true, data };
    } catch (e) {
      if (e instanceof OfflineError && o.queue) {
        enqueue({ label: o.label, method, url, body, idem, acting, topics: o.topics });
        toast(`Offline – „${o.label}“ wird gesendet, sobald die Verbindung wieder da ist`, { area: areaOfTopics(o.topics) ?? undefined });
        return { ok: false, queued: true };
      }
      if (e instanceof ApiError && e.status === 403 && (e.code === 'pin_required' || e.code === 'person_required') && attempt < 2) {
        const granted = await askPin(e.code, e.message);
        if (granted) continue;
        return { ok: false, error: e };
      }
      if (e instanceof ApiError && e.status === 409 && e.code === 'conflict') {
        invalidateTopics(o.topics);
        if (!o.silent) toastError('Inzwischen an einem anderen Gerät geändert – aktueller Stand wurde geladen');
        return { ok: false, error: e };
      }
      if (!o.silent) toastError(errorText(e));
      return { ok: false, error: e };
    }
  }
  return { ok: false, error: new Error('PIN') };
}

/** Lesen mit PIN-Abfrage am Wandtablet (z. B. Finanzen) */
export async function withPin<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt < 2 && e instanceof ApiError && e.status === 403 && (e.code === 'pin_required' || e.code === 'person_required')) {
        if (await askPin(e.code, e.message)) continue;
      }
      throw e;
    }
  }
}

/** Fehler, die am Wandtablet „PIN/Person nötig“ bedeuten */
export function needsPin(e: unknown): boolean {
  return e instanceof ApiError && e.status === 403 && (e.code === 'pin_required' || e.code === 'person_required');
}
export function askForPin(code: 'pin_required' | 'person_required', reason = '') {
  return askPin(code, reason);
}
