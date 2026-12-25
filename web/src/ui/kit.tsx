/** Wiederverwendbare Bausteine der Oberfläche. */
import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { parseMoney, centsToInput, type Cents } from '@shared/money';
import type { Person } from '@shared/types';
import { MODULES } from '@shared/settings';
import { Icon } from './icons';
import { Mascot, type Mood } from './Mascot';
import { initials } from '../lib/format';
import { textOn } from '../lib/theme';
import { fileUrl } from '../lib/api';
import { dismiss, useToasts } from '../lib/toast';
import { registerSheet } from '../lib/away';

// ---------------------------------------------------------------- Knöpfe

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'outline' | 'danger' | 'soft' | 'default';
  size?: 'small' | 'big';
  icon?: string;
  loading?: boolean;
  block?: boolean;
};
export function Button({ variant = 'default', size, icon, loading, block, className, children, disabled, ...rest }: BtnProps) {
  const cls = ['btn', variant !== 'default' && variant, size, block && 'block', icon && 'has-icon', className].filter(Boolean).join(' ');
  // Text als eigenes Element: im Seitenkopf am Handy wird daraus ein runder Symbolknopf (Text bleibt als Bezeichnung)
  const label = rest['aria-label'] ?? (typeof children === 'string' ? children : undefined);
  return (
    <button type="button" className={cls} disabled={disabled || loading} {...rest} aria-label={label} title={rest.title ?? (icon ? label : undefined)}>
      {loading ? <span className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} /> : icon ? <Icon name={icon} size={size === 'small' ? 16 : 19} /> : null}
      {children != null && children !== false && <span className="btn-label">{children}</span>}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  variant,
  size,
  className,
  iconSize,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string; variant?: 'filled' | 'accent'; size?: 'small'; iconSize?: number }) {
  return (
    <button type="button" className={['icon-btn', variant, size, className].filter(Boolean).join(' ')} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={iconSize ?? (size === 'small' ? 17 : 21)} />
    </button>
  );
}

// ---------------------------------------------------------------- Blätter / Dialoge

