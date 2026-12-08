/** Auswertung: Ausgaben je Monat, je Kategorie, Anteile je Person, Vorjahresvergleich, Export. */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { MONTHS_LONG, MONTHS_SHORT } from '@shared/dates';
import type { Cents } from '@shared/money';
import { useSession } from '../../lib/session';
import { money, today } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Button, ErrorBox, IconButton, Segmented, Skeleton } from '../../ui/kit';
import { useCategories, useReport, type Report as ReportData } from './fin';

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

/** runde Achsenwerte (in Euro) */
function niceTicks(maxCents: number): number[] {
  const max = Math.max(1, maxCents / 100);
  const raw = max / 4;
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

export function Report() {
  const thisYear = Number(today().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [table, setTable] = useState(false);
  const q = useReport(year);
  const cats = useCategories();
  const { members } = useSession();

  const d = q.data;
  const change = d && d.previousYearTotal > 0 ? Math.round(((d.total - d.previousYearTotal) / d.previousYearTotal) * 100) : null;
  const catRows = d
    ? Object.entries(d.byCategory)
        .filter(([, v]) => v > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([id, v]) => {
          const c = cats.data?.find((x) => x.id === id);
          return { id, name: c?.name ?? 'Ohne Kategorie', color: c?.color ?? 'var(--muted)', icon: c?.icon ?? 'circle-dot', value: v };
        })
    : [];
  const personTotals = d ? members.map((m) => ({ m, v: d.months.reduce((s, mo) => s + (mo.byPerson[m.id] ?? 0), 0) })) : [];

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row wrap">
        <IconButton icon="chevron-left" label="Voriges Jahr" onClick={() => setYear(year - 1)} />
        <div className="strong" style={{ minWidth: 60, textAlign: 'center' }}>
          {year}
        </div>
        <IconButton icon="chevron-right" label="Nächstes Jahr" disabled={year >= thisYear} onClick={() => setYear(year + 1)} />
        <span className="spacer" />
        <Segmented<'chart' | 'table'>
          value={table ? 'table' : 'chart'}
          onChange={(v) => setTable(v === 'table')}
          label="Darstellung"
          options={[
            { value: 'chart', label: 'Diagramm', icon: 'chart' },
            { value: 'table', label: 'Tabelle', icon: 'list' },
          ]}
        />
      </div>
      {q.isLoading && <Skeleton rows={6} />}
      {q.error && <ErrorBox error={q.error} retry={() => void q.refetch()} />}
      {d && (
        <>
          <div className="stat-row">
            <div className="stat card">
              <div className="small muted">Ausgaben {year}</div>
              <div className="stat-num">{money(d.total)}</div>
              {change !== null && (
                <div className="small muted row" style={{ gap: 4 }}>
                  <Icon name={change > 0 ? 'trending-up' : 'trending-down'} size={14} />
                  {change > 0 ? '+' : ''}
                  {change} % zum Vorjahr
                </div>
              )}
            </div>
            <div className="stat card">
              <div className="small muted">Einnahmen {year}</div>
              <div className="stat-num">{money(d.income)}</div>
            </div>
            {members.length > 1 &&
              personTotals.map(({ m, v }) => (
                <div key={m.id} className="stat card">
                  <div className="small muted row" style={{ gap: 6 }}>
                    <span className="pdot" style={{ '--pc': m.color } as CSSProperties} />
                    Anteil {m.name.split(' ')[0]}
                  </div>
                  <div className="stat-num">{money(v)}</div>
                </div>
              ))}
          </div>

          {table ? (
            <ReportTable d={d} catRows={catRows} />
          ) : (
            <>
              <div className="card">
                <h3 style={{ marginBottom: 8 }}>Ausgaben pro Monat</h3>
                <MonthChart months={d.months} />
              </div>
              {catRows.length > 0 && (
                <div className="card">
                  <h3 style={{ marginBottom: 10 }}>Nach Kategorie</h3>
                  <CategoryBars rows={catRows} total={d.total} />
                </div>
              )}
            </>
          )}
          <div className="row wrap">
            <a className="btn" href={`/api/finance/export.csv?from=${year}-01-01&to=${year}-12-31`} download>
              <Icon name="download" size={18} /> CSV {year}
            </a>
            <a className="btn ghost" href="/api/finance/export.csv" download>
              <Icon name="download" size={18} /> CSV alles
            </a>
            <a className="btn ghost" href={`/api/finance/receipts.zip?from=${year}-01-01&to=${year}-12-31`} download>
              <Icon name="download" size={18} /> Belege {year}
            </a>
          </div>
        </>
      )}
    </div>
  );
}

function MonthChart({ months }: { months: ReportData['months'] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 220;
  const padL = 56;
  const padB = 26;
  const padT = 10;
  const plotW = Math.max(100, width - padL - 4);
  const plotH = H - padB - padT;
  const max = Math.max(...months.map((m) => m.spent), 0);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const band = plotW / 12;
  const barW = Math.min(24, band * 0.6);
  const y = (v: number) => padT + plotH - (Math.max(0, v) / top) * plotH;
  const cur = today().slice(0, 7);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <svg width={width} height={H} role="img" aria-label="Ausgaben pro Monat">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={padL + plotW} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">
              {tickLabel(t)}
            </text>
          </g>
        ))}
        {months.map((m, i) => {
          const x = padL + band * i + (band - barW) / 2;
          const h = Math.max(0, y(0) - y(m.spent));
          const r = Math.min(4, h, barW / 2);
          const yy = y(m.spent);
          return (
            <g key={m.month}>
              {h > 0 && (
                <path
                  d={`M${x},${y(0)} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + barW - r} Q${x + barW},${yy} ${x + barW},${yy + r} V${y(0)} Z`}
                  fill="var(--accent)"
                  opacity={hover === null || hover === i ? 1 : 0.45}
                />
              )}
              <text x={padL + band * i + band / 2} y={H - 8} textAnchor="middle" fontSize={11} fill={m.month === cur ? 'var(--text)' : 'var(--muted)'} fontWeight={m.month === cur ? 700 : 400}>
                {band > 34 ? MONTHS_SHORT[i] : MONTHS_SHORT[i][0]}
              </text>
              <rect
                x={padL + band * i}
                y={padT}
                width={band}
                height={plotH + padB}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onClick={() => setHover(hover === i ? null : i)}
              />
            </g>
          );
        })}
        <line x1={padL} x2={padL + plotW} y1={y(0)} y2={y(0)} stroke="var(--line-strong, var(--line))" strokeWidth={1} />
      </svg>
      {hover !== null && (
        <div className="chart-tip" style={{ left: Math.min(width - 160, Math.max(0, padL + band * hover + band / 2 - 80)), top: Math.max(0, y(months[hover].spent) - 70) }}>
          <div className="strong">{MONTHS_LONG[hover]}</div>
          <div>Ausgaben {money(months[hover].spent)}</div>
          {months[hover].income > 0 && <div className="muted">Einnahmen {money(months[hover].income)}</div>}
        </div>
      )}
    </div>
  );
}

