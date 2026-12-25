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
  /** Länge der PIN: mit der letzten Ziffer wird gleich geöffnet */
  len?: number;
}
type Store = 'geraet' | 'entwurf';
function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>, store: Store = 'geraet'): Promise<T> {
  return new Promise((res, rej) => {
    const open = indexedDB.open('zw-spicy', 2);
    open.onupgradeneeded = () => {
      for (const s of ['geraet', 'entwurf']) if (!open.result.objectStoreNames.contains(s)) open.result.createObjectStore(s);
    };
    open.onerror = () => rej(open.error);
    open.onsuccess = () => {
      const t = open.result.transaction(store, mode);
      const r = run(t.objectStore(store));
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
export const pinLength = async (uid: string) => (await readDevice(uid).catch(() => undefined))?.len;
export const hasDevice = async (uid: string) => !!(await readDevice(uid));

async function makeDevice(pin: string, code: string) {
  const id = toHex(rand(16));
  const salt = rand(16);
  const share = rand(32);
  const { auth, own } = await fromPin(pin, salt);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const inner = await seal(await hkdf(concat(own, share), 'pin'), te.encode(code), id);
  return { rec: { id, key, salt, len: pin.length, box: await seal(key, inner, id) } satisfies DeviceRec, wire: { id, auth, share: toHex(share) } };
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
    const code = td.decode(await unseal(await hkdf(concat(own, fromHex(share)), 'pin'), inner, d.id));
    if (d.len !== pin.length) await idb('readwrite', (s) => s.put({ ...d, len: pin.length }, uid)).catch(() => undefined);
    return code;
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
  /** Kennung der Kategorie */
  cat?: string;
  /** in Stücken dieser Größe verschlüsselt (ältere Dateien: in einem) */
  seg?: number;
}
export const itemMeta = (i: SpicyItem) => openJson<SpicyMeta>(`${i.id}:meta`, i.metaBox);
export const sealMeta = (id: string, m: SpicyMeta) => sealJson(`${id}:meta`, m);
export async function itemThumb(i: SpicyItem): Promise<Blob | null> {
  return i.thumbBox ? new Blob([await unseal(need(), fromB64(i.thumbBox), `${i.id}:thumb`)], { type: 'image/jpeg' }) : null;
}

/** Laden mit Fortschritt; kommt 20 Sekunden nichts mehr, abbrechen statt ewig zu drehen */
async function loadBox(r: Response, onPart?: (part: number) => void): Promise<Blob> {
  const total = Number(r.headers.get('content-length')) || 0;
  if (!r.body) return r.blob();
  const rd = r.body.getReader();
  const parts: Blob[] = [];
  let buf: Uint8Array<ArrayBuffer>[] = [];
  let held = 0;
  let got = 0;
  for (;;) {
    let t = 0;
    const x = await Promise.race([rd.read(), new Promise<never>((_, no) => (t = window.setTimeout(() => no(new OfflineError()), 20_000)))]).finally(() => window.clearTimeout(t));
    if (x.done) break;
    buf.push(x.value as Uint8Array<ArrayBuffer>);
    held += x.value.length;
    got += x.value.length;
    if (held > SEG) {
      parts.push(new Blob(buf));
      buf = [];
      held = 0;
    }
    if (total) onPart?.(got / total);
  }
  return new Blob([...parts, ...buf]);
}

/** iPhone-Videos (.mov) sind innen fast immer MP4 – unter dem Namen spielt sie auch Android */
const playType = (mime: string) => (mime === 'video/quicktime' && /Android|Windows|Linux/.test(navigator.userAgent) ? 'video/mp4' : mime);

/** Womit ein Video gepackt ist – für eine verständliche Meldung, wenn es nicht läuft */
export async function codecOf(b: Blob): Promise<string> {
  const span = 1_500_000;
  const s = (await Promise.all([b.slice(0, span), b.slice(Math.max(0, b.size - span))].map(async (x) => new TextDecoder('latin1').decode(await x.arrayBuffer())))).join('');
  return /hvc1|hev1|dvh1|dvhe/.test(s) ? 'HEVC' : /avc1|avc3/.test(s) ? 'H.264' : /av01/.test(s) ? 'AV1' : /V_VP8|V_VP9|vp09/.test(s) ? 'VP8/9' : 'unbekannt';
}

export async function itemBlob(i: SpicyItem, signal?: AbortSignal, onPart?: (part: number) => void): Promise<{ blob: Blob; meta: SpicyMeta }> {
  const meta = await itemMeta(i);
  const type = playType(meta.mime);
  const r = await fetch(`/api/spicy/items/${i.id}/box`, { credentials: 'same-origin', cache: 'no-store', signal }).catch((e) => {
    if (signal?.aborted) throw e;
    throw new OfflineError();
  });
  if (!r.ok) throw new Error(r.status === 404 ? 'Nicht mehr da' : 'Konnte nicht geladen werden');
  const box = await loadBox(r, onPart);
  const key = need();
  if (!meta.seg) return { blob: new Blob([await unseal(key, new Uint8Array(await box.arrayBuffer()), `${i.id}:datei`)], { type }), meta };
  const step = meta.seg + 28;
  const parts: Blob[] = [];
  for (let n = 0, at = 0; at < box.size; n++, at += step)
    parts.push(new Blob([await unseal(key, new Uint8Array(await box.slice(at, at + step).arrayBuffer()), segCtx(i.id, n, at + step >= box.size))]));
  return { blob: new Blob(parts, { type }), meta };
}

/** Große Videos stückweise, sonst reicht der Speicher am Handy nicht. Nummer + „letztes“ sind mitgeschützt (nichts vertauschen/kürzen). */
const SEG = 4 * 1024 * 1024;
const segCtx = (id: string, n: number, last: boolean) => `${id}:datei:${n}:${last ? 1 : 0}`;

export type VaultKey = { key: CryptoKey };
/** Schlüssel für eine längere Arbeit festhalten: Sperren währenddessen bricht nichts Halbes ab */
export const holdKey = (): VaultKey => ({ key: need() });

/** Verschlüsseln und hochladen. Gleiche Kennung ein zweites Mal = schon gespeichert, kein Doppel. */
export async function saveItem(blob: Blob, given: SpicyMeta, { key }: VaultKey, id = toHex(rand(16))): Promise<SpicyItem> {
  const meta: SpicyMeta = { ...given, seg: SEG };
  const thumb = await makeThumb(blob, meta.kind).catch(() => null);
  const fd = new FormData();
  fd.append('id', id);
  fd.append('metaBox', toB64(await seal(key, te.encode(JSON.stringify(meta)), `${id}:meta`)));
  if (thumb) fd.append('thumbBox', toB64(await seal(key, new Uint8Array(await thumb.arrayBuffer()), `${id}:thumb`)));
  const parts: Blob[] = [];
  for (let n = 0, at = 0; at < blob.size; n++, at += SEG)
    parts.push(new Blob([await seal(key, new Uint8Array(await blob.slice(at, at + SEG).arrayBuffer()), segCtx(id, n, at + SEG >= blob.size))]));
  fd.append('file', new Blob(parts), 'box');
  try {
    return await api<SpicyItem>('POST', '/api/spicy/items', fd, { timeoutMs: 15 * 60_000 });
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return api<SpicyItem>('GET', `/api/spicy/items/${id}`);
    throw e;
  }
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

// ---------------------------------------------------------------- Entwürfe: noch nicht gespeicherte Aufnahmen

/**
 * Jede Aufnahme landet sofort – beim Filmen jede Sekunde – verschlüsselt auf diesem Handy. Wegwischen, Sperren oder ein Absturz
 * kosten sie dann nicht: Nach der nächsten PIN liegt sie wieder da. Weg ist sie erst nach Speichern oder Verwerfen.
 */
export interface Draft {
  id: string;
  add(b: Blob): void;
  meta(m: SpicyMeta): void;
  drop(): Promise<void>;
}
const META = -1;
const range = (...k: Array<string | number>) => IDBKeyRange.bound(k, [...k, []]);

function draft(uid: string, id: string, { key }: VaultKey, from: number): Draft {
  let n = from;
  let gone = false;
  let queue: Promise<unknown> = Promise.resolve();
  const put = (at: number, data: () => Promise<Uint8Array<ArrayBuffer>>) => {
    queue = queue
      .then(async () => {
        if (gone) return;
        const box = await seal(key, await data(), `${id}:entwurf:${at}`);
        await idb('readwrite', (s) => s.put(box, [uid, id, at]), 'entwurf');
      })
      // z. B. Speicher voll: die Aufnahme selbst läuft trotzdem weiter
      .catch((e) => console.warn('Entwurf', e));
  };
  return {
    id,
    add: (b) => put(n++, async () => new Uint8Array(await b.arrayBuffer())),
    meta: (m) => put(META, async () => te.encode(JSON.stringify(m))),
    drop: async () => {
      gone = true;
      await queue;
      await idb('readwrite', (s) => s.delete(range(uid, id)) as IDBRequest<undefined>, 'entwurf').catch(() => undefined);
    },
  };
}
export const newDraft = (uid: string, key: VaultKey) => draft(uid, toHex(rand(16)), key, 0);
export const dropDrafts = (uid: string) => idb('readwrite', (s) => s.delete(range(uid)) as IDBRequest<undefined>, 'entwurf').catch(() => undefined);

/** Älteste liegengebliebene Aufnahme wiederherstellen; Unlesbares (anderer Tresor) wird entfernt */
export async function openDraft(uid: string): Promise<{ draft: Draft; blob: Blob; meta: SpicyMeta } | null> {
  const vk = holdKey();
  const keys = (await idb('readonly', (s) => s.getAllKeys(range(uid)), 'entwurf').catch(() => [])) as Array<[string, string, number]>;
  for (const id of new Set(keys.map((k) => k[1]))) {
    const read = async (at: number) => unseal(vk.key, (await idb('readonly', (s) => s.get([uid, id, at]), 'entwurf')) as Bytes, `${id}:entwurf:${at}`);
    const nums = keys.filter((k) => k[1] === id && k[2] !== META).map((k) => k[2]);
    try {
      const meta = JSON.parse(td.decode(await read(META))) as SpicyMeta;
      const parts: Blob[] = [];
      for (const at of nums) parts.push(new Blob([await read(at)]));
      const blob = new Blob(parts, { type: meta.mime });
      if (!blob.size) throw new Error('leer');
      if (meta.kind === 'video' && !meta.duration) meta.duration = await videoLength(blob);
      return { draft: draft(uid, id, vk, nums.length), blob, meta };
    } catch {
      await draft(uid, id, vk, 0).drop();
    }
  }
  return null;
}
