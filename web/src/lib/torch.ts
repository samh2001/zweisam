/**
 * Licht (LED) der hinteren Kamera. Handys haben hinten oft mehrere Linsen, und der Browser nimmt gern eine ohne LED oder meldet das
 * Licht erst spät. Deshalb: nachfragen, zur Not ausprobieren und sonst die anderen Linsen durchgehen; die richtige wird gemerkt.
 */
const KEY = 'zw.cam.led';
export const ledLens = () => localStorage.getItem(KEY);
export const forgetLedLens = () => localStorage.removeItem(KEY);

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

type LightCaps = { torch?: boolean | boolean[] };
const reports = (t: MediaStreamTrack) => {
  const c = (t.getCapabilities?.() as LightCaps | undefined)?.torch;
  return Array.isArray(c) ? c.includes(true) : !!c;
};

const dimmed = new WeakSet<MediaStreamTrack>();
const exposure = (t: MediaStreamTrack) => {
  const c = (t.getCapabilities?.() as { exposureCompensation?: { min?: number; step?: number } } | undefined)?.exposureCompensation;
  return c?.min && c.min < 0 ? { min: Math.max(c.min, -4), step: c.step || 0.1 } : null;
};
export const canDim = (t: MediaStreamTrack | undefined) => !!t && !!exposure(t);

/** Nur das Licht (und Belichtung), nie die Bildgröße: Chrome lehnt Licht und Bildgröße in einem Aufruf ab */
export async function setTorch(t: MediaStreamTrack | undefined, on: boolean, level = 1): Promise<boolean> {
  if (!t || t.readyState !== 'live') return false;
  // Eine LED-Stärke gibt es im Browser nicht: dunkler heißt hier knapper belichten
  const ev = exposure(t);
  if (ev && ((on && level < 1) || dimmed.has(t))) {
    const want = on ? Math.round(((1 - level) * ev.min) / ev.step) * ev.step : 0;
    const ok = await t.applyConstraints({ advanced: [{ torch: on, exposureCompensation: want } as unknown as MediaTrackConstraintSet] }).then(
      () => true,
      () => false,
    );
    if (ok) {
      if (want) dimmed.add(t);
      else dimmed.delete(t);
      return true;
    }
  }
  try {
    await t.applyConstraints({ advanced: [{ torch: on } as unknown as MediaTrackConstraintSet] });
    return true;
  } catch (e) {
    console.warn('Licht', e);
    return false;
  }
}

export async function hasTorch(t: MediaStreamTrack | undefined): Promise<boolean> {
  if (!t) return false;
  if (reports(t)) return true;
  // Android liest die Angaben der Kamera erst auf Nachfrage – das kann ein, zwei Sekunden dauern
  const IC = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { getPhotoCapabilities(): Promise<unknown> } }).ImageCapture;
  if (IC) await Promise.race([Promise.resolve().then(() => new IC(t).getPhotoCapabilities()).catch(() => undefined), wait(2500)]);
  for (let i = 0; i < 10; i++) {
    if (reports(t)) return true;
    if (t.readyState !== 'live') return false;
    await wait(150);
  }
  // nicht gemeldet, geht aber vielleicht trotzdem
  const ok = (await setTorch(t, true)) && (t.getSettings() as { torch?: boolean }).torch === true;
  if (ok) await setTorch(t, false);
  return ok;
}

/** Android: die Hauptkamera hinten (Nr. 0) – der Browser nimmt von sich aus manchmal Weitwinkel oder Makro. Sonst null. */
export async function mainLens(): Promise<string | null> {
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  return all.find((d) => d.kind === 'videoinput' && d.deviceId && /\b0, facing back/i.test(d.label))?.deviceId ?? null;
}

/** Andere hintere Linsen durchprobieren (vorher muss die Kamera zu sein). Findet sie eine mit LED, wird sie gemerkt. */
export async function findLedLens(skip: string | undefined, stopped: () => boolean): Promise<string | null> {
  const all = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput' && d.deviceId && d.deviceId !== skip);
  const list = all.filter((d) => !/front|vorder|user|selfie|frontal/i.test(d.label));
  // Hauptkamera zuerst: Android „camera2 0, facing back“; Weitwinkel und Tele zuletzt
  const rank = (l: string) => (/\b0, facing back/i.test(l) ? 0 : /ultra|weitwinkel|wide|tele/i.test(l) ? 2 : 1);
  list.sort((a, b) => rank(a.label) - rank(b.label));
  for (const d of list) {
    if (stopped()) return null;
    const s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: d.deviceId } } }).catch(() => null);
    const t = s?.getVideoTracks()[0];
    const ok = t?.getSettings().facingMode !== 'user' && (await hasTorch(t));
    s?.getTracks().forEach((x) => x.stop());
    if (ok) {
      localStorage.setItem(KEY, d.deviceId);
      return d.deviceId;
    }
  }
  return null;
}
