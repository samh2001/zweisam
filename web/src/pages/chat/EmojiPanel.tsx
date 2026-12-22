/** Emoji-Tastatur unter dem Eingabefeld (die des Handys kann eine Web-App nicht gezielt öffnen). */
import { useRef, useState } from 'react';
import { EMOJI_GROUPS, topEmojis } from '../../lib/emojis';
import { IconButton } from '../../ui/kit';
import { Icon } from '../../ui/icons';

export function EmojiPanel({ uid, onPick, onBackspace }: { uid: string; onPick: (e: string) => void; onBackspace: () => void }) {
  // Reihenfolge steht, solange die Auswahl offen ist – nichts springt beim Tippen
  const [top] = useState(() => topEmojis(uid));
  const [at, setAt] = useState('top');
  const box = useRef<HTMLDivElement>(null);
  const groups = [{ key: 'top', label: 'Meistbenutzt', tab: '', emojis: top }, ...EMOJI_GROUPS];
  const jump = (key: string) => {
    const el = box.current?.querySelector<HTMLElement>(`[data-g="${key}"]`);
    if (el && box.current) box.current.scrollTop = el.offsetTop;
    setAt(key);
  };
  const onScroll = () => {
    const b = box.current;
    if (!b) return;
    const end = b.scrollTop + b.clientHeight >= b.scrollHeight - 4;
    const seen = [...b.querySelectorAll<HTMLElement>('[data-g]')].filter((s) => s.offsetTop <= b.scrollTop + 12);
    if (!end && seen.length) setAt(seen[seen.length - 1].dataset.g!);
  };
  return (
    // Feld behält am PC den Fokus
    <div className="emoji-panel" role="group" aria-label="Emojis" onPointerDown={(e) => e.pointerType === 'mouse' && e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
      <div className="emoji-tabs">
        {groups.map((g) => (
          <button key={g.key} type="button" aria-label={g.label} aria-pressed={at === g.key} onClick={() => jump(g.key)}>
            {g.key === 'top' ? <Icon name="clock" size={19} /> : g.tab}
          </button>
        ))}
        <IconButton icon="backspace" label="Zeichen löschen" size="small" onClick={onBackspace} />
      </div>
      <div className="emoji-scroll" ref={box} onScroll={onScroll}>
        {groups.map((g) => (
          <section key={g.key} data-g={g.key}>
            <div className="tiny muted strong">{g.label}</div>
            <div className="emoji-grid">
              {g.emojis.map((e) => (
                <button key={e} type="button" aria-label={e} onClick={() => onPick(e)}>
                  {e}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
