/** Farbwelt, Hell/Dunkel (auch nach Uhrzeit), Dichte und Bewegung als Attribute/Variablen am <html>. */
import { FONTS, PALETTES, type DesignSettings, type FontKey } from '@shared/settings';
import { inWindow, nowIn, parseTime } from '@shared/dates';

function hexToRgb(h: string): [number, number, number] {
  const m = h.replace('#', '');
  const v = m.length === 3 ? m.split('').map((c) => c + c).join('') : m;
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Schrift auf Akzentfarbe: weiß oder dunkel, je nach Kontrast */
export function inkFor(hex: string): string {
  try {
    return luminance(hex) > 0.42 ? '#14201b' : '#ffffff';
  } catch {
    return '#ffffff';
  }
}

/** Mischt eine Farbe mit Schwarz (t = Anteil Schwarz) */
function shade(hex: string, t: number): string {
  const [r, g, b] = hexToRgb(hex).map((c) => Math.round(c * (1 - t)));
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}
/** Lesbare Textfarbe auf hellem Grund: helle (Pastell-)Farben werden abgedunkelt */
export function textOn(hex: string): string {
  try {
    let c = hex;
    for (let i = 0; i < 12 && luminance(c) > 0.16; i++) c = shade(c, 0.12);
    return c;
  } catch {
    return hex;
  }
}

export function isDarkNow(d: DesignSettings, tz: string): boolean {
  if (d.theme === 'dark') return true;
  if (d.theme === 'light') return false;
  if (d.theme === 'time') {
    const n = nowIn(tz);
    return inWindow(n.minutes, d.darkFrom, d.darkTo);
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

/** Schriften erst laden, wenn sie gewählt sind (eigene Dateien, kein fremder Server) */
const FONT_LOAD: Partial<Record<FontKey, () => Promise<unknown>>> = {
  rund: () => import('@fontsource-variable/nunito'),
  verspielt: () => import('@fontsource-variable/quicksand'),
  klassisch: () => import('@fontsource-variable/lora'),
  lesbar: () => Promise.all([import('@fontsource/atkinson-hyperlegible/400.css'), import('@fontsource/atkinson-hyperlegible/700.css')]),
  neutral: () => import('@fontsource-variable/inter'),
};
/** Schrift-Dateien bereitstellen (z. B. für die Vorschau in den Einstellungen) */
export function preloadFont(k: FontKey) {
  void FONT_LOAD[k]?.().catch(() => undefined);
}
export function applyFont(key: FontKey | undefined) {
  const k = key && FONTS[key] ? key : 'standard';
  void FONT_LOAD[k]?.().catch(() => undefined);
  document.documentElement.style.setProperty('--font', `${FONTS[k].family}, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`);
  document.documentElement.dataset.font = k;
}

export function applyTheme(d: DesignSettings, tz: string, opts: { wall: boolean }) {
  const root = document.documentElement;
  const dark = isDarkNow(d, tz);
  const pal = PALETTES[d.palette] ?? PALETTES.salbei;
  const accent = d.accent ?? (dark ? pal.accentDark : pal.accent);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-ink', inkFor(accent));
  root.style.setProperty('--accent-text', dark ? accent : textOn(accent));
  root.style.setProperty('--bg', dark ? pal.tintDark : pal.tint);
  root.style.setProperty('--fs', String(Math.min(1.4, Math.max(0.85, d.fontScale || 1))));
  root.dataset.bg = d.background;
  applyFont(d.font);
  root.dataset.cards = d.cardStyle;
  root.dataset.density = d.density;
  // „volle Bewegung“ respektiert trotzdem die Systemeinstellung „Bewegung reduzieren“
  root.dataset.motion = d.animations === 'full' ? 'auto' : d.animations;
  if (opts.wall) root.dataset.wall = '1';
  else delete root.dataset.wall;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? pal.tintDark : pal.tint);
}

export function motionAllowed(): boolean {
  const m = document.documentElement.dataset.motion;
  if (m === 'off' || m === 'reduced') return false;
  return !(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
}

/** Minuten bis zum nächsten Hell/Dunkel-Wechsel nach Uhrzeit (für Zeitgeber) */
export function msUntilNextSwitch(d: DesignSettings, tz: string): number {
  if (d.theme !== 'time') return 10 * 60_000;
  const n = nowIn(tz);
  const now = n.minutes;
  const cand = [parseTime(d.darkFrom), parseTime(d.darkTo)].map((t) => (t - now + 1440) % 1440 || 1440);
  return Math.max(30_000, Math.min(...cand) * 60_000 - n.ss * 1000 + 1000);
}
