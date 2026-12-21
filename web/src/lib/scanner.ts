/**
 * Barcode-Scanner:
 * 1. Hand-/Funkscanner (HID): tippen sehr schnell Ziffern + Enter. Wir erkennen solche „Tastenstöße“ global,
 *    ohne normale Eingaben zu stören – landet ein Scan in einem Textfeld, wird der Text dort wiederhergestellt
 *    und das Absenden per Enter verhindert.
 * 2. Kamera: BarcodeDetector (nativ oder lokale WebAssembly-Variante, kein Nachladen aus dem Internet).
 *    Jeder Code zählt nur einmal, bis er `cooldown` Sekunden lang nicht mehr im Bild war.
 */
import { isValidGtin, cleanBarcode } from '@shared/shopping';

// ---------------------------------------------------------------- HID

const MAX_GAP = 45; // ms zwischen Tasten eines Scanners
const MIN_LEN = 6;

interface Burst {
  chars: string;
  last: number;
  first: number;
  target: HTMLInputElement | HTMLTextAreaElement | null;
  before: string | null;
  selStart: number | null;
  selEnd: number | null;
}

/** Wert eines (React-)Eingabefelds setzen, sodass React die Änderung mitbekommt */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function editable(el: Element | null): HTMLInputElement | HTMLTextAreaElement | null {
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement && ['text', 'search', 'number', 'tel', 'email', 'url', 'password', ''].includes(el.type)) return el;
  return null;
}

/**
 * Startet die Erkennung von Hand-/Funkscannern. Gibt eine Stopp-Funktion zurück.
 * `onScan` wird genau einmal pro erkanntem Code aufgerufen.
 */
export function startHidScanner(onScan: (code: string) => void): () => void {
  let b: Burst | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const finish = (viaEnter: boolean, ev?: KeyboardEvent) => {
    if (timer) clearTimeout(timer);
    timer = null;
    const cur = b;
    b = null;
    if (!cur || cur.chars.length < MIN_LEN) return false;
    // Durchschnittlich sehr schnell getippt → Scanner
    const avg = (cur.last - cur.first) / Math.max(1, cur.chars.length - 1);
    if (avg > MAX_GAP) return false;
    const code = cleanBarcode(cur.chars);
    if (!code) return false;
    if (viaEnter && ev) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    // Eingabe im Textfeld zurücksetzen
    if (cur.target && cur.before !== null && document.contains(cur.target)) {
      setNativeValue(cur.target, cur.before);
      try {
        if (cur.selStart !== null) cur.target.setSelectionRange(cur.selStart, cur.selEnd ?? cur.selStart);
      } catch {
        /* nicht jedes Feld kann Auswahl */
      }
    }
    onScan(code);
    return true;
  };

  const onKey = (ev: KeyboardEvent) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const now = performance.now();
    if (ev.key === 'Enter' || ev.key === 'Tab') {
      if (b && now - b.last <= 120) finish(true, ev);
      else b = null;
      return;
    }
    if (ev.key.length !== 1 || !/[0-9A-Za-z-]/.test(ev.key)) {
      if (ev.key !== 'Shift') b = null;
      return;
    }
    if (b && now - b.last > MAX_GAP * 2.2) b = null;
    if (!b) {
      const t = editable(document.activeElement);
      b = {
        chars: '',
        first: now,
        last: now,
        target: t,
        before: t ? t.value : null,
        selStart: t ? t.selectionStart : null,
        selEnd: t ? t.selectionEnd : null,
      };
    }
    b.chars += ev.key;
    b.last = now;
    // Manche Scanner senden kein Enter → nach kurzer Pause abschließen
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => finish(false), 140);
  };

  window.addEventListener('keydown', onKey, true);
  return () => {
    window.removeEventListener('keydown', onKey, true);
    if (timer) clearTimeout(timer);
  };
}

// ---------------------------------------------------------------- Kamera

type Detector = { detect(src: CanvasImageSource): Promise<Array<{ rawValue: string; format: string }>> };
let detectorPromise: Promise<Detector> | null = null;

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];

export function getDetector(): Promise<Detector> {
  detectorPromise ??= (async () => {
    const Native = (globalThis as unknown as { BarcodeDetector?: { new (o: unknown): Detector; getSupportedFormats(): Promise<string[]> } })
      .BarcodeDetector;
    if (Native) {
      try {
        const sup = await Native.getSupportedFormats();
        if (sup.includes('ean_13')) return new Native({ formats: FORMATS.filter((f) => sup.includes(f)) });
      } catch {
        /* auf WebAssembly ausweichen */
      }
    }
    const [{ BarcodeDetector, setZXingModuleOverrides }, wasm] = await Promise.all([
      import('barcode-detector/ponyfill'),
      import('zxing-wasm/reader/zxing_reader.wasm?url'),
    ]);
    setZXingModuleOverrides({
      locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? (wasm as { default: string }).default : prefix + path),
    });
    return new BarcodeDetector({ formats: FORMATS as never }) as unknown as Detector;
  })();
  detectorPromise.catch(() => (detectorPromise = null));
  return detectorPromise;
}

