/**
 * Licht (LED) der hinteren Kamera. Handys haben hinten oft mehrere Linsen, und der Browser nimmt gern eine ohne LED oder meldet das
 * Licht erst spät. Deshalb: nachfragen, zur Not ausprobieren und sonst die anderen Linsen durchgehen; die richtige wird gemerkt.
 */
const KEY = 'zw.cam.led';
export const ledLens = () => localStorage.getItem(KEY);
export const forgetLedLens = () => localStorage.removeItem(KEY);

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

export async function setTorch(t: MediaStreamTrack | undefined, on: boolean): Promise<void> {
  if (!t || t.readyState !== 'live') return;
  // Größe wieder mitgeben – sonst dürfte der Browser die Auflösung ändern
  const { width, height } = t.getConstraints();
  await t.applyConstraints({ width, height, advanced: [{ torch: on } as unknown as MediaTrackConstraintSet] }).catch(() => undefined);
}

export async function hasTorch(t: MediaStreamTrack | undefined): Promise<boolean> {
  if (!t) return false;
  for (let i = 0; i < 6; i++) {
    const c = (t.getCapabilities?.() as { torch?: boolean | boolean[] } | undefined)?.torch;
    if (Array.isArray(c) ? c.includes(true) : c) return true;
    if (t.readyState !== 'live') return false;
    await wait(150);
  }
  // nicht gemeldet, geht aber vielleicht trotzdem
  await setTorch(t, true);
  const ok = (t.getSettings() as { torch?: boolean }).torch === true;
  if (ok) await setTorch(t, false);
  return ok;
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
