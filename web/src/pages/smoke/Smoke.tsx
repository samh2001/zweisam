/** Rauchen: Zähler für heute, Ziele mit Strafe, Auswertung. Eintragen über das Plus: Zigarette oder Joint. */
import { useState } from 'react';
import type { Person, SmokeData, SmokeFine, SmokeGoal, SmokeKind, SmokePeriod } from '@shared/types';
import { MONTHS_LONG, MONTHS_SHORT, WEEKDAYS_SHORT, addDays, addMonths, diffDays, fmtDate, isoWeek, isoWeekday, startOfMonth } from '@shared/dates';
import { SMOKE_KINDS, freeDays, sinceText, smokeGoalTitle, streakText, sumDays } from '@shared/smoke';
import { act } from '../../lib/actions';
import { uuid } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useNewParam } from '../../lib/deeplink';
import { dayLabel, timeOf, today } from '../../lib/format';
import { sounds } from '../../lib/fx';
import { useWidth } from '../../lib/width';
import { PageHead } from '../../shell/Shell';
import { Fab } from '../../ui/Fab';
import { Icon } from '../../ui/icons';
import { Wizard } from '../../ui/Wizard';
import { Button, Chips, ErrorBox, Field, IconButton, Menu, NumInput, Progress, Section, Segmented, Skeleton, confirmDialog } from '../../ui/kit';
import { WhoAvatar } from '../rules/who';
import { useNow } from '../dashboard/widgets';
import { SmokeSheet, removeSmoke, useSmoke } from './SmokeSheet';

const num = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 1 });
const PENALTIES = ['5 € in die Kasse', 'Küche putzen', 'Müll rausbringen', '20 Liegestütze', 'Massage geben', 'Kochen'];

