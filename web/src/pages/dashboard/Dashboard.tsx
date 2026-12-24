/** Übersicht: frei anpassbares Widget-Raster. Getrennte Layouts für Wandtablet und Handy, optional ein persönliches Handy-Layout. */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type PointerEvent as RPointerEvent } from 'react';
import type { DashboardLayout, WidgetConfig, WidgetSize, WidgetType } from '@shared/widgets';
import { SIZES, WIDGETS, normalizeLayout } from '@shared/widgets';
import type { ModuleKey } from '@shared/settings';
import { act } from '../../lib/actions';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { pageScroller } from '../../lib/scroll';
import { useModules } from '../../shell/Shell';
import { useNavigate } from 'react-router-dom';
import { Fab } from '../../ui/Fab';
import { scanReceipt, useCanScanReceipt } from '../../ui/ReceiptScan';
import { Icon } from '../../ui/icons';
import { Button, ErrorBox, Field, IconButton, Segmented, Sheet, Skeleton, ToggleRow, confirmDialog } from '../../ui/kit';
import { WIDGET_COMPONENTS, useNow, widgetWho, useWeather, weatherIcon } from './widgets';
import { greeting, greetingEmoji } from '../../lib/format';
import { useEmojiText } from '../../ui/Glyph';
import { openNudge } from '../../ui/Nudge';