export async function listCameras(): Promise<Array<{ id: string; label: string }>> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Kamera ${i + 1}` }));
  } catch {
    return [];
  }
}

export interface CameraScanner {
  stop(): void;
  /** Standbild in voller Auflösung aufnehmen und darin suchen (wie ein Foto) */
  snap(): Promise<string[]>;
  /** Taschenlampe (falls das Handy sie anbietet) */
  torch(on: boolean): Promise<boolean>;
  hasTorch: boolean;
  /** Zoomstufen, die die Kamera kann (leer = kein Zoom) */
  zooms: number[];
  zoom(level: number): Promise<boolean>;
  zoomLevel: number;
}

export interface CameraOptions {
  video: HTMLVideoElement;
  cameraId?: string | null;
  /** ms Pause zwischen zwei Erkennungsversuchen */
  interval?: number;
  /** Sekunden, die ein Code weg sein muss, bevor er erneut zählt */
  cooldown?: number;
  onScan: (code: string) => void;
  onSeen?: (code: string) => void;
  onError?: (msg: string) => void;
}

function plausible(code: string): boolean {
  if (/^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length)) return isValidGtin(code);
  return !!cleanBarcode(code);
}

/** Bildausschnitt (Mitte) verkleinert auf eine Leinwand – schneller und treffsicherer bei kleinen Codes */
function crop(src: CanvasImageSource, sw: number, sh: number, part: { w: number; h: number }, maxW: number): HTMLCanvasElement {
  const cw = Math.round(sw * part.w);
  const ch = Math.round(sh * part.h);
  const scale = Math.min(1, maxW / cw);
  const c = document.createElement('canvas');
  c.width = Math.round(cw * scale);
  c.height = Math.round(ch * scale);
  c.getContext('2d', { willReadFrequently: true })!.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, c.width, c.height);
  return c;
}

async function detectAll(detector: Detector, src: CanvasImageSource, w: number, h: number): Promise<string[]> {
  const tries: CanvasImageSource[] = [src, crop(src, w, h, { w: 0.8, h: 0.5 }, 1400), crop(src, w, h, { w: 0.55, h: 0.35 }, 1000)];
  for (const t of tries) {
    try {
      const res = await detector.detect(t);
      const codes = [...new Set(res.map((r) => r.rawValue.trim()).filter(plausible))];
      if (codes.length) return codes;
    } catch {
      /* nächster Versuch */
    }
  }
  return [];
}

/** Barcode aus einem Foto (Datei/Kamera-App) lesen */
export async function decodeImage(file: Blob): Promise<string[]> {
  const [detector, bmp] = await Promise.all([getDetector(), createImageBitmap(file)]);
  try {
    // sehr große Fotos erst verkleinern
    const max = 2000;
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    let src: CanvasImageSource = bmp;
    if (scale < 1) {
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
      src = c;
    }
    const w = scale < 1 ? Math.round(bmp.width * scale) : bmp.width;
    const h = scale < 1 ? Math.round(bmp.height * scale) : bmp.height;
    return await detectAll(detector, src, w, h);
  } finally {
    bmp.close();
  }
}

type VideoWithFrames = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };

export async function startCamera(o: CameraOptions): Promise<CameraScanner> {
  let stopped = false;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const lastSeen = new Map<string, number>();
  /** Lesungen je Code: erst die zweite übereinstimmende Lesung zählt (gegen Fehllesungen) */
  const reads = new Map<string, { n: number; t: number }>();
  let lastLong = 0;
  let frame = 0;

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    stream?.getTracks().forEach((t) => t.stop());
    o.video.srcObject = null;
  };
  const dead: CameraScanner = { stop, snap: async () => [], torch: async () => false, hasTorch: false, zooms: [], zoom: async () => false, zoomLevel: 1 };

  // Erkennung parallel zur Kamera laden – spart beim ersten Öffnen spürbar Zeit
  const detP = getDetector();
  detP.catch(() => undefined);
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: o.cameraId
        ? { deviceId: { exact: o.cameraId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
  } catch (e) {
    const name = (e as Error).name;
    o.onError?.(
      name === 'NotAllowedError'
        ? 'Kamerazugriff wurde nicht erlaubt'
        : name === 'NotFoundError' || name === 'OverconstrainedError'
          ? 'Keine Kamera gefunden'
          : 'Kamera konnte nicht gestartet werden',
    );
    return dead;
  }
  if (stopped) {
    stop();
    return dead;
  }
  const track = stream.getVideoTracks()[0];
  // Dauer-Autofokus und etwas Zoom (Barcodes sind klein), wenn die Kamera das kann
  const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown> & { focusMode?: string[]; zoom?: { min: number; max: number }; torch?: boolean };
  const adv: Record<string, unknown> = {};
  if (caps.focusMode?.includes('continuous')) adv.focusMode = 'continuous';
  const zooms = caps.zoom && caps.zoom.max >= 1.5 ? [1, 1.5, 2, 3].filter((z) => z >= caps.zoom!.min && z <= caps.zoom!.max) : [];
  const savedZoom = Number(localStorage.getItem('zw.camzoom')) || 1.5;
  let zoomLevel = 1;
  if (zooms.length) {
    zoomLevel = zooms.includes(savedZoom) ? savedZoom : zooms.reduce((a, b) => (Math.abs(b - 1.5) < Math.abs(a - 1.5) ? b : a));
    adv.zoom = zoomLevel;
  }
  if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] } as MediaTrackConstraints).catch(() => undefined);

  o.video.srcObject = stream;
  o.video.muted = true;
  o.video.setAttribute('playsinline', 'true');
  await o.video.play().catch(() => undefined);

  let detector: Detector;
  try {
    detector = await detP;
  } catch {
    o.onError?.('Barcode-Erkennung nicht verfügbar');
    return { ...dead, stop };
  }

  const cooldownMs = (o.cooldown ?? 3) * 1000;
  const handle = (codes: string[], sure = false) => {
    const now = performance.now();
    if (codes.some((c) => c.length >= 12)) lastLong = now;
    for (const code of codes) {
      // kurzer Code direkt neben einem langen = meist nur ein Teil davon gelesen
      if (code.length === 8 && now - lastLong < 1500 && !codes.every((c) => c.length === 8)) continue;
      o.onSeen?.(code);
      const r = reads.get(code);
      const n = r && now - r.t < 1500 ? r.n + 1 : 1;
      reads.set(code, { n, t: now });
      // jeder Code muss zweimal kurz hintereinander gleich gelesen werden (Foto/Auslöser: einmal reicht)
      if (n < 2 && !sure) continue;
      const prev = lastSeen.get(code);
      lastSeen.set(code, now);
      if (prev === undefined || now - prev > cooldownMs) o.onScan(code);
    }
    if (reads.size > 40) for (const [k, v] of reads) if (now - v.t > 3000) reads.delete(k);
  };
  const v = o.video as VideoWithFrames;
  const tick = async () => {
    if (stopped) return;
    try {
      if (v.readyState >= 2 && !document.hidden && v.videoWidth) {
        // abwechselnd ganzes Bild, Mitte in voller Auflösung und breiter Streifen – findet auch kleine/entfernte Codes
        const k = frame++ % 3;
        const src = k === 0 ? v : k === 1 ? crop(v, v.videoWidth, v.videoHeight, { w: 0.6, h: 0.4 }, 1280) : crop(v, v.videoWidth, v.videoHeight, { w: 0.92, h: 0.3 }, 1600);
        const res = await detector.detect(src);
        handle([...new Set(res.map((r) => r.rawValue.trim()).filter(plausible))]);
      }
    } catch {
      /* einzelnes Bild nicht lesbar */
    }
    if (stopped) return;
    const gap = o.interval ?? 40;
    // nächstes frisches Kamerabild abwarten statt fester Pause
    if (v.requestVideoFrameCallback) timer = setTimeout(() => v.requestVideoFrameCallback!(() => void tick()), gap);
    else timer = setTimeout(tick, Math.max(gap, 90));
  };
  void tick();

  const snap = async (): Promise<string[]> => {
    if (stopped) return [];
    let codes: string[] = [];
    const IC = (globalThis as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { takePhoto(): Promise<Blob> } }).ImageCapture;
    if (IC) {
      try {
        const blob = await new IC(track).takePhoto();
        codes = await decodeImage(blob);
      } catch {
        /* auf Standbild aus dem Video ausweichen */
      }
    }
    if (!codes.length && v.videoWidth) {
      const c = document.createElement('canvas');
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      c.getContext('2d')!.drawImage(v, 0, 0);
      codes = await detectAll(detector, c, c.width, c.height);
    }
    if (codes.length) {
      lastSeen.clear();
      handle(codes, true);
    }
    return codes;
  };
  const zoom = async (level: number) => {
    try {
      await track.applyConstraints({ advanced: [{ zoom: level } as unknown as MediaTrackConstraintSet] });
      localStorage.setItem('zw.camzoom', String(level));
      scanner.zoomLevel = level;
      return true;
    } catch {
      return false;
    }
  };
  const torch = async (on: boolean) => {
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as unknown as MediaTrackConstraintSet] });
      return true;
    } catch {
      return false;
    }
  };
  const scanner: CameraScanner = { stop, snap, torch, hasTorch: !!caps.torch, zooms, zoom, zoomLevel };
  return scanner;
}
