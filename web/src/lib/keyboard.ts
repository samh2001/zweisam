/**
 * Bildschirmtastatur am Handy erkennen – an der sichtbaren Höhe, nicht nur am Fokus.
 * Früher hing „Tastatur offen“ allein am Fokus: Wer die Tastatur mit der Zurück-Geste schloss, behielt den Fokus im
 * Feld → Plus-Knopf und untere Leiste blieben versteckt, bis man die Seite wechselte.
 *
 * Setzt `body.kb-open` und die CSS-Variablen `--vvh` (sichtbare Höhe) und `--vvt` (Versatz oben, iPhone),
 * damit Blätter über der Tastatur bleiben. `useKeyboardOpen()` liefert den Zustand für Komponenten.
 */
import { useSyncExternalStore } from 'react';

const TYPING = 'input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]):not([type=color]):not([type=button]):not([type=submit]), textarea, select, [contenteditable="true"]';
/** so viel muss die sichtbare Höhe schrumpfen, damit es als Tastatur zählt (Adressleiste schwankt um ~80 px) */
const MIN_KB = 140;

let open = false;
const subs = new Set<() => void>();

function typingFocused(): boolean {
  const el = document.activeElement as HTMLElement | null;
  return !!el && el !== document.body && !!el.matches?.(TYPING) && !(el as HTMLInputElement).readOnly;
}

export function setupKeyboard() {
  if (!window.matchMedia?.('(pointer: coarse)').matches) return;
  const vv = window.visualViewport;
  const root = document.documentElement;
  // größte sichtbare Höhe je Breite (Drehen = neue Grundlage)
  let base = { w: window.innerWidth, h: vv?.height ?? window.innerHeight };
  let settle = 0;

  const update = () => {
    const h = vv?.height ?? window.innerHeight;
    const w = window.innerWidth;
    if (Math.abs(w - base.w) > 40) base = { w, h };
    else if (h > base.h) base.h = h;
    root.style.setProperty('--vvh', `${Math.round(h)}px`);
    root.style.setProperty('--vvt', `${Math.round(vv?.offsetTop ?? 0)}px`);
    const shrunk = base.h - h > MIN_KB;
    // ohne visualViewport (sehr alte Browser) bleibt nur der Fokus als Anhaltspunkt
    const next = typingFocused() && (vv ? shrunk : true);
    if (next === open) return;
    open = next;
    document.body.classList.toggle('kb-open', open);
    if (!open) {
      // iPhone: nach dem Schließen der Tastatur liegen feste Elemente (Plus, Leiste) sonst verrutscht
      window.scrollTo(window.scrollX, window.scrollY);
    }
    for (const f of subs) f();
  };
  // Tastatur fährt animiert auf/zu – kurz nachmessen
  const later = () => {
    window.clearTimeout(settle);
    settle = window.setTimeout(update, 350);
  };
  vv?.addEventListener('resize', update);
  vv?.addEventListener('scroll', update);
  window.addEventListener('resize', update);
  document.addEventListener('focusin', () => (update(), later()));
  // nicht sofort: beim Wechsel von Feld zu Feld kommt gleich das nächste focusin (sonst flackern Leiste/Plus)
  document.addEventListener('focusout', () => {
    window.setTimeout(update, 120);
    later();
  });
  // Seite war im Hintergrund (Tastatur dabei zugegangen)
  document.addEventListener('visibilitychange', () => (update(), later()));
  update();
}

export function useKeyboardOpen(): boolean {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => open,
  );
}
