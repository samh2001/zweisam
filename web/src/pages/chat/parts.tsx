/**
 * Bausteine des Chats: Plus-Menü, Verweis-Karten (Aufgabe, Termin, Rezept …), Abstimmung, Standort, Sprachnachricht,
 * Auswahl zum Teilen und Suche.
 */
import { audioSession, playableUrl } from '../../lib/voice';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CalEvent, Case, ChatMessage, ChatRef, ChatRefType, Countdown, Dish, DocumentItem, Goal, Person, Pin, ShoppingItem, Task, Tx, WasteData, HouseRule, LifeGoal } from '@shared/types';
import { progressText } from '@shared/goals';
import { formatMoney } from '@shared/money';
import { addDays, nextAnnual } from '@shared/dates';
import { act } from '../../lib/actions';
import { api, errorText, fileUrl } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { dateOf, dayLabel, timeOf, today } from '../../lib/format';
import { toastError } from '../../lib/toast';
import { burst } from '../../lib/fx';
import { Icon } from '../../ui/icons';
import { Avatar, Button, Empty, Field, IconButton, Sheet, Skeleton } from '../../ui/kit';
import { fmtSeconds } from './recorder';

const TaskSheet = lazy(() => import('../tasks/Tasks').then((m) => ({ default: m.TaskSheet })));
const EventSheet = lazy(() => import('../calendar/Calendar').then((m) => ({ default: m.EventSheet })));

export { REF_META, RefCard } from './share';
import { LIST_ID, REF_META } from './share';

// ---------------------------------------------------------------- Plus-Menü

export type PlusChoice = 'gallery' | 'camera' | 'draw' | 'voice' | 'poll' | 'location' | 'spicy' | ChatRefType;

/** part = Schlüssel zum Ausblenden (Einstellungen → Ausblenden) */
const PLUS: Array<{ key: PlusChoice; icon: string; label: string; part?: string; hide?: (o: { voice: boolean }) => boolean }> = [
  { key: 'gallery', icon: 'image', label: 'Fotos & Videos' },
  { key: 'camera', icon: 'camera', label: 'Kamera' },
  { key: 'draw', icon: 'brush', label: 'Zeichnen', part: 'chat.draw' },
  { key: 'voice', icon: 'mic', label: 'Sprach\u00adnachricht', part: 'chat.voice', hide: (o) => !o.voice },
  { key: 'poll', icon: 'vote', label: 'Abstimmung', part: 'chat.poll' },
  { key: 'location', icon: 'map-pin', label: 'Standort', part: 'chat.location' },
  { key: 'spicy', icon: 'flame', label: 'Spicy', part: 'spicy' },
];

/** Verweise auf Einträge der App – darauf kann man im Chat antworten (part: ausgeblendeter Bereich → Kachel weg) */
const APP_REFS: Array<{ key: ChatRefType; label: string; part: string; hide?: (o: { docs: boolean }) => boolean }> = [
  { key: 'task', label: 'Aufgabe', part: 'tasks' },
  { key: 'event', label: 'Termin', part: 'calendar' },
  { key: 'shopping', label: 'Einkauf', part: 'shopping' },
  { key: 'dish', label: 'Rezept', part: 'meals.recipes' },
  { key: 'pin', label: 'Notiz', part: 'board' },
  { key: 'countdown', label: 'Countdown', part: 'board.countdowns' },
  { key: 'doc', label: 'Dokument', part: 'board.docs', hide: (o) => !o.docs },
  { key: 'waste', label: 'Müll', part: 'waste' },
  { key: 'case', label: 'Antrag', part: 'office.cases' },
  { key: 'tx', label: 'Buchung', part: 'office.finance' },
  { key: 'goal', label: 'Sparziel', part: 'finance.plan' },
  { key: 'rule', label: 'Regel', part: 'rules' },
  { key: 'aim', label: 'Ziel', part: 'goals' },
];

