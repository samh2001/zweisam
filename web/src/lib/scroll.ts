/**
 * Scrollen am Handy: Nicht das Dokument scrollt, sondern nur der Inhalt (`#main`). Sonst zieht das iPhone beim
 * Überscrollen die untere Leiste mit nach oben. Am PC/Tablet scrollt weiterhin die Seite.
 */
import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const mainScrolls = (m: HTMLElement | null): m is HTMLElement => !!m && getComputedStyle(m).overflowY === 'auto';

/** Das Element, das gerade scrollt */
export function pageScroller(): HTMLElement {
  const m = document.getElementById('main');
  return mainScrolls(m) ? m : ((document.scrollingElement as HTMLElement | null) ?? document.documentElement);
}

export function scrollPageTop(smooth = false) {
  pageScroller().scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
}

/** Am Handy: neue Seite beginnt oben, „Zurück“ landet an der alten Stelle (macht der Browser nur fürs Dokument) */
export function usePageScroll() {
  const loc = useLocation();
  const type = useNavigationType();
  const pos = useRef(new Map<string, number>());
  const key = useRef(loc.key);
  const path = useRef(loc.pathname);

  useLayoutEffect(() => {
    document.documentElement.classList.add('in-app');
    const m = document.getElementById('main');
    const on = () => m && pos.current.set(key.current, m.scrollTop);
    m?.addEventListener('scroll', on, { passive: true });
    return () => {
      document.documentElement.classList.remove('in-app');
      m?.removeEventListener('scroll', on);
    };
  }, []);

  useLayoutEffect(() => {
    const samePage = path.current === loc.pathname;
    const before = pos.current.get(key.current);
    key.current = loc.key;
    path.current = loc.pathname;
    const m = document.getElementById('main');
    if (!mainScrolls(m)) return;
    // nur ein Parameter hat sich geändert (z. B. ?neu=1 entfernt): Stelle behalten
    if (samePage && type !== 'POP') {
      if (before !== undefined) pos.current.set(loc.key, before);
      return;
    }
    const want = type === 'POP' ? (pos.current.get(loc.key) ?? 0) : 0;
    m.scrollTop = want;
    if (!want) return;
    // Inhalt kann noch laden – kurz nachziehen, bis die Stelle erreicht ist
    let n = 0;
    let raf = 0;
    const again = () => {
      if (Math.abs(m.scrollTop - want) < 2 || n++ > 40) return;
      m.scrollTop = want;
      raf = requestAnimationFrame(again);
    };
    raf = requestAnimationFrame(again);
    return () => cancelAnimationFrame(raf);
  }, [loc.key, loc.pathname, type]);
}
