/**
 * Runder „+“-Knopf unten rechts (immer an derselben Stelle, über der unteren Leiste).
 * Eine Aktion → direkt ausführen; mehrere → kleine Auswahl darüber (Schnellwahl).
 * Am PC mit Beschriftung. Ausgeblendet, solange am Handy getippt wird (Tastatur offen).
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

export interface FabAction {
  label: string;
  icon: string;
  onClick: () => void;
  hidden?: boolean;
}

/** Anzahl eingeblendeter Plus-Knöpfe (Seitenabstand unten nur, solange einer da ist) */
let mounted = 0;

export function Fab({ label, icon = 'plus', onClick, actions, onEdit }: { label: string; icon?: string; onClick?: () => void; actions?: FabAction[]; onEdit?: () => void }) {
  const [open, setOpen] = useState(false);
  const list = actions?.filter((a) => !a.hidden) ?? [];
  useEffect(() => {
    mounted++;
    document.body.classList.add('has-fab');
    return () => {
      if (--mounted === 0) document.body.classList.remove('has-fab');
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);
  const multi = list.length > 1;
  const run = () => {
    if (!list.length && onEdit) onEdit();
    else if (multi) setOpen((o) => !o);
    else if (list.length === 1) list[0].onClick();
    else onClick?.();
  };
  return createPortal(
    <>
      {open && <div className="fab-scrim" onClick={() => setOpen(false)} />}
      <div className={`fab-wrap${open ? ' open' : ''}`}>
        {open && (
          <div className="fab-menu" role="menu" aria-label={label}>
            {onEdit && (
              <button
                type="button"
                role="menuitem"
                className="fab-edit"
                onClick={() => {
                  setOpen(false);
                  onEdit();
                }}
              >
                <Icon name="settings" size={15} /> Anpassen
              </button>
            )}
            {list.map((a, i) => (
              <button
                key={a.label}
                type="button"
                role="menuitem"
                className="fab-item"
                style={{ animationDelay: `${(list.length - 1 - i) * 30}ms` }}
                onClick={() => {
                  setOpen(false);
                  a.onClick();
                }}
              >
                <span className="fab-item-label">{a.label}</span>
                <span className="fab-item-ic">
                  <Icon name={a.icon} size={20} />
                </span>
              </button>
            ))}
          </div>
        )}
        <button type="button" className="fab" aria-label={open ? 'Schließen' : label} aria-expanded={multi ? open : undefined} onClick={run}>
          <Icon name={open ? 'x' : icon} size={26} strokeWidth={2.4} />
          <span className="fab-label">{label}</span>
        </button>
      </div>
    </>,
    document.body,
  );
}
