/** Sprachnachricht aufnehmen (MediaRecorder) und als WAV weitergeben – das spielt jedes Handy ab (lib/voice). */
import { useEffect, useRef, useState } from 'react';
import { audioSession, toWav } from '../../lib/voice';

export const MAX_SECONDS = 300;

function pickType(): string | undefined {
  const MR = window.MediaRecorder;
  if (!MR?.isTypeSupported) return undefined;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus'].find((t) => MR.isTypeSupported(t));
}

export function canRecord(): boolean {
  return typeof window !== 'undefined' && !!window.MediaRecorder && !!navigator.mediaDevices?.getUserMedia;
}

export interface Recording {
  blob: Blob;
  duration: number;
  name: string;
}

export function useRecorder() {
  const [state, setState] = useState<'idle' | 'starting' | 'recording'>('idle');
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const started = useRef(0);
  const timer = useRef(0);
  const raf = useRef(0);
  const ctx = useRef<AudioContext | null>(null);
  const done = useRef<((r: Recording | null) => void) | null>(null);
  const autoStop = useRef<(() => void) | null>(null);
  const onAuto = useRef<((r: Recording) => void) | null>(null);

  const cleanup = () => {
    window.clearInterval(timer.current);
    cancelAnimationFrame(raf.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void ctx.current?.close().catch(() => undefined);
    ctx.current = null;
    rec.current = null;
    setState('idle');
    setSeconds(0);
    setLevel(0);
  };
  useEffect(() => () => {
    done.current = null;
    try {
      rec.current?.stop();
    } catch {
      /* egal */
    }
    cleanup();
  }, []);

  const start = async () => {
    if (state !== 'idle') return;
    setState('starting');
    try {
      audioSession('play-and-record');
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = s;
      const type = pickType();
      const r = new MediaRecorder(s, type ? { mimeType: type } : undefined);
      chunks.current = [];
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = () => {
        const duration = (Date.now() - started.current) / 1000;
        const mime = r.mimeType || type || 'audio/webm';
        const blob = new Blob(chunks.current, { type: mime });
        const cb = done.current;
        done.current = null;
        cleanup();
        audioSession('auto');
        if (!cb) return;
        if (!blob.size) return cb(null);
        const orig = { blob, duration, name: `sprachnachricht.${mime.includes('mp4') || mime.includes('aac') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm'}` };
        // WAV spielt jedes Handy; klappt das Umwandeln nicht, geht die Aufnahme wie sie ist raus
        void toWav(blob).then(
          (w) => cb({ blob: w, duration: (w.size - 44) / 32000, name: 'sprachnachricht.wav' }),
          () => cb(orig),
        );
      };
      rec.current = r;
      started.current = Date.now();
      r.start(250);
      setState('recording');
      timer.current = window.setInterval(() => {
        const sec = (Date.now() - started.current) / 1000;
        setSeconds(sec);
        if (sec >= MAX_SECONDS) autoStop.current?.();
      }, 200);
      // Pegel für die Anzeige
      try {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ac = new AC();
        ctx.current = ac;
        const an = ac.createAnalyser();
        an.fftSize = 256;
        ac.createMediaStreamSource(s).connect(an);
        const buf = new Uint8Array(an.fftSize);
        const tick = () => {
          an.getByteTimeDomainData(buf);
          let peak = 0;
          for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
          setLevel(Math.min(1, peak / 64));
          raf.current = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        /* ohne Pegel */
      }
    } catch (e) {
      cleanup();
      throw new Error(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Mikrofon nicht erlaubt – in den Einstellungen des Handys freigeben' : 'Mikrofon nicht verfügbar');
    }
  };

  /** Beenden; liefert die Aufnahme (oder null bei Abbruch/leer) */
  const stop = (keep = true): Promise<Recording | null> =>
    new Promise((resolve) => {
      const r = rec.current;
      if (!r) return resolve(null);
      done.current = keep ? resolve : () => resolve(null);
      try {
        r.stop();
      } catch {
        cleanup();
        resolve(null);
      }
    });
  autoStop.current = () => void stop(true).then((x) => x && onAuto.current?.(x));

  return { state, seconds, level, start, stop, onAutoStop: (f: (r: Recording) => void) => (onAuto.current = f) };
}

export function fmtSeconds(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
