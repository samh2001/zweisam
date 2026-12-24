/**
 * Verschlüsselung für den Spicy-Tresor – läuft nur auf dem Handy, der Server sieht nie einen Schlüssel oder Klartext.
 *
 *   Code (125 Bit Zufall, 25 Zeichen)  → Tresorschlüssel (HKDF → AES-256-GCM). Den Code geben sich die beiden persönlich.
 *   Auf dem Handy liegt der Code doppelt verpackt: außen ein nicht auslesbarer Geräteschlüssel (IndexedDB), innen ein Schlüssel
 *   aus PIN + Zufallsteil, den der Server erst nach richtiger PIN herausgibt und nach zehn falschen vernichtet.
 *   Offen ist der Tresor nur im Arbeitsspeicher; Verlassen, Wegwischen oder zwei Minuten Pause sperren ihn.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { SpicyItem, SpicyState } from '@shared/types';
import { api, ApiError, OfflineError } from './api';

const te = new TextEncoder();
const td = new TextDecoder();
type Bytes = Uint8Array<ArrayBuffer>;
const rand = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string): Bytes => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const concat = (...l: Uint8Array[]): Bytes => {
  const out = new Uint8Array(l.reduce((n, x) => n + x.length, 0));
  let i = 0;
  for (const x of l) {
    out.set(x, i);
    i += x.length;
  }
  return out;
};
function toB64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}
const fromB64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const spicySupported = () => !!globalThis.crypto?.subtle && typeof indexedDB !== 'undefined';

// ---------------------------------------------------------------- Bausteine

/** Zufälliger IV je Verschlüsselung; `ctx` bindet den Inhalt an seinen Platz (Vertauschen auf dem Server fällt auf) */
async function seal(key: CryptoKey, data: Uint8Array<ArrayBuffer>, ctx: string): Promise<Bytes> {
  const iv = rand(12);
  return concat(iv, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(ctx) }, key, data)));
}
async function unseal(key: CryptoKey, box: Uint8Array<ArrayBuffer>, ctx: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: te.encode(ctx) }, key, box.subarray(12)));
}
async function hkdf(ikm: Uint8Array<ArrayBuffer>, info: string): Promise<CryptoKey> {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('zweisam-spicy-v1'), info: te.encode(info) }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// ohne I, L, O, U – nichts zu verwechseln
const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LEN = 25;
const newCode = () => [...rand(CODE_LEN)].map((x) => ALPHA[x & 31]).join('');
export const cleanCode = (s: string) => s.toUpperCase().replace(/^ZWS1:/, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
export const showCode = (c: string) => c.replace(/(.{5})(?=.)/g, '$1-');
const vaultKey = (code: string) => hkdf(te.encode(code), 'tresor');

/** PIN + Salz (liegt nur auf dem Handy) → 32 Byte Nachweis für den Server, 32 Byte bleiben hier */
async function fromPin(pin: string, salt: Uint8Array<ArrayBuffer>) {
  const k = await crypto.subtle.importKey('raw', te.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const b = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt, iterations: 210_000 }, k, 512));
  return { auth: toHex(b.slice(0, 32)), own: b.slice(32) };
}

// ---------------------------------------------------------------- Ablage auf dem Handy

interface DeviceRec {
  id: string;
  key: CryptoKey;
  salt: Bytes;
  box: Bytes;
}
function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    const open = indexedDB.open('zw-spicy', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('geraet');
    open.onerror = () => rej(open.error);
    open.onsuccess = () => {
      const t = open.result.transaction('geraet', mode);
      const r = run(t.objectStore('geraet'));
      t.oncomplete = () => {
        open.result.close();
        res(r.result);
      };
      t.onerror = t.onabort = () => {
        open.result.close();
        rej(t.error);
      };
    };
  });
}
const readDevice = (uid: string) => idb<DeviceRec | undefined>('readonly', (s) => s.get(uid) as IDBRequest<DeviceRec | undefined>);
export const forgetDevice = (uid: string) => idb('readwrite', (s) => s.delete(uid));
export const hasDevice = async (uid: string) => !!(await readDevice(uid));

async function makeDevice(pin: string, code: string) {
  const id = toHex(rand(16));
  const salt = rand(16);
  const share = rand(32);
  const { auth, own } = await fromPin(pin, salt);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const inner = await seal(await hkdf(concat(own, share), 'pin'), te.encode(code), id);
  return { rec: { id, key, salt, box: await seal(key, inner, id) } satisfies DeviceRec, wire: { id, auth, share: toHex(share) } };
}

// ---------------------------------------------------------------- Offen / gesperrt

