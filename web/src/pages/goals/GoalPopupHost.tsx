/**
 * Ziele vor Augen halten: Beim Öffnen der App (Start oder zurück aus dem Hintergrund) poppt ein eigenes/gemeinsames Ziel auf.
 * Wie oft, stellt jede Person auf der Ziele-Seite ein; je Ziel lässt es sich abschalten. Sitzt einmal im Rahmen der App.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import type { GoalPopup } from '@shared/types';
import { progressText } from '@shared/goals';
import { isHeld } from '../../lib/hold';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { today } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Button, Progress } from '../../ui/kit';
import { goalWhen, useLifeGoals } from './Goals';

/** so lange muss die App weg gewesen sein, damit das Zurückkommen als „Öffnen“ zählt */
const AWAY_MS = 60_000;
/** so lange bleibt das Ziel mindestens stehen – erst lesen, dann wegtippen */
const HOLD_MS = 3_000;
interface Seen {
  at: number;
  day: string;
  /** zuletzt gezeigtes Ziel – beim nächsten Mal kommt das folgende */
  last: string | null;
}
const readSeen = (key: string): Seen | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as Seen | null;
  } catch {
    return null;
  }
};
function due(mode: GoalPopup, seen: Seen | null): boolean {
  if (mode === 'off') return false;
  if (mode === 'always' || !seen) return true;
  return mode === 'daily' ? seen.day !== today() : Date.now() - seen.at >= 4 * 3600_000;
}

export function GoalPopupHost() {
  const { me, isWall } = useSession();
  const hidden = useHidden();
  const nav = useNavigate();
  const uid = me.user?.id ?? null;
  const on = !isWall && !!uid && !hidden('goals');
  const q = useLifeGoals(on);
  const [idx, setIdx] = useState<number | null>(null);
  // jedes Öffnen genau einmal prüfen; aus einer Mitteilung/Verknüpfung geöffnet → nicht stören
  const [opened, setOpened] = useState(() => (location.search ? 0 : 1));
  const handled = useRef(0);
  useEffect(() => {
    let away = 0;
    const vis = () => {
      if (document.visibilityState === 'hidden') away = Date.now();
      else if (away && Date.now() - away > AWAY_MS) setOpened((n) => n + 1);
    };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, []);

  const list = (q.data?.goals ?? []).filter((g) => !g.doneAt && g.popup && (g.who === 'both' || g.who === uid));
  const key = `zw.goalPop.${uid}`;
  const mode = q.data?.popup;
  const ready = on && !!mode && !q.isFetching;
  useEffect(() => {
    if (!ready || handled.current === opened || !opened) return;
    const t = setTimeout(() => {
      handled.current = opened;
      const seen = readSeen(key);
      if (!list.length || !due(mode, seen)) return;
      // schon etwas offen (Blatt, Anstupser, Feier) → diesmal nicht
      if (document.querySelector('.overlay, .nudge-pop, .celebrate-pop, .celebrate') || document.visibilityState !== 'visible' || isHeld()) return;
      setIdx((list.findIndex((g) => g.id === seen?.last) + 1) % list.length);
    }, 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, opened, mode, list.length]);

  const g = idx === null ? null : list[idx % Math.max(1, list.length)];
  const shown = g?.id;
  const visible = !!g;
  const [held, setHeld] = useState(true);
  useEffect(() => {
    if (!visible) return;
    setHeld(true);
    const t = setTimeout(() => setHeld(false), HOLD_MS);
    return () => clearTimeout(t);
  }, [visible]);
  const close = () => !held && setIdx(null);
  useEffect(() => {
    if (shown) localStorage.setItem(key, JSON.stringify({ at: Date.now(), day: today(), last: shown } satisfies Seen));
  }, [shown, key]);
  useEffect(() => {
    if (!shown || held) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setIdx(null);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [shown, held]);
  if (!on || !g) return null;
  const text = [progressText(g), goalWhen(g)].filter(Boolean).join(' · ');
  return (
    <div className="nudge-pop goal-pop" role="dialog" aria-modal="true" aria-label="Dein Ziel" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="nudge-card" key={g.id} style={{ '--pc': g.color } as CSSProperties}>
        <span className="goal-pop-ico">
          <Icon name={g.icon} size={34} />
        </span>
        <div className="small muted strong">{g.who === 'both' ? 'Euer Ziel' : 'Dein Ziel'}</div>
        <div className="goal-pop-title">{g.title}</div>
        {g.note && <div className="small goal-pop-note">{g.note}</div>}
        {g.target ? <Progress value={g.value} max={g.target} color={g.color} /> : null}
        {text && <div className="small muted">{text}</div>}
        <Button variant="primary" className={held ? 'goal-hold' : undefined} disabled={held} style={{ '--hold': `${HOLD_MS}ms` } as CSSProperties} onClick={close}>
          Ich bleib dran
        </Button>
        <div className="row goal-pop-foot">
          <Button size="small" variant="ghost" disabled={held} onClick={() => (setIdx(null), nav(`/ziele?z=${g.id}`))}>
            Öffnen
          </Button>
          {list.length > 1 && (
            <Button size="small" variant="ghost" icon="chevron-right" onClick={() => setIdx(((idx ?? 0) + 1) % list.length)}>
              Nächstes
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
