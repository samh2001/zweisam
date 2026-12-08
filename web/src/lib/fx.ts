/** Kleine Effekte: Töne (WebAudio, ohne Dateien) und Konfetti (Canvas). */
import { motionAllowed } from './theme';

let ctx: AudioContext | null = null;
let soundsOn = true;
export function setSoundsEnabled(on: boolean) {
  soundsOn = on;
}

function audio(): AudioContext | null {
  if (!soundsOn) return null;
  try {
    ctx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = 'sine', vol = 0.18) {
  const a = audio();
  if (!a) return;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.value = freq;
  const t = a.currentTime + start;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

export const sounds = {
  /** Scan erkannt */
  beep: () => tone(1320, 0, 0.09, 'square', 0.06),
  /** Scan unbekannt */
  unknown: () => {
    tone(520, 0, 0.12, 'triangle', 0.12);
    tone(390, 0.13, 0.16, 'triangle', 0.12);
  },
  /** Erledigt */
  done: () => {
    tone(660, 0, 0.12);
    tone(990, 0.08, 0.18);
  },
  /** Stern */
  star: () => {
    [784, 988, 1175, 1568].forEach((f, i) => tone(f, i * 0.08, 0.28, 'sine', 0.14));
  },
  /** Stempel */
  stamp: () => {
    tone(140, 0, 0.18, 'square', 0.12);
    tone(90, 0.02, 0.22, 'sine', 0.2);
  },
};

/** Ton beim ersten Antippen freischalten (Browser verlangen eine Bedienung) */
export function unlockAudio() {
  const f = () => {
    audio();
    window.removeEventListener('pointerdown', f);
    window.removeEventListener('keydown', f);
  };
  window.addEventListener('pointerdown', f);
  window.addEventListener('keydown', f);
}

const COLORS = ['#f6c343', '#e8684a', '#3d74c5', '#2f9e6b', '#b03a6a', '#8b6fe0', '#ffffff'];

export function confetti(opts: { stars?: boolean; count?: number } = {}) {
  if (!motionAllowed()) return;
  const c = document.createElement('canvas');
  c.className = 'confetti';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = innerWidth * dpr;
  c.height = innerHeight * dpr;
  document.body.appendChild(c);
  const g = c.getContext('2d')!;
  g.scale(dpr, dpr);
  const n = opts.count ?? 140;
  const parts = Array.from({ length: n }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 120,
    y: innerHeight * 0.55,
    vx: (Math.random() - 0.5) * 14,
    vy: -Math.random() * 16 - 6,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    s: 6 + Math.random() * 8,
    c: COLORS[Math.floor(Math.random() * COLORS.length)],
    star: opts.stars && Math.random() < 0.45,
  }));
  const t0 = performance.now();
  const frame = (t: number) => {
    const el = t - t0;
    g.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) {
      p.vy += 0.38;
      p.vx *= 0.99;
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;
      g.save();
      g.globalAlpha = Math.max(0, 1 - el / 2600);
      g.translate(p.x, p.y);
      g.rotate(p.r);
      g.fillStyle = p.star ? '#f6c343' : p.c;
      if (p.star) {
        g.beginPath();
        for (let i = 0; i < 10; i++) {
          const rad = i % 2 ? p.s * 0.45 : p.s;
          const a = (i * Math.PI) / 5;
          g.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
        }
        g.fill();
      } else g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      g.restore();
    }
    if (el < 2700) requestAnimationFrame(frame);
    else c.remove();
  };
  requestAnimationFrame(frame);
}

/** Kurzes Vibrieren am Handy (falls unterstützt) */
export function buzz(ms = 15) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* egal */
  }
}