function CategoryBars({ rows, total }: { rows: Array<{ id: string; name: string; color: string; icon: string; value: Cents }>; total: Cents }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="cat-bars">
      {rows.map((r) => (
        <div key={r.id} className="cat-bar" title={`${r.name}: ${money(r.value)} (${total ? Math.round((r.value / total) * 100) : 0} %)`}>
          <span className="cat-name ellipsis">
            <Icon name={r.icon} size={14} /> {r.name}
          </span>
          <span className="cat-track">
            <span className="cat-fill" style={{ width: `${(r.value / max) * 100}%`, background: r.color }} />
          </span>
          <span className="cat-val">{money(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

function ReportTable({ d, catRows }: { d: ReportData; catRows: Array<{ id: string; name: string; value: Cents }> }) {
  const { members } = useSession();
  return (
    <div className="card" style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead>
          <tr>
            <th>Monat</th>
            <th className="num">Ausgaben</th>
            <th className="num">Einnahmen</th>
            {members.length > 1 && members.map((m) => <th key={m.id} className="num">Anteil {m.name.split(' ')[0]}</th>)}
          </tr>
        </thead>
        <tbody>
          {d.months.map((m, i) => (
            <tr key={m.month}>
              <td>{MONTHS_LONG[i]}</td>
              <td className="num">{money(m.spent)}</td>
              <td className="num">{money(m.income)}</td>
              {members.length > 1 && members.map((p) => <td key={p.id} className="num">{money(m.byPerson[p.id] ?? 0)}</td>)}
            </tr>
          ))}
          <tr className="strong">
            <td>Summe</td>
            <td className="num">{money(d.total)}</td>
            <td className="num">{money(d.income)}</td>
            {members.length > 1 && members.map((p) => <td key={p.id} className="num">{money(d.months.reduce((s, m) => s + (m.byPerson[p.id] ?? 0), 0))}</td>)}
          </tr>
        </tbody>
      </table>
      {catRows.length > 0 && (
        <table className="table" style={{ marginTop: 16 }}>
          <thead>
            <tr>
              <th>Kategorie</th>
              <th className="num">Summe</th>
              <th className="num">Anteil</th>
            </tr>
          </thead>
          <tbody>
            {catRows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td className="num">{money(r.value)}</td>
                <td className="num">{d.total ? Math.round((r.value / d.total) * 100) : 0} %</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Button variant="ghost" size="small" icon="printer" onClick={() => window.print()} style={{ marginTop: 10 }}>
        Drucken
      </Button>
    </div>
  );
}
