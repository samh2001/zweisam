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
  if (!a) return null;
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
  return o;
}
/** Abstand der Klingelmelodie; laufende Töne zum Abbrechen */
export const RING_LOOP = 2800;
const ringing: OscillatorNode[] = [];

export const sounds = {
  /** Scan erkannt */
  beep: () => void tone(1320, 0, 0.09, 'square', 0.06),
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
  /** Eingehender Anruf */
  ring: () => {
    ringing.length = 0;
    const mel = [659, 784, 988, 784, 1175, 988, 0, 659, 784, 988, 1319, 1175];
    mel.forEach((f, i) => {
      if (!f) return;
      ringing.push(...[tone(f, i * 0.17, 0.42, 'triangle', 0.42), tone(f * 2, i * 0.17, 0.22, 'sine', 0.13)].filter((o) => !!o));
    });
  },
  /** Klingeln/Freizeichen sofort aus */
  hush: () => {
    for (const o of ringing.splice(0)) {
      try {
        o.stop();
      } catch {
        /* schon vorbei */
      }
    }
  },
  /** Freizeichen */
  dial: () => {
    const o = tone(425, 0, 0.9, 'sine', 0.07);
    if (o) ringing.push(o);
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

// ---------------------------------------------------------------- Kleine Effekte an der Stelle des Antippens

let lastPt = { x: 0, y: 0, t: 0 };
if (typeof window !== 'undefined')
  window.addEventListener(
    'pointerdown',
    (e) => {
      lastPt = { x: e.clientX, y: e.clientY, t: Date.now() };
    },
    { capture: true, passive: true },
  );

type Point = { x: number; y: number };
function pointOf(at?: Point | Element | null): Point {
  if (at && 'getBoundingClientRect' in at) {
    const r = at.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  if (at) return at;
  if (Date.now() - lastPt.t < 4000 && lastPt.x) return lastPt;
  return { x: innerWidth / 2, y: innerHeight / 2 };
}

const KINDS = {
  sparkle: { glyphs: ['✦', '✧', '•', '✦'], colors: ['var(--accent)', '#f6c343', '#ff8fb1', '#7cc6ff'], size: [10, 18], dist: [28, 64], up: 0 },
  hearts: { glyphs: ['\u2764\uFE0E', '\u2665', '\u2764\uFE0E', '\u2665'], colors: ['#ff5d8f', '#ff8fb1', '#e0558a'], size: [14, 24], dist: [30, 80], up: 40 },
  stars: { glyphs: ['★', '✦', '★'], colors: ['#f6c343', '#ffd86b', '#f2b01e'], size: [12, 22], dist: [34, 80], up: 10 },
  crumbs: { glyphs: ['●', '■', '▲', '●'], colors: ['#f6c343', '#d49a12', '#b98a50', '#e9c98f'], size: [4, 9], dist: [20, 56], up: -40 },
  food: { glyphs: ['🍝', '🥗', '🍕', '🥨', '🍜'], colors: ['#000'], size: [16, 24], dist: [30, 70], up: 30 },
  party: { glyphs: ['🎉', '✨', '🎊', '⭐'], colors: ['#000'], size: [16, 26], dist: [40, 90], up: 30 },
} as const;
export type BurstKind = keyof typeof KINDS;

/** Kleiner Funkenregen an einer Stelle (Standard: dort, wo zuletzt getippt wurde) */
export function burst(kind: BurstKind = 'sparkle', at?: Point | Element | null, count = 10) {
  if (!motionAllowed()) return;
  // Wer keine Emojis mag, bekommt Funken statt Essens-/Party-Emojis
  if (document.documentElement.dataset.glyphs === 'icons' && (kind === 'food' || kind === 'party')) kind = 'sparkle';
  const k = KINDS[kind];
  const p = pointOf(at);
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  document.body.appendChild(layer);
  for (let i = 0; i < count; i++) {
    const el = document.createElement('span');
    el.className = 'fx-p';
    el.textContent = k.glyphs[i % k.glyphs.length];
    const size = k.size[0] + Math.random() * (k.size[1] - k.size[0]);
    el.style.cssText = `left:${p.x}px;top:${p.y}px;font-size:${size}px;color:${k.colors[i % k.colors.length]}`;
    layer.appendChild(el);
    const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.6;
    const d = k.dist[0] + Math.random() * (k.dist[1] - k.dist[0]);
    const dx = Math.cos(ang) * d;
    const dy = Math.sin(ang) * d - k.up;
    const rot = (Math.random() - 0.5) * 220;
    el.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0.2) rotate(0deg)', opacity: 1 },
        { transform: `translate(calc(-50% + ${dx * 0.75}px), calc(-50% + ${dy * 0.75}px)) scale(1.1) rotate(${rot * 0.7}deg)`, opacity: 1, offset: 0.55 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy + (kind === 'crumbs' ? 50 : 14)}px)) scale(0.6) rotate(${rot}deg)`, opacity: 0 },
      ],
      { duration: 700 + Math.random() * 350, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' },
    );
  }
  setTimeout(() => layer.remove(), 1200);
}

/** Herzchen steigen vom unteren Rand auf */
export function heartRain(count = 18) {
  if (!motionAllowed()) return;
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  document.body.appendChild(layer);
  for (let i = 0; i < count; i++) {
    const el = document.createElement('span');
    el.className = 'fx-p';
    el.textContent = ['\u2764\uFE0E', '\u2665'][i % 2];
    const x = 8 + Math.random() * 84;
    el.style.cssText = `left:${x}vw;top:105vh;font-size:${18 + Math.random() * 22}px;color:#ff5d8f`;
    layer.appendChild(el);
    const sway = (Math.random() - 0.5) * 80;
    el.animate(
      [
        { transform: 'translate(-50%, 0) scale(0.6)', opacity: 0 },
        { transform: `translate(calc(-50% + ${sway / 2}px), -40vh) scale(1)`, opacity: 1, offset: 0.4 },
        { transform: `translate(calc(-50% + ${sway}px), -85vh) scale(1.1)`, opacity: 0 },
      ],
      { duration: 1900 + Math.random() * 900, delay: Math.random() * 500, easing: 'cubic-bezier(0.3, 0.6, 0.4, 1)', fill: 'both' },
    );
  }
  setTimeout(() => layer.remove(), 3600);
}