let open: CryptoKey | null = null;
let gen = 0;
const subs = new Set<() => void>();
function setOpen(k: CryptoKey | null) {
  gen++;
  open = k;
  subs.forEach((f) => f());
}
export const lock = () => setOpen(null);
export function useUnlocked(): boolean {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => !!open,
  );
}
function need(): CryptoKey {
  if (!open) throw new Error('Gesperrt');
  return open;
}

const CHECK = 'zweisam-spicy';

/** Tresor anlegen; gibt den Code zurück (einmal zeigen, für das zweite Handy und als Notfall) */
export async function createVault(uid: string, pin: string): Promise<string> {
  const code = newCode();
  const vk = await vaultKey(code);
  const d = await makeDevice(pin, code);
  await api('POST', '/api/spicy/vault', { checkBox: toB64(await seal(vk, te.encode(CHECK), 'pruefung')), device: d.wire });
  await idb('readwrite', (s) => s.put(d.rec, uid));
  void navigator.storage?.persist?.();
  return code;
}

export async function codeFits(code: string, state: SpicyState): Promise<boolean> {
  if (code.length !== CODE_LEN || !state.checkBox) return false;
  return unseal(await vaultKey(code), fromB64(state.checkBox), 'pruefung').then((b) => td.decode(b) === CHECK, () => false);
}

/** Dieses Handy mit dem Code verbinden (oder neue PIN setzen) */
export async function joinVault(uid: string, code: string, pin: string) {
  const old = await readDevice(uid).catch(() => undefined);
  const d = await makeDevice(pin, code);
  await api('POST', '/api/spicy/device', { device: d.wire, replaces: old?.id ?? null });
  await idb('readwrite', (s) => s.put(d.rec, uid));
  void navigator.storage?.persist?.();
}

/** PIN prüfen lassen → Code. Nur für Öffnen und „Code zeigen“. */
async function codeByPin(uid: string, pin: string): Promise<string> {
  const d = await readDevice(uid);
  if (!d) throw new ApiError(404, 'device_gone', 'Bitte mit dem Code verbinden');
  const { auth, own } = await fromPin(pin, d.salt);
  try {
    const { share } = await api<{ share: string }>('POST', '/api/spicy/unlock', { id: d.id, auth });
    const inner = await unseal(d.key, d.box, d.id);
    return td.decode(await unseal(await hkdf(concat(own, fromHex(share)), 'pin'), inner, d.id));
  } catch (e) {
    // Zugang gibt es am Server nicht mehr (zu oft falsch oder Tresor geleert)
    if (e instanceof ApiError && (e.code === 'device_gone' || e.status === 404)) {
      await forgetDevice(uid);
      throw new ApiError(e.status, 'device_gone', e.message);
    }
    throw e;
  }
}
export async function unlock(uid: string, pin: string) {
  const at = gen;
  const vk = await vaultKey(await codeByPin(uid, pin));
  // währenddessen weggewischt → gesperrt lassen
  if (gen === at && document.visibilityState === 'visible') setOpen(vk);
}
export const revealCode = codeByPin;

// ---------------------------------------------------------------- Automatisch sperren

let pickUntil = 0;
/** Vor dem Öffnen der Galerie: die App ist dann kurz im Hintergrund, ohne dass gesperrt wird */
export const allowPick = () => (pickUntil = Date.now() + 120_000);

/** Solange eingebaut: sperren beim Verlassen, Wegwischen und nach zwei Minuten ohne Berührung */
export function useAutoLock() {
  useEffect(() => {
    let idle = 0;
    let late = 0;
    const touch = () => {
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        // läuft gerade ein Video oder die Kamera, nicht mittendrin zumachen
        if ([...document.querySelectorAll<HTMLVideoElement>('.spicy-full video')].some((v) => !v.paused && !v.ended)) touch();
        else lock();
      }, 120_000);
    };
    const vis = () => {
      window.clearTimeout(late);
      if (document.visibilityState === 'visible') pickUntil = Math.min(pickUntil, Date.now() + 3000);
      else if (Date.now() < pickUntil) late = window.setTimeout(lock, pickUntil - Date.now());
      else lock();
    };
    const away = () => lock();
    touch();
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('pagehide', away);
    for (const e of ['pointerdown', 'keydown'] as const) window.addEventListener(e, touch, { passive: true });
    return () => {
      window.clearTimeout(idle);
      window.clearTimeout(late);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('pagehide', away);
      for (const e of ['pointerdown', 'keydown'] as const) window.removeEventListener(e, touch);
      lock();
    };
  }, []);
}

// ---------------------------------------------------------------- Inhalte

