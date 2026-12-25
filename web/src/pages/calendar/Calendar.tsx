/** Kalender: zusammengeführte Ansicht (lokal + Google beider Personen), Tag/Woche/Monat/Agenda, Termine anlegen/ändern/löschen. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { CalEvent, CalendarAccount, CalendarInfo, Person } from '@shared/types';
import { Pager } from './Pager';
import { EVENT_CATEGORIES as DEFAULT_CATS, type EventCategory } from '@shared/settings';
import type { Rule } from '@shared/recurrence';
import { describeRule } from '@shared/recurrence';
import {
  MONTHS_LONG,
  WEEKDAYS_SHORT,
  addDays,
  addMonths,
  diffDays,
  fmtDate,
  isoWeek,
  isoWeekday,
  parseDate,
  startOfMonth,
  startOfWeek,
  zonedParts,
  type DateStr,
} from '@shared/dates';
import { act } from '../../lib/actions';
import { api, uuid } from '../../lib/api';
import { invalidateTopics, useApi } from '../../lib/query';
import { pageScroller } from '../../lib/scroll';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { dateOf, dayLabel, householdTz, today, timeOf } from '../../lib/format';
import { toast } from '../../lib/toast';
import { PageHead } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Wizard } from '../../ui/Wizard';
import { Avatar, Button, COLORS, Chips, ErrorBox, Field, Help, IconButton, IconPick, Menu, PersonPicker, Segmented, Sheet, Skeleton, Swatches, ToggleRow, confirmDialog } from '../../ui/kit';
import { RuleEditor } from '../../ui/RuleEditor';
import { Fab } from '../../ui/Fab';
import { PhotoField } from '../../ui/PhotoField';
import { LinkedItems, LinkedList, saveLinks, type PendingLink } from '../../ui/Links';
import { ShareButton } from '../chat/share';
import { useNewParam } from '../../lib/deeplink';
import { useMineRank } from '../../lib/mine';

// ---------------------------------------------------------------- Daten

export interface CalendarOverview {
  calendars: CalendarInfo[];
  accounts: CalendarAccount[];
  google: { configured: boolean; redirectUri: string };
}

export function useCalendarInfo() {
  return useApi<CalendarOverview>(['calendar', 'info'], '/api/calendar');
}
export function useEvents(from: DateStr, to: DateStr, enabled = true) {
  return useApi<CalEvent[]>(['calendar', 'events', from, to], enabled ? `/api/calendar/events?from=${from}&to=${to}` : null, { placeholderData: (p) => p });
}

/** Termin-Kategorien des Haushalts */
export function useCategories(): EventCategory[] {
  const { me } = useSession();
  return me.household.calendar?.categories ?? [];
}

/** Farbe eines Termins: eigene Farbe › Kategorie › Google-Kalender › Person */
export function eventColor(e: CalEvent, cals: CalendarInfo[] | undefined, person: (id: string) => Person | undefined, cats?: EventCategory[]): string {
  if (e.color) return e.color;
  if (e.category) {
    const c = cats?.find((x) => x.id === e.category);
    if (c) return c.color;
  }
  if (e.source === 'google') {
    const c = cals?.find((x) => x.id === e.calendarId);
    if (c) return c.color;
  }
  if (e.persons.length === 1) return person(e.persons[0])?.color ?? 'var(--accent)';
  return 'var(--accent)';
}

/** Tage, die ein Termin berührt (in Haushaltszeit) */
function eventDays(e: CalEvent, tz: string): { first: DateStr; last: DateStr } {
  if (e.allDay) return { first: e.start, last: addDays(e.end, -1) < e.start ? e.start : addDays(e.end, -1) };
  const s = zonedParts(e.start, tz);
  const en = zonedParts(e.end, tz);
  // Ende um 00:00 zählt nicht zum Folgetag
  const last = en.date > s.date && en.minutes === 0 ? addDays(en.date, -1) : en.date;
  return { first: s.date, last: last < s.date ? s.date : last };
}

function onDay(e: CalEvent, d: DateStr, tz: string) {
  const { first, last } = eventDays(e, tz);
  return first <= d && last >= d;
}

/** eigene und gemeinsame zuerst, darunter die der anderen Person; dann nach Uhrzeit */
type Rank = (persons: string[]) => number;
function sortEvents(a: CalEvent, b: CalEvent, rank: Rank) {
  const r = rank(a.persons) - rank(b.persons);
  if (r) return r;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  return a.start < b.start ? -1 : a.start > b.start ? 1 : a.title.localeCompare(b.title);
}

/** „09:00–10:30“, „ganztägig“, „ab 22:00“ */
export function eventTime(e: CalEvent, d?: DateStr): string {
  if (e.allDay) return 'ganztägig';
  const tz = householdTz();
  const s = zonedParts(e.start, tz);
  const en = zonedParts(e.end, tz);
  if (d && s.date < d && en.date > d) return 'ganztägig';
  if (d && s.date < d) return `bis ${en.time}`;
  if (d && en.date > d && !(en.date === addDays(d, 1) && en.minutes === 0)) return `ab ${s.time}`;
  return e.start === e.end ? s.time : `${s.time}–${en.time}`;
}

type View = 'day' | 'week' | 'month' | 'agenda';

function rangeFor(view: View, anchor: DateStr): { from: DateStr; to: DateStr } {
  if (view === 'day') return { from: anchor, to: anchor };
  if (view === 'week') {
    const s = startOfWeek(anchor);
    return { from: s, to: addDays(s, 6) };
  }
  if (view === 'month') {
    const s = startOfWeek(startOfMonth(anchor));
    return { from: s, to: addDays(s, 41) };
  }
  return { from: anchor, to: addDays(anchor, 45) };
}

/** Einen Zeitraum weiter/zurück */
function shift(view: View, anchor: DateStr, n: number): DateStr {
  if (view === 'day') return addDays(anchor, n);
  if (view === 'week') return addDays(anchor, 7 * n);
  if (view === 'month') return addMonths(startOfMonth(anchor), n);
  return addDays(anchor, 14 * n);
}

/** Höhe einer Stunde (Woche/Tag), mit zwei Fingern zoombar; ab Werk klein, damit fast der ganze Tag sichtbar ist */
const HOUR = 32;
const HOUR_MIN = 16;
const HOUR_MAX = 96;
const clampHour = (h: number) => Math.round(Math.max(HOUR_MIN, Math.min(HOUR_MAX, h)) * 10) / 10;

// ---------------------------------------------------------------- Seite

