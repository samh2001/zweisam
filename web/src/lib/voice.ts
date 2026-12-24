/**
 * Sprachnachrichten überall abspielbar machen: Android nimmt WebM/Opus auf, das iPhones ohne Längenangabe „abspielen“, ohne
 * dass etwas zu hören ist (Zeit läuft endlos weiter). Deshalb wird jede Aufnahme vor dem Senden zu WAV (Sprache, 16 kHz) –
 * das kann jedes Gerät. Ältere Nachrichten werden beim Empfänger umgewandelt.
 */
const RATE = 16000;

export async function toWav(src: Blob): Promise<Blob> {
  const raw = await src.arrayBuffer();
  // Offline-Kontext: braucht keine Bedienung, rechnet gleich auf 16 kHz um
  const ctx = new OfflineAudioContext(1, 1, RATE);
  const buf = await new Promise<AudioBuffer>((ok, bad) => {
    const p = ctx.decodeAudioData(raw, ok, bad);
    p?.catch?.(bad);
  });
  const n = buf.length;
  if (!n) throw new Error('leer');
  const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  out.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVEfmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, buf.sampleRate, true);
  out.setUint32(28, buf.sampleRate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  str(36, 'data');
  out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (const c of chans) v += c[i];
    v = Math.max(-1, Math.min(1, v / chans.length));
    out.setInt16(44 + i * 2, v * 32767, true);
  }
  return new Blob([out.buffer], { type: 'audio/wav' });
}

const cache = new Map<string, Promise<string>>();

/** Abspielbare Adresse einer Sprachnachricht (WAV direkt, Älteres einmal umgewandelt) */
export function playableUrl(fileId: string, url: string): Promise<string> {
  let p = cache.get(fileId);
  if (!p) {
    p = (async () => {
      const r = await fetch(url, { credentials: 'same-origin' });
      if (!r.ok) throw new Error('nicht geladen');
      const b = await r.blob();
      if (b.type.startsWith('audio/wav')) return URL.createObjectURL(b);
      return URL.createObjectURL(await toWav(b).catch(() => b));
    })();
    p.catch(() => cache.delete(fileId));
    cache.set(fileId, p);
    // alte Umwandlungen freigeben
    if (cache.size > 30) {
      const [k, old] = cache.entries().next().value!;
      cache.delete(k);
      void old.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
    }
  }
  return p;
}

/** iPhone: auch bei Stummschalter hörbar und über den Lautsprecher (iOS 16.4+) */
export function audioSession(type: 'playback' | 'play-and-record' | 'auto') {
  try {
    const s = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (s) s.type = type;
  } catch {
    /* egal */
  }
}