export const sealJson = async (ctx: string, v: unknown) => toB64(await seal(need(), te.encode(JSON.stringify(v)), ctx));
export const openJson = async <T,>(ctx: string, box: string) => JSON.parse(td.decode(await unseal(need(), fromB64(box), ctx))) as T;

export interface SpicyMeta {
  kind: 'image' | 'video';
  mime: string;
  duration: number | null;
  /** freiwillig; wie alles hier nur verschlüsselt gespeichert */
  title?: string;
  note?: string;
}
export const itemMeta = (i: SpicyItem) => openJson<SpicyMeta>(`${i.id}:meta`, i.metaBox);
export const sealMeta = (id: string, m: SpicyMeta) => sealJson(`${id}:meta`, m);
export async function itemThumb(i: SpicyItem): Promise<Blob | null> {
  return i.thumbBox ? new Blob([await unseal(need(), fromB64(i.thumbBox), `${i.id}:thumb`)], { type: 'image/jpeg' }) : null;
}

export async function itemBlob(i: SpicyItem, signal?: AbortSignal): Promise<{ blob: Blob; meta: SpicyMeta }> {
  const meta = await itemMeta(i);
  const r = await fetch(`/api/spicy/items/${i.id}/box`, { credentials: 'same-origin', cache: 'no-store', signal }).catch((e) => {
    if (signal?.aborted) throw e;
    throw new OfflineError();
  });
  if (!r.ok) throw new Error(r.status === 404 ? 'Nicht mehr da' : 'Konnte nicht geladen werden');
  return { blob: new Blob([await unseal(need(), new Uint8Array(await r.arrayBuffer()), `${i.id}:datei`)], { type: meta.mime }), meta };
}

/** Verschlüsseln und hochladen. Der Schlüssel wird am Anfang geholt: Sperren währenddessen bricht nichts Halbes ab. */
export async function saveItem(blob: Blob, meta: SpicyMeta): Promise<SpicyItem> {
  const key = need();
  const id = toHex(rand(16));
  const thumb = await makeThumb(blob, meta.kind).catch(() => null);
  const fd = new FormData();
  fd.append('id', id);
  fd.append('metaBox', toB64(await seal(key, te.encode(JSON.stringify(meta)), `${id}:meta`)));
  if (thumb) fd.append('thumbBox', toB64(await seal(key, new Uint8Array(await thumb.arrayBuffer()), `${id}:thumb`)));
  fd.append('file', new Blob([await seal(key, new Uint8Array(await blob.arrayBuffer()), `${id}:datei`)]), 'box');
  return api<SpicyItem>('POST', '/api/spicy/items', fd, { timeoutMs: 15 * 60_000 });
}

function draw(src: CanvasImageSource, w: number, h: number, max: number, q: number): Promise<Blob | null> {
  const s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', q));
}

/** Foto neu zeichnen: kleiner und ohne Aufnahmeort und andere versteckte Angaben */
export async function cleanPhoto(f: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(f).catch(() => null);
  if (!bmp) throw new Error('Bild konnte nicht gelesen werden');
  const out = await draw(bmp, bmp.width, bmp.height, 2560, 0.88);
  bmp.close();
  if (!out) throw new Error('Bild konnte nicht gelesen werden');
  return out;
}
export const snapshot = (v: HTMLVideoElement, max = 2560, q = 0.9) => draw(v, v.videoWidth, v.videoHeight, max, q);

/** Unsichtbares Video laden (für Vorschaubild und Länge) */
async function withVideo<T>(blob: Blob, run: (v: HTMLVideoElement) => Promise<T>): Promise<T> {
  const v = document.createElement('video');
  const url = URL.createObjectURL(blob);
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  try {
    await new Promise<void>((res, rej) => {
      const t = window.setTimeout(() => rej(new Error('Zeit')), 8000);
      v.onloadeddata = () => (window.clearTimeout(t), res());
      v.onerror = () => (window.clearTimeout(t), rej(new Error('Video')));
      // iPhone lädt erst nach dem Abspielen
      void v.play().then(() => v.pause(), () => undefined);
    });
    return await run(v);
  } finally {
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  }
}
export const videoLength = (b: Blob) => withVideo(b, async (v) => (Number.isFinite(v.duration) ? Math.round(v.duration) : null)).catch(() => null);
async function makeThumb(blob: Blob, kind: SpicyMeta['kind']): Promise<Blob | null> {
  if (kind === 'video') return withVideo(blob, (v) => snapshot(v, 560, 0.68));
  const bmp = await createImageBitmap(blob);
  try {
    return await draw(bmp, bmp.width, bmp.height, 560, 0.68);
  } finally {
    bmp.close();
  }
}
