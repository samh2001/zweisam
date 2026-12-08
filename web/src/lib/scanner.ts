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
}

export interface CameraOptions {
  video: HTMLVideoElement;
  cameraId?: string | null;
  /** ms zwischen zwei Erkennungsversuchen */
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

export async function startCamera(o: CameraOptions): Promise<CameraScanner> {
  let stopped = false;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const lastSeen = new Map<string, number>();
  const candidate = { code: '', n: 0 };

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    stream?.getTracks().forEach((t) => t.stop());
    o.video.srcObject = null;
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: o.cameraId
        ? { deviceId: { exact: o.cameraId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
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
    return { stop };
  }
  if (stopped) {
    stop();
    return { stop };
  }
  o.video.srcObject = stream;
  o.video.muted = true;
  o.video.setAttribute('playsinline', 'true');
  await o.video.play().catch(() => undefined);

  let detector: Detector;
  try {
    detector = await getDetector();
  } catch {
    o.onError?.('Barcode-Erkennung nicht verfügbar');
    return { stop };
  }

  const cooldownMs = (o.cooldown ?? 3) * 1000;
  const tick = async () => {
    if (stopped) return;
    try {
      if (o.video.readyState >= 2 && !document.hidden) {
        const res = await detector.detect(o.video);
        const now = performance.now();
        const codes = [...new Set(res.map((r) => r.rawValue.trim()).filter(plausible))];
        for (const code of codes) {
          o.onSeen?.(code);
          const prev = lastSeen.get(code);
          lastSeen.set(code, now);
          // Nicht-EAN-Codes zur Sicherheit zweimal hintereinander lesen
          const strict = !/^\d{8}$|^\d{12,14}$/.test(code);
          if (strict) {
            if (candidate.code === code) candidate.n++;
            else Object.assign(candidate, { code, n: 1 });
            if (candidate.n < 2) {
              lastSeen.delete(code);
              continue;
            }
          }
          if (prev === undefined || now - prev > cooldownMs) o.onScan(code);
        }
      }
    } catch {
      /* einzelnes Bild nicht lesbar */
    }
    timer = setTimeout(tick, o.interval ?? 350);
  };
  void tick();
  return { stop };
}
