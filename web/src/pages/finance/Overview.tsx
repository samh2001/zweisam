/** Finanzen – Übersicht: Was kam rein, was ging raus, was blieb übrig. Monat oder Jahr, mit Verlauf und Kategorien. */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { FinAnalysis, FinCategory, Tx } from '@shared/types';
import type { Cents } from '@shared/money';
import { MONTHS_LONG, MONTHS_SHORT } from '@shared/dates';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { money, today } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { ErrorBox, IconButton, Progress, Skeleton } from '../../ui/kit';
import { useBalance, useCategories, useGoals, useReceipts, useSummary, useTxList } from './fin';
import { FinHead } from './Head';
import { BudgetCard } from './Budget';
import { SettleSheet, TxRow, TxSheet } from './TxSheet';

type Period = 'month' | 'year';

function shiftKey(key: string, n: number): string {
  if (key.length === 4) return String(Number(key) + n);
  const [y, m] = key.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
const keyLabel = (key: string) => (key.length === 4 ? key : `${MONTHS_LONG[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`);
const shortLabel = (key: string) => (key.length === 4 ? key : MONTHS_SHORT[Number(key.slice(5, 7)) - 1]);
const pct = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 100) : null);
const signed = (c: Cents) => `${c > 0 ? '+' : c < 0 ? '−' : ''}${money(Math.abs(c))}`;

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function FinOverview() {
  const nowMonth = today().slice(0, 7);
  const [period, setPeriod] = useState<Period>(() => (sessionStorage.getItem('zw.fin.period') as Period) || 'month');
  const [key, setKey] = useState(() => (period === 'month' ? nowMonth : nowMonth.slice(0, 4)));
  const q = useApi<FinAnalysis>(['finance', 'analysis', period, key], `/api/finance/analysis?period=${period}&at=${key}`, { placeholderData: (p) => p });
  const cats = useCategories();
  const nav = useNavigate();
  const hidden = useHidden();
  const [open, setOpen] = useState<Tx | null>(null);
  const receipts = useReceipts();
  const openReceipts = (receipts.data ?? []).filter((r) => r.status !== 'booked');
  const isFuture = (k: string) => (k.length === 4 ? k > nowMonth.slice(0, 4) : k > nowMonth);

  const switchPeriod = (p: Period) => {
    sessionStorage.setItem('zw.fin.period', p);
    setPeriod(p);
    setKey(p === 'year' ? key.slice(0, 4) : key.slice(0, 4) === nowMonth.slice(0, 4) ? nowMonth : `${key.slice(0, 4)}-12`);
  };

  const d = q.data;
  return (
    <>
      <FinHead
        items={[
          { label: 'Monat', icon: period === 'month' ? 'check' : 'calendar', sep: true, onClick: () => period !== 'month' && switchPeriod('month') },
          { label: 'Jahr', icon: period === 'year' ? 'check' : 'calendar-days', onClick: () => period !== 'year' && switchPeriod('year') },
        ]}
      />
      <div className="fin-overview">
        <div className="fin-period">
          <IconButton icon="chevron-left" label="Zurück" onClick={() => setKey(shiftKey(key, -1))} />
          <div className="fin-period-label">{keyLabel(key)}</div>
          <IconButton icon="chevron-right" label="Weiter" disabled={isFuture(shiftKey(key, 1))} onClick={() => setKey(shiftKey(key, 1))} />
        </div>

        {q.error && !d && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
        {!d && !q.error && <Skeleton rows={6} />}
        {d && (
          <div className="fin-grid2">
            {openReceipts.length > 0 && !hidden('finance.receipts') && (
              <button type="button" className="banner fin-wide" onClick={() => nav('/finanzen/belege')} style={{ cursor: 'pointer', textAlign: 'left' }}>
                <Icon name="receipt" size={18} />
                <span className="grow">
                  {openReceipts.length} {openReceipts.length === 1 ? 'Beleg wartet' : 'Belege warten'} auf Prüfung
                </span>
                <Icon name="chevron-right" size={16} />
              </button>
            )}

            <Hero d={d} />
            {period === 'month' && key === nowMonth && !hidden('finance.plan') && <BudgetCard />}

            <div className="card fin-wide">
              <div className="fin-card-head">
                <h3>Verlauf</h3>
                <Legend />
              </div>
              <TrendChart d={d} onPick={period === 'month' ? (k) => !isFuture(k) && setKey(k) : (k) => (setPeriod('month'), sessionStorage.setItem('zw.fin.period', 'month'), setKey(k))} />
            </div>

            <CategoryCard d={d} cats={cats.data} onPick={(id) => nav(`/finanzen/buchungen?kat=${id ?? 'none'}&von=${d.from}&bis=${d.to}`)} />

            <div className="col" style={{ gap: 'var(--gap)' }}>
              <FixedCard d={d} />
              {d.incomeByCategory.length > 0 && <IncomeCard d={d} cats={cats.data} />}
            </div>

            <RecentCard from={d.from} to={d.to} cats={cats.data} onOpen={setOpen} />
            {!hidden('finance.plan') && <SavingsCard />}

            {d.largest.length > 0 && (
              <div className="card">
                <h3 style={{ marginBottom: 6 }}>Größte Ausgaben</h3>
                {d.largest.map((t) => (
                  <TxRow key={t.id} t={t} cats={cats.data} onOpen={setOpen} />
                ))}
              </div>
            )}

            <SettleRow />

            {period === 'year' && (
              <div className="row wrap fin-wide">
                <a className="btn ghost" href={`/api/finance/export.csv?from=${d.from}&to=${d.to}`} download>
                  <Icon name="download" size={18} /> CSV {key}
                </a>
                <a className="btn ghost" href={`/api/finance/receipts.zip?from=${d.from}&to=${d.to}`} download>
                  <Icon name="download" size={18} /> Belege {key}
                </a>
              </div>
            )}
          </div>
        )}
        {open && <TxSheet tx={open} onClose={() => setOpen(null)} />}
      </div>
    </>
  );
}

function CardLink({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className="small fin-more">
      {label} <Icon name="chevron-right" size={14} />
    </Link>
  );
}

function RecentCard({ from, to, cats, onOpen }: { from: string; to: string; cats?: FinCategory[]; onOpen: (t: Tx) => void }) {
  const list = useTxList(true, from, to).data ?? [];
  if (!list.length) return null;
  return (
    <div className="card">
      <div className="fin-card-head">
        <h3>Letzte Buchungen</h3>
        <CardLink to="/finanzen/buchungen" label="Alle" />
      </div>
      {list.slice(0, 5).map((t) => (
        <TxRow key={t.id} t={t} cats={cats} onOpen={onOpen} />
      ))}
    </div>
  );
}

function SavingsCard() {
  const goals = (useGoals().data ?? []).filter((g) => !g.archived);
  if (!goals.length) return null;
  return (
    <div className="card col" style={{ gap: 12 }}>
      <div className="fin-card-head" style={{ marginBottom: 0 }}>
        <h3>Sparziele</h3>
        <CardLink to={`/finanzen/planen?ziel=${goals[0].id}`} label="Alle" />
      </div>
      {goals.slice(0, 3).map((g) => (
        <div key={g.id} className="col" style={{ gap: 4 }}>
          <div className="row small">
            <span className="grow ellipsis strong">{g.name}</span>
            <span className="muted">
              {money(g.saved)} / {money(g.target)}
            </span>
          </div>
          <Progress value={g.saved} max={g.target} color={g.color} />
        </div>
      ))}
    </div>
  );
}

function Legend() {
  return (
    <div className="fin-legend small">
      <span>
        <i className="fin-sw in" /> Einnahmen
      </span>
      <span>
        <i className="fin-sw out" /> Ausgaben
      </span>
    </div>
  );
}

function Delta({ now, before, label }: { now: Cents; before: Cents; label: string }) {
  const p = pct(now, before);
  if (p === null) return <div className="tiny muted">&nbsp;</div>;
  return (
    <div className="tiny muted row" style={{ gap: 3 }}>
      <Icon name={p > 0 ? 'trending-up' : p < 0 ? 'trending-down' : 'minus'} size={13} />
      {p > 0 ? '+' : ''}
      {p} % ggü. {label}
    </div>
  );
}

function Hero({ d }: { d: FinAnalysis }) {
  const prevLabel = shortLabel(d.prev.key);
  const rate = d.savingsRate;
  return (
    <div className="card fin-hero">
      <div className="fin-hero-top">
        <div className="small muted">{d.balance >= 0 ? 'Übrig' : 'Mehr ausgegeben als eingenommen'}</div>
        <div className="fin-hero-num">{signed(d.balance)}</div>
        {rate !== null && (
          <div className="fin-rate">
            <Progress value={Math.max(0, Math.min(1, rate)) * 100} max={100} />
            <span className="small">
              Sparquote <b>{Math.round(rate * 100)} %</b>
            </span>
          </div>
        )}
      </div>
      <div className="fin-hero-cols">
        <div>
          <div className="small muted row" style={{ gap: 6 }}>
            <i className="fin-sw in" /> Einnahmen
          </div>
          <div className="fin-col-num">{money(d.income)}</div>
          <Delta now={d.income} before={d.prev.income} label={prevLabel} />
        </div>
        <div>
          <div className="small muted row" style={{ gap: 6 }}>
            <i className="fin-sw out" /> Ausgaben
          </div>
          <div className="fin-col-num">{money(d.expense)}</div>
          <Delta now={d.expense} before={d.prev.expense} label={prevLabel} />
        </div>
      </div>
      {(d.projected !== null || d.avgExpense !== null) && (
        <div className="fin-hero-foot small muted">
          {d.projected !== null && (
            <span>
              Hochgerechnet bis Monatsende: <b>{money(d.projected)}</b>
            </span>
          )}
          {d.avgExpense !== null && (
            <span>
              Ø Ausgaben der letzten Monate: <b>{money(d.avgExpense)}</b>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** runde Achsenwerte (in Cent) */
function niceTicks(maxCents: number): number[] {
  const max = Math.max(1, maxCents / 100);
  const raw = max / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? 10 * mag;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(Math.round(v * 100));
  if (ticks[ticks.length - 1] < maxCents) ticks.push(ticks[ticks.length - 1] + Math.round(step * 100));
  return ticks;
}
const tickLabel = (c: number) => {
  const e = c / 100;
  return e >= 10000 ? `${Math.round(e / 1000)} Tsd.` : `${e.toLocaleString('de-DE', { maximumFractionDigits: 0 })} €`;
};

/** Zwei Balken je Monat: Einnahmen und Ausgaben (eine Achse, Tooltip beim Antippen/Darüberfahren) */
function TrendChart({ d, onPick }: { d: FinAnalysis; onPick: (key: string) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 200;
  const padL = 48;
  const padB = 24;
  const padT = 8;
  const plotW = Math.max(100, width - padL - 2);
  const plotH = H - padB - padT;
  const n = d.trend.length;
  const max = Math.max(...d.trend.map((m) => Math.max(m.income, m.expense)), 0);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const band = plotW / n;
  const barW = Math.max(3, Math.min(14, (band - 8) / 2));
  const y = (v: number) => padT + plotH - (Math.max(0, v) / top) * plotH;
  const bar = (x: number, v: number, cls: string, dim: boolean) => {
    const yy = y(v);
    const h = y(0) - yy;
    if (h <= 0.5) return null;
    const r = Math.min(4, h, barW / 2);
    return <path className={cls} opacity={dim ? 0.35 : 1} d={`M${x},${y(0)} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + barW - r} Q${x + barW},${yy} ${x + barW},${yy + r} V${y(0)} Z`} />;
  };
  const sel = d.trend.findIndex((t) => t.key === d.key);
  const tip = hover ?? null;
  return (
    <div ref={ref} className="fin-chart">
      <svg width={width} height={H} role="img" aria-label="Einnahmen und Ausgaben pro Monat">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={padL + plotW} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" fontSize={10.5} fill="var(--muted)">
              {tickLabel(t)}
            </text>
          </g>
        ))}
        {d.trend.map((m, i) => {
          const cx = padL + band * i + band / 2;
          const dim = (hover !== null && hover !== i) || (hover === null && sel >= 0 && sel !== i && d.period === 'month');
          return (
            <g key={m.key}>
              {bar(cx - barW - 1, m.income, 'fin-bar-in', dim)}
              {bar(cx + 1, m.expense, 'fin-bar-out', dim)}
              <text x={cx} y={H - 7} textAnchor="middle" fontSize={10.5} fill={i === sel ? 'var(--text)' : 'var(--muted)'} fontWeight={i === sel ? 700 : 400}>
                {band > 30 ? MONTHS_SHORT[Number(m.key.slice(5, 7)) - 1] : MONTHS_SHORT[Number(m.key.slice(5, 7)) - 1][0]}
              </text>
              <rect
                x={padL + band * i}
                y={padT}
                width={band}
                height={plotH + padB}
                fill="transparent"
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onClick={() => onPick(m.key)}
              />
            </g>
          );
        })}
        <line x1={padL} x2={padL + plotW} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" strokeWidth={1} />
      </svg>
      {tip !== null && (
        <div className="chart-tip" style={{ left: Math.min(width - 170, Math.max(0, padL + band * tip + band / 2 - 85)), top: 0 }}>
          <div className="strong">{keyLabel(d.trend[tip].key)}</div>
          <div className="row" style={{ gap: 6 }}>
            <i className="fin-sw in" /> Einnahmen <b style={{ marginLeft: 'auto' }}>{money(d.trend[tip].income)}</b>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <i className="fin-sw out" /> Ausgaben <b style={{ marginLeft: 'auto' }}>{money(d.trend[tip].expense)}</b>
          </div>
          <div className="muted">Bilanz {signed(d.trend[tip].income - d.trend[tip].expense)}</div>
        </div>
      )}
    </div>
  );
}

function catInfo(cats: FinCategory[] | undefined, id: string | null) {
  const c = cats?.find((x) => x.id === id);
  return { name: c?.name ?? 'Ohne Kategorie', color: c?.color ?? 'var(--muted)', icon: c?.icon ?? 'circle-dot' };
}

function CategoryCard({ d, cats, onPick }: { d: FinAnalysis; cats?: FinCategory[]; onPick: (id: string | null) => void }) {
  const rows = d.expenseByCategory.filter((r) => r.amount > 0);
  const max = Math.max(...rows.map((r) => r.amount), 1);
  return (
    <div className="card">
      <div className="fin-card-head">
        <h3>Wofür ging es raus?</h3>
        <span className="small muted">{money(d.expense)}</span>
      </div>
      {rows.length === 0 && <div className="small muted">Keine Ausgaben in diesem Zeitraum</div>}
      <div className="fin-cats">
        {rows.map((r) => {
          const c = catInfo(cats, r.id);
          const share = d.expense > 0 ? Math.round((r.amount / d.expense) * 100) : 0;
          const ch = pct(r.amount, r.prev);
          return (
            <button key={r.id ?? 'none'} type="button" className="fin-cat" onClick={() => onPick(r.id)}>
              <span className="fin-cat-ico" style={{ '--pc': c.color } as CSSProperties}>
                <Icon name={c.icon} size={16} />
              </span>
              <span className="fin-cat-main">
                <span className="row" style={{ gap: 8 }}>
                  <span className="grow ellipsis strong">{c.name}</span>
                  <span className="strong">{money(r.amount)}</span>
                </span>
                <span className="fin-cat-track">
                  <span style={{ width: `${(r.amount / max) * 100}%`, background: c.color }} />
                </span>
                <span className="row tiny muted" style={{ gap: 8 }}>
                  <span className="grow">
                    {share} % · {r.count} {r.count === 1 ? 'Buchung' : 'Buchungen'}
                  </span>
                  {ch !== null && (
                    <span>
                      {ch > 0 ? '+' : ''}
                      {ch} %
                    </span>
                  )}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function FixedCard({ d }: { d: FinAnalysis }) {
  if (d.expense <= 0) return null;
  const f = Math.round((d.fixed / d.expense) * 100);
  return (
    <div className="card">
      <div className="fin-card-head">
        <h3>Fix oder variabel?</h3>
      </div>
      <div className="fin-split" role="img" aria-label={`Fixkosten ${f} %, variabel ${100 - f} %`}>
        {d.fixed > 0 && <span className="fix" style={{ flexGrow: d.fixed }} />}
        {d.variable > 0 && <span className="var" style={{ flexGrow: d.variable }} />}
      </div>
      <div className="fin-split-legend small">
        <div>
          <div className="row" style={{ gap: 6 }}>
            <i className="fin-sw fix" /> Fixkosten
          </div>
          <b>{money(d.fixed)}</b> <span className="muted">· {f} %</span>
        </div>
        <div>
          <div className="row" style={{ gap: 6 }}>
            <i className="fin-sw var" /> Variabel
          </div>
          <b>{money(d.variable)}</b> <span className="muted">· {100 - f} %</span>
        </div>
      </div>
    </div>
  );
}

function IncomeCard({ d, cats }: { d: FinAnalysis; cats?: FinCategory[] }) {
  return (
    <div className="card">
      <div className="fin-card-head">
        <h3>Woher kam es?</h3>
        <span className="small muted">{money(d.income)}</span>
      </div>
      {d.incomeByCategory.map((r) => {
        const c = catInfo(cats, r.id);
        return (
          <div key={r.id ?? 'none'} className="row small" style={{ padding: '6px 0', gap: 10 }}>
            <span className="fin-cat-ico" style={{ '--pc': c.color } as CSSProperties}>
              <Icon name={c.icon} size={15} />
            </span>
            <span className="grow ellipsis">{r.id ? c.name : 'Einnahmen'}</span>
            <span className="muted">{d.income > 0 ? Math.round((r.amount / d.income) * 100) : 0} %</span>
            <b>{money(r.amount)}</b>
          </div>
        );
      })}
    </div>
  );
}

/** Ausgleich zwischen euch – nur als kleine Zeile, wenn etwas offen ist */
function SettleRow() {
  const { person, members } = useSession();
  const bal = useBalance(members.length > 1);
  const [open, setOpen] = useState(false);
  const owes = bal.data?.owes;
  if (!owes) return null;
  return (
    <>
      <button type="button" className="card row fin-settle" onClick={() => setOpen(true)}>
        <Icon name="hand-coins" size={18} className="muted" />
        <span className="grow small">
          Offener Ausgleich: {person(owes.from)?.name} → {person(owes.to)?.name}
        </span>
        <b className="small">{money(owes.amount)}</b>
        <Icon name="chevron-right" size={16} className="muted" />
      </button>
      {open && <SettleSheet from={owes.from} to={owes.to} amount={owes.amount} onClose={() => setOpen(false)} />}
    </>
  );
}
