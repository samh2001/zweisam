/** Dashboard-Widgets. Widgets zeigen nur an – Daten liegen in den Modulen und bleiben beim Entfernen eines Widgets erhalten. */
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { CalEvent, ShoppingItem, Task } from '@shared/types';
import type { WidgetConfig, WidgetSize } from '@shared/widgets';
import { SIZES, WIDGETS } from '@shared/widgets';
import { MODULE_LOOK } from '@shared/settings';
import { WEEKDAYS_SHORT, addDays, fmtDate, isoWeekday, startOfMonth, endOfMonth, zonedParts } from '@shared/dates';
import { progressText } from '@shared/goals';
import { act } from '../../lib/actions';
import { uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { dayLabel, greeting, greetingEmoji, householdTz, money, today } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Glyph, useEmojiText } from '../../ui/Glyph';
import { Avatar, Button, IconButton, Progress } from '../../ui/kit';
import { eventColor, eventTime, useCalendarInfo, useCategories, useEvents } from '../calendar/Calendar';
import { completeTask } from '../tasks/Tasks';
import { Bin, markWaste, useWaste } from '../waste/Waste';
import { useMeals } from '../meals/Meals';
import { GiveSheet, StarIcon, useStars } from '../stars/Stars';
import { useCases } from '../office/Office';
import { countdownText, nextDate, useCountdowns, usePins } from '../board/Board';
import { useFinVisible, useSummary } from '../finance/fin';
import { budgetText } from '../finance/Budget';
import { settleBreak, useRules } from '../rules/Rules';
import { WhoAvatar } from '../rules/who';
import { goalWhen, useLifeGoals } from '../goals/Goals';
import { SmokeSheet, useSmoke } from '../smoke/SmokeSheet';
import { smokeGoalTitle, sumDays } from '@shared/smoke';
import { useOutbox } from '../../shell/Shell';
import { concerns, useMineRank, whoOf } from '../../lib/mine';

export interface WidgetProps {
  cfg: WidgetConfig;
  rows: number;
  wide: boolean;
}

const WIDGET_LOOK: Partial<Record<WidgetConfig['type'], { emoji: string }>> = {
  clock: MODULE_LOOK.dashboard,
  weather: { emoji: '⛅' },
  agenda: MODULE_LOOK.calendar,
  tasks: MODULE_LOOK.tasks,
  waste: MODULE_LOOK.waste,
  shopping: MODULE_LOOK.shopping,
  meals: MODULE_LOOK.meals,
  stars: MODULE_LOOK.stars,
  office: MODULE_LOOK.office,
  pins: MODULE_LOOK.board,
  countdowns: { emoji: '🎉' },
  finance: MODULE_LOOK.finance,
  budget: { emoji: '📊' },
  rules: MODULE_LOOK.rules,
  goals: MODULE_LOOK.goals,
  smoke: MODULE_LOOK.smoke,
};

function Head({ cfg, to, children }: { cfg: WidgetConfig; to?: string; children?: ReactNode }) {
  const meta = WIDGETS[cfg.type];
  const title = cfg.title || meta.title;
  const look = WIDGET_LOOK[cfg.type];
  return (
    <div className="card-head">
      {look ? (
        <span className="wh-bubble" aria-hidden="true">
          <Glyph emoji={look.emoji} icon={meta.icon} size={16} />
        </span>
      ) : (
        <Icon name={meta.icon} size={18} className="muted" />
      )}
      <h3 className="ellipsis">{to ? <Link to={to}>{title}</Link> : title}</h3>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- Uhr & Wetter

interface Weather {
  enabled: boolean;
  location?: string;
  error?: string;
  current?: { temp: number; code: number; isDay: boolean };
  daily?: Array<{ date: string; code: number; min: number; max: number; rain: number | null }>;
}
export function useWeather() {
  return useApi<Weather>(['weather'], '/api/weather', { staleTime: 20 * 60_000, refetchInterval: 30 * 60_000 });
}
export function weatherIcon(code: number, isDay = true): string {
  if (code === 0) return isDay ? 'sun' : 'moon';
  if (code <= 2) return isDay ? 'cloud-sun' : 'cloud';
  if (code === 3) return 'cloud';
  if (code === 45 || code === 48) return 'cloud-fog';
  if (code >= 51 && code <= 57) return 'cloud-drizzle';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'cloud-rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snowflake';
  if (code >= 95) return 'cloud-lightning';
  return 'cloud';
}
const WEATHER_TEXT = (code: number) =>
  code === 0 ? 'klar' : code <= 2 ? 'leicht bewölkt' : code === 3 ? 'bewölkt' : code <= 48 ? 'Nebel' : code <= 57 ? 'Niesel' : code <= 67 ? 'Regen' : code <= 77 ? 'Schnee' : code <= 82 ? 'Schauer' : code <= 86 ? 'Schneeschauer' : 'Gewitter';

export function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const i = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(i);
  }, [intervalMs]);
  return now;
}

