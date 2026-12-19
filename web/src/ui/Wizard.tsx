/**
 * Schritt-für-Schritt-Assistent für alles, was man anlegt (Termin, Aufgabe, Rezept, Ausgabe, Antrag …).
 * Neu: ein Schritt nach dem anderen, „Weiter“ erst, wenn der Schritt vollständig ist.
 * Bearbeiten: alle Schritte direkt antippbar, „Speichern“ jederzeit.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { Button, chooseDialog, IconButton, Sheet } from './kit';

export interface WizardStep {
  key: string;
  /** kurzer Name in der Schrittleiste */
  label: string;
  /** Frage/Überschrift im Schritt */
  title: string;
  content: ReactNode;
  /** false → „Weiter“ gesperrt */
  valid?: boolean;
  /** Schritt ausblenden */
  hidden?: boolean;
}

export function Wizard({
  title,
  steps: all,
  onClose,
  onFinish,
  busy,
  editing,
  finishLabel = 'Speichern',
  onDelete,
  wide,
  start = 0,
  error,
  footExtra,
  menu,
  dirty,
}: {
  title: ReactNode;
  steps: WizardStep[];
  onClose: () => void;
  onFinish: () => void;
  busy?: boolean;
  /** vorhandener Eintrag: freie Navigation, Speichern jederzeit */
  editing?: boolean;
  finishLabel?: string;
  onDelete?: () => void;
  wide?: boolean;
  start?: number;
  /** Fehlermeldung über den Knöpfen */
  error?: string | null;
  /** zusätzliche Zeile über den Knöpfen (z. B. „Nur dieser / Ganze Serie“) */
  footExtra?: ReactNode;
  /** runde Knöpfe rechts neben dem Titel (vor „Schließen“), z. B. Im Chat teilen oder ein Menü */
  menu?: ReactNode;
  /** ungespeicherte Änderungen (sonst: erkannt an Eingaben im Assistenten) */
  dirty?: boolean;
}) {
  const steps = all.filter((s) => !s.hidden);
  const [i, setI] = useState(Math.min(start, steps.length - 1));
  const [dir, setDir] = useState<1 | -1>(1);
  const body = useRef<HTMLDivElement>(null);
  const idx = Math.min(i, steps.length - 1);
  const step = steps[idx];
  const last = idx === steps.length - 1;
  const okUpTo = (n: number) => steps.slice(0, n).every((s) => s.valid !== false);
  const allValid = okUpTo(steps.length);

  // Schutz vor versehentlichem Schließen (X, Wischen, daneben tippen): bei Eingaben erst fragen
  const [touched, setTouched] = useState(false);
  const isDirty = dirty ?? touched;
  const asking = useRef(false);
  const requestClose = async () => {
    if (busy) return;
    if (!isDirty) return onClose();
    if (asking.current) return;
    asking.current = true;
    const v = await chooseDialog({
      title: editing ? 'Änderungen speichern?' : 'Noch nicht gespeichert',
      choices: [
        { value: 'discard', label: 'Verwerfen', variant: 'danger' },
        { value: 'cancel', label: 'Abbrechen' },
        { value: 'save', label: 'Speichern', variant: 'primary', disabled: !allValid },
      ],
    });
    asking.current = false;
    if (v === 'discard') onClose();
    else if (v === 'save' && allValid) onFinish();
  };
  const markChange = (e: { target: EventTarget }) => {
    if (touched) return;
    const t = e.target as HTMLElement;
    if (t.matches?.('input, textarea, select')) setTouched(true);
  };
  const markClick = (e: { target: EventTarget }) => {
    if (touched) return;
    const t = (e.target as HTMLElement).closest?.('[aria-pressed], [role=radio], [role=checkbox], [role=switch], .chip, .swatch');
    if (t && !t.closest('.help-btn, .help-pop, .wiz-steps')) setTouched(true);
  };

  const go = (n: number) => {
    if (n < 0 || n >= steps.length) return;
    if (!editing && n > idx && !okUpTo(n)) return;
    setDir(n > idx ? 1 : -1);
    setI(n);
  };
  const next = () => {
    if (step.valid === false) return;
    if (last) {
      if (allValid) onFinish();
    } else go(idx + 1);
  };

  // Neuer Schritt: nach oben, erstes Feld fokussieren (nur am PC – am Handy springt sonst die Tastatur auf)
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    el.closest('.sheet-body')?.scrollTo({ top: 0 });
    if (window.matchMedia('(pointer: fine)').matches) {
      const f = el.querySelector<HTMLElement>('input:not([type=hidden]):not([type=checkbox]):not([disabled]), textarea');
      f?.focus({ preventScroll: true });
    }
  }, [idx]);

  return (
    <Sheet
      open
      onClose={() => void requestClose()}
      wide={wide}
      ownClose
      head={
        <div className="wiz-head">
          <div className="wiz-title-row">
            <div className="wiz-title">{title}</div>
            <div className="head-btns">
              {menu}
              <IconButton icon="x" label="Schließen" className="head-btn" onClick={() => void requestClose()} />
            </div>
          </div>
          <ol className="wiz-steps" aria-label="Schritte">
            {steps.map((s, n) => {
              const reachable = editing || n <= idx || okUpTo(n);
              const done = n < idx && s.valid !== false;
              return (
                <li key={s.key}>
                  <button
                    type="button"
                    className={`wiz-step${n === idx ? ' on' : ''}${done ? ' done' : ''}`}
                    aria-current={n === idx ? 'step' : undefined}
                    disabled={!reachable}
                    onClick={() => go(n)}
                  >
                    <span className="wiz-dot">{done ? <Icon name="check" size={12} strokeWidth={3} /> : n + 1}</span>
                    <span className="wiz-label">{s.label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      }
      footer={
        <div className="wiz-foot-wrap">
        {error && <div className="small wiz-err">{error}</div>}
        {footExtra}
        <div className="wiz-foot">
          {onDelete && <IconButton icon="trash-2" label="Löschen" onClick={onDelete} />}
          {editing ? null : idx > 0 ? (
            <Button icon="arrow-left" onClick={() => go(idx - 1)}>
              Zurück
            </Button>
          ) : (
            <Button onClick={() => void requestClose()}>Abbrechen</Button>
          )}
          {editing && !last && (
            <Button onClick={next} disabled={step.valid === false}>
              Weiter
            </Button>
          )}
          {last || editing ? (
            <Button variant="primary" icon="check" onClick={() => allValid && onFinish()} disabled={!allValid} loading={busy}>
              {finishLabel}
            </Button>
          ) : (
            <Button variant="primary" className="wiz-next" onClick={next} disabled={step.valid === false}>
              Weiter <Icon name="arrow-right" size={18} />
            </Button>
          )}
        </div>
        </div>
      }
    >
      <div
        ref={body}
        key={step.key}
        className={`wiz-body ${dir > 0 ? 'fwd' : 'back'}`}
        onInputCapture={markChange}
        onChangeCapture={markChange}
        onClickCapture={markClick}
        onKeyDown={(e) => {
          // Enter in einem einzeiligen Feld = Weiter (außer das Feld behandelt Enter selbst oder steckt in einem eigenen Formular)
          const t = e.target as HTMLElement;
          if (e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent.isComposing || t.tagName !== 'INPUT' || t.closest('form')) return;
          e.preventDefault();
          next();
        }}
      >
        <h2 className="wiz-q">{step.title}</h2>
        {step.content}
      </div>
    </Sheet>
  );
}