/** Handy-Ansicht (schmal) – dort ersetzt die Begrüßung die Uhr */
function useIsPhone() {
  const q = '(max-width: 759px)';
  const [m, setM] = useState(() => window.matchMedia?.(q).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(q);
    if (!mq) return;
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return m;
}

/** Begrüßung ganz oben: „Guten Morgen/Mittag/Abend, Name“ (+ Wetter, falls eingerichtet) */
function Hello() {
  useNow(60_000);
  const { me } = useSession();
  const em = useEmojiText();
  const w = useWeather();
  const name = me.user?.name.split(' ')[0];
  const e = em(greetingEmoji());
  return (
    <header className="dash-hello">
      <h1>
        {greeting()}
        {name ? `, ${name}` : ''}
        {e && <span className="dash-hello-em"> {e}</span>}
      </h1>
      {w.data?.enabled && w.data.current && (
        <span className="dash-hello-weather">
          <Icon name={weatherIcon(w.data.current.code, w.data.current.isDay)} size={20} />
          {w.data.current.temp}°
        </span>
      )}
    </header>
  );
}

interface LayoutEntry {
  layout: DashboardLayout;
  version: number;
  custom: boolean;
}
interface Layouts {
  wall: LayoutEntry;
  phone: LayoutEntry;
  personal: LayoutEntry | null;
}

const MODULE_OF: Partial<Record<WidgetType, ModuleKey>> = {
  agenda: 'calendar',
  tasks: 'tasks',
  waste: 'waste',
  shopping: 'shopping',
  meals: 'meals',
  stars: 'stars',
  office: 'office',
  pins: 'board',
  countdowns: 'board',
  finance: 'office',
  budget: 'office',
  rules: 'rules',
  goals: 'goals',
  smoke: 'smoke',
};
/** Widgets, die zu einem ausblendbaren Teil gehören (Einstellungen → Ausblenden) */
const PART_OF: Partial<Record<WidgetType, string>> = { office: 'office.cases', finance: 'office.finance', budget: 'office.finance', countdowns: 'board.countdowns' };

/** Widget passt zu den sichtbaren Bereichen und ist nicht für sich ausgeblendet */
function useWidgetOn(): (t: WidgetType) => boolean {
  const modules = useModules();
  const hidden = useHidden();
  const { isWall, wall } = useSession();
  return (t) => {
    const m = MODULE_OF[t];
    // Finanzen gehören zum Büro – am Wandtablet ggf. als eigener Bereich
    if (t === 'finance' || t === 'budget') {
      if (t === 'budget' && hidden('finance.plan')) return false;
      if (!modules.includes('office') && !modules.includes('finance')) return false;
      if (isWall && wall?.modules.finance === false) return false;
    } else if (m && !modules.includes(m)) return false;
    const part = PART_OF[t];
    return !(part && hidden(part));
  };
}

let idSeq = 0;
const newId = (type: WidgetType) => `${type}-${Date.now().toString(36)}${(idSeq++).toString(36)}`.slice(0, 40);

export default function Dashboard() {
  const { isWall, me } = useSession();
  const q = useApi<Layouts>(['layouts'], '/api/layouts');
  const modules = useModules();
  const nav = useNavigate();
  const canScan = useCanScanReceipt(modules);
  const canNudge = !isWall && !!me.user && me.members.length > 1;
  const [editing, setEditing] = useState(false);
  const [scope, setScope] = useState<'shared' | 'personal'>('personal');
  const [draft, setDraft] = useState<WidgetConfig[] | null>(null);
  const [preview, setPreview] = useState(false);
  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState<WidgetConfig | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const kind = isWall ? 'wall' : 'phone';
  // Touch-Geräte: kein HTML-Drag (iOS markiert sonst Text) – dort nur der Greifpunkt
  const coarse = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false);

  const entry: LayoutEntry | undefined = q.data ? (isWall ? q.data.wall : scope === 'personal' || (!editing && q.data.personal) ? (q.data.personal ?? q.data.phone) : q.data.phone) : undefined;
  const saved = useMemo(() => normalizeLayout(entry?.layout, kind).widgets, [entry, kind]);
  const widgets = (editing ? draft : null) ?? saved;
  const phone = useIsPhone() && !isWall;
  // Am Handy steht die Begrüßung oben – Uhr/Datum-Widget entfällt dort
  const widgetOn = useWidgetOn();
  const hidden = useHidden();
  const visible = widgets.filter((w) => widgetOn(w.type) && !(phone && w.type === 'clock'));

  // Persönliches Layout vorhanden → beim Bearbeiten vorauswählen
  useEffect(() => {
    if (!editing && q.data?.personal && !isWall) setScope('personal');
  }, [q.data?.personal, editing, isWall]);

  const start = () => {
    setDraft(saved.map((w) => ({ ...w })));
    setEditing(true);
    setPreview(false);
  };
  const cancel = () => {
    setEditing(false);
    setDraft(null);
    setPreview(false);
  };
  const scopeKey = isWall ? 'wall' : scope === 'personal' ? `user:${me.user?.id}` : 'phone';
  const save = async () => {
    if (!draft) return;
    setBusy(true);
    const base = isWall ? q.data?.wall : scope === 'personal' ? q.data?.personal : q.data?.phone;
    const r = await act('PUT', `/api/layouts/${scopeKey}`, { layout: { widgets: draft }, baseVersion: base?.custom ? base.version : undefined }, { topics: ['layouts'], label: 'Übersicht speichern', ok: 'Übersicht gespeichert' });
    setBusy(false);
    if (r.ok) cancel();
  };
  const reset = async () => {
    const personal = scope === 'personal' && !isWall;
    if (
      !(await confirmDialog({
        title: personal ? 'Persönliches Layout entfernen?' : 'Auf Standard zurücksetzen?',
        text: personal ? 'Danach gilt wieder das gemeinsame Handy-Layout.' : 'Nur die Anordnung wird zurückgesetzt – alle Daten bleiben erhalten.',
        ok: personal ? 'Entfernen' : 'Zurücksetzen',
      }))
    )
      return;
    const r = await act('DELETE', `/api/layouts/${scopeKey}`, undefined, { topics: ['layouts'], label: 'Zurücksetzen', ok: 'Zurückgesetzt' });
    if (r.ok) cancel();
  };

  const update = (id: string, patch: Partial<WidgetConfig>) => setDraft((d) => (d ?? []).map((w) => (w.id === id ? { ...w, ...patch } : w)));
  const move = (id: string, dir: -1 | 1) =>
    setDraft((d) => {
      const l = [...(d ?? [])];
      const i = l.findIndex((w) => w.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= l.length) return l;
      [l[i], l[j]] = [l[j], l[i]];
      return l;
    });
  const drop = (target: string, src: string | null = drag) =>
    setDraft((d) => {
      if (!src || src === target) return d;
      const l = [...(d ?? [])];
      const from = l.findIndex((w) => w.id === src);
      const item = l.splice(from, 1)[0];
      const to = l.findIndex((w) => w.id === target);
      l.splice(to, 0, item);
      return l;
    });
  // Verschieben per Finger (iPhone/Android) oder Maus über den Greifpunkt – ohne Textmarkierung
  const pdrag = useRef<{ id: string; x0: number; y0: number; el: HTMLElement; over: string | null } | null>(null);
  const gripDown = (e: RPointerEvent<HTMLElement>, id: string) => {
    const el = e.currentTarget.closest('[data-wid]') as HTMLElement | null;
    if (!el) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pdrag.current = { id, x0: e.clientX, y0: e.clientY, el, over: null };
    setDrag(id);
    navigator.vibrate?.(8);
  };
  const gripMove = (e: RPointerEvent<HTMLElement>) => {
    const d = pdrag.current;
    if (!d) return;
    d.el.style.transform = `translate(${e.clientX - d.x0}px, ${e.clientY - d.y0}px) scale(1.03)`;
    const hit = document
      .elementsFromPoint(e.clientX, e.clientY)
      .map((n) => (n as HTMLElement).closest?.('[data-wid]') as HTMLElement | null)
      .find((n) => n && n.dataset.wid !== d.id);
    const o = hit?.dataset.wid ?? null;
    if (o !== d.over) {
      d.over = o;
      setOver(o);
      if (o) navigator.vibrate?.(4);
    }
    if (e.clientY < 70) pageScroller().scrollBy(0, -14);
    else if (e.clientY > window.innerHeight - 90) pageScroller().scrollBy(0, 14);
  };
  const gripUp = () => {
    const d = pdrag.current;
    if (!d) return;
    pdrag.current = null;
    d.el.style.transform = '';
    if (d.over) drop(d.over, d.id);
    setDrag(null);
    setOver(null);
  };

  if (q.isLoading && !q.data) return <Skeleton rows={6} />;
  if (q.error && !q.data) return <ErrorBox error={q.error} retry={() => void q.refetch()} />;

  return (
    <>
      {editing ? (
        <div className="edit-bar">
          {!isWall && (
            <Segmented<'shared' | 'personal'>
              value={scope}
              onChange={(s) => {
                setScope(s);
                const src = s === 'personal' ? (q.data?.personal ?? q.data?.phone) : q.data?.phone;
                setDraft(normalizeLayout(src?.layout, 'phone').widgets.map((w) => ({ ...w })));
              }}
              options={[
                { value: 'personal', label: 'Nur ich' },
                { value: 'shared', label: 'Alle Handys' },
              ]}
            />
          )}
          <Button size="small" icon="plus" onClick={() => setAdding(true)}>
            Widget
          </Button>
          <Button size="small" variant="ghost" icon={preview ? 'pencil' : 'eye'} onClick={() => setPreview(!preview)}>
            {preview ? 'Bearbeiten' : 'Vorschau'}
          </Button>
          <span className="spacer" />
          <Button size="small" variant="ghost" onClick={() => void reset()}>
            {scope === 'personal' && !isWall ? 'Persönliches entfernen' : 'Standard'}
          </Button>
          <Button size="small" variant="ghost" onClick={cancel}>
            Abbrechen
          </Button>
          <Button size="small" variant="primary" icon="check" onClick={() => void save()} loading={busy}>
            Speichern
          </Button>
        </div>
      ) : (
        !isWall && <Hello />
      )}

      {visible.length === 0 && (
        <div className="card center col" style={{ gap: 10, padding: 30 }}>
          <Icon name="layout-dashboard" size={32} className="muted" />
          <div className="strong">Noch keine Widgets</div>
          <Button variant="primary" icon="plus" onClick={() => (editing ? setAdding(true) : (start(), setAdding(true)))}>
            Widget hinzufügen
          </Button>
        </div>
      )}

      <div className={`dash${editing && !preview ? ' editing' : ''}`}>
        {visible.map((w, i) => {
          const sz = SIZES[w.size];
          const Comp = WIDGET_COMPONENTS[w.type];
          const style = { '--c': sz.cols, '--r': sz.rows, '--pc2': sz.cols >= 6 ? 2 : 1 } as CSSProperties;
          const dragProps =
            editing && !preview
              ? {
                  draggable: !coarse,
                  onDragStart: (e: DragEvent) => {
                    e.dataTransfer.effectAllowed = 'move';
                    setDrag(w.id);
                  },
                  onDragOver: (e: DragEvent) => {
                    e.preventDefault();
                    setOver(w.id);
                  },
                  onDragLeave: () => setOver((o) => (o === w.id ? null : o)),
                  onDrop: (e: DragEvent) => {
                    e.preventDefault();
                    drop(w.id);
                    setDrag(null);
                    setOver(null);
                  },
                  onDragEnd: () => (setDrag(null), setOver(null)),
                }
              : {};
          return (
            <section
              key={w.id}
              className={`w card ${w.variant && w.variant !== 'default' ? w.variant : ''} dens-${w.density ?? 'normal'}${drag === w.id ? (pdrag.current ? ' dragging lifted' : ' dragging') : ''}${over === w.id && drag !== w.id ? ' drop-target' : ''}`}
              style={style}
              aria-label={w.title || WIDGETS[w.type].title}
              data-wid={w.id}
              {...dragProps}
            >
              <div className="w-body" style={editing && !preview ? { pointerEvents: 'none' } : undefined}>
                <Comp cfg={w} rows={sz.rows} wide={sz.cols >= 6} />
              </div>
              {editing && !preview && (
                <>
                  {/* Antippen = Einstellungen (Größe, Position, Aussehen) */}
                  <button type="button" className="w-tap" aria-label={`${w.title || WIDGETS[w.type].title} anpassen`} onClick={() => setSettings(w)}>
                    <span className="w-tap-label">
                      <Icon name="settings" size={14} /> {sz.label}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="w-grip"
                    aria-label="Ziehen zum Verschieben"
                    title="Ziehen zum Verschieben"
                    draggable={false}
                    onPointerDown={(e) => gripDown(e, w.id)}
                    onPointerMove={gripMove}
                    onPointerUp={gripUp}
                    onPointerCancel={gripUp}
                    onContextMenu={(e) => e.preventDefault()}
                  >
                    <Icon name="grip" size={20} />
                  </button>
                  <button type="button" className="w-remove" aria-label="Entfernen" onClick={() => setDraft((d) => (d ?? []).filter((x) => x.id !== w.id))}>
                    <Icon name="x" size={16} strokeWidth={3} />
                  </button>
                </>
              )}
            </section>
          );
        })}
      </div>
      {!editing && visible.length > 0 && (
        <div className="dash-bottom">
          <Button size="small" variant="ghost" icon="layout-dashboard" onClick={start}>
            Übersicht anpassen
          </Button>
        </div>
      )}

      {adding && (
        <AddWidget
          onClose={() => setAdding(false)}
          present={(draft ?? []).map((w) => w.type)}
          on={widgetOn}
          wall={isWall}
          onAdd={(type) => {
            setDraft((d) => [...(d ?? []), { id: newId(type), type, size: WIDGETS[type].sizes[0] }]);
            setAdding(false);
          }}
        />
      )}
      {settings && (
        <WidgetSettings
          w={settings}
          pos={visible.findIndex((x) => x.id === settings.id)}
          count={visible.length}
          onMove={(dir) => move(settings.id, dir)}
          onRemove={() => {
            setDraft((d) => (d ?? []).filter((x) => x.id !== settings.id));
            setSettings(null);
          }}
          onClose={() => setSettings(null)}
          onSave={(p) => {
            update(settings.id, p);
            setSettings(null);
          }}
        />
      )}
      {!isWall && !editing && !hidden('dashboard.quick') && (
        <Fab
          label="Schnell hinzufügen"
          actions={[
            { label: 'Anfrage', icon: 'help', onClick: () => openNudge('request'), hidden: !canNudge },
            { label: 'Anstupsen', icon: 'pointer', onClick: () => openNudge('nudge'), hidden: !canNudge },
            { label: 'Geraucht', icon: 'cigarette', onClick: () => nav('/rauchen?neu=1'), hidden: !modules.includes('smoke') },
            { label: 'Notiz', icon: 'sticky-note', onClick: () => nav('/pinnwand?neu=1'), hidden: !isWall || !modules.includes('board') },
            { label: 'Beleg einscannen', icon: 'receipt', onClick: () => scanReceipt(), hidden: !canScan },
            { label: 'Einkauf', icon: 'shopping-cart', onClick: () => nav('/einkauf?neu=1'), hidden: !modules.includes('shopping') },
            { label: 'Termin', icon: 'calendar', onClick: () => nav('/kalender?neu=1'), hidden: !modules.includes('calendar') },
            { label: 'Aufgabe', icon: 'check-circle', onClick: () => nav('/aufgaben?neu=1'), hidden: !modules.includes('tasks') },
          ]}
        />
      )}
    </>
  );
}