export function ClockWidget({ cfg, wide }: WidgetProps) {
  const seconds = cfg.options?.seconds === true;
  const now = useNow(seconds ? 1000 : 10_000);
  const p = zonedParts(now, householdTz());
  const w = useWeather();
  const { me, acting, person, isWall } = useSession();
  const name = !isWall && acting ? person(acting)?.name.split(' ')[0] : null;
  const em = useEmojiText();
  return (
    <div className="clock-w">
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="small muted">{name ? `${greeting()}, ${name} ${em(greetingEmoji())}`.trim() : `${em(greetingEmoji())} ${me.household.name}`.trim()}</div>
        <div className="big-time">
          {p.time}
          {seconds && <span className="clock-sec">:{String(p.ss).padStart(2, '0')}</span>}
        </div>
        <div className="clock-date">{fmtDate(p.date, { weekday: true, year: wide })}</div>
      </div>
      {w.data?.enabled && w.data.current && (
        <div className="clock-weather">
          <Icon name={weatherIcon(w.data.current.code, w.data.current.isDay)} size={wide ? 40 : 30} />
          <div className="strong" style={{ fontSize: wide ? '1.6rem' : '1.2rem' }}>
            {w.data.current.temp}°
          </div>
          {wide && w.data.daily?.[0] && (
            <div className="tiny muted">
              {w.data.daily[0].min}° / {w.data.daily[0].max}°
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function WeatherWidget({ cfg, rows, wide }: WidgetProps) {
  const w = useWeather();
  const nav = useNavigate();
  if (!w.data) return <Head cfg={cfg} />;
  if (!w.data.enabled)
    return (
      <>
        <Head cfg={cfg} />
        <Button size="small" variant="ghost" icon="map-pin" onClick={() => nav('/einstellungen/haushalt')}>
          Ort festlegen
        </Button>
      </>
    );
  if (w.data.error || !w.data.current)
    return (
      <>
        <Head cfg={cfg} />
        <div className="small muted">{w.data.error ?? 'Keine Daten'}</div>
      </>
    );
  const days = (w.data.daily ?? []).slice(1, wide ? 6 : rows > 1 ? 4 : 0);
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row">
        <Icon name={weatherIcon(w.data.current.code, w.data.current.isDay)} size={38} />
        <div className="grow">
          <div style={{ fontSize: '1.8rem', fontWeight: 800, lineHeight: 1 }}>{w.data.current.temp}°</div>
          <div className="small muted ellipsis">
            {WEATHER_TEXT(w.data.current.code)} · {w.data.location}
          </div>
        </div>
        {w.data.daily?.[0] && (
          <div className="small muted" style={{ textAlign: 'right' }}>
            {w.data.daily[0].max}° / {w.data.daily[0].min}°{w.data.daily[0].rain !== null && w.data.daily[0].rain >= 20 && <div>☂ {w.data.daily[0].rain} %</div>}
          </div>
        )}
      </div>
      {days.length > 0 && (
        <div className="weather-days">
          {days.map((d) => (
            <div key={d.date} className="col center" style={{ gap: 2 }}>
              <span className="tiny muted">{WEEKDAYS_SHORT[isoWeekday(d.date) - 1]}</span>
              <Icon name={weatherIcon(d.code)} size={20} />
              <span className="tiny strong">
                {d.max}° <span className="muted">{d.min}°</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Termine

/** Einstellung „Von wem“ (früher gab es nur `filter: 'mine'` bei Aufgaben) */
export const widgetWho = (o: Record<string, unknown> | undefined): string => (typeof o?.who === 'string' ? o.who : o?.filter === 'mine' ? 'mine' : 'both');

/** Person, auf die ein Widget eingegrenzt ist (null = beide) */
function useWidgetPerson(cfg: WidgetConfig): string | null {
  const { acting, members } = useSession();
  const who = widgetWho(cfg.options);
  if (who === 'both') return null;
  if (who === 'mine') return acting;
  if (who === 'partner') return acting ? (members.find((m) => m.id !== acting)?.id ?? null) : null;
  return members.some((m) => m.id === who) ? who : null;
}

export function AgendaWidget({ cfg, rows }: WidgetProps) {
  const days = Number(cfg.options?.days ?? 3);
  const t0 = today();
  const q = useEvents(t0, addDays(t0, Math.max(0, days - 1)));
  const info = useCalendarInfo();
  const cats = useCategories();
  const { person } = useSession();
  const nav = useNavigate();
  const now = Date.now();
  const tz = householdTz();
  const only = useWidgetPerson(cfg);
  const rank = useMineRank();
  const dayOf = (e: CalEvent) => {
    const d = e.allDay ? e.start : zonedParts(e.start, tz).date;
    return d < t0 ? t0 : d;
  };
  // je Tag: eigene und gemeinsame zuerst, darunter die der anderen Person
  const list = (q.data ?? [])
    .filter((e) => (e.allDay ? e.end > t0 : Date.parse(e.end) > now) && concerns(e.persons, only))
    .sort((a, b) => dayOf(a).localeCompare(dayOf(b)) || rank(a.persons) - rank(b.persons) || (a.allDay !== b.allDay ? (a.allDay ? -1 : 1) : a.start.localeCompare(b.start)));
  const limit = rows * 3 + (rows > 1 ? 1 : 0);
  let lastDay = '';
  return (
    <>
      <Head cfg={cfg} to="/kalender" />
      <div className="mini-list">
        {q.data && list.length === 0 && <div className="small muted">{days === 1 ? 'Heute keine Termine' : 'Keine Termine'}</div>}
        {list.slice(0, limit).map((e) => {
          const d = dayOf(e);
          const showDay = days > 1 && d !== lastDay;
          lastDay = d;
          return (
            <div key={e.key}>
              {showDay && <div className="tiny muted strong" style={{ margin: '4px 0 2px' }}>{dayLabel(d, { weekday: true })}</div>}
              <div className="mini-row click" onClick={() => nav(e.busyOnly ? '/kalender' : `/kalender?e=${encodeURIComponent(e.key)}`)}>
                <span className="time-col">{e.allDay ? 'ganzt.' : eventTime(e, d).replace(/–.*/, '')}</span>
                <span className="bar-l" style={{ '--pc': eventColor(e, info.data?.calendars, (id) => person(id), cats) } as CSSProperties} />
                <span className={`ellipsis${e.busyOnly ? ' muted' : ''}`}>
                  {e.private && <Icon name="lock" size={12} />} {e.title}
                </span>
              </div>
            </div>
          );
        })}
        {list.length > limit && <div className="tiny muted">+ {list.length - limit} weitere</div>}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Aufgaben

export function TasksWidget({ cfg, rows }: WidgetProps) {
  const q = useApi<Task[]>(['tasks'], '/api/tasks');
  const nav = useNavigate();
  const { acting, person, members } = useSession();
  const pending = useOutbox();
  const t0 = today();
  const only = useWidgetPerson(cfg);
  const rank = useMineRank();
  const list = useMemo(
    () =>
      (q.data ?? [])
        .filter((t) => t.status === 'open' && concerns(whoOf(t.assignee), only))
        .filter((t) => !t.dueDate || t.dueDate <= addDays(t0, 6))
        // eigene und gemeinsame oben, darunter die der anderen Person
        .sort((a, b) => rank(whoOf(a.assignee)) - rank(whoOf(b.assignee)) || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || b.priority - a.priority),
    [q.data, only, rank, t0],
  );
  const overdue = list.filter((t) => t.dueDate && t.dueDate < t0).length;
  const limit = rows === 1 ? 2 : rows * 3;
  return (
    <>
      <Head cfg={cfg} to="/aufgaben">
        {overdue > 0 && <span className="badge danger">{overdue} überfällig</span>}
      </Head>
      <div className="mini-list">
        {q.data && list.length === 0 && (
          <div className="small muted row" style={{ gap: 6 }}>
            <Icon name="check-circle" size={16} /> Alles erledigt
          </div>
        )}
        {list.slice(0, limit).map((t) => {
          const a = t.assignee === 'both' ? null : t.assignee ? person(t.assignee) : null;
          const isPending = pending.some((p) => p.url.includes(t.id));
          return (
            <div key={t.id} className="mini-row click" onClick={() => nav(`/aufgaben?t=${t.id}`)}>
              <button
                type="button"
                className={`check round small${t.doneParts?.length ? ' half' : ''}`}
                role="checkbox"
                aria-checked={false}
                aria-label={`„${t.title}“ erledigen`}
                onClick={(e) => (e.stopPropagation(), void completeTask(t, acting))}
              >
                <Icon name="check" size={14} strokeWidth={3} />
              </button>
              <span className="grow ellipsis">
                {t.title}
                {isPending && <Icon name="cloud-off" size={12} className="muted" />}
              </span>
              {t.dueDate && <span className={`tiny${t.dueDate < t0 ? ' strong' : ' muted'}`} style={t.dueDate < t0 ? { color: 'var(--danger)' } : undefined}>{t.dueDate === t0 ? 'heute' : dayLabel(t.dueDate)}</span>}
              {t.assignee === 'both' && members.length === 2 ? <Avatar both={[members[0], members[1]]} size="small" /> : a ? <Avatar person={a} size="small" /> : null}
            </div>
          );
        })}
        {list.length > limit && <div className="tiny muted">+ {list.length - limit} weitere</div>}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Müll

export function WasteWidget({ cfg, rows, wide }: WidgetProps) {
  const q = useWaste(40);
  const t0 = today();
  const tomorrow = addDays(t0, 1);
  const pickups = (q.data?.pickups ?? []).filter((p) => p.date >= t0);
  const type = (id: string) => q.data?.types.find((t) => t.id === id);
  const next = pickups[0];
  const sameDay = next ? pickups.filter((p) => p.date === next.date) : [];
  const later = pickups.filter((p) => next && p.date !== next.date).slice(0, rows > 1 ? 3 : wide ? 2 : 0);
  return (
    <>
      <Head cfg={cfg} to="/muell" />
      {q.data && !next && <div className="small muted">Keine Abholung geplant</div>}
      {next && (
        <div className="col" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            {sameDay.map((p) => (
              <Bin key={p.typeId} t={type(p.typeId)} done={p.done} />
            ))}
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="strong ellipsis">{sameDay.map((p) => type(p.typeId)?.name).join(', ')}</div>
              <div className={`small${next.date <= tomorrow ? ' strong' : ' muted'}`} style={next.date <= tomorrow ? { color: 'var(--accent)' } : undefined}>
                {dayLabel(next.date, { weekday: true })}
                {next.reason === 'holiday' ? ' (Feiertag verschoben)' : ''}
              </div>
            </div>
          </div>
          {next.date <= tomorrow && sameDay.some((p) => !p.done) && (
            <Button size="small" icon="check" onClick={() => sameDay.filter((p) => !p.done).forEach((p) => void markWaste(p, true))}>
              Rausgestellt
            </Button>
          )}
          {later.map((p) => (
            <div key={`${p.typeId}-${p.date}`} className="mini-row small">
              <Bin t={type(p.typeId)} small />
              <span className="grow ellipsis">{type(p.typeId)?.name}</span>
              <span className="muted">{dayLabel(p.date)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Einkauf

export function ShoppingWidget({ cfg, rows }: WidgetProps) {
  const q = useApi<ShoppingItem[]>(['shopping'], '/api/shopping');
  const nav = useNavigate();
  const open = (q.data ?? []).filter((i) => i.status === 'open');
  const [text, setText] = useState('');
  const limit = rows === 1 ? 0 : rows * 3 - 1;
  const add = () => {
    const name = text.trim();
    if (!name) return;
    setText('');
    void act('POST', '/api/shopping', { id: uuid(), name, via: 'quick' }, { topics: ['shopping', 'products'], label: `„${name}“`, queue: true, ok: `„${name}“ auf der Liste` });
  };
  return (
    <>
      <Head cfg={cfg} to="/einkauf">
        <span className="badge">{open.length}</span>
      </Head>
      {rows === 1 ? (
        <div className="small muted ellipsis">{open.length ? open.slice(0, 6).map((i) => i.name).join(', ') : 'Liste ist leer'}</div>
      ) : (
        <>
          <form
            className="row"
            style={{ gap: 6, marginBottom: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <input className="input small" value={text} onChange={(e) => setText(e.target.value)} placeholder="Hinzufügen …" aria-label="Produkt hinzufügen" />
            <IconButton icon="plus" label="Hinzufügen" variant="filled" size="small" type="submit" />
          </form>
          <div className="mini-list">
            {q.data && open.length === 0 && <div className="small muted">Liste ist leer</div>}
            {open.slice(0, limit).map((i) => (
              <div key={i.id} className="mini-row click" onClick={() => nav('/einkauf')}>
                <button
                  type="button"
                  className="check small"
                  role="checkbox"
                  aria-checked={false}
                  aria-label={`„${i.name}“ abhaken`}
                  onClick={(e) => (e.stopPropagation(), void act('POST', `/api/shopping/${i.id}/check`, { done: true }, { topics: ['shopping', 'products'], label: `„${i.name}“ abhaken`, queue: true }))}
                >
                  <Icon name="check" size={14} strokeWidth={3} />
                </button>
                <span className="grow ellipsis">{i.name}</span>
                {i.qty ? (
                  <span className="tiny muted">
                    {i.qty}
                    {i.unit ? ` ${i.unit}` : ''}
                  </span>
                ) : null}
              </div>
            ))}
            {open.length > limit && <div className="tiny muted">+ {open.length - limit} weitere</div>}
          </div>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Essen

const SLOT_LABEL: Record<string, string> = { breakfast: 'Frühstück', lunch: 'Mittag', dinner: 'Abend', any: '' };

export function MealsWidget({ cfg, rows, wide }: WidgetProps) {
  const t0 = today();
  const days = wide ? (rows > 1 ? 5 : 3) : rows > 1 ? 3 : 1;
  const q = useMeals(t0, addDays(t0, days - 1));
  const nav = useNavigate();
  const byDay = Array.from({ length: days }, (_, i) => addDays(t0, i)).map((d) => ({ d, meals: (q.data ?? []).filter((m) => m.date === d).sort((a, b) => a.sort - b.sort) }));
  return (
    <>
      <Head cfg={cfg} to="/essen" />
      <div className={wide ? 'meal-strip' : 'mini-list'}>
        {byDay.map(({ d, meals }) => (
          <div
            key={d}
            className={`${wide ? 'meal-strip-day' : 'mini-row'} click`}
            style={wide ? undefined : { alignItems: 'flex-start' }}
            onClick={() => {
              const dish = meals.find((m) => m.dishId)?.dishId;
              nav(dish ? `/essen?rezept=${dish}` : '/essen');
            }}
          >
            <span className={wide ? 'tiny muted strong' : 'time-col'}>{d === t0 ? 'Heute' : WEEKDAYS_SHORT[isoWeekday(d) - 1]}</span>
            <span className={wide ? 'small' : 'grow small'}>
              {meals.length === 0 ? <span className="muted">–</span> : meals.map((m) => (SLOT_LABEL[m.slot] && meals.length > 1 ? `${SLOT_LABEL[m.slot]}: ${m.title}` : m.title)).join(' · ')}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Sterne

export function StarsWidget({ cfg, rows }: WidgetProps) {
  const t0 = today();
  const q = useStars(startOfMonth(t0), endOfMonth(t0));
  const { members, me, acting, isWall } = useSession();
  const [give, setGive] = useState<string | null>(null);
  const goal = me.household.stars.monthlyGoal;
  return (
    <>
      <Head cfg={cfg} to="/sterne" />
      <div className="stars-w">
        {members.map((m) => {
          const n = (q.data?.stars ?? []).filter((s) => s.toUser === m.id && !s.revokedAt).length;
          const canGive = members.length === 2 && (isWall || acting !== m.id);
          return (
            <button key={m.id} type="button" className="stars-w-col" onClick={() => canGive && setGive(m.id)} disabled={!canGive} aria-label={canGive ? `Stern für ${m.name}` : m.name}>
              <Avatar person={m} size={rows > 1 ? undefined : 'small'} />
              <span className="row" style={{ gap: 4 }}>
                <StarIcon size={rows > 1 ? 26 : 20} color={me.household.stars.starColor} />
                <span className="strong" style={{ fontSize: rows > 1 ? '1.5rem' : '1.15rem' }}>
                  {n}
                </span>
              </span>
              {rows > 1 && goal ? <span className="tiny muted">von {goal}</span> : null}
            </button>
          );
        })}
      </div>
      {give && members.find((m) => m.id === give) && <GiveSheet to={members.find((m) => m.id === give)!} onClose={() => setGive(null)} />}
    </>
  );
}

// ---------------------------------------------------------------- Büro

export function OfficeWidget({ cfg, rows }: WidgetProps) {
  const q = useCases();
  const nav = useNavigate();
  const { person } = useSession();
  const open = (q.data ?? []).filter((c) => c.statusKind !== 'closed');
  const limit = rows === 1 ? 0 : rows * 2;
  return (
    <>
      <Head cfg={cfg} to="/buero">
        {open.length > 0 && <span className="badge accent">{open.length} offen</span>}
      </Head>
      {rows === 1 && <div className="small muted">{open.length ? `${open.length} offene Vorgänge` : 'Nichts offen'}</div>}
      <div className="mini-list">
        {rows > 1 && q.data && open.length === 0 && <div className="small muted">Nichts offen</div>}
        {open.slice(0, limit).map((c) => {
          const st = c.def.statuses.find((s) => s.key === c.status);
          return (
            <div key={c.id} className="mini-row click" onClick={() => nav(`/buero/${c.id}`)}>
              <span className="bar-l" style={{ '--pc': c.def.color } as CSSProperties} />
              <span className="grow ellipsis small">
                <span className="strong">{c.title}</span>
                <span className="muted"> · {st?.label}</span>
              </span>
              {c.assignee && <Avatar person={person(c.assignee)} size="small" />}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Pinnwand

const PIN_HEX: Record<string, string> = { yellow: '#fff3a8', pink: '#ffd6e3', blue: '#d4e7ff', green: '#d6f2dc', orange: '#ffe0c2', purple: '#e6dcff', white: '#ffffff' };

export function PinsWidget({ cfg, rows, wide }: WidgetProps) {
  const q = usePins();
  const nav = useNavigate();
  const t0 = today();
  const list = (q.data ?? [])
    .filter((p) => !p.expiresAt || p.expiresAt >= t0)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, (wide ? 3 : 1) * Math.max(1, rows - 1) + (rows > 1 ? 1 : 0));
  return (
    <>
      <Head cfg={cfg} to="/pinnwand" />
      {q.data && list.length === 0 && <div className="small muted">Keine Notizen</div>}
      <div className="pins-w">
        {list.map((p, i) => (
          <div key={p.id} className="pin-mini" style={{ background: PIN_HEX[p.color] ?? PIN_HEX.yellow, '--rot': `${(i % 3) - 1}deg` } as CSSProperties} onClick={() => nav(`/pinnwand?n=${p.id}`)}>
            {p.pinned && <Icon name="pin" size={12} />}
            {p.photo && <img src={`/api/files/${p.photo}`} alt="" />}
            <span>{p.text}</span>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Countdowns

export function CountdownsWidget({ cfg, rows }: WidgetProps) {
  const q = useCountdowns();
  const nav = useNavigate();
  const list = (q.data ?? [])
    .map((c) => ({ c, n: nextDate(c) }))
    .filter((x) => x.n.days >= 0)
    .sort((a, b) => a.n.days - b.n.days)
    .slice(0, rows === 1 ? 1 : rows * 2);
  return (
    <>
      <Head cfg={cfg} to="/pinnwand/countdowns" />
      {q.data && list.length === 0 && <div className="small muted">Keine Countdowns</div>}
      <div className="mini-list">
        {list.map(({ c, n }, i) => (
          <div key={c.id} className="mini-row click" onClick={() => nav(`/pinnwand/countdowns?c=${c.id}`)}>
            <Icon name={c.icon} size={i === 0 ? 22 : 16} style={{ color: c.color }} />
            <span className={`grow ellipsis${i === 0 ? ' strong' : ' small'}`}>
              {c.title}
              {n.years ? ` (${n.years})` : ''}
            </span>
            <span className={i === 0 ? 'strong' : 'small muted'}>{countdownText(n.days)}</span>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Finanzen

export function FinanceWidget({ cfg, rows }: WidgetProps) {
  const visible = useFinVisible();
  const q = useSummary();
  const { person } = useSession();
  const hidden = !visible || q.data?.hidden;
  const s = q.data;
  return (
    <>
      <Head cfg={cfg} to="/finanzen" />
      {hidden ? (
        <div className="small muted row" style={{ gap: 6 }}>
          <Icon name="lock" size={16} /> Beträge ausgeblendet
        </div>
      ) : s ? (
        <div className="col" style={{ gap: 6 }}>
          {s.owes ? (
            <div className="small">
              <span className="strong">{person(s.owes.from)?.name.split(' ')[0]}</span> → <span className="strong">{person(s.owes.to)?.name.split(' ')[0]}</span>
              <div style={{ fontSize: '1.4rem', fontWeight: 800 }}>{money(s.owes.amount)}</div>
            </div>
          ) : (
            <div className="small row" style={{ gap: 6 }}>
              <Icon name="check-circle" size={16} style={{ color: 'var(--ok)' }} /> quitt
            </div>
          )}
          {rows > 1 && s.spent !== undefined && <div className="small muted">Diesen Monat {money(s.spent)} ausgegeben</div>}
          {rows > 1 &&
            (s.budgets ?? [])
              .filter((b) => b.spent > b.budget * 0.8)
              .slice(0, 2)
              .map((b) => (
                <div key={b.categoryId} className="tiny row" style={{ gap: 4, color: b.spent > b.budget ? 'var(--danger)' : 'var(--warn)' }}>
                  <Icon name="alert" size={12} /> {b.name}: {money(b.spent)} von {money(b.budget)}
                </div>
              ))}
        </div>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- Budget

export function BudgetWidget({ cfg, rows }: WidgetProps) {
  const visible = useFinVisible();
  const s = useSummary().data;
  const nav = useNavigate();
  const hidden = !visible || s?.hidden;
  const cats = (s?.budgets ?? []).slice().sort((a, b) => b.spent / b.budget - a.spent / a.budget);
  const total = s?.total ?? null;
  const t = total ? budgetText(s?.spent ?? 0, total) : null;
  return (
    <>
      <Head cfg={cfg} to="/finanzen" />
      {hidden ? (
        <div className="small muted row" style={{ gap: 6 }}>
          <Icon name="lock" size={16} /> Beträge ausgeblendet
        </div>
      ) : s ? (
        <div className="col click" style={{ gap: 8 }} onClick={() => nav('/finanzen')}>
          {t && total ? (
            <div className="col" style={{ gap: 4 }}>
              <div className={`budget-left${t.over ? ' over' : ''}`}>{money(Math.abs(total - (s.spent ?? 0)))}</div>
              <Progress value={s.spent ?? 0} max={total} over={t.over} />
              <div className="tiny muted">
                {t.over ? 'über' : 'übrig von'} {money(total)}
              </div>
            </div>
          ) : null}
          {(rows > 1 || !t) &&
            cats.slice(0, rows > 1 ? (t ? 3 : 4) : 1).map((b) => (
              <div key={b.categoryId} className="col" style={{ gap: 3 }}>
                <div className="row tiny">
                  <span className="grow ellipsis">{b.name}</span>
                  <span className="muted">{money(b.budget - b.spent)}</span>
                </div>
                <Progress value={b.spent} max={b.budget} color={b.color} over={b.spent > b.budget} />
              </div>
            ))}
          {!t && cats.length === 0 && <div className="small muted">Kein Budget</div>}
        </div>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- Regeln

export function RulesWidget({ cfg, rows }: WidgetProps) {
  const q = useRules();
  const nav = useNavigate();
  const { person } = useSession();
  const due = (q.data?.breaks ?? []).filter((b) => !b.settledAt);
  const rules = (q.data?.rules ?? []).filter((r) => r.active);
  const limit = rows * 3 - 1;
  const dueShown = due.slice(0, limit);
  return (
    <>
      <Head cfg={cfg} to="/regeln" />
      {q.data && !rules.length && !due.length && <div className="small muted">Keine Regeln</div>}
      <div className="mini-list cq">
        {dueShown.map((b) => (
          <div key={b.id} className="mini-row click" onClick={() => nav(`/regeln?r=${b.ruleId}`)}>
            <button type="button" className="check small" role="checkbox" aria-checked={false} aria-label={`Strafe „${b.penalty}“ erledigt`} onClick={(e) => (e.stopPropagation(), void settleBreak(b))}>
              <Icon name="check" size={14} strokeWidth={3} />
            </button>
            <span className="grow ellipsis strong">{b.penalty}</span>
            <span className="mini-who">
              <Avatar person={person(b.userId)} size="small" />
            </span>
          </div>
        ))}
        {rules.slice(0, limit - dueShown.length).map((r) => (
          <div key={r.id} className="mini-row click" onClick={() => nav(`/regeln?r=${r.id}`)}>
            <Icon name={r.icon} size={18} style={{ color: r.color, flex: 'none' }} />
            <span className="grow ellipsis">{r.title}</span>
            <span className="mini-who">
              <WhoAvatar who={r.who} size="small" />
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Ziele

export function GoalsWidget({ cfg, rows }: WidgetProps) {
  const q = useLifeGoals();
  const nav = useNavigate();
  const { acting, isWall } = useSession();
  // eigene und gemeinsame Ziele zuerst
  const mine = (w: string) => (w === 'both' || isWall || w === acting ? 0 : 1);
  const open = (q.data?.goals ?? []).filter((g) => !g.doneAt).sort((a, b) => mine(a.who) - mine(b.who));
  return (
    <>
      <Head cfg={cfg} to="/ziele" />
      {q.data && !open.length && <div className="small muted">Keine offenen Ziele</div>}
      <div className="mini-list cq">
        {open.slice(0, rows > 1 ? rows * 2 : 1).map((g) => (
          <div key={g.id} className="mini-row click" onClick={() => nav(`/ziele?z=${g.id}`)}>
            <Icon name={g.icon} size={18} style={{ color: g.color, flex: 'none' }} />
            <span className="grow" style={{ minWidth: 0 }}>
              <span className="ellipsis" style={{ display: 'block' }}>
                {g.title}
              </span>
              {g.target ? <Progress value={g.value} max={g.target} color={g.color} /> : null}
              {(g.target || g.until) && <span className="tiny muted ellipsis mini-sub">{[progressText(g), goalWhen(g)].filter(Boolean).join(' · ')}</span>}
            </span>
            <span className="mini-who">
              <WhoAvatar who={g.who} size="small" />
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Rauchen

export function SmokeWidget({ cfg, rows }: WidgetProps) {
  const q = useSmoke();
  const nav = useNavigate();
  const { members, acting, isWall } = useSession();
  const [pick, setPick] = useState(false);
  const t0 = today();
  const count = (id: string) => {
    const n = sumDays(q.data?.days ?? [], id, t0, addDays(t0, 1));
    return n.cig + n.joint;
  };
  const me = !isWall && acting ? acting : null;
  const rest = members.filter((m) => m.id !== me);
  const goal = me ? q.data?.goals.find((g) => g.userId === me) : undefined;
  return (
    <>
      <Head cfg={cfg} to="/rauchen" />
      <div className="smoke-w click" onClick={() => nav('/rauchen')}>
        {me && (
          <div className="grow">
            <span className="smoke-num">{count(me)}</span> <span className="small muted">heute</span>
          </div>
        )}
        {!me && (
          <div className="grow row wrap" style={{ gap: 14 }}>
            {rest.map((m) => (
              <span key={m.id} className="row" style={{ gap: 6 }}>
                <Avatar person={m} size="small" /> <b className="num">{count(m.id)}</b>
              </span>
            ))}
          </div>
        )}
        <IconButton icon="plus" variant="accent" label="Geraucht" onClick={(e) => (e.stopPropagation(), setPick(true))} />
      </div>
      {rows > 1 && goal && (
        <div className="col" style={{ gap: 4, marginTop: 8 }}>
          {goal.max > 0 && <Progress value={goal.used} max={goal.max} over={goal.used > goal.max} />}
          <div className="tiny muted ellipsis">{smokeGoalTitle(goal)}</div>
        </div>
      )}
      {pick && <SmokeSheet onClose={() => setPick(false)} />}
    </>
  );
}

// ---------------------------------------------------------------- Zuordnung

export const WIDGET_COMPONENTS: Record<WidgetConfig['type'], (p: WidgetProps) => ReactNode> = {
  clock: ClockWidget,
  weather: WeatherWidget,
  agenda: AgendaWidget,
  tasks: TasksWidget,
  waste: WasteWidget,
  shopping: ShoppingWidget,
  meals: MealsWidget,
  stars: StarsWidget,
  office: OfficeWidget,
  pins: PinsWidget,
  countdowns: CountdownsWidget,
  finance: FinanceWidget,
  budget: BudgetWidget,
  rules: RulesWidget,
  goals: GoalsWidget,
  smoke: SmokeWidget,
};

export function sizeInfo(size: WidgetSize) {
  return SIZES[size];
}
