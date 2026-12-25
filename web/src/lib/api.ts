/**
 * Zugriff auf den Server. Jede schreibende Anfrage trägt einen Idempotency-Key: Wiederholungen nach einem
 * Verbindungsabbruch werden vom Server erkannt und nicht doppelt gespeichert.
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

/** Keine Verbindung zum Server (offline, Server neu gestartet …) */
export class OfflineError extends Error {
  constructor() {
    super('Keine Verbindung');
  }
}

export function uuid(): string {
  const c = globalThis.crypto as Crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

let actingProvider: () => string | null = () => null;
/** Am Wandtablet: Person, die gerade bedient (Header x-acting-user) */
export function setActingProvider(fn: () => string | null) {
  actingProvider = fn;
}

type Listener = (e: { type: 'unauthorized' } | { type: 'online' }) => void;
const listeners = new Set<Listener>();
export function onApiEvent(fn: Listener) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export interface ApiOptions {
  idem?: string;
  acting?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function api<T = unknown>(method: string, url: string, body?: unknown, opts: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isForm) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['idempotency-key'] = opts.idem ?? uuid();
  const acting = opts.acting !== undefined ? opts.acting : actingProvider();
  if (acting) headers['x-acting-user'] = acting;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? (isForm ? 180_000 : 30_000));
  opts.signal?.addEventListener('abort', () => ctrl.abort());
  const payload = body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: payload,
      signal: ctrl.signal,
      // kleine Änderungen gehen auch dann noch raus, wenn die App gleich danach weggewischt wird
      keepalive: method !== 'GET' && typeof payload === 'string' && payload.length < 8000,
    });
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    throw new OfflineError();
  } finally {
    clearTimeout(timer);
  }
  // Proxy/Server nicht erreichbar → wie offline behandeln
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    const text = await res.text().catch(() => '');
    let j: { error?: string; message?: string } | null = null;
    try {
      j = JSON.parse(text);
    } catch {
      /* kein JSON → Proxy */
    }
    if (!j?.error) throw new OfflineError();
    throw new ApiError(res.status, j.error, j.message ?? 'Dienst nicht verfügbar');
  }
  const ct = res.headers.get('content-type') ?? '';
  // Eine Seite (HTML) statt Daten – z. B. von einem Zwischenspeicher oder Proxy beim Server-Update – nie als Daten übernehmen
  if (url.startsWith('/api/') && ct.includes('text/html')) {
    console.warn('HTML statt Daten', url, res.status, res.url, res.type, res.redirected);
    throw new OfflineError();
  }
  const data = ct.includes('json') ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) {
    const j = (data ?? {}) as { error?: string; message?: string; details?: unknown };
    // /api/me meldet die Anmeldung selbst – sonst entstünde eine Schleife (401 → neu laden → 401 …)
    if (res.status === 401 && url !== '/api/me' && !url.startsWith('/api/auth/') && !url.startsWith('/api/setup')) listeners.forEach((l) => l({ type: 'unauthorized' }));
    throw new ApiError(res.status, j.error ?? 'error', j.message ?? `Fehler ${res.status}`, j.details);
  }
  return data as T;
}

export const get = <T>(url: string, opts?: ApiOptions) => api<T>('GET', url, undefined, opts);

/** Datei hochladen (Foto, Beleg, Dokument) */
export async function uploadFile(file: Blob, name?: string, opts: { private?: boolean } = {}): Promise<{ id: string; mime: string; size: number; name: string | null }> {
  const fd = new FormData();
  if (opts.private) fd.append('private', 'true');
  fd.append('file', file, name ?? (file as File).name ?? 'datei');
  return api('POST', '/api/files', fd);
}

export function fileUrl(id: string | null | undefined, download = false): string | undefined {
  if (!id) return undefined;
  return `/api/files/${id}${download ? '?download=1' : ''}`;
}

/** Fotos vor dem Hochladen verkleinern (spart Platz und Zeit am Handy) */
export async function shrinkImage(file: File, max = 2000, quality = 0.85): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1_500_000) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise<Blob>((res) => c.toBlob((b) => res(b ?? file), 'image/jpeg', quality));
  } catch {
    return file;
  }
}

export function errorText(e: unknown): string {
  if (e instanceof OfflineError) return 'Keine Verbindung zum Server';
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Unbekannter Fehler';
}