let openSheets = 0;
export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
  head,
  actions,
  dismissable = true,
  ownClose,
  still,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  head?: ReactNode;
  /** zusätzliche Knöpfe in der Kopfzeile (vor „Schließen“) */
  actions?: ReactNode;
  dismissable?: boolean;
  /** „Schließen“ sitzt im eigenen Kopf (`head`), z. B. im Schritt-Assistenten neben dem Titel */
  ownClose?: boolean;
  /** ohne Einblenden (ersetzt nahtlos ein schon offenes Blatt) */
  still?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const began = useRef(false);
  /** wird im Hintergrund gespeichert (`lib/away.ts`) */
  const [away, setAway] = useState(false);
  useEffect(() => (open ? registerSheet(setAway) : undefined), [open]);
  const titleId = useId();
  // onClose ist oft eine Inline-Funktion: über eine Ref lesen, sonst läuft der Effekt bei jedem Tastendruck neu,
  // holt den Fokus ins Blatt zurück und schließt am Handy die Tastatur.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open || away) return;
    openSheets++;
    document.body.style.overflow = 'hidden';
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissable) {
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    // Fokus in das Blatt (nicht auf Eingabefelder, damit die Tastatur am Handy nicht aufspringt)
    const t = setTimeout(() => {
      // nur, wenn nicht schon ein Feld im Blatt fokussiert ist (z. B. autoFocus)
      if (!ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    }, 30);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
      openSheets--;
      if (!openSheets) document.body.style.overflow = '';
      prev?.focus?.({ preventScroll: true });
    };
  }, [open, dismissable, away]);
  useSwipeDown(ref, open && dismissable, onClose);
  if (!open) return null;
  return createPortal(
    <div
      className={away ? 'overlay-away' : `overlay${still ? ' still' : ''}`}
      hidden={away}
      onPointerDown={(e) => (began.current = e.target === e.currentTarget)}
      onMouseDown={(e) => {
        // nur, wenn auch daneben aufgesetzt: Loslassen nach langem Drücken schließt das eben geöffnete Blatt sonst gleich wieder
        if (e.target === e.currentTarget && began.current && dismissable) onClose();
      }}
    >
      <div className={`sheet${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} ref={ref} tabIndex={-1}>
        <div className="sheet-grip" aria-hidden="true">
          <i />
        </div>
        {(title || head) && (
          <div className="sheet-head">
            {head ?? <h2 id={titleId}>{title}</h2>}
            {actions}
            {dismissable && !ownClose && <IconButton icon="x" label="Schließen" className="head-btn" onClick={onClose} />}
          </div>
        )}
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Blatt nach unten wegwischen (wie bei iOS): am Griff/Kopf immer, im Inhalt nur, wenn ganz nach oben gescrollt.
 * Weit genug oder schnell genug gewischt → Blatt gleitet raus und schließt; sonst federt es zurück.
 */
function useSwipeDown(ref: RefObject<HTMLDivElement | null>, enabled: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const sheet = ref.current;
    if (!enabled || !sheet) return;
    const overlay = sheet.parentElement as HTMLElement;
    let startY = 0;
    let startT = 0;
    let dy = 0;
    let mode: 'idle' | 'maybe' | 'drag' = 'idle';
    let pointerId: number | null = null;
    const set = (y: number, anim: boolean) => {
      sheet.style.transition = anim ? 'transform 0.32s cubic-bezier(0.2, 0.9, 0.25, 1)' : 'none';
      sheet.style.transform = y ? `translateY(${y}px)` : '';
      overlay.style.transition = anim ? 'background-color 0.32s' : 'none';
      overlay.style.backgroundColor = y ? `rgb(10 14 12 / ${Math.max(0, 0.42 * (1 - y / Math.max(240, sheet.offsetHeight)))})` : '';
    };
    const fromHandle = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el || el.closest('button, a, input, textarea, select, [contenteditable]')) return false;
      return !!el.closest('.sheet-grip, .sheet-head');
    };
    const canStart = (t: EventTarget | null) => {
      if (fromHandle(t)) return true;
      const el = t as HTMLElement | null;
      if (!el || el.closest('input, textarea, select, [contenteditable], .no-swipe, .camera-box')) return false;
      const body = el.closest('.sheet-body') as HTMLElement | null;
      return !!body && body.scrollTop <= 0;
    };
    const begin = (y: number) => {
      startY = y;
      startT = performance.now();
      dy = 0;
      mode = 'maybe';
    };
    const move = (y: number, e: Event) => {
      if (mode === 'idle') return;
      const d = y - startY;
      if (mode === 'maybe') {
        if (d < -4) {
          mode = 'idle';
          return;
        }
        if (d < 8) return;
        mode = 'drag';
        startY = y;
      }
      dy = Math.max(0, y - startY);
      // leichter Widerstand, wirkt natürlicher
      set(dy < 0 ? 0 : dy * (dy > 300 ? 0.85 : 1), false);
      if (e.cancelable) e.preventDefault();
    };
    const end = () => {
      if (mode !== 'drag') {
        mode = 'idle';
        return;
      }
      mode = 'idle';
      const v = dy / Math.max(1, performance.now() - startT);
      if (dy > Math.min(140, sheet.offsetHeight * 0.3) || (v > 0.6 && dy > 30)) {
        set(sheet.offsetHeight + 40, true);
        setTimeout(() => {
          close.current();
          // Schließen wurde abgefangen (z. B. „Verwerfen?“ → Abbrechen): Blatt federt zurück
          setTimeout(() => sheet.isConnected && set(0, true), 80);
        }, 220);
      } else set(0, true);
    };
    // Touch (Handy): auch im Inhalt, wenn oben
    const ts = (e: TouchEvent) => e.touches.length === 1 && canStart(e.target) && begin(e.touches[0].clientY);
    const tm = (e: TouchEvent) => move(e.touches[0].clientY, e);
    const te = () => end();
    // Maus/Stift: nur am Griff und Kopf
    const pd = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || !fromHandle(e.target) || innerWidth >= 760) return;
      pointerId = e.pointerId;
      sheet.setPointerCapture(e.pointerId);
      begin(e.clientY);
    };
    const pm = (e: PointerEvent) => e.pointerId === pointerId && move(e.clientY, e);
    const pu = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      pointerId = null;
      end();
    };
    sheet.addEventListener('touchstart', ts, { passive: true });
    sheet.addEventListener('touchmove', tm, { passive: false });
    sheet.addEventListener('touchend', te);
    sheet.addEventListener('touchcancel', te);
    sheet.addEventListener('pointerdown', pd);
    sheet.addEventListener('pointermove', pm);
    sheet.addEventListener('pointerup', pu);
    sheet.addEventListener('pointercancel', pu);
    return () => {
      sheet.removeEventListener('touchstart', ts);
      sheet.removeEventListener('touchmove', tm);
      sheet.removeEventListener('touchend', te);
      sheet.removeEventListener('touchcancel', te);
      sheet.removeEventListener('pointerdown', pd);
      sheet.removeEventListener('pointermove', pm);
      sheet.removeEventListener('pointerup', pu);
      sheet.removeEventListener('pointercancel', pu);
    };
  }, [ref, enabled]);
}

export interface DialogChoice {
  value: string;
  label: string;
  variant?: 'primary' | 'danger';
  disabled?: boolean;
}
interface ConfirmReq {
  title: string;
  text?: string;
  ok?: string;
  cancel?: string;
  danger?: boolean;
  /** statt OK/Abbrechen: eigene Knöpfe (chooseDialog) */
  choices?: DialogChoice[];
  resolve: (v: boolean | string | null) => void;
}
let confirmReq: ConfirmReq | null = null;
const confirmSubs = new Set<() => void>();
export function confirmDialog(o: Omit<ConfirmReq, 'resolve' | 'choices'>): Promise<boolean> {
  return new Promise((resolve) => {
    confirmReq = { ...o, resolve: (v) => resolve(v === true) };
    confirmSubs.forEach((f) => f());
  });
}
/** Auswahl mit mehreren Knöpfen, z. B. Verwerfen / Abbrechen / Speichern. Schließen ohne Wahl → null */
export function chooseDialog(o: { title: string; text?: string; choices: DialogChoice[] }): Promise<string | null> {
  return new Promise((resolve) => {
    confirmReq = { ...o, resolve: (v) => resolve(typeof v === 'string' ? v : null) };
    confirmSubs.forEach((f) => f());
  });
}
export function ConfirmHost() {
  const req = useSyncExternalStore(
    (f) => {
      confirmSubs.add(f);
      return () => confirmSubs.delete(f);
    },
    () => confirmReq,
  );
  const close = (v: boolean | string | null) => {
    req?.resolve(v);
    confirmReq = null;
    confirmSubs.forEach((f) => f());
  };
  if (!req) return null;
  return (
    <Sheet
      open
      onClose={() => close(req.choices ? null : false)}
      title={req.title}
      footer={
        req.choices ? (
          <div className="choice-foot">
            {req.choices.map((c) => (
              <Button key={c.value} variant={c.variant} className={c.variant === 'danger' ? 'solid' : ''} disabled={c.disabled} onClick={() => close(c.value)}>
                {c.label}
              </Button>
            ))}
          </div>
        ) : (
          <>
            <Button onClick={() => close(false)}>{req.cancel ?? 'Abbrechen'}</Button>
            <Button variant={req.danger ? 'danger' : 'primary'} className={req.danger ? 'solid' : ''} onClick={() => close(true)}>
              {req.ok ?? 'OK'}
            </Button>
          </>
        )
      }
    >
      {req.text && <p className="muted">{req.text}</p>}
    </Sheet>
  );
}

// ---------------------------------------------------------------- Popover / Menü / Hilfe

export function Popover({ anchor, open, onClose, children, width }: { anchor: HTMLElement | null; open: boolean; onClose: () => void; children: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    if (!open || !anchor || !ref.current) return;
    const a = anchor.getBoundingClientRect();
    const p = ref.current.getBoundingClientRect();
    let left = a.right - p.width;
    if (left < 10) left = Math.min(a.left, innerWidth - p.width - 10);
    left = Math.max(10, left);
    let top = a.bottom + 6;
    if (top + p.height > innerHeight - 10) top = Math.max(10, a.top - p.height - 6);
    setPos({ left, top, width });
  }, [open, anchor, width]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node) || anchor?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onScroll = () => onClose();
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScroll);
    };
  }, [open, anchor, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="popover" ref={ref} style={pos} role="menu">
      {children}
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  onClick: () => void;
  hidden?: boolean;
  /** Trennlinie darüber */
  sep?: boolean;
}
/** Zahl mit − / + (z. B. Portionen) */
export function Stepper({ value, onChange, min = 1, max = 99, label, unit }: { value: number; onChange: (v: number) => void; min?: number; max?: number; label: string; unit?: (v: number) => string }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" className="icon-btn" aria-label={`${label} weniger`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>
        <Icon name="minus" size={18} />
      </button>
      <span className="stepper-v num" aria-live="polite">
        {value}
        {unit && <small> {unit(value)}</small>}
      </span>
      <button type="button" className="icon-btn" aria-label={`${label} mehr`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>
        <Icon name="plus" size={18} />
      </button>
    </div>
  );
}

/** Lange gedrückt halten (Touch) oder Rechtsklick → Menü. Unterdrückt danach den normalen Klick. */
export function useLongPress(onLong: (el: HTMLElement) => void, ms = 460) {
  const st = useRef<{ t: number | null; x: number; y: number; fired: boolean }>({ t: null, x: 0, y: 0, fired: false });
  const clear = () => {
    if (st.current.t) window.clearTimeout(st.current.t);
    st.current.t = null;
  };
  const fire = (el: HTMLElement) => {
    clear();
    if (st.current.fired) return;
    st.current.fired = true;
    try {
      navigator.vibrate?.(12);
    } catch {
      /* egal */
    }
    onLong(el);
  };
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      st.current.fired = false;
      if (e.pointerType === 'mouse') return;
      const el = e.currentTarget;
      st.current.x = e.clientX;
      st.current.y = e.clientY;
      clear();
      st.current.t = window.setTimeout(() => fire(el), ms);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      if (st.current.t && Math.hypot(e.clientX - st.current.x, e.clientY - st.current.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
      e.preventDefault();
      fire(e.currentTarget);
    },
    onClickCapture: (e: ReactMouseEvent<HTMLElement>) => {
      if (st.current.fired) {
        e.stopPropagation();
        e.preventDefault();
        st.current.fired = false;
      }
    },
  };
}

export function Menu({ items, icon = 'more', label = 'Mehr', size }: { items: MenuItem[]; icon?: string; label?: string; size?: 'small' }) {
  const [el, setEl] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const visible = items.filter((i) => !i.hidden);
  if (!visible.length) return null;
  return (
    <>
      <button
        type="button"
        ref={setEl}
        className={`icon-btn${size ? ` ${size}` : ''}`}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        <Icon name={icon} size={size ? 17 : 21} />
      </button>
      <Popover anchor={el} open={open} onClose={() => setOpen(false)}>
        {visible.map((i) => (
          <button
            key={i.label}
            type="button"
            role="menuitem"
            className={`menu-item${i.danger ? ' danger' : ''}${i.sep ? ' sep' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              i.onClick();
            }}
          >
            {i.icon && <Icon name={i.icon} size={18} />}
            {i.label}
          </button>
        ))}
      </Popover>
    </>
  );
}