function AddWidget({ onClose, onAdd, present, on, wall }: { onClose: () => void; onAdd: (t: WidgetType) => void; present: WidgetType[]; on: (t: WidgetType) => boolean; wall: boolean }) {
  const types = (Object.keys(WIDGETS) as WidgetType[]).filter(on);
  return (
    <Sheet open onClose={onClose} title="Widget hinzufügen">
      <div className="widget-catalog">
        {types.map((t) => (
          <button key={t} type="button" className="widget-pick" onClick={() => onAdd(t)}>
            <Icon name={WIDGETS[t].icon} size={24} />
            <span className="strong">{WIDGETS[t].title}</span>
            <span className="tiny muted">{WIDGETS[t].description}</span>
            {present.includes(t) && <span className="badge">schon da</span>}
            {wall && WIDGETS[t].sensitive && (
              <span className="tiny muted row" style={{ gap: 4 }}>
                <Icon name="lock" size={12} /> Beträge nur mit PIN
              </span>
            )}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

function WidgetSettings({
  w,
  pos,
  count,
  onMove,
  onRemove,
  onClose,
  onSave,
}: {
  w: WidgetConfig;
  pos: number;
  count: number;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  onClose: () => void;
  onSave: (p: Partial<WidgetConfig>) => void;
}) {
  const { members, isWall, me } = useSession();
  const [title, setTitle] = useState(w.title ?? '');
  const [size, setSize] = useState<WidgetSize>(w.size);
  const [variant, setVariant] = useState(w.variant ?? 'default');
  const [density, setDensity] = useState(w.density ?? 'normal');
  const [options, setOptions] = useState<Record<string, unknown>>(w.options ?? {});
  const opt = (k: string, v: unknown) => setOptions((o) => ({ ...o, [k]: v }));
  return (
    <Sheet
      open
      onClose={onClose}
      title={WIDGETS[w.type].title}
      footer={
        <Button
          variant="primary"
          block
          onClick={() => onSave({ title: title.trim() || null, size, variant, density, options: Object.keys(options).length ? (options as WidgetConfig['options']) : undefined })}
        >
          Übernehmen
        </Button>
      }
    >
      <Field label="Größe">
        <Segmented<WidgetSize> value={size} onChange={setSize} options={WIDGETS[w.type].sizes.map((s) => ({ value: s, label: SIZES[s].label }))} />
      </Field>
      <Field label="Position">
        <div className="row" style={{ gap: 10 }}>
          <Button icon="chevron-left" onClick={() => onMove(-1)} disabled={pos <= 0}>
            Nach vorne
          </Button>
          <span className="num strong muted">
            {pos + 1} / {count}
          </span>
          <Button icon="chevron-right" onClick={() => onMove(1)} disabled={pos >= count - 1}>
            Nach hinten
          </Button>
        </div>
      </Field>
      <Field label="Titel">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={WIDGETS[w.type].title} maxLength={40} />
      </Field>
      <Field label="Aussehen">
        <Segmented
          value={variant}
          onChange={setVariant}
          options={[
            { value: 'default', label: 'Karte' },
            { value: 'tinted', label: 'Getönt' },
            { value: 'accent', label: 'Akzent' },
            { value: 'plain', label: 'Ohne' },
          ]}
        />
      </Field>
      <Field label="Dichte">
        <Segmented
          value={density}
          onChange={setDensity}
          options={[
            { value: 'compact', label: 'Kompakt' },
            { value: 'normal', label: 'Normal' },
            { value: 'comfy', label: 'Luftig' },
          ]}
        />
      </Field>
      {w.type === 'agenda' && (
        <Field label="Zeitraum">
          <Segmented
            value={String(options.days ?? 3)}
            onChange={(v) => opt('days', Number(v))}
            options={[
              { value: '1', label: 'Heute' },
              { value: '3', label: '3 Tage' },
              { value: '7', label: 'Woche' },
            ]}
          />
        </Field>
      )}
      {(w.type === 'agenda' || w.type === 'tasks') && members.length > 1 && (
        <Field label="Von wem">
          {/* Handy: „Ich/Partner“ je nachdem, wer schaut; Wandtablet: feste Personen */}
          <Segmented
            value={widgetWho(options)}
            onChange={(v) => setOptions(({ filter: _alt, ...o }) => ({ ...o, who: v }))}
            options={[
              { value: 'both', label: 'Beide' },
              ...(isWall
                ? members.map((m) => ({ value: m.id, label: m.name.split(' ')[0] }))
                : [
                    { value: 'mine', label: 'Ich' },
                    { value: 'partner', label: members.find((m) => m.id !== me.user?.id)?.name.split(' ')[0] ?? 'Partner' },
                  ]),
            ]}
          />
        </Field>
      )}
      {w.type === 'clock' && <ToggleRow label="Sekunden anzeigen" checked={options.seconds === true} onChange={(v) => opt('seconds', v)} />}
      <Button variant="ghost" icon="trash-2" onClick={onRemove}>
        Widget entfernen
      </Button>
    </Sheet>
  );
}