/** Feuerwerk: ein paar Raketen, die oben aufplatzen */
export function fireworks(rockets = 5) {
  if (!motionAllowed()) return;
  const c = document.createElement('canvas');
  c.className = 'confetti';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = innerWidth * dpr;
  c.height = innerHeight * dpr;
  document.body.appendChild(c);
  const g = c.getContext('2d')!;
  g.scale(dpr, dpr);
  const PAL = ['#f6c343', '#ff5d8f', '#7cc6ff', '#8be38b', '#c39bff', '#ff9f5a'];
  type R = { x: number; y: number; vy: number; ty: number; color: string; at: number; boom: boolean };
  type P = { x: number; y: number; vx: number; vy: number; life: number; color: string };
  const rs: R[] = Array.from({ length: rockets }, (_, i) => ({
    x: innerWidth * (0.15 + Math.random() * 0.7),
    y: innerHeight + 10,
    vy: -(9 + Math.random() * 3),
    ty: innerHeight * (0.18 + Math.random() * 0.25),
    color: PAL[i % PAL.length],
    at: i * 260 + Math.random() * 120,
    boom: false,
  }));
  const ps: P[] = [];
  const t0 = performance.now();
  const frame = (t: number) => {
    const el = t - t0;
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = 'rgba(0,0,0,0.28)';
    g.fillRect(0, 0, innerWidth, innerHeight);
    g.globalCompositeOperation = 'lighter';
    for (const r of rs) {
      if (r.boom || el < r.at) continue;
      r.y += r.vy;
      r.vy *= 0.985;
      g.fillStyle = r.color;
      g.beginPath();
      g.arc(r.x, r.y, 2.4, 0, Math.PI * 2);
      g.fill();
      if (r.y <= r.ty) {
        r.boom = true;
        const n = 46;
        for (let i = 0; i < n; i++) {
          const a = (Math.PI * 2 * i) / n;
          const s = 2.2 + Math.random() * 2.6;
          ps.push({ x: r.x, y: r.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, color: Math.random() < 0.25 ? '#fff' : r.color });
        }
      }
    }
    for (const p of ps) {
      p.vy += 0.05;
      p.vx *= 0.985;
      p.vy *= 0.985;
      p.x += p.vx;
      p.y += p.vy;
      p.life -= 0.012;
      if (p.life <= 0) continue;
      g.globalAlpha = Math.max(0, p.life);
      g.fillStyle = p.color;
      g.beginPath();
      g.arc(p.x, p.y, 2.1, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
    }
    if (el < 3600) requestAnimationFrame(frame);
    else c.remove();
  };
  requestAnimationFrame(frame);
}

export const sfx = {
  pop: () => tone(880, 0, 0.07, 'sine', 0.1),
  scrape: () => {
    for (let i = 0; i < 4; i++) tone(180 + Math.random() * 60, i * 0.11, 0.08, 'sawtooth', 0.035);
  },
  sticker: () => {
    tone(320, 0, 0.05, 'triangle', 0.14);
    tone(1200, 0.05, 0.12, 'sine', 0.08);
  },
};

/**
 * Abhak-Feier: großer Haken, der sich zeichnet, Ringe, Funken, Konfetti – kurz, dann weg (antippen schließt sofort).
 * `partial` = nur der eigene Teil einer gemeinsamen Aufgabe (halber Ring, ruhiger).
 */
export function celebrate(o: { title: string; sub?: string; head?: string; partial?: boolean; together?: boolean }) {
  document.querySelector('.celebrate')?.remove();
  const el = document.createElement('div');
  el.className = `celebrate${o.partial ? ' partial' : ''}${o.together ? ' together' : ''}`;
  el.setAttribute('role', 'status');
  const head = o.head ?? (o.partial ? 'Dein Teil ist erledigt' : o.together ? 'Gemeinsam geschafft!' : 'Erledigt!');
  el.innerHTML = `
    <div class="cel-card">
      <div class="cel-badge">
        <span class="cel-ring r1"></span><span class="cel-ring r2"></span>
        ${Array.from({ length: 10 }, (_, i) => `<span class="cel-spark" style="--a:${i * 36}deg;--d:${(i % 3) * 40}ms"></span>`).join('')}
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle class="cel-track" cx="60" cy="60" r="52" />
          <circle class="cel-circle" cx="60" cy="60" r="52" />
          <path class="cel-check" d="M37 62 L53 78 L84 45" />
        </svg>
      </div>
      <div class="cel-head"></div>
      <div class="cel-title"></div>
      ${o.sub ? '<div class="cel-sub"></div>' : ''}
    </div>`;
  el.querySelector('.cel-head')!.textContent = head;
  el.querySelector('.cel-title')!.textContent = o.title;
  if (o.sub) el.querySelector('.cel-sub')!.textContent = o.sub;
  let gone = false;
  const close = () => {
    if (gone) return;
    gone = true;
    el.classList.add('out');
    setTimeout(() => el.remove(), 320);
  };
  el.addEventListener('pointerdown', close);
  document.body.appendChild(el);
  setTimeout(close, motionAllowed() ? (o.partial ? 1500 : 1900) : 1100);
  if (motionAllowed()) setTimeout(() => confetti({ stars: !o.partial, count: o.partial ? 50 : o.together ? 170 : 120 }), 380);
}