/** Das einzige Erklärelement: ein kleines „?“ mit kurzer Hilfe */
export function Help({ children, label = 'Hilfe' }: { children: ReactNode; label?: string }) {
  const [el, setEl] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        ref={setEl}
        className="help-btn"
        aria-label={label}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        ?
      </button>
      <Popover anchor={el} open={open} onClose={() => setOpen(false)} width={300}>
        <div className="help-pop">{children}</div>
      </Popover>
    </>
  );
}

// ---------------------------------------------------------------- Formularfelder

/** Ein einzelnes Eingabeelement wird per <label> verknüpft; mehrere Bedienelemente (Chips, Auswahl) als benannte Gruppe. */
function isFieldControl(children: ReactNode): boolean {
  if (!isValidElement(children)) return false;
  const t = children.type;
  if (typeof t === 'string') return t === 'input' || t === 'select' || t === 'textarea';
  return !!(t as { fieldControl?: boolean }).fieldControl;
}

export function Field({ label, help, error, children, className }: { label?: ReactNode; help?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  const id = useId();
  const cls = `field${className ? ` ${className}` : ''}`;
  const head = label && (
    <span className="label" id={id}>
      {label}
      {help && <Help>{help}</Help>}
    </span>
  );
  if (!isFieldControl(children))
    return (
      <div className={cls} role="group" aria-labelledby={label ? id : undefined}>
        {head}
        {children}
        {error && <span className="hint-err">{error}</span>}
      </div>
    );
  // Mit Hilfe-Knopf im Label: Label fest auf das Feld beziehen (sonst gilt der Hilfe-Knopf als „das Feld“ des Labels)
  const el = children as ReactElement<{ id?: string }>;
  const ctrlId = help ? (el.props.id ?? `${id}-c`) : undefined;
  return (
    <label className={cls} htmlFor={ctrlId} onClick={(e) => (e.target as HTMLElement).closest('.help-btn') && e.preventDefault()}>
      {head}
      {ctrlId && !el.props.id ? cloneElement(el, { id: ctrlId }) : children}
      {error && <span className="hint-err">{error}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="toggle" disabled={disabled} onClick={() => onChange(!checked)} />;
}

export function ToggleRow({
  label,
  sub,
  checked,
  onChange,
  help,
  disabled,
  icon,
}: {
  label: ReactNode;
  sub?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  help?: ReactNode;
  disabled?: boolean;
  icon?: string;
}) {
  return (
    <div className="toggle-row">
      {icon && <Icon name={icon} size={20} className="muted" />}
      <div className="grow">
        <div className="row" style={{ gap: 6 }}>
          <span className="strong">{label}</span>
          {help && <Help>{help}</Help>}
        </div>
        {sub && <div className="small muted">{sub}</div>}
      </div>
      <Toggle checked={checked} onChange={onChange} label={typeof label === 'string' ? label : 'Schalter'} disabled={disabled} />
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  full,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: ReactNode; icon?: string }>;
  full?: boolean;
  label?: string;
}) {
  return (
    <div className={`segmented${full ? ' full' : ''}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size={16} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Chips<T extends string>({
  value,
  onChange,
  options,
  scroll,
  multi,
}: {
  value: T | T[] | null;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: ReactNode; icon?: string; color?: string }>;
  scroll?: boolean;
  multi?: boolean;
}) {
  const sel = (v: T) => (multi ? ((value as T[]) ?? []).includes(v) : value === v);
  return (
    <div className={`chips${scroll ? ' scroll' : ''}`}>
      {options.map((o) => (
        <button key={o.value} type="button" className="chip" aria-pressed={sel(o.value)} onClick={() => onChange(o.value)}>
          {o.color && <span className="pdot" style={{ '--pc': o.color } as CSSProperties} />}
          {o.icon && <Icon name={o.icon} size={15} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Geldbetrag als Text eingeben (deutsches Format), Wert in Cent */
export function MoneyInput({
  value,
  onChange,
  placeholder = '0,00',
  big,
  autoFocus,
  className,
  allowNegative,
}: {
  value: Cents | null;
  onChange: (c: Cents | null) => void;
  placeholder?: string;
  big?: boolean;
  autoFocus?: boolean;
  className?: string;
  allowNegative?: boolean;
}) {
  const [text, setText] = useState(centsToInput(value));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      setText(centsToInput(value));
      last.current = value;
    }
  }, [value]);
  const parsed = parseMoney(text);
  const invalid = text.trim() !== '' && (parsed === null || (!allowNegative && parsed < 0));
  return (
    <div className="input-group">
      <input
        className={`input${big ? ' input-big' : ''}${invalid ? ' invalid' : ''}${className ? ` ${className}` : ''}`}
        inputMode="decimal"
        value={text}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => {
          setText(e.target.value);
          const c = parseMoney(e.target.value);
          const v = c !== null && (allowNegative || c >= 0) ? c : null;
          last.current = v;
          onChange(v);
        }}
        onBlur={() => parsed !== null && setText(centsToInput(parsed))}
      />
      <span className="addon muted strong" style={{ right: 14 }}>
        €
      </span>
    </div>
  );
}

/**
 * Zahlenfeld, das sich am Handy normal bedienen lässt: Während des Tippens darf es leer sein
 * (kein erzwungenes „1“), erst beim Verlassen wird begrenzt bzw. der letzte gültige Wert wiederhergestellt.
 * nullable: leer = null (z. B. „kein Ziel“).
 */
export function NumInput({
  value,
  onChange,
  min,
  max,
  decimals,
  nullable,
  onBlur,
  className = 'input',
  ...rest
}: {
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  min?: number;
  max?: number;
  decimals?: boolean;
  nullable?: boolean;
  onBlur?: () => void;
  className?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'type' | 'min' | 'max'>) {
  const show = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v).replace('.', ','));
  const [text, setText] = useState(show(value));
  const last = useRef(value ?? null);
  useEffect(() => {
    if ((value ?? null) !== last.current) {
      last.current = value ?? null;
      setText(show(value));
    }
  }, [value]);
  const parse = (t: string) => {
    const n = Number(t.replace(',', '.'));
    return t.trim() === '' || !Number.isFinite(n) ? null : decimals ? n : Math.round(n);
  };
  const commit = (v: number | null) => {
    last.current = v;
    onChange(v);
  };
  return (
    <input
      {...rest}
      className={className}
      inputMode={decimals ? 'decimal' : 'numeric'}
      value={text}
      onChange={(e) => {
        const t = e.target.value.replace(decimals ? /[^\d,.-]/g : /[^\d-]/g, '');
        setText(t);
        const n = parse(t);
        if (n === null) {
          if (nullable && t.trim() === '') commit(null);
          return;
        }
        if ((min === undefined || n >= min) && (max === undefined || n <= max)) commit(n);
      }}
      onBlur={() => {
        let n = parse(text);
        if (n === null) {
          if (nullable) {
            setText('');
            if (last.current !== null) commit(null);
          } else setText(show(last.current));
        } else {
          if (min !== undefined) n = Math.max(min, n);
          if (max !== undefined) n = Math.min(max, n);
          setText(show(n));
          if (n !== last.current) commit(n);
        }
        onBlur?.();
      }}
    />
  );
}
NumInput.fieldControl = true;

// ---------------------------------------------------------------- Personen

MoneyInput.fieldControl = true;

export function Avatar({ person, size, both, title }: { person?: Person | null; size?: 'small' | 'big'; both?: [Person, Person]; title?: string }) {
  if (both)
    return (
      <span className={`avatar both${size ? ` ${size}` : ''}`} style={{ '--pa': both[0].color, '--pb': both[1].color } as CSSProperties} title={title ?? 'Beide'}>
        <Icon name="heart" size={size === 'small' ? 12 : size === 'big' ? 26 : 16} />
      </span>
    );
  if (!person)
    return (
      <span className={`avatar${size ? ` ${size}` : ''}`} title={title ?? 'Niemand'} style={{ '--pc': 'var(--muted)' } as CSSProperties}>
        <Icon name="home" size={size === 'small' ? 12 : size === 'big' ? 26 : 16} />
      </span>
    );
  return (
    <span className={`avatar${size ? ` ${size}` : ''}`} style={{ '--pc': person.color, '--pct': textOn(person.color) } as CSSProperties} title={title ?? person.name}>
      {person.avatar ? <img src={fileUrl(person.avatar)} alt="" /> : person.emoji ? <span style={{ fontSize: size === 'big' ? '1.8rem' : size === 'small' ? '0.8rem' : '1.1rem' }}>{person.emoji}</span> : initials(person.name)}
    </span>
  );
}

/** Auswahl: Person A, Person B, beide, niemand */
export function PersonPicker({
  members,
  value,
  onChange,
  allowBoth = true,
  allowNone = true,
  noneLabel = 'Niemand',
}: {
  members: Person[];
  value: string | 'both' | null;
  onChange: (v: string | 'both' | null) => void;
  allowBoth?: boolean;
  allowNone?: boolean;
  noneLabel?: string;
}) {
  return (
    <div className="chips">
      {members.map((m) => (
        <button key={m.id} type="button" className="chip" aria-pressed={value === m.id} onClick={() => onChange(m.id)}>
          <Avatar person={m} size="small" />
          {m.name}
        </button>
      ))}
      {allowBoth && members.length === 2 && (
        <button type="button" className="chip" aria-pressed={value === 'both'} onClick={() => onChange('both')}>
          <Avatar both={[members[0], members[1]]} size="small" />
          Beide
        </button>
      )}
      {allowNone && (
        <button type="button" className="chip" aria-pressed={value === null} onClick={() => onChange(null)}>
          {noneLabel}
        </button>
      )}
    </div>
  );
}

/** auto: Länge der PIN – mit der letzten Ziffer geht es ohne Bestätigen weiter */
export function PinPad({ length = 4, auto, onDone, error, busy }: { length?: number; auto?: number; onDone: (pin: string) => void; error?: string | null; busy?: boolean }) {
  const [pin, setPin] = useState('');
  const [shake, setShake] = useState(false);
  useEffect(() => {
    if (error) {
      setShake(true);
      setPin('');
      const t = setTimeout(() => setShake(false), 450);
      return () => clearTimeout(t);
    }
  }, [error]);
  const press = (d: string) => {
    if (busy) return;
    const next = (pin + d).slice(0, 8);
    setPin(next);
    if (next.length === auto) onDone(next);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
      else if (e.key === 'Enter' && pin.length >= 4) onDone(pin);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="col" style={{ alignItems: 'center' }}>
      <div className={`pin-dots${shake ? ' shake' : ''}`} aria-live="polite" aria-label={`${pin.length} Ziffern eingegeben`}>
        {Array.from({ length: Math.max(length, pin.length) }, (_, i) => (
          <i key={i} className={i < pin.length ? 'on' : ''} />
        ))}
      </div>
      {error && <div className="small" style={{ color: 'var(--danger)', marginTop: -6 }}>{error}</div>}
      <div className="pinpad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button type="button" aria-label="Löschen" onClick={() => setPin((p) => p.slice(0, -1))}>
          <Icon name="arrow-left" size={22} />
        </button>
        <button type="button" onClick={() => press('0')}>
          0
        </button>
        <button type="button" aria-label="Bestätigen" disabled={pin.length < 4 || busy} onClick={() => onDone(pin)} style={{ background: 'var(--accent)', color: 'var(--accent-ink)' }}>
          {busy ? <span className="spinner" /> : <Icon name="check" size={24} />}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Sonstiges

export function Empty({ icon, title, children, action, mood = 'happy' }: { icon: string; title: string; children?: ReactNode; action?: ReactNode; mood?: Mood }) {
  return (
    <div className="empty">
      <div className="ill">
        <Mascot mood={mood} size={84} className="m-float" />
        <span className="ill-badge">
          <Icon name={icon} size={16} />
        </span>
      </div>
      <div className="strong" style={{ color: 'var(--text-2)' }}>
        {title}
      </div>
      {children && <div className="small">{children}</div>}
      {action}
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="col" aria-busy="true" aria-label="Lädt">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton" style={{ height: 44, opacity: 1 - i * 0.2 }} />
      ))}
    </div>
  );
}

export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  const msg = error instanceof Error ? error.message : 'Fehler';
  return (
    <div className="card" style={{ borderColor: 'var(--danger)' }}>
      <div className="row">
        <Icon name="alert" className="muted" />
        <div className="grow small">{msg}</div>
        {retry && (
          <Button size="small" onClick={retry}>
            Erneut
          </Button>
        )}
      </div>
    </div>
  );
}

export function Toasts() {
  const list = useToasts();
  const box = useRef<HTMLDivElement>(null);
  // Plus-Knopf weicht den Hinweisen nach oben aus (sonst liegen sie übereinander)
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const set = () => {
      const h = list.length ? el.offsetHeight : 0;
      document.body.style.setProperty('--toast-h', `${h}px`);
      document.body.classList.toggle('has-toast', h > 0);
    };
    set();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(set) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [list.length]);
  return (
    <div ref={box} className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast${t.kind === 'error' ? ' error' : ''}`}>
          <span className="toast-ic" aria-hidden="true">
            <Icon name={t.kind === 'error' ? 'alert' : t.area ? MODULES[t.area].icon : 'check'} size={18} />
          </span>
          <div className="grow toast-text">
            {t.area && <span className="toast-area">{MODULES[t.area].short}</span>}
            {t.text}
          </div>
          {t.extra && (
            <button
              type="button"
              className="toast-extra"
              aria-label={t.extra.label}
              title={t.extra.label}
              onClick={() => {
                t.extra!.run();
                dismiss(t.id);
              }}
            >
              <Icon name={t.extra.icon} size={18} />
            </button>
          )}
          {t.action && (
            <button
              type="button"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function Swatches({ value, onChange, colors, noneLabel }: { value: string; onChange: (c: string) => void; colors: string[]; /** zusätzliche Wahl „keine Farbe“ (Wert '') */ noneLabel?: string }) {
  return (
    <div className="swatches">
      {noneLabel && (
        <button type="button" className="swatch none" aria-pressed={!value} aria-label={noneLabel} title={noneLabel} onClick={() => onChange('')}>
          <Icon name="ban" size={16} />
        </button>
      )}
      {colors.map((c) => (
        <button key={c} type="button" className="swatch" style={{ background: c }} aria-pressed={value.toLowerCase() === c.toLowerCase()} aria-label={c} onClick={() => onChange(c)} />
      ))}
      <label className="swatch" style={{ background: `conic-gradient(red, yellow, lime, cyan, blue, magenta, red)`, position: 'relative' }} aria-label="Eigene Farbe">
        <input type="color" value={value || '#7c8581'} onChange={(e) => onChange(e.target.value)} style={{ opacity: 0, position: 'absolute', inset: 0, cursor: 'pointer' }} />
      </label>
    </div>
  );
}

/** Pastelltöne – zusätzlich zu den kräftigen Farben auswählbar */
export const PASTELS = ['#efb3c3', '#f6c39f', '#efe0a0', '#b9e3b0', '#9fd9c2', '#a8c8f0', '#c8b8ef', '#d9cfc4'];
export const COLORS = ['#e8684a', '#d9468a', '#9b59d0', '#3d74c5', '#2f9fb8', '#2f9e6b', '#7fae3a', '#d9a21c', '#d08a1c', '#7c8581', ...PASTELS];

export function IconPick({ value, onChange, icons }: { value: string; onChange: (i: string) => void; icons: string[] }) {
  return (
    <div className="icon-pick">
      {icons.map((i) => (
        <button key={i} type="button" aria-pressed={value === i} aria-label={i} onClick={() => onChange(i)}>
          <Icon name={i} size={20} />
        </button>
      ))}
    </div>
  );
}

export function Progress({ value, max, color, over }: { value: number; max: number; color?: string; over?: boolean }) {
  const p = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className={`progress${over ? ' over' : ''}`} role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${p}%`, ...(color ? ({ '--pc': color } as CSSProperties) : {}) }} />
    </div>
  );
}

export function Section({ title, children, action, help }: { title: string; children: ReactNode; action?: ReactNode; help?: ReactNode }) {
  return (
    <section>
      <div className="row" style={{ margin: '18px 4px 8px' }}>
        <h2 className="section-title grow" style={{ margin: 0 }}>
          {title}
        </h2>
        {help && <Help>{help}</Help>}
        {action}
      </div>
      {children}
    </section>
  );
}