export function PlusSheet({ open, onClose, onPick, voice }: { open: boolean; onClose: () => void; onPick: (c: PlusChoice) => void; voice: boolean }) {
  const { me } = useSession();
  const hidden = useHidden();
  const docs = me.household.documents.enabled;
  const refs = hidden('chat.refs') ? [] : APP_REFS.filter((p) => !p.hide?.({ docs }) && !hidden(p.part));
  const tile = (key: PlusChoice, icon: string, label: string) => (
    <button
      key={key}
      type="button"
      role="menuitem"
      className="plus-tile"
      onClick={() => {
        onClose();
        onPick(key);
      }}
    >
      <span className="plus-ic">
        <Icon name={icon} size={24} />
      </span>
      <span className="plus-label">{label}</span>
    </button>
  );
  return (
    <Sheet open={open} onClose={onClose} title="Senden">
      <div role="menu" aria-label="Anhängen" className="plus-menu">
        <div className="plus-grid" role="group" aria-label="Medien">
          {PLUS.filter((p) => !p.hide?.({ voice }) && !(p.part && hidden(p.part))).map((p) => tile(p.key, p.icon, p.label))}
        </div>
        {refs.length > 0 && (
          <>
            <div className="plus-sec" aria-hidden="true">
              Aus der App
            </div>
            <div className="plus-grid app" role="group" aria-label="Aus der App">
              {refs.map((p) => tile(p.key, REF_META[p.key].icon, p.label))}
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Spicy

const SpicyOpen = lazy(() => import('../spicy/Viewer'));

/** Zeigt nie etwas vom Inhalt: erst Warnung, dann PIN. Nach dem Schließen ist wieder alles zu. */
export function SpicyCard({ spicy }: { spicy: NonNullable<ChatMessage['spicy']> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="spicy-card" disabled={spicy.gone} onClick={() => setOpen(true)}>
        <Icon name={spicy.gone ? 'ban' : 'flame'} size={26} />
        <span className="strong">{spicy.gone ? 'Nicht mehr da' : 'Achtung, Spicy Inhalt'}</span>
        {!spicy.gone && <span className="small">Tippen zum Ansehen</span>}
      </button>
      {open && (
        <Suspense fallback={null}>
          <SpicyOpen id={spicy.id} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Abstimmung

export function PollCard({ m, uid, person }: { m: ChatMessage; uid: string; person: (id: string) => Person | undefined }) {
  const p = m.poll!;
  const mineVote = p.votes[uid];
  const total = Object.keys(p.votes).length;
  const closed = !!p.closedAt;
  const vote = (i: number) => {
    if (closed) return;
    const next = mineVote === i ? null : i;
    if (next !== null) burst('sparkle');
    void act('POST', `/api/chat/${m.id}/vote`, { option: next }, { topics: ['chat'], label: 'Abstimmen' });
  };
  return (
    <div className="poll" role="group" aria-label={`Abstimmung: ${p.question}`}>
      <div className="poll-q">
        <Icon name="vote" size={18} />
        <span>{p.question}</span>
      </div>
      {p.options.map((o, i) => {
        const voters = Object.entries(p.votes)
          .filter(([, v]) => v === i)
          .map(([u]) => u);
        const pct = total ? Math.round((voters.length / total) * 100) : 0;
        return (
          <button
            key={i}
            type="button"
            className={`poll-opt${mineVote === i ? ' on' : ''}`}
            style={{ '--p': `${pct}%` } as CSSProperties}
            aria-pressed={mineVote === i}
            disabled={closed}
            onClick={() => vote(i)}
          >
            <span className="po-check">{mineVote === i && <Icon name="check" size={14} strokeWidth={3} />}</span>
            <span className="po-label">{o}</span>
            <span className="po-who">
              {voters.map((u) => (
                <Avatar key={u} person={person(u)} size="small" />
              ))}
            </span>
          </button>
        );
      })}
      <div className="poll-foot">
        {closed ? 'Beendet' : total === 0 ? 'Noch keine Stimme' : total === 1 ? '1 Stimme' : `${total} Stimmen`}
      </div>
    </div>
  );
}

export function PollSheet({ onClose, onSend }: { onClose: () => void; onSend: (question: string, options: string[]) => Promise<boolean> }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState(['Ja', 'Nein']);
  const [busy, setBusy] = useState(false);
  const clean = opts.map((o) => o.trim()).filter(Boolean);
  const dup = new Set(clean.map((o) => o.toLowerCase())).size !== clean.length;
  const ok = q.trim() && clean.length >= 2 && !dup;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Abstimmung"
      footer={
        <Button
          variant="primary"
          block
          icon="send"
          loading={busy}
          disabled={!ok}
          onClick={async () => {
            setBusy(true);
            const sent = await onSend(q.trim(), clean);
            setBusy(false);
            if (sent) onClose();
          }}
        >
          Abstimmung senden
        </Button>
      }
    >
      <div className="col" style={{ gap: 14 }}>
        <Field label="Frage">
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pizza heute Abend?" maxLength={300} autoFocus enterKeyHint="next" />
        </Field>
        <div className="chips" role="group" aria-label="Vorlagen">
          {[
            ['Ja', 'Nein'],
            ['Ja', 'Nein', 'Vielleicht'],
            ['👍', '👎'],
          ].map((v) => (
            <button key={v.join()} type="button" className={`chip${v.join() === opts.join() ? ' on' : ''}`} onClick={() => setOpts(v)}>
              {v.join(' / ')}
            </button>
          ))}
        </div>
        <Field label="Antworten" error={dup ? 'Antworten doppelt' : null}>
          <div className="col" style={{ gap: 8 }}>
            {opts.map((o, i) => (
              <div key={i} className="row" style={{ gap: 6 }}>
                <input
                  className="input"
                  value={o}
                  aria-label={`Antwort ${i + 1}`}
                  maxLength={80}
                  onChange={(e) => setOpts((l) => l.map((x, j) => (j === i ? e.target.value : x)))}
                />
                {opts.length > 2 && <IconButton icon="x" label="Antwort entfernen" size="small" onClick={() => setOpts((l) => l.filter((_, j) => j !== i))} />}
              </div>
            ))}
            {opts.length < 6 && (
              <Button size="small" icon="plus" onClick={() => setOpts((l) => [...l, ''])}>
                Antwort hinzufügen
              </Button>
            )}
          </div>
        </Field>
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Standort

const TILE = 256;
const Z = 15;
function tileOf(lat: number, lon: number) {
  const n = 2 ** Z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
}

export function LocationCard({ loc, name }: { loc: NonNullable<ChatMessage['location']>; name: string }) {
  const W = 260;
  const H = 150;
  const t = tileOf(loc.lat, loc.lon);
  const tx = Math.floor(t.x);
  const ty = Math.floor(t.y);
  const px = (t.x - tx) * TILE;
  const py = (t.y - ty) * TILE;
  const tiles: Array<{ k: string; src: string; left: number; top: number }> = [];
  for (let i = -1; i <= 1; i++)
    for (let j = -1; j <= 1; j++)
      tiles.push({ k: `${i}:${j}`, src: `/api/tiles/${Z}/${tx + i}/${ty + j}.png`, left: W / 2 + i * TILE - px, top: H / 2 + j * TILE - py });
  return (
    <div className="loc-msg">
      <a className="loc-mini" style={{ width: W, height: H }} href={`https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lon}`} target="_blank" rel="noreferrer" aria-label={`Standort von ${name} in Karten öffnen`}>
        {tiles.map((x) => (
          <img key={x.k} src={x.src} alt="" style={{ left: x.left, top: x.top }} loading="lazy" />
        ))}
        <span className="loc-mini-pin">
          <Icon name="map-pin" size={30} />
        </span>
      </a>
      <div className="loc-msg-foot">
        <span className="grow">
          <span className="strong">Standort von {name}</span>
          {loc.accuracy != null && <span className="muted"> · ±{Math.round(loc.accuracy)} m</span>}
        </span>
        <a className="btn small" href={`https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lon}`} target="_blank" rel="noreferrer">
          <Icon name="navigation" size={15} /> Route
        </a>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Sprachnachricht

let playing: HTMLAudioElement | null = null;

export function AudioPlayer({ m }: { m: ChatMessage }) {
  const a = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState(0);
  const [src, setSrc] = useState<string>();
  const total = m.duration ?? 0;
  const fileId = m.file!.id;
  const load = () => playableUrl(fileId, fileUrl(fileId)!);
  // sobald sichtbar vorbereiten – dann spielt der erste Tipp sofort (iPhone erlaubt Ton nur direkt beim Tippen)
  useEffect(() => {
    const el = a.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (!e.some((x) => x.isIntersecting)) return;
      io.disconnect();
      void load().then(setSrc, () => undefined);
    });
    io.observe(el.parentElement!);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId]);
  useEffect(() => {
    const el = a.current;
    if (!el) return;
    const t = () => {
      // Notbremse: läuft weiter, obwohl die Nachricht längst zu Ende sein müsste
      if (total && el.currentTime > total + 3) {
        el.pause();
        el.currentTime = 0;
        setPos(0);
        return;
      }
      setPos(el.currentTime);
    };
    const end = () => {
      setOn(false);
      setPos(0);
    };
    const pause = () => setOn(false);
    el.addEventListener('timeupdate', t);
    el.addEventListener('ended', end);
    el.addEventListener('pause', pause);
    return () => {
      el.removeEventListener('timeupdate', t);
      el.removeEventListener('ended', end);
      el.removeEventListener('pause', pause);
      el.pause();
    };
  }, [total]);
  const toggle = async () => {
    const el = a.current!;
    if (on) {
      el.pause();
      return;
    }
    if (playing && playing !== el) playing.pause();
    playing = el;
    audioSession('playback');
    try {
      if (!src) {
        setBusy(true);
        const u = await load();
        el.src = u;
        setSrc(u);
      }
      el.muted = false;
      el.volume = 1;
      await el.play();
      setOn(true);
    } catch (e) {
      // geladen, aber der Tipp ist schon zu lange her (iPhone) → nächster Tipp spielt sofort
      if (!(e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError'))) toastError('Sprachnachricht lässt sich nicht abspielen');
    } finally {
      setBusy(false);
    }
  };
  const dur = Number.isFinite(a.current?.duration) && (a.current?.duration ?? 0) > 0 ? a.current!.duration : total;
  const pct = dur ? Math.min(100, (pos / dur) * 100) : 0;
  return (
    <div className="voice">
      <button type="button" className="voice-btn" onClick={() => void toggle()} aria-label={on ? 'Pause' : 'Abspielen'}>
        {busy ? <span className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} /> : <Icon name={on ? 'pause' : 'play'} size={20} />}
      </button>
      <div
        className="voice-bar"
        role="slider"
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={Math.round(dur)}
        aria-valuenow={Math.round(pos)}
        onClick={(e) => {
          const el = a.current!;
          const r = e.currentTarget.getBoundingClientRect();
          if (dur) el.currentTime = ((e.clientX - r.left) / r.width) * dur;
        }}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      <span className="voice-time">{fmtSeconds(on || pos ? pos : dur)}</span>
      <audio ref={a} src={src} preload="auto" playsInline />
    </div>
  );
}

// ---------------------------------------------------------------- Auswahl zum Teilen

interface PickItem {
  id: string;
  title: string;
  sub: string;
  done?: boolean;
  color?: string | null;
  image?: string | null;
  /** abweichende Art (z. B. ganzer Einkaufszettel in der Einkaufs-Auswahl) */
  type?: ChatRefType;
}

export function RefPicker({
  type,
  onClose,
  onPick,
  title,
  pickIcon = 'send',
  exclude,
  noWhole,
  createTitle,
}: {
  type: ChatRefType;
  onClose: () => void;
  onPick: (ref: { type: ChatRefType; id: string; title?: string; sub?: string }) => void;
  /** Überschrift (Standard: „… teilen“) */
  title?: string;
  /** Symbol rechts in jeder Zeile */
  pickIcon?: string;
  /** IDs, die nicht angeboten werden (z. B. der Eintrag selbst, schon verknüpfte) */
  exclude?: string[];
  /** ohne „Ganzer Einkaufszettel“ */
  noWhole?: boolean;
  /** Vorschlag für den Titel beim Neu-Anlegen */
  createTitle?: string;
}) {
  const { person } = useSession();
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const t0 = today();
  const tasks = useApi<Task[]>(['tasks'], type === 'task' ? '/api/tasks' : null);
  const events = useApi<CalEvent[]>(['calendar', 'events', t0, addDays(t0, 120)], type === 'event' ? `/api/calendar/events?from=${t0}&to=${addDays(t0, 120)}` : null);
  const dishes = useApi<Dish[]>(['dishes'], type === 'dish' ? '/api/dishes' : null);
  const shopping = useApi<ShoppingItem[]>(['shopping'], type === 'shopping' ? '/api/shopping' : null);
  const pins = useApi<Pin[]>(['pins'], type === 'pin' ? '/api/pins' : null);
  const cases = useApi<Case[]>(['cases'], type === 'case' ? '/api/cases' : null);
  const countdowns = useApi<Countdown[]>(['countdowns'], type === 'countdown' ? '/api/countdowns' : null);
  const docs = useApi<DocumentItem[]>(['documents'], type === 'doc' ? '/api/documents' : null);
  const txs = useApi<Tx[]>(['finance', 'tx', 'all', ''], type === 'tx' ? '/api/finance/tx?limit=1000' : null);
  const goals = useApi<Goal[]>(['finance', 'goals'], type === 'goal' ? '/api/finance/goals' : null);
  const waste = useApi<WasteData>(['waste', t0, 70], type === 'waste' ? `/api/waste?from=${t0}&to=${addDays(t0, 70)}` : null);
  const rules = useApi<{ rules: HouseRule[] }>(['rules'], type === 'rule' ? '/api/rules' : null);
  const aims = useApi<{ goals: LifeGoal[] }>(['goals'], type === 'aim' ? '/api/goals' : null);
  const loading = [tasks, events, dishes, shopping, pins, cases, countdowns, docs, txs, goals, waste, rules, aims].some((x) => x.isLoading);

  const items: PickItem[] = useMemo(() => {
    switch (type) {
      case 'task':
        return (tasks.data ?? [])
          .filter((t) => t.visibility !== 'private')
          .sort((a, b) => (a.status === b.status ? 0 : a.status === 'open' ? -1 : 1))
          .map((t) => ({
            id: t.id,
            title: t.title,
            sub: [t.dueDate ? dayLabel(t.dueDate) : null, t.assignee === 'both' ? 'beide' : t.assignee ? person(t.assignee)?.name : null, t.status === 'done' ? 'erledigt' : null].filter(Boolean).join(' · '),
            done: t.status === 'done',
          }));
      case 'event':
        return (events.data ?? [])
          .filter((e) => !e.busyOnly && !e.private)
          .map((e) => ({ id: e.key, title: e.title, sub: `${dayLabel(e.allDay ? e.start : dateOf(e.start), { weekday: true })}${e.allDay ? '' : `, ${timeOf(e.start)}`}`, color: e.color ?? null }));
      case 'dish':
        return (dishes.data ?? []).map((d) => ({ id: d.id, title: d.name, sub: [d.prepMinutes ? `${d.prepMinutes} Min.` : null, d.favorite ? '♥' : null].filter(Boolean).join(' · '), image: d.photo }));
      case 'shopping':
      case 'list': {
        const open = (shopping.data ?? []).filter((i) => i.status === 'open');
        const whole: PickItem = { id: LIST_ID, type: 'list', title: 'Ganzer Einkaufszettel', sub: open.length ? `${open.length} offen` : 'Alles erledigt' };
        return [...(noWhole ? [] : [whole]), ...open.map((i) => ({ id: i.id, title: i.name, sub: i.category }))];
      }
      case 'pin':
        return (pins.data ?? []).map((p) => ({ id: p.id, title: p.text.split('\n')[0].slice(0, 80) || 'Notiz', sub: p.text.split('\n').slice(1).join(' ').slice(0, 60), color: p.color }));
      case 'case':
        return (cases.data ?? []).map((c) => ({ id: c.id, title: c.title, sub: `Nr. ${c.number} · ${c.def.statuses.find((s) => s.key === c.status)?.label ?? c.status}`, done: c.statusKind === 'closed' }));
      case 'countdown':
        return (countdowns.data ?? [])
          .map((c) => ({ c, next: nextAnnual(c.date, c.yearly, t0) }))
          .sort((a, b) => (a.next < t0) === (b.next < t0) ? a.next.localeCompare(b.next) : a.next < t0 ? 1 : -1)
          .map(({ c, next }) => ({ id: c.id, title: c.title, sub: dayLabel(next, { weekday: true }), color: c.color, done: next < t0 }));
      case 'doc':
        return (docs.data ?? []).filter((d) => d.visibility !== 'private').map((d) => ({ id: d.id, title: d.title, sub: d.category }));
      case 'tx':
        return (txs.data ?? [])
          .filter((t) => t.visibility !== 'private' && t.status !== 'cancelled')
          .sort((a, b) => b.date.localeCompare(a.date))
          .map((t) => ({ id: t.id, title: t.description, sub: `${formatMoney(t.amount)} · ${dayLabel(t.date)}` }));
      case 'goal':
        return (goals.data ?? []).filter((g) => !g.archived).map((g) => ({ id: g.id, title: g.name, sub: `${formatMoney(g.saved)} von ${formatMoney(g.target)}`, color: g.color, done: g.saved >= g.target }));
      case 'rule':
        return (rules.data?.rules ?? []).map((r) => ({ id: r.id, title: r.title, sub: [r.who === 'both' ? 'beide' : person(r.who)?.name, r.penalty].filter(Boolean).join(' · '), color: r.color, done: !r.active }));
      case 'aim':
        return (aims.data?.goals ?? []).map((g) => ({ id: g.id, title: g.title, sub: [g.who === 'both' ? 'beide' : person(g.who)?.name, progressText(g)].filter(Boolean).join(' · '), color: g.color, done: !!g.doneAt }));
      case 'waste': {
        const types = new Map((waste.data?.types ?? []).map((t) => [t.id, t]));
        return (waste.data?.pickups ?? []).slice(0, 30).map((p) => ({ id: `${p.typeId}:${p.date}`, title: types.get(p.typeId)?.name ?? 'Müll', sub: dayLabel(p.date, { weekday: true }), color: types.get(p.typeId)?.color ?? null, done: p.done }));
      }
      default:
        return [];
    }
  }, [type, tasks.data, events.data, dishes.data, shopping.data, pins.data, cases.data, countdowns.data, docs.data, txs.data, goals.data, waste.data, rules.data, aims.data, person, t0, noWhole]);
  const offered = exclude?.length ? items.filter((i) => !exclude.includes(i.id) && !(i.id.startsWith('l:') && exclude.includes(`l:${i.id.split(':')[1]}`))) : items;
  const shown = q.trim() ? offered.filter((i) => `${i.title} ${i.sub}`.toLowerCase().includes(q.trim().toLowerCase())) : offered;
  const meta = REF_META[type];
  const canCreate = type === 'task' || type === 'event';

  return (
    <>
      <Sheet open={!creating} onClose={onClose} title={title ?? meta.share}>
        <div className="col" style={{ gap: 10 }}>
          <div className="search-field">
            <Icon name="search" size={18} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen" aria-label="Suchen" />
          </div>
          {canCreate && (
            <button type="button" className="pick-row pick-new" onClick={() => setCreating(true)}>
              <span className="pick-ic">
                <Icon name="plus" size={20} />
              </span>
              <span className="grow strong">{type === 'task' ? 'Neue Aufgabe anlegen' : 'Neuen Termin anlegen'}</span>
              <Icon name="chevron-right" size={18} className="muted" />
            </button>
          )}
          {loading && <Skeleton rows={4} />}
          {!loading && !shown.length && <Empty icon={meta.icon} title={q ? 'Nichts gefunden' : 'Noch nichts da'} mood="sleepy" />}
          <div className="pick-list">
            {shown.slice(0, 80).map((i) => (
              <button key={i.id} type="button" className={`pick-row${i.done ? ' done' : ''}${i.type ? ' pick-whole' : ''}`} onClick={() => onPick({ type: i.type ?? type, id: i.id, title: i.title, sub: i.sub })}>
                {i.image ? (
                  <img className="pick-img" src={fileUrl(i.image)} alt="" loading="lazy" />
                ) : (
                  <span className="pick-ic" style={i.color ? ({ '--rc': i.color } as CSSProperties) : undefined}>
                    <Icon name={REF_META[i.type ?? type].icon} size={18} />
                  </span>
                )}
                <span className="grow pick-text">
                  <span className="pick-title">{i.title}</span>
                  {i.sub && <span className="pick-sub">{i.sub}</span>}
                </span>
                <Icon name={pickIcon} size={17} className="muted" />
              </button>
            ))}
          </div>
        </div>
      </Sheet>
      {creating && (
        <Suspense fallback={null}>
          {type === 'task' ? (
            <TaskSheet task={null} onClose={onClose} preset={createTitle ? { title: createTitle } : undefined} onCreated={(id) => onPick({ type: 'task', id })} />
          ) : (
            <EventSheet onClose={onClose} preset={createTitle ? { date: today(), title: createTitle } : undefined} onCreated={(key) => onPick({ type: 'event', id: key })} />
          )}
        </Suspense>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Suche

export function SearchSheet({ onClose, onJump, snippet }: { onClose: () => void; onJump: (m: ChatMessage) => void; snippet: (m: ChatMessage) => string }) {
  const { person } = useSession();
  const [q, setQ] = useState('');
  const [res, setRes] = useState<ChatMessage[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) {
      setRes(null);
      return;
    }
    const h = window.setTimeout(() => {
      setBusy(true);
      api<{ results: ChatMessage[] }>('GET', `/api/chat/search?q=${encodeURIComponent(t)}`)
        .then((r) => setRes(r.results))
        .catch((e) => toastError(errorText(e)))
        .finally(() => setBusy(false));
    }, 250);
    return () => window.clearTimeout(h);
  }, [q]);
  return (
    <Sheet open onClose={onClose} title="Im Chat suchen">
      <div className="col" style={{ gap: 10 }}>
        <div className="search-field">
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Wörter, Abstimmungen, geteilte Einträge" aria-label="Suchbegriff" autoFocus enterKeyHint="search" />
        </div>
        {busy && !res && <Skeleton rows={3} />}
        {res && !res.length && <Empty icon="search" title="Nichts gefunden" mood="sleepy" />}
        <div className="pick-list">
          {res?.map((m) => (
            <button key={m.id} type="button" className="pick-row" onClick={() => onJump(m)}>
              <Avatar person={person(m.from)} size="small" />
              <span className="grow pick-text">
                <span className="pick-title">{snippet(m)}</span>
                <span className="pick-sub">
                  {dayLabel(dateOf(m.createdAt), { weekday: true })}, {timeOf(m.createdAt)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </Sheet>
  );
}
