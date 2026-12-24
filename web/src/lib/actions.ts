/**
 * Schreibaktionen mit ehrlicher Rückmeldung:
 * - gespeichert → Bereich neu laden
 * - offline → in die Warteschlange (nur wenn sicher wiederholbar), Hinweis „wartet auf Verbindung“
 * - PIN nötig (Wandtablet) → PIN abfragen und einmal wiederholen
 */
import { api, ApiError, OfflineError, uuid, errorText } from './api';
import { enqueue } from './outbox';
import { invalidateTopics } from './query';
import { areaOfTopics, toast, toastError } from './toast';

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
  /** längeres Zeitlimit für langsame Aufrufe (z. B. Belegerkennung) */
  timeoutMs?: number;
}

export type ActResult<T> = { ok: true; data: T; queued?: false } | { ok: false; queued: true } | { ok: false; queued?: false; error: unknown };

export async function act<T = unknown>(method: string, url: string, body: unknown, o: ActOptions): Promise<ActResult<T>> {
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
