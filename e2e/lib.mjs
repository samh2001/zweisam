// Hilfen für die Browser-Abnahme (Playwright). Läuft gegen einen frisch gestarteten Server.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
export const { chromium } = require('playwright');

export let BASE = process.env.E2E_BASE || 'http://localhost:8091';
export function setBase(b) {
  BASE = b;
}
export const SHOTS = process.env.E2E_SHOTS || path.resolve('e2e/screenshots');
export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: Number(process.env.E2E_DPR || 1) };
export const WALL = { viewport: { width: 1280, height: 800 }, hasTouch: true, deviceScaleFactor: Number(process.env.E2E_DPR || 1) };
export const PC = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.E2E_DPR || 1) };

const results = [];
let current = '';
let failHook = null;
/** Bei Fehlschlag: Bildschirmfotos aller offenen Seiten (zur Fehlersuche). */
export function onFail(fn) {
  failHook = fn;
}

export async function check(name, fn) {
  current = name;
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t });
    console.log(`  ✓ ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t, error: String(e?.message ?? e).split('\n').slice(0, 6).join('\n') });
    try {
      await failHook?.(name);
    } catch {
      /* egal */
    }
    console.log(`  ✗ ${name}\n    ${String(e?.message ?? e).split('\n').slice(0, 6).join('\n    ')}`);
  }
}

export function summary() {
  const ok = results.filter((r) => r.ok).length;
  console.log(`\n${ok}/${results.length} Prüfungen bestanden`);
  for (const r of results.filter((x) => !x.ok)) console.log(`  ✗ ${r.name}: ${r.error}`);
  return ok === results.length;
}

export function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

export async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** Sammelt Konsolenfehler und fehlgeschlagene Anfragen (außer erwarteten 4xx). */
export function watch(page, label) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message} @ ${(e.stack || '').split('\n').slice(1, 3).join(' | ')}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|status of 4\d\d|net::ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED/.test(m.text())) errors.push(`${label} console: ${m.text()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 500) errors.push(`${label} ${r.status()} ${r.request().method()} ${r.url()}`);
  });
  return errors;
}

/** Prüft auf horizontales Überlaufen und überlappende/abgeschnittene Bedienelemente. */
export async function layoutProblems(page) {
  return page.evaluate(() => {
    const out = [];
    const vw = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > vw + 1) out.push(`Seite breiter als Bildschirm (${document.documentElement.scrollWidth} > ${vw})`);
    const els = [...document.querySelectorAll('button, a, input, select, textarea, .chip, .badge, h1, h2, h3')].filter((el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && !el.closest('[aria-hidden="true"], .sr-only, .chips.scroll, .segmented.scroll, .tl-scroll, .table-wrap, .meal-week, .w-size') && !(el.closest('details:not([open])') && !el.closest('summary'));
    });
    for (const el of els) {
      const r = el.getBoundingClientRect();
      // innerhalb horizontal scrollender Container ist Überstand gewollt
      let p = el.parentElement;
      let scrolls = false;
      while (p && p !== document.body) {
        const s = getComputedStyle(p);
        if ((s.overflowX === 'auto' || s.overflowX === 'scroll' || s.overflowX === 'hidden') && p.scrollWidth > p.clientWidth) scrolls = true;
        p = p.parentElement;
      }
      if (!scrolls && (r.right > vw + 1 || r.left < -1)) out.push(`ragt heraus: ${el.tagName} „${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30)}“`);
      // Text abgeschnitten ohne Auslassungszeichen
      if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).textOverflow !== 'ellipsis' && getComputedStyle(el).overflow === 'hidden' && !el.querySelector('.ellipsis'))
        out.push(`abgeschnitten: ${el.tagName} „${(el.textContent || '').trim().slice(0, 30)}“`);
    }
    // Überlappende Schaltflächen (Mittelpunkt von A liegt in B)
    const btns = els.filter((e) => e.matches('button, a, input, select'));
    for (let i = 0; i < btns.length; i++) {
      const a = btns[i].getBoundingClientRect();
      const cx = a.left + a.width / 2;
      const cy = a.top + a.height / 2;
      if (cx < 0 || cy < 0 || cx > vw || cy > window.innerHeight) continue;
      const top = document.elementFromPoint(cx, cy);
      if (!top) continue;
      if (top === btns[i] || btns[i].contains(top) || top.contains(btns[i])) continue;
      // feststehende Leisten (Navigation, Statuszeile, Toasts …) überdecken beim Scrollen gewollt den Inhalt
      if (top.closest('.bottom-nav, .rail, .wall-topbar, .status-strip, .edit-bar, .sheet, .dialog, .toasts, .scan-flash-card, .fab, .wall-cam')) continue;
      if (btns[i].closest('.bottom-nav, .rail, .edit-bar, .wall-topbar')) continue;
      const covering = top.closest('button, a, input, select');
      if (covering && !covering.contains(btns[i]))
        out.push(`überdeckt: „${(btns[i].textContent || btns[i].getAttribute('aria-label') || '').trim().slice(0, 25)}“ von „${(covering.textContent || covering.getAttribute('aria-label') || '').trim().slice(0, 25)}“`);
    }
    return [...new Set(out)].slice(0, 12);
  });
}

export async function waitFor(fn, { timeout = 8000, interval = 150, msg = 'Bedingung nicht erfüllt' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch {
      /* weiter versuchen */
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`${msg} (nach ${timeout} ms)`);
}

/** API-Aufruf mit den Cookies der Seite. */
export async function api(page, method, url, body, headers = {}) {
  const res = await page.request.fetch(BASE + url, {
    method,
    data: body === undefined ? undefined : body,
    headers: { 'content-type': 'application/json', ...headers },
    failOnStatusCode: false,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* kein JSON */
  }
  return { status: res.status(), json };
}

/** Erzeugt ein Y4M-Video mit einem EAN-13-Barcode – für die Kamera-Attrappe von Chromium. */
export function makeEanY4m(code, file) {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const R = L.map((p) => p.replace(/./g, (b) => (b === '0' ? '1' : '0')));
  const G = R.map((p) => p.split('').reverse().join(''));
  const PAR = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const d = code.split('').map(Number);
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (PAR[d[0]][i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  bits += '101';
  const W = 640;
  const H = 480;
  const mod = 4;
  const x0 = Math.floor((W - bits.length * mod) / 2);
  const y = Buffer.alloc(W * H, 235);
  for (let row = 120; row < 360; row++)
    for (let i = 0; i < bits.length; i++) if (bits[i] === '1') y.fill(16, row * W + x0 + i * mod, row * W + x0 + (i + 1) * mod);
  const uv = Buffer.alloc((W / 2) * (H / 2), 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, uv, uv]);
  const head = Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`);
  fs.writeFileSync(file, Buffer.concat([head, ...Array(10).fill(frame)]));
  return file;
}

/** Kalender-Ansicht über das Drei-Punkte-Menü wählen */
export async function calView(p, name) {
  await p.locator('.page-head').getByRole('button', { name: 'Mehr', exact: true }).first().click();
  await p.getByRole('menuitem', { name, exact: true }).click();
}