export default function Smoke() {
  const { members, acting, isWall } = useSession();
  const q = useSmoke();
  const [who, setWho] = useState<string | null>(null);
  const [pick, setPick] = useState(false);
  const [goal, setGoal] = useState<SmokeGoal | 'new' | null>(null);
  useNewParam(() => setPick(true));
  // eigene Zahlen zuerst
  const people = [...members].sort((a, b) => Number(b.id === acting) - Number(a.id === acting));
  const uid = who ?? people[0]?.id ?? '';
  const own = uid === acting;
  const d = q.data;
  return (
    <>
      <PageHead title="Rauchen" />
      <Fab label="Geraucht" onClick={() => setPick(true)} />
      {people.length > 1 && (
        <div className="filter-bar" style={{ marginBottom: 14 }}>
          <Segmented value={uid} onChange={setWho} label="Person" options={people.map((m) => ({ value: m.id, label: !isWall && m.id === acting ? 'Ich' : m.name.split(' ')[0] }))} />
        </div>
      )}
      {q.isLoading && <Skeleton rows={5} />}
      {q.error && !d && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {d && (
        <div className="smoke">
          <Today d={d} uid={uid} />
          <Fines d={d} />
          <Section
            title="Ziele"
            action={
              own ? (
                <Button size="small" icon="target" onClick={() => setGoal('new')}>
                  Ziel setzen
                </Button>
              ) : undefined
            }
          >
            <Goals goals={d.goals.filter((g) => g.userId === uid)} own={own} onEdit={setGoal} />
          </Section>
          <Stats d={d} uid={uid} person={members.find((m) => m.id === uid)} />
          <Recent d={d} uid={uid} own={own} />
        </div>
      )}
      {pick && <SmokeSheet onClose={() => setPick(false)} />}
      {goal && <GoalWizard goal={goal === 'new' ? null : goal} onClose={() => setGoal(null)} />}
    </>
  );
}

// ---------------------------------------------------------------- Heute

const agoText = (ms: number) => (ms < 60_000 ? 'gerade eben' : `vor ${sinceText(ms).replace('Tage', 'Tagen')}`);

function Today({ d, uid }: { d: SmokeData; uid: string }) {
  const now = useNow(30_000);
  const t0 = today();
  const n = sumDays(d.days, uid, t0, addDays(t0, 1));
  const last = d.last[uid];
  return (
    <div className="card smoke-today">
      <div className="smoke-count">
        <span className="smoke-num">{n.cig + n.joint}</span>
        <span className="small muted strong">heute</span>
      </div>
      <div className="grow smoke-split">
        {(Object.keys(SMOKE_KINDS) as SmokeKind[]).map((k) => (
          <div key={k} className="row" style={{ gap: 8 }}>
            <span className={`smoke-ic ${k}`}>
              <Icon name={SMOKE_KINDS[k].icon} size={18} />
            </span>
            <b className="num">{n[k]}</b>
            <span className="small muted">{n[k] === 1 ? SMOKE_KINDS[k].one : SMOKE_KINDS[k].many}</span>
          </div>
        ))}
      </div>
      {last && (
        <div className="smoke-since small">
          <Icon name="clock" size={15} className="muted" />
          <span className="muted">Zuletzt</span> <b>{agoText(now - Date.parse(last))}</b>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Strafen

const periodLabel = (f: { period: SmokePeriod; periodStart: string }) =>
  f.period === 'day' ? dayLabel(f.periodStart) : f.period === 'week' ? `KW ${isoWeek(f.periodStart)}` : MONTHS_LONG[Number(f.periodStart.slice(5, 7)) - 1];

function settleFine(f: SmokeFine, done = true) {
  if (done) sounds.done();
  return act('POST', `/api/smoke/fines/${f.id}/settle`, { done }, {
    topics: ['smoke'],
    label: 'Strafe erledigt',
    ok: done ? 'Strafe erledigt' : 'Wieder offen',
    undo: done ? () => void settleFine(f, false) : undefined,
  });
}

function Fines({ d }: { d: SmokeData }) {
  const { person } = useSession();
  const due = d.fines.filter((f) => !f.settledAt);
  if (!due.length) return null;
  return (
    <Section title="Offene Strafen">
      <div className="card rule-dues">
        {due.map((f) => (
          <div key={f.id} className="rule-due">
            <WhoAvatar who={f.userId} />
            <div className="grow">
              <div className="strong">{f.penalty}</div>
              <div className="small muted">
                {person(f.userId)?.name} · {periodLabel(f)}
              </div>
            </div>
            <Button size="small" icon="check" onClick={() => void settleFine(f)}>
              Erledigt
            </Button>
          </div>
        ))}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- Ziele

function Goals({ goals, own, onEdit }: { goals: SmokeGoal[]; own: boolean; onEdit: (g: SmokeGoal) => void }) {
  const remove = async (g: SmokeGoal) => {
    if (!(await confirmDialog({ title: 'Ziel löschen?', text: smokeGoalTitle(g), ok: 'Löschen', danger: true }))) return;
    await act('DELETE', `/api/smoke/goals/${g.id}`, undefined, {
      topics: ['smoke'],
      label: 'Ziel löschen',
      ok: 'Ziel gelöscht',
      undo: () => void act('POST', `/api/smoke/goals/${g.id}/restore`, {}, { topics: ['smoke'], label: 'Wiederherstellen' }),
    });
  };
  if (!goals.length) return <div className="card small muted">Noch kein Ziel</div>;
  return (
    <div className="smoke-goals">
      {goals.map((g) => {
        const over = g.used > g.max;
        const streak = streakText(g.streak, g.period);
        return (
          <div key={g.id} className={`card smoke-goal${over ? ' over' : ''}`}>
            <div className="row" style={{ gap: 10 }}>
              <Icon name={over ? 'alert' : g.max === 0 ? 'cigarette-off' : 'target'} size={20} style={{ color: over ? 'var(--danger)' : 'var(--ok)', flex: 'none' }} />
              <span className="grow strong">{smokeGoalTitle(g)}</span>
              {own && (
                <Menu
                  size="small"
                  items={[
                    { label: 'Bearbeiten', icon: 'pencil', onClick: () => onEdit(g) },
                    { label: 'Löschen', icon: 'trash-2', danger: true, onClick: () => void remove(g) },
                  ]}
                />
              )}
            </div>
            {g.max > 0 && <Progress value={g.used} max={g.max} over={over} />}
            <div className="row small muted wrap" style={{ gap: '4px 12px' }}>
              {g.max > 0 ? (
                <span>
                  {g.used} von {g.max}
                </span>
              ) : (
                <span>{over ? `Heute ${g.used}×` : 'Heute noch nichts'}</span>
              )}
              {streak && (
                <span className="row" style={{ gap: 4 }}>
                  <Icon name="flame" size={14} /> {streak}
                </span>
              )}
              {g.penalty && (
                <span className="row" style={{ gap: 4 }}>
                  <Icon name="gavel" size={14} /> {g.penalty}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function GoalWizard({ goal, onClose }: { goal: SmokeGoal | null; onClose: () => void }) {
  const [mode, setMode] = useState<'less' | 'quit'>(goal?.max === 0 ? 'quit' : 'less');
  const [kind, setKind] = useState<SmokeKind | 'all'>(goal?.kind ?? 'all');
  const [max, setMax] = useState<number | null>(goal && goal.max > 0 ? goal.max : 5);
  const [period, setPeriod] = useState<SmokePeriod>(goal?.period ?? 'day');
  const [penalty, setPenalty] = useState(goal?.penalty ?? '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const body = { kind, max: mode === 'quit' ? 0 : (max ?? 1), period: mode === 'quit' ? 'day' : period, penalty: penalty.trim() || null };
    const r = goal
      ? await act('PATCH', `/api/smoke/goals/${goal.id}`, body, { closes: true, topics: ['smoke'], label: 'Ziel', ok: 'Gespeichert' })
      : await act('POST', '/api/smoke/goals', { ...body, id: uuid() }, { closes: true, topics: ['smoke'], label: 'Ziel', ok: 'Ziel gesetzt' });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Wizard
      title={goal ? 'Ziel bearbeiten' : 'Neues Ziel'}
      onClose={onClose}
      onFinish={() => void save()}
      busy={busy}
      editing={!!goal}
      steps={[
        {
          key: 'goal',
          label: 'Ziel',
          title: 'Was nimmst du dir vor?',
          valid: mode === 'quit' || !!max,
          content: (
            <>
              <Segmented
                full
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'less', label: 'Weniger' },
                  { value: 'quit', label: 'Gar nicht mehr' },
                ]}
              />
              <Field label="Was?">
                <Segmented
                  value={kind}
                  onChange={setKind}
                  options={[
                    { value: 'all', label: 'Alles' },
                    { value: 'cig', label: 'Zigaretten' },
                    { value: 'joint', label: 'Joints' },
                  ]}
                />
              </Field>
              {mode === 'less' && (
                <>
                  <Field label="Höchstens">
                    <NumInput value={max} onChange={setMax} min={1} max={1000} aria-label="Höchstens" inputMode="numeric" />
                  </Field>
                  <Field label="Zeitraum">
                    <Segmented
                      value={period}
                      onChange={setPeriod}
                      options={[
                        { value: 'day', label: 'am Tag' },
                        { value: 'week', label: 'pro Woche' },
                        { value: 'month', label: 'im Monat' },
                      ]}
                    />
                  </Field>
                </>
              )}
            </>
          ),
        },
        {
          key: 'penalty',
          label: 'Strafe',
          title: 'Was passiert, wenn du es nicht schaffst?',
          content: (
            <>
              <input className="input" value={penalty} maxLength={200} placeholder="z. B. 5 € in die Kasse" aria-label="Strafe" onChange={(e) => setPenalty(e.target.value)} />
              <Chips value={penalty} onChange={(v) => setPenalty(v === penalty ? '' : v)} options={PENALTIES.map((p) => ({ value: p, label: p }))} />
            </>
          ),
        },
      ]}
    />
  );
}

// ---------------------------------------------------------------- Auswertung

type Span = 'week' | 'month' | 'year';
interface Col {
  key: string;
  label: string;
  /** Beschriftung unter dem Balken (leer = auslassen) */
  tick: string;
  cig: number;
  joint: number;
}

function Stats({ d, uid, person }: { d: SmokeData; uid: string; person?: Person }) {
  const [span, setSpan] = useState<Span>('week');
  const t0 = today();
  const days = span === 'week' ? 7 : span === 'month' ? 30 : diffDays(startOfMonth(addMonths(t0, -11)), t0) + 1;
  const from = addDays(t0, 1 - days);
  const cols: Col[] =
    span === 'year'
      ? Array.from({ length: 12 }, (_, i) => {
          const m = startOfMonth(addMonths(t0, i - 11));
          return { key: m, label: `${MONTHS_LONG[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`, tick: MONTHS_SHORT[Number(m.slice(5, 7)) - 1][0], ...sumDays(d.days, uid, m, startOfMonth(addMonths(m, 1))) };
        })
      : Array.from({ length: days }, (_, i) => {
          const x = addDays(from, i);
          return { key: x, label: fmtDate(x, { weekday: true, short: true }), tick: span === 'week' ? WEEKDAYS_SHORT[isoWeekday(x) - 1] : (days - 1 - i) % 7 === 0 ? `${Number(x.slice(8))}.` : '', ...sumDays(d.days, uid, x, addDays(x, 1)) };
        });
  const sum = sumDays(d.days, uid, from, addDays(t0, 1));
  const total = sum.cig + sum.joint;
  // Durchschnitt und Vergleich erst ab dem ersten Eintrag – vorher wurde nicht gezählt
  const first = d.first[uid];
  const counted = first ? Math.min(days, diffDays(first, t0) + 1) : 0;
  const beforeFrom = addDays(from, -days);
  const before = sumDays(d.days, uid, beforeFrom, from);
  const prev = first && first <= beforeFrom && span !== 'year' ? before.cig + before.joint : null;
  const delta = prev ? Math.round(((total - prev) / prev) * 100) : null;
  return (
    <Section title="Auswertung">
      <div className="card col" style={{ gap: 14 }}>
        <Segmented
          full
          value={span}
          onChange={setSpan}
          label="Zeitraum"
          options={[
            { value: 'week', label: '7 Tage' },
            { value: 'month', label: '30 Tage' },
            { value: 'year', label: '12 Monate' },
          ]}
        />
        <div className="smoke-tiles">
          <Tile n={num(total)} label="gesamt" />
          <Tile n={counted ? num(total / counted) : '–'} label="Ø am Tag" />
          <Tile n={num(freeDays(d.days, uid, from, t0, first))} label="rauchfreie Tage" />
        </div>
        {delta !== null && (
          <div className={`small row smoke-delta${delta > 0 ? ' up' : delta < 0 ? ' down' : ''}`} style={{ gap: 6 }}>
            <Icon name={delta > 0 ? 'trending-up' : delta < 0 ? 'trending-down' : 'minus'} size={16} />
            {delta === 0 ? 'So viel wie' : `${Math.abs(delta)} % ${delta > 0 ? 'mehr' : 'weniger'} als`} {span === 'week' ? 'in den 7 Tagen davor' : 'in den 30 Tagen davor'}
          </div>
        )}
        <SmokeChart cols={cols} label={`Geraucht${person ? ` von ${person.name}` : ''}`} values={span !== 'month'} />
        <div className="fin-legend small">
          <span>
            <i className="fin-sw sm-cig" /> Zigaretten <b>{num(sum.cig)}</b>
          </span>
          <span>
            <i className="fin-sw sm-joint" /> Joints <b>{num(sum.joint)}</b>
          </span>
        </div>
      </div>
    </Section>
  );
}

function Tile({ n, label }: { n: string; label: string }) {
  return (
    <div className="smoke-tile">
      <b>{n}</b>
      <span className="tiny muted">{label}</span>
    </div>
  );
}

/** Gestapelte Balken: Zigaretten unten, Joints oben; Zahl darüber, Einzelheiten beim Antippen */
function SmokeChart({ cols, label, values }: { cols: Col[]; label: string; values: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 168;
  const padT = 18;
  const padB = 22;
  const padL = 24;
  const plotH = H - padT - padB;
  const max = Math.max(...cols.map((c) => c.cig + c.joint), 1);
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => max / s <= 3) ?? 1000;
  const top = Math.max(step, Math.ceil(max / step) * step);
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const band = Math.max(1, width - padL) / cols.length;
  const barW = Math.max(3, Math.min(18, band - 4));
  const y = (v: number) => padT + plotH - (v / top) * plotH;
  const seg = (x: number, y0: number, y1: number, cls: string, round: boolean) => {
    const h = y0 - y1;
    if (h <= 0.5) return null;
    const r = round ? Math.min(4, h, barW / 2) : 0;
    return <path className={cls} d={`M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + barW - r} Q${x + barW},${y1} ${x + barW},${y1 + r} V${y0} Z`} />;
  };
  const tip = hover === null ? null : cols[hover];
  return (
    <div ref={ref} className="fin-chart">
      <svg width={width} height={H} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={width} y1={y(t)} y2={y(t)} stroke={t ? 'var(--line)' : 'var(--line-strong)'} strokeWidth={1} />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" fontSize={10.5} fill="var(--muted)">
              {t}
            </text>
          </g>
        ))}
        {cols.map((c, i) => {
          const cx = padL + band * i + band / 2;
          const x = cx - barW / 2;
          const n = c.cig + c.joint;
          // 2 px Luft zwischen den beiden Farben
          const mid = y(c.cig) - (c.cig && c.joint ? 2 : 0);
          return (
            <g key={c.key} opacity={hover !== null && hover !== i ? 0.4 : 1}>
              {seg(x, y(0), y(c.cig), 'sm-bar-cig', !c.joint)}
              {c.joint > 0 && seg(x, mid, Math.min(mid - 1, y(n)), 'sm-bar-joint', true)}
              {values && n > 0 && (
                <text x={cx} y={y(n) - 5} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--text)">
                  {n}
                </text>
              )}
              {c.tick && (
                <text x={Math.min(cx, width - 9)} y={H - 6} textAnchor="middle" fontSize={10.5} fill={i === cols.length - 1 ? 'var(--text)' : 'var(--muted)'} fontWeight={i === cols.length - 1 ? 700 : 400}>
                  {c.tick}
                </text>
              )}
              <rect x={padL + band * i} y={0} width={band} height={H} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => setHover(i)} />
            </g>
          );
        })}
      </svg>
      {tip && hover !== null && (
        <div className="chart-tip" style={{ left: Math.min(width - 170, Math.max(0, padL + band * hover + band / 2 - 85)), top: 0 }}>
          <div className="strong">{tip.label}</div>
          <div className="row" style={{ gap: 6 }}>
            <i className="fin-sw sm-cig" /> Zigaretten <b style={{ marginLeft: 'auto' }}>{tip.cig}</b>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <i className="fin-sw sm-joint" /> Joints <b style={{ marginLeft: 'auto' }}>{tip.joint}</b>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Einträge

function Recent({ d, uid, own }: { d: SmokeData; uid: string; own: boolean }) {
  const list = d.recent.filter((s) => s.userId === uid).slice(0, 40);
  if (!list.length) return null;
  return (
    <details className="more">
      <summary>
        <Icon name="chevron-right" size={16} /> Einträge
      </summary>
      <div className="card" style={{ padding: '4px 12px' }}>
        <div className="list">
          {list.map((s) => (
            <div key={s.id} className="list-item">
              <span className={`smoke-ic ${s.kind}`}>
                <Icon name={SMOKE_KINDS[s.kind].icon} size={18} />
              </span>
              <div className="grow">
                <div className="strong">{SMOKE_KINDS[s.kind].one}</div>
                <div className="small muted">
                  {dayLabel(s.date)}, {timeOf(s.at)}
                </div>
              </div>
              {own && <IconButton icon="x" label="Eintrag entfernen" onClick={() => void removeSmoke(s.id)} />}
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}