export default function Calendar() {
  const { isWall, person, members, me } = useSession();
  const nav = useNavigate();
  const [chosen, setViewRaw] = useState<View>(() => {
    const v = localStorage.getItem('zw.calview.v2') as View | null;
    return v === 'day' || v === 'week' || v === 'agenda' ? v : 'month';
  });
  const hidden = useHidden();
  const viewOn = (v: View) => v === 'month' || !hidden(`calendar.${v === 'day' ? 'week' : v}`);
  const view: View = viewOn(chosen) ? chosen : 'month';
  const setView = (v: View) => {
    localStorage.setItem('zw.calview.v2', v);
    // vom Monat in Woche/Tag und zurück: beim gewählten Tag bleiben
    if ((v === 'day' || v === 'week') && view === 'month') setAnchor(selDay);
    if (v === 'month' && view === 'day') setSelDay(anchor);
    setViewRaw(v);
  };
  const [anchor, setAnchor] = useState(today());
  const [who, setWho] = useState<string>('all');
  const [cat, setCat] = useState<string | null>(null);
  const [open, setOpen] = useState<CalEvent | null>(null);
  const cats = useCategories();
  const [params, setParams] = useSearchParams();
  useNewParam(() => setCreate({ date: today() }));
  // Verweis (z. B. aus dem Chat): ?e=<Schlüssel> öffnet den Termin
  const deep = params.get('e');
  useEffect(() => {
    if (!deep) return;
    let off = false;
    api<EventResp>('GET', `/api/calendar/events/${encodeURIComponent(deep)}`)
      .then((r) => {
        if (off) return;
        setOpen(r.event);
        const d = r.event.allDay ? r.event.start : zonedParts(r.event.start, householdTz()).date;
        setAnchor(d);
        setSelDay(d);
      })
      .catch(() => !off && toast('Termin nicht gefunden', { kind: 'error' }))
      .finally(() => {
        if (off) return;
        const next = new URLSearchParams(params);
        next.delete('e');
        setParams(next, { replace: true });
      });
    return () => {
      off = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deep]);
  const [create, setCreate] = useState<{ date: DateStr; time?: string } | null>(null);
  const [selDay, setSelDay] = useState<DateStr>(today());
  const [daySheet, setDaySheet] = useState<DateStr | null>(null);
  const info = useCalendarInfo();
  const { from, to } = rangeFor(view, anchor);
  const q = useEvents(from, to);
  // Nachbarn vorab laden: beim Wischen sind die Termine schon da
  const paged = view !== 'agenda';
  const before = rangeFor(view, shift(view, anchor, -1));
  const after = rangeFor(view, shift(view, anchor, 1));
  const qPrev = useEvents(before.from, before.to, paged);
  const qNext = useEvents(after.from, after.to, paged);
  const [hour, setHourRaw] = useState(() => clampHour(Number(localStorage.getItem('zw.cal.hour')) || HOUR));
  const setHour = (h: number) => {
    localStorage.setItem('zw.cal.hour', String(h));
    setHourRaw(h);
  };
  /** Scrollstand der Uhrzeiten, bleibt beim Blättern gleich */
  const scrollPos = useRef<number | null>(null);
  const tz = householdTz();
  const rank = useMineRank();

  const [prevEvents, events, nextEvents] = useMemo(
    () =>
      [qPrev.data, q.data, qNext.data].map((l) =>
        (l ?? []).filter((e) => (who === 'all' || e.persons.includes(who) || (e.persons.length === 0 && who === 'shared')) && (!cat || e.category === cat)).sort((a, b) => sortEvents(a, b, rank)),
      ),
    [qPrev.data, q.data, qNext.data, who, cat, rank],
  );
  const colorOf = (e: CalEvent) => eventColor(e, info.data?.calendars, (id) => person(id), cats);
  // Kategorien, die im Zeitraum vorkommen (plus die gewählte)
  const usedCats = useMemo(() => {
    const ids = new Set((q.data ?? []).map((e) => e.category).filter(Boolean) as string[]);
    if (cat) ids.add(cat);
    return cats.filter((c) => ids.has(c.id));
  }, [q.data, cats, cat]);

  const step = (n: number) => {
    let next = shift(view, anchor, n);
    if (view === 'month') {
      // Tagesliste unter dem Monat gehört zum gezeigten Monat; im laufenden Monat wieder heute
      if (startOfMonth(today()) === next) next = today();
      setSelDay(next);
    }
    setAnchor(next);
  };
  const p = parseDate(view === 'month' ? startOfMonth(anchor) : anchor);
  const title =
    view === 'month'
      ? `${MONTHS_LONG[p.m - 1]} ${p.y}`
      : view === 'week'
        ? `KW ${isoWeek(anchor)} · ${fmtDate(from, { short: true })} – ${fmtDate(to, { short: true })}`
        : view === 'day'
          ? fmtDate(anchor, { weekday: true, short: true })
          : `ab ${dayLabel(anchor)}`;

  const myAccount = info.data?.accounts.find((a) => a.userId === me.user?.id);
  const reauth = info.data?.accounts.filter((a) => a.status !== 'ok') ?? [];

  const sync = async () => {
    const r = await act<{ ok: boolean; errors: string[] }>('POST', '/api/google/sync', {}, { topics: ['calendar'], label: 'Synchronisieren', silent: true });
    if (r.ok) toast(r.data.ok ? 'Kalender aktualisiert' : `Teilweise aktualisiert: ${r.data.errors[0] ?? ''}`, r.data.ok ? undefined : { kind: 'error' });
  };

  return (
    <>
      <PageHead
        title="Kalender"
        actions={
          <>
            <Menu
              items={[
                ...(
                  [
                    { value: 'month', label: 'Monat', icon: 'calendar-days' },
                    { value: 'week', label: 'Woche', icon: 'grid' },
                    { value: 'day', label: 'Tag', icon: 'calendar' },
                    { value: 'agenda', label: 'Liste', icon: 'list' },
                  ] as Array<{ value: View; label: string; icon: string }>
                ).map((o) => ({
                  label: o.label,
                  icon: view === o.value ? 'check' : o.icon,
                  onClick: () => setView(o.value),
                  hidden: !viewOn(o.value) || !(['week', 'agenda'] as View[]).some(viewOn),
                })),
                { label: 'Jetzt synchronisieren', icon: 'refresh', onClick: () => void sync(), hidden: !info.data?.accounts.length },
                { label: 'Kalender einstellen', icon: 'settings', onClick: () => nav('/einstellungen/kalender') },
              ]}
            />
          </>
        }
      />
      {reauth.length > 0 && (
        <div className="banner warn" style={{ marginBottom: 12 }}>
          <Icon name="alert" size={18} />
          <div className="grow">
            {reauth.map((a) => (
              <div key={a.userId}>
                Google-Kalender von {person(a.userId)?.name ?? '?'}: {a.status === 'reauth' ? 'Verbindung muss erneuert werden' : (a.error ?? 'Fehler beim Abgleich')}
              </div>
            ))}
          </div>
          {myAccount && myAccount.status !== 'ok' && !isWall && (
            <Button size="small" onClick={() => void connectGoogle()}>
              Erneuern
            </Button>
          )}
        </div>
      )}

      <div className="month-nav cal-nav">
        <IconButton icon="chevron-left" label="Zurück" onClick={() => step(-1)} />
        <div className="grow strong ellipsis">{title}</div>
        {!(anchor === today() && selDay === today()) && (
          <Button size="small" variant="soft" onClick={() => (setAnchor(today()), setSelDay(today()))}>
            Heute
          </Button>
        )}
        <IconButton icon="chevron-right" label="Weiter" onClick={() => step(1)} />
      </div>
      {(members.length > 1 || usedCats.length > 0) && (
        <div className="cal-filter" role="group" aria-label="Filter">
          {members.length > 1 && (
            <>
              <button type="button" className="chip" aria-pressed={who === 'all' && !cat} onClick={() => (setWho('all'), setCat(null))}>
                Alle
              </button>
              {members.map((m) => (
                <button key={m.id} type="button" className="chip" aria-pressed={who === m.id} onClick={() => setWho(who === m.id ? 'all' : m.id)}>
                  <span className="pdot" style={{ '--pc': m.color } as CSSProperties} />
                  {m.name.split(' ')[0]}
                </button>
              ))}
              <button type="button" className="chip" aria-pressed={who === 'shared'} onClick={() => setWho(who === 'shared' ? 'all' : 'shared')}>
                Gemeinsam
              </button>
            </>
          )}
          {usedCats.length > 0 && members.length > 1 && <span className="cal-filter-sep" aria-hidden />}
          {usedCats.map((c) => (
            <button key={c.id} type="button" className="chip" aria-pressed={cat === c.id} onClick={() => setCat(cat === c.id ? null : c.id)}>
              <Icon name={c.icon} size={15} style={{ color: c.color }} />
              {c.name}
            </button>
          ))}
        </div>
      )}

      {q.isLoading && !q.data && <Skeleton rows={6} />}
      {q.error && !q.data && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {q.data && paged && (
        <Pager
          key={view}
          keyOf={(s) => rangeFor(view, shift(view, anchor, s)).from}
          onStep={step}
          pane={(s) => {
            const at = s ? shift(view, anchor, s) : anchor;
            const start = rangeFor(view, at).from;
            const list = s < 0 ? prevEvents : s > 0 ? nextEvents : events;
            return view === 'month' ? (
              <MonthGrid
                anchor={at}
                from={start}
                events={list}
                selDay={selDay}
                colorOf={colorOf}
                onDay={(d) => {
                  setSelDay(d);
                  // anderer Monat angetippt (graue Tage) → dorthin blättern
                  if (startOfMonth(d) !== startOfMonth(anchor)) setAnchor(d);
                }}
              />
            ) : (
              <Timeline
                days={Array.from({ length: view === 'day' ? 1 : 7 }, (_, i) => addDays(start, i))}
                events={list}
                colorOf={colorOf}
                onDay={(d) => (setSelDay(d), setDaySheet(d))}
                onEvent={view === 'day' ? setOpen : undefined}
                onSlot={(date, time) => setCreate({ date, time })}
                active={s === 0}
                scrollPos={scrollPos}
                hour={hour}
                onHour={setHour}
              />
            );
          }}
        />
      )}
      {q.data && view === 'month' && (
        <div className="cm-daylist">
          <DayList date={selDay} events={events.filter((e) => onDay(e, selDay, tz))} colorOf={colorOf} onOpen={setOpen} onAdd={() => setCreate({ date: selDay })} />
        </div>
      )}
      {daySheet && (
        <DaySheet
          date={daySheet}
          events={events.filter((e) => onDay(e, daySheet, tz))}
          colorOf={colorOf}
          onOpen={(e) => (setDaySheet(null), setOpen(e))}
          onAdd={() => (setDaySheet(null), setCreate({ date: daySheet }))}
          onClose={() => setDaySheet(null)}
        />
      )}
      {q.data && view === 'agenda' && <Agenda from={from} to={to} events={events} colorOf={colorOf} onOpen={setOpen} onMore={() => step(1)} />}

      {open && <EventDetail ev={open} info={info.data} onClose={() => setOpen(null)} />}
      {create && <EventSheet info={info.data} preset={create} onClose={() => setCreate(null)} />}
      <Fab label="Neuer Termin" onClick={() => setCreate({ date: view === 'month' ? selDay : from <= today() && today() <= to ? today() : from })} />
    </>
  );
}

export async function connectGoogle() {
  try {
    const r = await api<{ url: string }>('POST', '/api/google/connect', {});
    location.href = r.url;
  } catch (e) {
    toast((e as Error).message, { kind: 'error' });
  }
}

// ---------------------------------------------------------------- Monat

interface Bar {
  e: CalEvent;
  /** Spalten 0–6 innerhalb der Woche */
  s: number;
  n: number;
  lane: number;
  /** läuft aus der Vorwoche herein / in die nächste Woche weiter */
  cutL: boolean;
  cutR: boolean;
  multi: boolean;
}

/** Termine einer Woche als Balken auf Bahnen verteilen (mehrtägige durchgehend, längere zuerst) */
function weekBars(week: DateStr[], events: CalEvent[], tz: string, rank: Rank): Bar[] {
  const ws = week[0];
  const end = week.length - 1;
  const we = week[end];
  const items = events
    .map((e) => ({ e, ...eventDays(e, tz) }))
    .filter((x) => x.first <= we && x.last >= ws)
    .map((x) => {
      const s = x.first < ws ? 0 : diffDays(ws, x.first);
      const to = x.last > we ? end : diffDays(ws, x.last);
      return { e: x.e, s, n: to - s + 1, cutL: x.first < ws, cutR: x.last > we, multi: x.e.allDay || x.first !== x.last, lane: 0 };
    })
    .sort((a, b) => rank(a.e.persons) - rank(b.e.persons) || Number(b.multi) - Number(a.multi) || a.s - b.s || b.n - a.n || sortEvents(a.e, b.e, rank));
  const lanes: boolean[][] = [];
  for (const it of items) {
    let l = 0;
    for (;;) {
      const row = (lanes[l] ??= []);
      let free = true;
      for (let c = it.s; c < it.s + it.n; c++) if (row[c]) free = false;
      if (free) {
        for (let c = it.s; c < it.s + it.n; c++) row[c] = true;
        it.lane = l;
        break;
      }
      l++;
    }
  }
  return items;
}

/** Sichtbare Balken; verdeckte mehrtägige rutschen an Tagen mit freier Bahn nach (sonst stünde dort nur „+1“ im Leeren) */
function fillGaps(bars: Bar[], max: number, cols: number): Bar[] {
  const out = bars.filter((b) => b.lane < max);
  const used = Array.from({ length: cols }, (_, c) => new Set(out.filter((b) => b.s <= c && b.s + b.n > c).map((b) => b.lane)));
  for (const b of bars) {
    if (b.lane < max) continue;
    let seg: Bar | null = null;
    for (let c = b.s; c < b.s + b.n; c++) {
      const free: number | undefined = seg && !used[c].has(seg.lane) ? seg.lane : Array.from({ length: max }, (_, l) => l).find((l) => !used[c].has(l));
      if (free === undefined) {
        seg = null;
        continue;
      }
      used[c].add(free);
      if (seg && seg.lane === free) seg.n++;
      else out.push((seg = { ...b, s: c, n: 1, lane: free, cutL: c > b.s || b.cutL }));
      seg.cutR = c < b.s + b.n - 1 || b.cutR;
    }
  }
  return out;
}

const LANE = 16;
const DAYNUM = 25;
/** höchstens so viele Termine je Tag im Monat, der Rest als „+n“ unten in der Mitte */
const MAX_LANES = 3;
/** Platz für „+n“ unter den Terminen */
const MORE = 14;

function MonthGrid({
  anchor,
  from,
  events,
  selDay,
  colorOf,
  onDay: pickDay,
}: {
  anchor: DateStr;
  from: DateStr;
  events: CalEvent[];
  selDay: DateStr;
  colorOf: (e: CalEvent) => string;
  onDay: (d: DateStr) => void;
}) {
  const rank = useMineRank();
  const tz = householdTz();
  const month = parseDate(startOfMonth(anchor)).m;
  const t = today();
  const all = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  // letzte Woche weglassen, wenn sie ganz im Folgemonat liegt
  const days = parseDate(all[35]).m !== month ? all.slice(0, 35) : all;
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  const box = useRef<HTMLDivElement>(null);
  // Monat nutzt den Platz: Höhe bis kurz über die untere Leiste, Rest für die Tagesliste darunter
  const [rowH, setRowH] = useState(92);
  useLayoutEffect(() => {
    const fit = () => {
      const el = box.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + pageScroller().scrollTop;
      const nav = (document.querySelector('.bottom-nav') as HTMLElement | null)?.offsetHeight ?? 0;
      const avail = window.innerHeight - top - nav - 24;
      const wide = window.innerWidth >= 760;
      // Platz für Tageszahl + 3 Termine; am Handy nicht höher als nötig, aber der ganze Monat bleibt auf einem Bildschirm
      const need = DAYNUM + MAX_LANES * LANE + MORE;
      const fit = Math.floor((avail - 26) / weeks.length);
      setRowH(wide ? Math.max(96, fit) : fit >= 72 ? need : Math.max(64, fit));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [weeks.length]);
  const lanesFor = (h: number) => Math.max(1, Math.min(MAX_LANES, Math.floor(h / LANE)));
  return (
    <div ref={box} className="cm">
      <div className="cm-dows">
        {WEEKDAYS_SHORT.map((w, i) => (
          <div key={w} className={`cm-dow${i >= 5 ? ' we' : ''}`}>
            {w}
          </div>
        ))}
      </div>
      {weeks.map((week) => {
        const bars = weekBars(week, events, tz, rank);
        // je Tag: wie viele Termine, und passen sie alle?
        const count = week.map((_, c) => bars.filter((b) => b.s <= c && b.s + b.n > c).length);
        // passt nicht alles, bleibt unten Platz für „+n“
        const all = lanesFor(rowH - DAYNUM - 2);
        const maxLanes = bars.some((b) => b.lane >= all) ? lanesFor(rowH - DAYNUM - MORE) : all;
        const visible = fillGaps(bars, maxLanes, week.length);
        const hidden = week.map((_, c) => count[c] - visible.filter((b) => b.s <= c && b.s + b.n > c).length);
        return (
          <div key={week[0]} className="cm-week" style={{ height: rowH, '--lane': `${LANE}px`, '--daynum': `${DAYNUM}px` } as CSSProperties}>
            <div className="cm-cells">
              {week.map((d, i) => (
                <button
                  key={d}
                  type="button"
                  className={`cm-cell${parseDate(d).m !== month ? ' other' : ''}${d === t ? ' today' : ''}${d === selDay ? ' sel' : ''}${i >= 5 ? ' we' : ''}`}
                  onClick={() => pickDay(d)}
                  data-date={d}
                  aria-label={`${fmtDate(d, { weekday: true })}${count[i] ? `, ${count[i]} Termin${count[i] > 1 ? 'e' : ''}` : ''}`}
                  aria-pressed={d === selDay}
                >
                  <span className="cm-num">{parseDate(d).d}</span>
                  {hidden[i] > 0 && <span className="cm-more">+{hidden[i]}</span>}
                </button>
              ))}
            </div>
            <div className="cm-bars" aria-hidden="true">
              {visible.map((b) => (
                <span
                  key={`${b.e.key}-${b.s}`}
                  className={`cm-bar${b.cutL ? ' cut-l' : ''}${b.cutR ? ' cut-r' : ''}${b.e.busyOnly ? ' busy' : ''}`}
                  style={{ gridColumn: `${b.s + 1} / span ${b.n}`, gridRow: b.lane + 1, '--pc': colorOf(b.e) } as CSSProperties}
                >
                  {b.e.title}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Tagesübersicht als Blatt (Woche): Termine des Tages, antippen öffnet den Termin */
function DaySheet({ date, events, colorOf, onOpen, onAdd, onClose }: { date: DateStr; events: CalEvent[]; colorOf: (e: CalEvent) => string; onOpen: (e: CalEvent) => void; onAdd: () => void; onClose: () => void }) {
  return (
    <Sheet open onClose={onClose} title={fmtDate(date, { weekday: true })}>
      {events.length === 0 ? <div className="muted">Keine Termine</div> : events.map((e) => <EventCard key={e.key} e={e} colorOf={colorOf} onOpen={onOpen} day={date} />)}
      <Button icon="plus" variant="soft" onClick={onAdd}>
        Termin an diesem Tag
      </Button>
    </Sheet>
  );
}

function onDayStart(e: CalEvent, d: DateStr, tz: string) {
  return zonedParts(e.start, tz).date === d;
}

// ---------------------------------------------------------------- Woche / Tag

/** Breite einer Wiederholung der Schraffur (px) */
const STRIPES = 10;

function Timeline({
  days,
  events,
  colorOf,
  onDay: pickDay,
  onEvent,
  onSlot,
  active,
  scrollPos,
  hour,
  onHour,
}: {
  days: DateStr[];
  events: CalEvent[];
  colorOf: (e: CalEvent) => string;
  onDay: (d: DateStr) => void;
  /** Termin antippen (sonst: Tag öffnen) */
  onEvent?: (e: CalEvent) => void;
  onSlot: (d: DateStr, time: string) => void;
  /** false = Nachbar beim Wischen */
  active: boolean;
  scrollPos: MutableRefObject<number | null>;
  hour: number;
  onHour: (h: number) => void;
}) {
  const rank = useMineRank();
  const tz = householdTz();
  const t = today();
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => zonedParts(Date.now(), tz));
  useEffect(() => {
    const i = window.setInterval(() => setNow(zonedParts(Date.now(), tz)), 60_000);
    return () => window.clearInterval(i);
  }, [tz]);
  // Woche füllt genau den sichtbaren Bereich bis zur unteren Leiste; darin wird gescrollt (Tage bleiben oben)
  useLayoutEffect(() => {
    const fit = () => {
      const el = scroller.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + pageScroller().scrollTop;
      const nav = (document.querySelector('.bottom-nav') as HTMLElement | null)?.offsetHeight ?? 0;
      el.style.maxHeight = `${Math.max(320, window.innerHeight - top - nav - 16)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [days.length]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = scrollPos.current ?? Math.max(0, (Math.min(now.hh, 14) - 2) * hour);
    // nur beim Anzeigen bzw. wenn der Nachbar zur aktuellen Seite wird
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  // Zoomen: zwei Finger (Handy, Tablet) oder Strg + Mausrad / Touchpad. Die Uhrzeit unter den Fingern bleibt stehen.
  const zoom = useRef({ hour, onHour });
  zoom.current = { hour, onHour };
  useEffect(() => {
    const el = scroller.current;
    if (!el || !active) return;
    let pinch: { dist: number; hour: number; at: number } | null = null;
    let live = 0;
    let timer = 0;
    const focus = (clientY: number) => clientY - el.getBoundingClientRect().top;
    const hoursTop = () => (el.querySelector('.tl-hours') as HTMLElement).offsetTop;
    const apply = (h: number, at: number, y: number) => {
      live = clampHour(h);
      // direkt am Element: ohne Neuzeichnen der ganzen Woche bei jeder Bewegung
      el.style.setProperty('--hour', `${live}px`);
      el.scrollTop = at * live + hoursTop() - y;
    };
    const two = (e: TouchEvent) => {
      const [a, b] = [e.touches[0], e.touches[1]];
      return { dist: Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), y: focus((a.clientY + b.clientY) / 2) };
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      const { dist, y } = two(e);
      const h = zoom.current.hour;
      live = h;
      pinch = { dist, hour: h, at: (el.scrollTop + y - hoursTop()) / h };
    };
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      const { dist, y } = two(e);
      apply((pinch.hour * dist) / pinch.dist, pinch.at, y);
    };
    const end = () => {
      if (!pinch) return;
      pinch = null;
      zoom.current.onHour(live);
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const h = timer ? live : zoom.current.hour;
      const y = focus(e.clientY);
      apply(h * Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 200), (el.scrollTop + y - hoursTop()) / h, y);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = 0;
        zoom.current.onHour(live);
      }, 200);
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('wheel', wheel);
    };
  }, [active]);

  // ganztägige und mehrtägige Termine: durchgehende Balken oben
  const multi = (e: CalEvent) => {
    if (e.allDay) return true;
    const { first, last } = eventDays(e, tz);
    return first !== last;
  };
  const topBars = weekBars(days, events.filter(multi), tz, rank);
  const topLanes = topBars.reduce((n, b) => Math.max(n, b.lane + 1), 0);
  // Tage, über die ein mehrtägiger Termin läuft, leicht in dessen Farbe – bei mehreren schraffiert
  const dayTint = (d: DateStr, i: number): CSSProperties | undefined => {
    // Reihenfolge wie die Balken oben → eine Farbe bleibt von Tag zu Tag im selben Streifen
    const over = topBars
      .filter(({ e }) => {
        const { first, last } = eventDays(e, tz);
        return first !== last && first <= d && last >= d;
      })
      .sort((a, b) => a.lane - b.lane)
      .map((b) => b.e);
    const colors = [...new Set(over.map(colorOf))].slice(0, 4);
    if (!colors.length) return undefined;
    const c = colors.map((x) => `color-mix(in srgb, ${x} ${colors.length > 1 ? 17 : 11}%, transparent)`);
    // mehrere Termine in derselben Farbe: kräftig/hell im Wechsel
    if (c.length === 1 && over.length > 1) c.push(`color-mix(in srgb, ${colors[0]} 24%, transparent)`);
    if (c.length === 1) return { background: c[0] };
    // Ein Muster über die ganze Woche, jeder Tag zeigt seinen Ausschnitt; feste Breite, egal wie viele Farben
    const w = STRIPES / c.length;
    return {
      backgroundImage: `repeating-linear-gradient(135deg, ${c.map((x, k) => `${x} ${k * w}px ${(k + 1) * w}px`).join(', ')})`,
      backgroundSize: `${days.length * 100}% 100%`,
      backgroundPosition: `${days.length > 1 ? (i / (days.length - 1)) * 100 : 0}% 0`,
      backgroundOrigin: 'border-box',
    };
  };
  const cols = days.map((d) => {
    const timed = events
      .filter((e) => !multi(e) && onDay(e, d, tz))
      .map((e) => {
        const s = zonedParts(e.start, tz);
        const en = zonedParts(e.end, tz);
        const top = s.date < d ? 0 : s.minutes;
        const bottom = en.date > d ? 1440 : Math.max(en.minutes, top + Math.max(20, (16 / hour) * 60));
        return { e, top, bottom, lane: 0, lanes: 1 };
      })
      .sort((a, b) => a.top - b.top || b.bottom - a.bottom);
    // Überschneidungen nebeneinander
    let group: typeof timed = [];
    let groupEnd = -1;
    const flush = () => {
      const n = Math.max(1, ...group.map((g) => g.lane + 1));
      group.forEach((g) => (g.lanes = n));
      group = [];
    };
    for (const item of timed) {
      if (item.top >= groupEnd) {
        flush();
        groupEnd = -1;
      }
      const used = new Set(group.filter((g) => g.bottom > item.top).map((g) => g.lane));
      let lane = 0;
      while (used.has(lane)) lane++;
      item.lane = lane;
      group.push(item);
      groupEnd = Math.max(groupEnd, item.bottom);
    }
    flush();
    return { d, timed };
  });

  return (
    <div
      ref={scroller}
      className="tl-scroll"
      style={{ overflow: 'auto', borderRadius: 'var(--r-l)', '--hour': `${hour}px` } as CSSProperties}
      onScroll={(e) => {
        if (active) scrollPos.current = e.currentTarget.scrollTop;
      }}
    >
      <div className={`timeline${days.length > 3 ? ' narrow' : ''}`} style={{ '--days': days.length } as CSSProperties}>
        <div className="tl-head" />
        {days.map((d) => (
          <button key={d} type="button" className={`tl-head${d === t ? ' today' : ''}`} onClick={() => pickDay(d)} aria-label={dayLabel(d, { weekday: true })}>
            <span className="tl-wd">{WEEKDAYS_SHORT[isoWeekday(d) - 1]}</span>
            <span className="tl-dn">{parseDate(d).d}</span>
          </button>
        ))}
        {topLanes > 0 && (
          <>
            <div className="tl-allday-label tiny muted">ganzt.</div>
            <div className="tl-topbars" style={{ gridTemplateRows: `repeat(${topLanes}, var(--lane, 19px))` } as CSSProperties}>
              {topBars.map((b) => (
                <button
                  key={b.e.key}
                  type="button"
                  className={`cm-bar multi${b.cutL ? ' cut-l' : ''}${b.cutR ? ' cut-r' : ''}${b.e.busyOnly ? ' busy' : ''}`}
                  style={{ gridColumn: `${b.s + 1} / span ${b.n}`, gridRow: b.lane + 1, '--pc': colorOf(b.e) } as CSSProperties}
                  onClick={() => (onEvent ? onEvent(b.e) : pickDay(days[b.s]))}
                >
                  {b.e.title}
                </button>
              ))}
            </div>
          </>
        )}
        <div className="tl-hours">
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="tl-hour">
              {h > 0 && <span>{String(h).padStart(2, '0')}</span>}
            </div>
          ))}
        </div>
        {cols.map((c, i) => (
          <div
            key={c.d}
            className="tl-col"
            style={dayTint(c.d, i)}
            onClick={(ev) => {
              if (ev.target !== ev.currentTarget) return;
              const y = ev.nativeEvent.offsetY;
              const min = Math.min(1410, Math.floor(y / hour) * 60 + (y % hour >= hour / 2 ? 30 : 0));
              onSlot(c.d, `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`);
            }}
          >
            {c.timed.map(({ e, top, bottom, lane, lanes }) => (
              <div
                key={e.key}
                className={`tl-ev${e.busyOnly ? ' busy' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => (onEvent ? onEvent(e) : pickDay(c.d))}
                onKeyDown={(k) => k.key === 'Enter' && (onEvent ? onEvent(e) : pickDay(c.d))}
                style={
                  {
                    '--pc': colorOf(e),
                    top: `calc(var(--hour) * ${top / 60})`,
                    height: `max(16px, calc(var(--hour) * ${(bottom - top) / 60} - 2px))`,
                    left: `calc(${(lane / lanes) * 100}% + 2px)`,
                    width: `calc(${100 / lanes}% - 4px)`,
                    right: 'auto',
                  } as CSSProperties
                }
              >
                {((bottom - top) / 60) * hour >= 26 && <div className="tl-ev-time">{eventTime(e, c.d)}</div>}
                <div>
                  {e.private && <Icon name="lock" size={11} />} {e.title}
                </div>
                {e.location && ((bottom - top) / 60) * hour >= 58 && <div className="tiny muted">{e.location}</div>}
              </div>
            ))}
            {/* Uhrzeit-Strich durchgehend über alle Tage, Punkt bei heute */}
            {days.includes(t) && <div className={`tl-now${c.d === t ? ' today' : ''}`} style={{ top: `calc(var(--hour) * ${now.minutes / 60})` }} />}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Liste

export function EventCard({ e, colorOf, onOpen, day }: { e: CalEvent; colorOf: (e: CalEvent) => string; onOpen: (e: CalEvent) => void; day?: DateStr }) {
  const { person, members } = useSession();
  const cats = useCategories();
  const cat = e.category ? cats.find((c) => c.id === e.category) : undefined;
  const both = e.persons.length === 2 && members.length === 2;
  return (
    <div className={`ev-card${e.busyOnly ? ' busy' : ''}`} role="button" tabIndex={0} onClick={() => onOpen(e)} onKeyDown={(k) => k.key === 'Enter' && onOpen(e)}>
      <span className="pbar" style={{ '--pc': colorOf(e) } as CSSProperties} />
      <div style={{ minWidth: 64 }} className="small strong">
        {eventTime(e, day)}
      </div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="strong ellipsis">
          {e.private && <Icon name="lock" size={13} className="muted" />} {e.title}
        </div>
        {(e.location || e.recurring || cat) && (
          <div className="small muted row" style={{ gap: 6, minWidth: 0 }}>
            {cat && (
              <span className="ev-cat" style={{ '--pc': cat.color } as CSSProperties}>
                <Icon name={cat.icon} size={12} />
                {cat.name}
              </span>
            )}
            {e.recurring && <Icon name="repeat" size={13} />}
            {e.location && <span className="ellipsis">{e.location}</span>}
          </div>
        )}
      </div>
      {both ? <Avatar both={[members[0], members[1]]} size="small" /> : e.persons[0] ? <Avatar person={person(e.persons[0])} size="small" /> : null}
    </div>
  );
}

function DayList({ date, events, colorOf, onOpen, onAdd }: { date: DateStr; events: CalEvent[]; colorOf: (e: CalEvent) => string; onOpen: (e: CalEvent) => void; onAdd: () => void }) {
  return (
    <div className="agenda-day">
      <div className="row">
        <h3 className="grow" style={{ fontSize: '0.95rem' }}>
          {dayLabel(date, { weekday: true })}
          {dayLabel(date) !== fmtDate(date, { short: true }) && <span className="muted"> · {fmtDate(date, { short: true })}</span>}
        </h3>
        <IconButton icon="plus" label="Termin an diesem Tag" size="small" onClick={onAdd} />
      </div>
      {events.length === 0 ? <div className="small muted" style={{ padding: '4px 4px 8px' }}>Keine Termine</div> : events.map((e) => <EventCard key={e.key} e={e} colorOf={colorOf} onOpen={onOpen} day={date} />)}
    </div>
  );
}

function Agenda({ from, to, events, colorOf, onOpen, onMore }: { from: DateStr; to: DateStr; events: CalEvent[]; colorOf: (e: CalEvent) => string; onOpen: (e: CalEvent) => void; onMore: () => void }) {
  const tz = householdTz();
  const days: Array<{ d: DateStr; list: CalEvent[] }> = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const list = events.filter((e) => onDay(e, d, tz));
    if (list.length || d === from) days.push({ d, list });
  }
  return (
    <div>
      {days.map(({ d, list }) => (
        <div key={d} className="agenda-day">
          <h3>
            {dayLabel(d, { weekday: true })}
            {dayLabel(d) !== fmtDate(d, { short: true }) ? ` · ${fmtDate(d, { short: true })}` : ''}
          </h3>
          {list.length === 0 ? <div className="small muted" style={{ padding: '0 4px' }}>Keine Termine</div> : list.map((e) => <EventCard key={`${e.key}-${d}`} e={e} colorOf={colorOf} onOpen={onOpen} day={d} />)}
        </div>
      ))}
      <Button variant="ghost" block icon="chevron-down" onClick={onMore}>
        Weitere Termine
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- Termin ansehen

interface LocalEdit {
  startDate: DateStr;
  startTime: string | null;
  endDate: DateStr;
  endTime: string | null;
  tz: string;
  seriesStart: DateStr;
  version: number;
}
type EventResp = { event: CalEvent; edit: LocalEdit | { seriesEditable: boolean } };

function EventDetail({ ev, info, onClose }: { ev: CalEvent; info?: CalendarOverview; onClose: () => void }) {
  const { person, members, isWall } = useSession();
  const cats = useCategories();
  const full = useApi<EventResp>(['calendar', 'event', ev.key], ev.busyOnly ? null : `/api/calendar/events/${encodeURIComponent(ev.key)}`);
  const [edit, setEdit] = useState(false);
  const [delAsk, setDelAsk] = useState(false);
  const e = full.data?.event ?? ev;
  const cal = info?.calendars.find((c) => c.id === e.calendarId);
  const color = eventColor(e, info?.calendars, (id) => person(id), cats);
  const cat = e.category ? cats.find((c) => c.id === e.category) : undefined;
  const { first, last } = eventDays(e, householdTz());

  const remove = async (scope: 'one' | 'all') => {
    if (e.source === 'google' && !(await confirmDialog({ title: 'Termin löschen?', text: 'Der Termin wird auch in Google gelöscht.', ok: 'Löschen', danger: true }))) return;
    const r = await act<{ ok: boolean; undo: boolean }>('DELETE', `/api/calendar/events/${encodeURIComponent(e.key)}?scope=${scope}`, undefined, {
      closes: true,
      topics: ['calendar'],
      label: 'Termin löschen',
      ok: scope === 'all' ? 'Serie gelöscht' : 'Termin gelöscht',
      undo: e.source === 'local' ? () => void act('POST', `/api/calendar/events/${encodeURIComponent(e.key)}/restore`, { scope }, { topics: ['calendar'], label: 'Wiederherstellen', ok: 'Wiederhergestellt' }) : undefined,
    });
    if (r.ok) onClose();
  };

  if (edit && full.data)
    return <EventSheet info={info} existing={full.data} onClose={onClose} />;

  return (
    <Sheet
      open
      onClose={onClose}
      title={
        <span className="row" style={{ gap: 8 }}>
          <span className="pdot" style={{ '--pc': color } as CSSProperties} />
          {e.title}
        </span>
      }
      actions={!e.busyOnly && !e.private ? <ShareButton type="event" id={e.key} /> : undefined}
      footer={
        e.writable && !e.busyOnly ? (
          <div className="row" style={{ width: '100%' }}>
            {delAsk && e.recurring ? (
              <>
                <Button variant="danger" onClick={() => void remove('one')}>
                  Nur diesen
                </Button>
                <Button variant="danger" onClick={() => void remove('all')}>
                  Ganze Serie
                </Button>
                <span className="spacer" />
                <Button variant="ghost" onClick={() => setDelAsk(false)}>
                  Abbrechen
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" icon="trash-2" onClick={() => (e.recurring ? setDelAsk(true) : void remove('one'))}>
                  Löschen
                </Button>
                <span className="spacer" />
                <Button variant="primary" icon="pencil" onClick={() => setEdit(true)} loading={full.isLoading}>
                  Bearbeiten
                </Button>
              </>
            )}
          </div>
        ) : undefined
      }
    >
      <div className="col" style={{ gap: 10 }}>
        {cat && (
          <span className="ev-cat big" style={{ '--pc': cat.color } as CSSProperties}>
            <Icon name={cat.icon} size={14} />
            {cat.name}
          </span>
        )}
        <div className="row">
          <Icon name="clock" size={18} className="muted" />
          <div>
            <div className="strong">
              {first === last ? fmtDate(first, { weekday: true }) : `${fmtDate(first, { short: true })} – ${fmtDate(last, { short: true })}`}
            </div>
            <div className="small muted">{eventTime(e, first === last ? first : undefined)}</div>
          </div>
        </div>
        {e.rule && (
          <div className="row small">
            <Icon name="repeat" size={18} className="muted" />
            {describeRule(e.rule)}
          </div>
        )}
        {e.recurring && !e.rule && (
          <div className="row small">
            <Icon name="repeat" size={18} className="muted" />
            Wiederkehrender Termin
          </div>
        )}
        {e.location && (
          <div className="row small">
            <Icon name="map-pin" size={18} className="muted" />
            <a href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(e.location)}`} target="_blank" rel="noreferrer">
              {e.location}
            </a>
          </div>
        )}
        {e.description && <div style={{ whiteSpace: 'pre-wrap' }} className="small">{e.description}</div>}
        <div className="row small muted wrap">
          <Icon name="calendar" size={18} />
          {cal?.name ?? (e.source === 'local' ? 'Gemeinsam' : 'Google')}
          {e.persons.length > 0 && (
            <>
              ·
              {e.persons.length === 2 && members.length === 2 ? (
                <>
                  <Avatar both={[members[0], members[1]]} size="small" /> beide
                </>
              ) : (
                <>
                  <Avatar person={person(e.persons[0])} size="small" /> {person(e.persons[0])?.name}
                </>
              )}
            </>
          )}
          {e.private && (
            <>
              · <Icon name="lock" size={14} /> privat
            </>
          )}
          {e.reminders && e.reminders.length > 0 && (
            <>
              · <Icon name="bell" size={14} /> {e.reminders.map(reminderLabel).join(', ')}
            </>
          )}
        </div>
        {e.creator && (
          <div className="row small muted">
            <Avatar person={person(e.creator.userId)} size="small" title={e.creator.name ?? undefined} />
            Angelegt von {person(e.creator.userId)?.name ?? e.creator.name}
            {e.creator.at ? `, ${dayLabel(dateOf(e.creator.at))}` : ''}
          </div>
        )}
        {!e.busyOnly && <LinkedList type="event" id={e.key} />}
        {e.busyOnly && <div className="small muted">Nur als „Beschäftigt“ freigegeben.</div>}
        {e.htmlLink && (
          <a className="small" href={e.htmlLink} target="_blank" rel="noreferrer">
            <Icon name="external" size={14} /> In Google Kalender öffnen
          </a>
        )}
        {!e.writable && !e.busyOnly && <div className="small muted">Nur lesen</div>}
      </div>
    </Sheet>
  );
}

const REMINDERS = [0, 10, 30, 60, 120, 1440, 2880];
function reminderLabel(m: number) {
  if (m === 0) return 'zum Beginn';
  if (m < 60) return `${m} Min. vorher`;
  if (m < 1440) return `${m / 60} Std. vorher`;
  return m === 1440 ? '1 Tag vorher' : `${m / 1440} Tage vorher`;
}

// ---------------------------------------------------------------- Termin bearbeiten

function addMinutes(date: DateStr, time: string, add: number): { date: DateStr; time: string } {
  const [h, m] = time.split(':').map(Number);
  let t = h * 60 + m + add;
  let d = date;
  while (t >= 1440) {
    t -= 1440;
    d = addDays(d, 1);
  }
  return { date: d, time: `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` };
}

export function EventSheet({
  info,
  preset,
  existing,
  onClose,
  onCreated,
}: {
  info?: CalendarOverview;
  preset?: { date: DateStr; time?: string; title?: string };
  existing?: EventResp;
  onClose: () => void;
  /** nach dem Anlegen (z. B. im Chat teilen) – Termin-Schlüssel */
  onCreated?: (key: string) => void;
}) {
  const { members, acting, me } = useSession();
  const tz = householdTz();
  const ev = existing?.event;
  const localEdit = existing && 'version' in existing.edit ? (existing.edit as LocalEdit) : null;
  const seriesEditable = ev?.source === 'local' ? !!ev.rule : !!(existing && 'seriesEditable' in existing.edit && existing.edit.seriesEditable);

  const [catEdit, setCatEdit] = useState(false);
  const writableCals = (info?.calendars ?? []).filter((c) => c.writable && (c.source === 'local' || c.selected));
  const defaultCal = writableCals.find((c) => c.isDefault && c.ownerId === acting)?.id ?? 'local';

  const init = () => {
    if (ev && localEdit)
      return { startDate: localEdit.startDate, startTime: localEdit.startTime ?? '09:00', endDate: localEdit.endDate, endTime: localEdit.endTime ?? '10:00' };
    if (ev) {
      if (ev.allDay) return { startDate: ev.start, startTime: '09:00', endDate: addDays(ev.end, -1) < ev.start ? ev.start : addDays(ev.end, -1), endTime: '10:00' };
      const s = zonedParts(ev.start, tz);
      const e = zonedParts(ev.end, tz);
      return { startDate: s.date, startTime: s.time, endDate: e.date, endTime: e.time };
    }
    const st = preset?.time ?? '09:00';
    const en = addMinutes(preset?.date ?? today(), st, 60);
    return { startDate: preset?.date ?? today(), startTime: st, endDate: en.date, endTime: en.time };
  };
  const [f, setF] = useState(() => ({
    title: ev?.title ?? preset?.title ?? '',
    calendarId: ev?.calendarId ?? defaultCal,
    allDay: ev?.allDay ?? false,
    ...init(),
    location: ev?.location ?? '',
    description: ev?.description ?? '',
    rule: (ev?.rule ?? null) as Rule | null,
    reminders: (ev?.reminders ?? []) as number[],
    private: ev?.private ?? false,
    responsible: (ev ? ev.responsible : acting) as string | 'both' | null,
    tz: localEdit?.tz ?? tz,
    color: (ev?.color ?? null) as string | null,
    category: (ev?.category ?? null) as string | null,
    photo: (ev?.photo ?? null) as string | null,
  }));
  const cats = useCategories();
  const [scope, setScope] = useState<'one' | 'all'>('one');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const [links, setLinks] = useState<PendingLink[]>([]);

  const cal = info?.calendars.find((c) => c.id === f.calendarId);
  const isGoogle = cal?.source === 'google';
  const durationMin = useMemo(() => {
    const a = Date.parse(`${f.startDate}T${f.startTime}:00Z`);
    const b = Date.parse(`${f.endDate}T${f.endTime}:00Z`);
    return Math.round((b - a) / 60000);
  }, [f.startDate, f.startTime, f.endDate, f.endTime]);

  const changeStart = (date: DateStr, time: string) => {
    // Dauer beibehalten
    const dur = Math.max(f.allDay ? 0 : 15, durationMin);
    if (f.allDay) {
      const span = Math.max(0, diffDays(f.startDate, f.endDate));
      setF((x) => ({ ...x, startDate: date, endDate: addDays(date, span) }));
    } else {
      const e = addMinutes(date, time, dur);
      setF((x) => ({ ...x, startDate: date, startTime: time, endDate: e.date, endTime: e.time }));
    }
  };

  const save = async () => {
    setErr(null);
    if (!f.title.trim()) return setErr('Titel fehlt');
    if (f.endDate < f.startDate || (!f.allDay && f.endDate === f.startDate && f.endTime < f.startTime)) return setErr('Ende liegt vor dem Beginn');
    const editingSeriesAll = !ev || !ev.recurring || scope === 'all';
    const body = {
      calendarId: f.calendarId,
      title: f.title.trim(),
      location: f.location.trim() || null,
      description: f.description.trim() || null,
      allDay: f.allDay,
      startDate: f.startDate,
      startTime: f.allDay ? null : f.startTime,
      endDate: f.endDate,
      endTime: f.allDay ? null : f.endTime,
      tz: f.tz,
      reminders: f.reminders.length ? f.reminders : null,
      private: f.private,
      color: f.color,
      category: f.category,
      ...(f.photo !== (ev?.photo ?? null) ? { photo: f.photo } : {}),
      responsible: isGoogle ? undefined : f.responsible,
      ...(editingSeriesAll && (!ev || seriesEditable || !ev.recurring) ? { rule: f.rule } : {}),
    };
    setBusy(true);
    const newId = f.calendarId === 'local' ? uuid() : undefined;
    const r = ev
      ? await act('PATCH', `/api/calendar/events/${encodeURIComponent(ev.key)}`, { ...body, calendarId: undefined, scope, baseVersion: scope === 'one' && ev.recurring ? undefined : localEdit?.version }, { closes: true, topics: ['calendar'], label: 'Termin ändern', ok: 'Gespeichert', queue: ev.source === 'local' })
      : await act<{ key?: string | null }>('POST', '/api/calendar/events', { ...body, id: newId }, { closes: true, topics: ['calendar'], label: 'Termin anlegen', ok: onCreated ? undefined : 'Termin gespeichert', queue: f.calendarId === 'local' && !onCreated });
    setBusy(false);
    if (r.ok && !ev) {
      const key = newId ? `l:${newId}` : (r.data as { key?: string | null } | undefined)?.key;
      if (key && links.length) {
        await saveLinks('event', key, links);
        invalidateTopics(['links', 'pins']);
      }
      if (key) onCreated?.(key);
    }
    if (r.ok || ('queued' in r && r.queued)) onClose();
    else if ('error' in r) setErr((r.error as Error).message);
  };

  const showRule = !ev || ev.source === 'local' ? !(ev?.recurring && scope === 'one') : seriesEditable && scope === 'all';

  const endBeforeStart = f.endDate < f.startDate || (!f.allDay && f.endDate === f.startDate && f.endTime < f.startTime);
  const quickDays: Array<[string, DateStr]> = [
    ['Heute', today()],
    ['Morgen', addDays(today(), 1)],
    ['Übermorgen', addDays(today(), 2)],
  ];

  return (
    <Wizard
      title={ev ? 'Termin bearbeiten' : 'Neuer Termin'}
      editing={!!ev}
      busy={busy}
      error={err}
      onClose={onClose}
      onFinish={() => void save()}
      finishLabel={ev ? 'Speichern' : 'Termin anlegen'}
      footExtra={
        ev?.recurring ? (
          <Segmented<'one' | 'all'>
            full
            value={scope}
            onChange={setScope}
            options={[
              { value: 'one', label: 'Nur dieser' },
              { value: 'all', label: 'Ganze Serie' },
            ]}
          />
        ) : undefined
      }
      steps={[
        {
          key: 'what',
          label: 'Was',
          title: 'Worum geht es?',
          valid: !!f.title.trim(),
          content: (
            <>
              <input className="input wiz-big" value={f.title} onChange={(e) => set('title', e.target.value)} placeholder="z. B. Zahnarzt" aria-label="Titel" maxLength={200} />
              <Field label="Kategorie">
                <div className="cat-pick">
                  <div className="chips scroll">
                    {cats.map((c) => (
                      <button key={c.id} type="button" className="chip" aria-pressed={f.category === c.id} onClick={() => set('category', f.category === c.id ? null : c.id)}>
                        <Icon name={c.icon} size={15} style={{ color: c.color }} />
                        {c.name}
                      </button>
                    ))}
                  </div>
                  <IconButton icon="pencil" size="small" label="Kategorien bearbeiten" onClick={() => setCatEdit(true)} />
                </div>
              </Field>
              {catEdit && (
                <Sheet open onClose={() => setCatEdit(false)} title="Kategorien">
                  <CategoryEditor bare />
                </Sheet>
              )}
              <Field label="Ort">
                <input className="input" value={f.location} onChange={(e) => set('location', e.target.value)} placeholder="optional" maxLength={300} />
              </Field>
              {!ev && writableCals.length > 1 && (
                <Field label="Kalender">
                  <Chips
                    value={f.calendarId}
                    onChange={(v) => set('calendarId', v)}
                    options={writableCals.map((c) => ({ value: c.id, label: c.source === 'local' ? 'Gemeinsam (App)' : c.name, color: c.color }))}
                  />
                </Field>
              )}
            </>
          ),
        },
        {
          key: 'when',
          label: 'Wann',
          title: 'Wann ist es?',
          valid: !endBeforeStart,
          content: (
            <>
              <div className="wiz-quick">
                {quickDays.map(([l, d]) => (
                  <button key={l} type="button" className="chip" aria-pressed={f.startDate === d} onClick={() => changeStart(d, f.startTime)}>
                    {l}
                  </button>
                ))}
              </div>
              <ToggleRow label="Ganztägig" checked={f.allDay} onChange={(v) => set('allDay', v)} />
              <Field label="Beginn">
                <div className={f.allDay ? undefined : 'dt-row'}>
                  <input className="input" type="date" value={f.startDate} onChange={(e) => e.target.value && changeStart(e.target.value, f.startTime)} />
                  {!f.allDay && <input className="input" type="time" value={f.startTime} onChange={(e) => e.target.value && changeStart(f.startDate, e.target.value)} />}
                </div>
              </Field>
              <Field label="Ende" error={endBeforeStart ? 'Ende liegt vor dem Beginn' : null}>
                <div className={f.allDay ? undefined : 'dt-row'}>
                  <input className="input" type="date" value={f.endDate} min={f.startDate} onChange={(e) => e.target.value && set('endDate', e.target.value)} />
                  {!f.allDay && <input className="input" type="time" value={f.endTime} onChange={(e) => e.target.value && set('endTime', e.target.value)} />}
                </div>
              </Field>
              {showRule && (
                <Field label="Wiederholung">
                  <RuleEditor value={f.rule} onChange={(r) => set('rule', r)} start={f.startDate} />
                </Field>
              )}
            </>
          ),
        },
        {
          key: 'who',
          label: 'Wer',
          title: 'Für wen und wann erinnern?',
          content: (
            <>
              {!isGoogle && members.length > 1 && (
                <Field label="Für">
                  <PersonPicker members={members} value={f.responsible} onChange={(v) => set('responsible', v)} noneLabel="Haushalt" />
                </Field>
              )}
              <Field label="Erinnerung">
                <Chips
                  multi
                  value={f.reminders.map(String)}
                  onChange={(v) => {
                    const n = Number(v);
                    set('reminders', f.reminders.includes(n) ? f.reminders.filter((x) => x !== n) : [...f.reminders, n].sort((a, b) => a - b).slice(0, 5));
                  }}
                  options={REMINDERS.map((m) => ({ value: String(m), label: reminderLabel(m) }))}
                />
              </Field>
              <ToggleRow
                label="Privat"
                icon="lock"
                checked={f.private}
                onChange={(v) => set('private', v)}
                help="Die andere Person sieht nur „Beschäftigt“ – je nach Kalender-Freigabe. Am Wandtablet gilt die Einstellung des Geräts."
                disabled={me.kind === 'wall' && !acting}
              />
            </>
          ),
        },
        {
          key: 'more',
          label: 'Details',
          title: 'Noch etwas dazu?',
          content: (
            <>
              <Field label="Farbe" help="Ohne eigene Farbe gilt die Farbe der Kategorie, sonst die des Kalenders oder der Person.">
                <Swatches value={f.color ?? ''} onChange={(c) => set('color', c || null)} colors={COLORS.slice(0, 10)} noneLabel="Automatisch" />
              </Field>
              <Field label="Notiz">
                <textarea className="textarea" value={f.description} onChange={(e) => set('description', e.target.value)} maxLength={4000} />
              </Field>
              <Field label="Foto">
                <PhotoField value={f.photo} onChange={(p) => set('photo', p)} privateFile={f.private} />
              </Field>
              {!ev?.busyOnly && (
                <Field label="Verknüpft" help="Aufgabe, Notiz, Rezept … zum Termin – lässt sich von hier aus öffnen.">
                  <LinkedItems type="event" id={ev?.key ?? null} pending={links} onPending={setLinks} quick="task" createTitle={f.title.trim()} />
                </Field>
              )}
              <Field label="Zeitzone" help="Für Termine an einem anderen Ort, z. B. ein Flug. Angezeigt wird immer in der Zeit des Haushalts.">
                <input className="input" list="tz-list" value={f.tz} onChange={(e) => set('tz', e.target.value)} />
                <datalist id="tz-list">
                  {TZ_SUGGEST.map((z) => (
                    <option key={z} value={z} />
                  ))}
                </datalist>
              </Field>
            </>
          ),
        },
      ]}
    />
  );
}

const TZ_SUGGEST = [
  'Europe/Berlin',
  'Europe/Vienna',
  'Europe/Zurich',
  'Europe/London',
  'Europe/Lisbon',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Athens',
  'Europe/Istanbul',
  'Europe/Warsaw',
  'Europe/Bucharest',
  'Europe/Moscow',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Asia/Dubai',
  'Asia/Bangkok',
  'Asia/Tokyo',
  'Australia/Sydney',
  'UTC',
];

// ---------------------------------------------------------------- Einstellungen (unter /einstellungen/kalender)

const GOOGLE_STATUS: Record<string, [string, 'info' | 'error']> = {
  ok: ['Google Kalender verbunden', 'info'],
  teilweise: ['Verbunden – einige Kalender konnten noch nicht geladen werden', 'info'],
  abgebrochen: ['Verbindung abgebrochen', 'info'],
  abgelaufen: ['Anmeldung abgelaufen – bitte erneut verbinden', 'info'],
  'falsches-konto': ['Bitte in der App mit dem eigenen Konto angemeldet verbinden', 'error'],
  rechte: ['Bitte bei Google den Haken für den Kalenderzugriff setzen', 'error'],
  fehler: ['Verbindung fehlgeschlagen', 'error'],
};

export function CalendarSettings() {
  const { me, isWall, person } = useSession();
  const q = useCalendarInfo();
  useEffect(() => {
    const u = new URL(location.href);
    const s = u.searchParams.get('google');
    if (s) {
      const [text, kind] = GOOGLE_STATUS[s] ?? GOOGLE_STATUS.fehler;
      toast(text, { kind });
      u.searchParams.delete('google');
      history.replaceState(history.state, '', u.pathname + u.search);
    }
  }, []);
  if (q.isLoading) return <Skeleton rows={4} />;
  if (!q.data) return <ErrorBox error={q.error} retry={() => void q.refetch()} />;
  const { calendars, accounts, google } = q.data;
  const meId = me.user?.id;
  const mine = accounts.find((a) => a.userId === meId);
  const myCals = calendars.filter((c) => c.source === 'google' && c.ownerId === meId);
  const partnerCals = calendars.filter((c) => c.source === 'google' && c.ownerId !== meId);
  const local = calendars.find((c) => c.source === 'local');
  const patch = (c: CalendarInfo, b: Partial<CalendarInfo>) => act('PATCH', `/api/calendar/calendars/${encodeURIComponent(c.id)}`, b, { topics: ['calendar'], label: 'Kalender', ok: 'Gespeichert' });

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card">
        <div className="row">
          <Icon name="calendar" size={22} />
          <div className="grow">
            <div className="strong">Google Kalender</div>
            <div className="small muted">
              {!google.configured
                ? 'Noch nicht eingerichtet'
                : mine
                  ? `${mine.email ?? 'verbunden'}${mine.lastSync ? ` · abgeglichen ${new Date(mine.lastSync).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}` : ''}`
                  : isWall
                    ? 'Verbinden geht am Handy der jeweiligen Person'
                    : 'Nicht verbunden'}
            </div>
          </div>
          <Help>Termine werden in beide Richtungen abgeglichen. Änderungen in Google erscheinen nach wenigen Minuten. Jede Person verbindet ihr eigenes Konto.</Help>
        </div>
        {mine && mine.status !== 'ok' && (
          <div className="banner warn" style={{ marginTop: 10 }}>
            <Icon name="alert" size={18} />
            <span className="grow">{mine.status === 'reauth' ? 'Zugriff abgelaufen oder entzogen' : (mine.error ?? 'Fehler beim Abgleich')}</span>
          </div>
        )}
        {!isWall && google.configured && (
          <div className="row wrap" style={{ marginTop: 12 }}>
            {!mine || mine.status === 'reauth' ? (
              <Button variant="primary" icon="link" onClick={() => void connectGoogle()}>
                {mine ? 'Neu verbinden' : 'Mit Google verbinden'}
              </Button>
            ) : (
              <>
                <Button icon="refresh" onClick={() => void act('POST', '/api/google/sync', {}, { topics: ['calendar'], label: 'Synchronisieren', ok: 'Abgeglichen' })}>
                  Jetzt abgleichen
                </Button>
                <Button
                  variant="ghost"
                  onClick={async () => {
                    if (await confirmDialog({ title: 'Google trennen?', text: 'Deine Google-Termine verschwinden aus der App. In Google bleibt alles erhalten.', ok: 'Trennen', danger: true }))
                      void act('POST', '/api/google/disconnect', {}, { topics: ['calendar'], label: 'Google trennen', ok: 'Getrennt' });
                  }}
                >
                  Trennen
                </Button>
              </>
            )}
          </div>
        )}
        {!google.configured && me.user?.role === 'owner' && (
          <div className="small muted" style={{ marginTop: 8 }}>
            Einstellungen → Verbindungen → Google
          </div>
        )}
      </div>

      {myCals.length > 0 && (
        <div className="col" style={{ gap: 10 }}>
          <h3>Meine Kalender</h3>
          {myCals.map((c) => (
            <div key={c.id} className="card col" style={{ gap: 10 }}>
              <ToggleRow label={c.name} sub={c.writable ? undefined : 'nur lesen'} checked={c.selected} onChange={(v) => void patch(c, { selected: v })} />
              {c.selected && (
                <>
                  <ColorRow value={c.color} onChange={(color) => void patch(c, { color })} />
                  <Field label="Für die andere Person" help="„Beschäftigt“ zeigt nur Zeiten ohne Titel. Gilt auch am Wandtablet.">
                    <Segmented<CalendarInfo['partnerVisibility']>
                      value={c.partnerVisibility}
                      onChange={(v) => void patch(c, { partnerVisibility: v })}
                      options={[
                        { value: 'full', label: 'Alles' },
                        { value: 'busy', label: 'Beschäftigt' },
                        { value: 'hidden', label: 'Verborgen' },
                      ]}
                    />
                  </Field>
                  {c.writable && c.partnerVisibility === 'full' && <ToggleRow label="Darf Termine bearbeiten" checked={c.partnerCanEdit} onChange={(v) => void patch(c, { partnerCanEdit: v })} />}
                  {c.writable && <ToggleRow label="Standard für neue Termine" checked={c.isDefault} onChange={(v) => void patch(c, { isDefault: v })} />}
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {partnerCals.length > 0 && (
        <div className="col" style={{ gap: 8 }}>
          <h3>Kalender der anderen Person</h3>
          {partnerCals.map((c) => (
            <div key={c.id} className="row card">
              <span className="pdot" style={{ '--pc': c.color } as CSSProperties} />
              <span className="grow">{c.name}</span>
              <span className="small muted">
                {person(c.ownerId)?.name} · {c.partnerVisibility === 'busy' ? 'nur Beschäftigt' : c.partnerCanEdit ? 'bearbeitbar' : 'lesen'}
              </span>
            </div>
          ))}
        </div>
      )}

      {local && (
        <div className="card col" style={{ gap: 10 }}>
          <div className="strong">Gemeinsamer App-Kalender</div>
          <ColorRow value={local.color} onChange={(color) => void patch(local, { color })} />
        </div>
      )}

      <CategoryEditor />
    </div>
  );
}

const CAT_ICONS = ['briefcase', 'heart', 'users', 'stethoscope', 'dumbbell', 'plane', 'cake', 'home', 'graduation', 'music', 'car', 'baby', 'dog', 'utensils', 'party-popper', 'gift', 'star', 'book', 'gamepad', 'tent', 'shopping-cart', 'wrench', 'flag', 'sparkles'];

function saveCategories(categories: EventCategory[], ok = 'Kategorien gespeichert') {
  return act('PATCH', '/api/settings/household', { calendar: { categories } }, { topics: ['settings', 'me'], label: 'Kategorien', ok: ok || undefined });
}

function CategoryEditor({ bare }: { bare?: boolean }) {
  const saved = useCategories();
  // sofort umsortieren, auch wenn mehrmals schnell getippt wird
  const [cats, setCats] = useState(saved);
  useEffect(() => setCats(saved), [saved]);
  const [edit, setEdit] = useState<EventCategory | 'new' | null>(null);
  const move = async (i: number, dir: -1 | 1) => {
    const l = [...cats];
    [l[i], l[i + dir]] = [l[i + dir], l[i]];
    setCats(l);
    const r = await saveCategories(l, '');
    if (!r.ok) setCats(saved);
  };
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row">
        {bare ? <span className="grow" /> : <h3 className="grow">Kategorien</h3>}
        <Help>Reihenfolge wie in der Schnellauswahl beim Anlegen, für euch beide gleich. Kategorien färben Termine ein und lassen sich im Kalender filtern. Eine eigene Farbe am Termin hat Vorrang.</Help>
      </div>
      <div className="card cat-list">
        {cats.map((c, i) => (
          <div key={c.id} className="row cat-line">
            <button type="button" className="cat-row" onClick={() => setEdit(c)}>
              <span className="cat-ic" style={{ '--pc': c.color } as CSSProperties}>
                <Icon name={c.icon} size={17} />
              </span>
              <span className="grow ellipsis">{c.name}</span>
            </button>
            <IconButton icon="chevron-up" size="small" label={`${c.name} nach oben`} disabled={i === 0} onClick={() => void move(i, -1)} />
            <IconButton icon="chevron-down" size="small" label={`${c.name} nach unten`} disabled={i === cats.length - 1} onClick={() => void move(i, 1)} />
          </div>
        ))}
        {cats.length === 0 && <div className="small muted" style={{ padding: 8 }}>Keine Kategorien</div>}
      </div>
      <div className="row wrap">
        <Button icon="plus" onClick={() => setEdit('new')} disabled={cats.length >= 24}>
          Kategorie
        </Button>
        <span className="spacer" />
        <Button
          variant="ghost"
          size="small"
          onClick={async () => {
            if (await confirmDialog({ title: 'Kategorien zurücksetzen?', text: 'Die Vorschläge werden wiederhergestellt, eigene Kategorien entfernt.', ok: 'Zurücksetzen' }))
              void saveCategories(DEFAULT_CATS.map((c) => ({ ...c })), 'Zurückgesetzt');
          }}
        >
          Zurücksetzen
        </Button>
      </div>
      {edit && <CategorySheet cat={edit === 'new' ? null : edit} all={cats} onClose={() => setEdit(null)} />}
    </div>
  );
}

function CategorySheet({ cat, all, onClose }: { cat: EventCategory | null; all: EventCategory[]; onClose: () => void }) {
  const [d, setD] = useState<EventCategory>(() => cat ?? { id: '', name: '', color: COLORS[3], icon: 'star' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const name = d.name.trim();
    if (!name) return;
    let id = d.id;
    if (!cat) {
      const base = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'kategorie';
      id = base;
      for (let i = 2; all.some((c) => c.id === id); i++) id = `${base}-${i}`;
    }
    const next = cat ? all.map((c) => (c.id === cat.id ? { ...d, name } : c)) : [...all, { ...d, id, name }];
    setBusy(true);
    const r = await saveCategories(next);
    setBusy(false);
    if (r.ok) onClose();
  };
  const remove = async () => {
    if (!cat) return;
    if (!(await confirmDialog({ title: `„${cat.name}“ löschen?`, text: 'Termine behalten ihre Farbe nicht mehr über diese Kategorie.', ok: 'Löschen', danger: true }))) return;
    const r = await saveCategories(all.filter((c) => c.id !== cat.id), 'Kategorie gelöscht');
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={cat ? 'Kategorie bearbeiten' : 'Neue Kategorie'}
      footer={
        <div className="row" style={{ width: '100%' }}>
          {cat && (
            <Button variant="ghost" icon="trash-2" onClick={() => void remove()}>
              Löschen
            </Button>
          )}
          <span className="spacer" />
          <Button variant="primary" onClick={() => void save()} loading={busy} disabled={!d.name.trim()}>
            Speichern
          </Button>
        </div>
      }
    >
      <Field label="Name">
        <input className="input" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={40} placeholder="z. B. Verein" />
      </Field>
      <Field label="Farbe">
        <Swatches value={d.color} onChange={(color) => setD({ ...d, color })} colors={COLORS.slice(0, 10)} />
      </Field>
      <Field label="Symbol">
        <IconPick value={d.icon} onChange={(icon) => setD({ ...d, icon })} icons={CAT_ICONS} />
      </Field>
    </Sheet>
  );
}

function ColorRow({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return <Swatches value={value} onChange={onChange} colors={COLORS} />;
}
