/**
 * Blättern per Wischen: Der Zeitraum hängt am Finger, daneben sieht man schon den vorigen/nächsten.
 * Die Nachbarn werden erst beim Ziehen eingehängt; nach dem Loslassen wird der Nachbar (gleicher key) zur aktuellen Seite.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

type Slot = -1 | 0 | 1;
const SLOTS: Slot[] = [-1, 0, 1];
const MS = 240;

export function Pager({ keyOf, pane, onStep }: { keyOf: (s: Slot) => string; pane: (s: Slot) => ReactNode; onStep: (dir: 1 | -1) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const step = useRef(onStep);
  step.current = onStep;

  useEffect(() => {
    const el = box.current!;
    const tr = track.current!;
    let s: { x: number; y: number; on: boolean; dx: number; lastX: number; lastT: number; v: number } | null = null;
    let finish: (() => void) | null = null;
    let timer = 0;
    const settle = (dir: Slot) => {
      tr.style.transition = `transform ${MS}ms cubic-bezier(0.2, 0.8, 0.3, 1)`;
      tr.style.transform = `translateX(${-dir * el.clientWidth}px)`;
      finish = () => {
        window.clearTimeout(timer);
        finish = null;
        // Wechsel und Zurücksetzen im selben Bild, sonst blitzt der alte Zeitraum auf
        flushSync(() => {
          setDrag(false);
          if (dir) step.current(dir);
        });
        tr.style.transition = '';
        tr.style.transform = '';
      };
      timer = window.setTimeout(() => finish?.(), MS + 10);
    };
    const cancel = () => {
      if (s?.on) settle(0);
      s = null;
    };
    const start = (e: TouchEvent) => {
      // zweiter Finger = Zoomen
      if (e.touches.length !== 1) return cancel();
      finish?.();
      const { clientX: x, clientY: y } = e.touches[0];
      s = { x, y, on: false, dx: 0, lastX: x, lastT: e.timeStamp, v: 0 };
    };
    const move = (e: TouchEvent) => {
      if (!s) return;
      const { clientX: x, clientY: y } = e.touches[0];
      if (!s.on) {
        const ax = Math.abs(x - s.x);
        const ay = Math.abs(y - s.y);
        if (Math.max(ax, ay) < 8) return;
        // senkrecht → normal scrollen
        if (ay >= ax) return void (s = null);
        s.on = true;
        s.x = x;
        setDrag(true);
      }
      if (e.cancelable) e.preventDefault();
      s.dx = x - s.x;
      const dt = e.timeStamp - s.lastT;
      if (dt > 0) s.v = (x - s.lastX) / dt;
      s.lastX = x;
      s.lastT = e.timeStamp;
      tr.style.transform = `translateX(${s.dx}px)`;
    };
    const end = (e: TouchEvent) => {
      if (!s?.on) return void (s = null);
      const { dx, v, lastT } = s;
      s = null;
      const flick = e.timeStamp - lastT < 80 && Math.abs(v) > 0.35 && Math.abs(dx) > 24 && v * dx > 0;
      settle(flick || Math.abs(dx) > el.clientWidth * 0.25 ? (dx < 0 ? 1 : -1) : 0);
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', cancel);
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', cancel);
    };
  }, []);

  return (
    <div className="cal-pager" ref={box}>
      <div className="cal-track" ref={track}>
        {SLOTS.filter((s) => s === 0 || drag).map((s) => (
          <div key={keyOf(s)} className={`cal-pane${s < 0 ? ' prev' : s > 0 ? ' next' : ''}`} aria-hidden={s !== 0 || undefined}>
            {pane(s)}
          </div>
        ))}
      </div>
    </div>
  );
}
