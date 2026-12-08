/** Finanzen: Übersicht (wer schuldet wem, Monat, Budgets), Buchungen, Belege, Planung, Auswertung. */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import type { Receipt, Tx } from '@shared/types';
import { MONTHS_LONG, fmtDate } from '@shared/dates';
import { askForPin } from '../../lib/actions';
import { qc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { money } from '../../lib/format';
import { PageHead } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Avatar, Button, Empty, ErrorBox, IconButton, Progress, Segmented, Skeleton } from '../../ui/kit';
import { KIND_LABEL, useBalance, useCategories, useReceipts, useSummary, useTxList, useFinVisible } from './fin';
import { SettleSheet, TxRow, TxSheet, type TxPreset } from './TxSheet';
import { ReceiptButtons, ReceiptSheet, Receipts } from './Receipts';
import { Budgets, Goals, RecurringList } from './Plan';
import { Report } from './Report';

export default function Finance() {
  const visible = useFinVisible();
  const { isWall } = useSession();
  useEffect(() => {
    // Beim Sperren am Wandtablet keine Beträge im Speicher lassen
    if (!visible) qc.removeQueries({ queryKey: ['finance'] });
  }, [visible]);

  return (
    <>
      <PageHead
        title="Finanzen"
        tabs={
          visible ? (
            <nav className="segmented" aria-label="Bereich">
              <NavLink to="/finanzen" end className={({ isActive }) => (isActive ? 'seg-on' : '')}>
                Übersicht
              </NavLink>
              <NavLink to="/finanzen/buchungen" className={({ isActive }) => (isActive ? 'seg-on' : '')}>
                Buchungen
              </NavLink>
              <NavLink to="/finanzen/belege" className={({ isActive }) => (isActive ? 'seg-on' : '')}>
                Belege
              </NavLink>
              <NavLink to="/finanzen/planen" className={({ isActive }) => (isActive ? 'seg-on' : '')}>
                Planen
              </NavLink>
              <NavLink to="/finanzen/auswertung" className={({ isActive }) => (isActive ? 'seg-on' : '')}>
                Auswertung
              </NavLink>
            </nav>
          ) : undefined
        }
      />
      {!visible ? (
        <Locked wall={isWall} />
      ) : (
        <Routes>
          <Route index element={<Overview />} />
          <Route path="buchungen" element={<TxPage />} />
          <Route path="belege" element={<Receipts />} />
          <Route path="planen" element={<PlanPage />} />
          <Route path="auswertung" element={<Report />} />
        </Routes>
      )}
    </>
  );
}

function Locked({ wall }: { wall: boolean }) {
  return (
    <Empty
      icon="lock"
      title="Beträge sind ausgeblendet"
      action={
        <Button variant="primary" icon="lock" onClick={() => void askForPin('pin_required', 'Finanzen anzeigen')}>
          Mit PIN anzeigen
        </Button>
      }
    >
      {wall ? 'Am Wandtablet nur nach PIN-Bestätigung.' : null}
    </Empty>
  );
}

// ---------------------------------------------------------------- Übersicht

function Overview() {
  const { person, members } = useSession();
  const nav = useNavigate();
  const sum = useSummary();
  const bal = useBalance();
  const cats = useCategories();
  const txs = useTxList();
  const receipts = useReceipts();
  const [settle, setSettle] = useState(false);
  const [newTx, setNewTx] = useState<TxPreset | null>(null);
  const [open, setOpen] = useState<Tx | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const owes = bal.data?.owes ?? sum.data?.owes ?? null;
  const openReceipts = (receipts.data ?? []).filter((r) => r.status !== 'booked');
  const s = sum.data;
  const monthName = s?.month ? MONTHS_LONG[Number(s.month.slice(5, 7)) - 1] : '';

  if (sum.error && !sum.data) return <ErrorBox error={sum.error} retry={() => void sum.refetch()} />;

  return (
    <div className="fin-grid">
      <div className="card balance-card">
        {bal.isLoading && !owes ? (
          <Skeleton rows={2} />
        ) : members.length < 2 ? (
          <div className="col" style={{ gap: 4 }}>
            <div className="small muted">Saldo</div>
            <div className="strong">Sobald die zweite Person dabei ist, steht hier, wer wem etwas schuldet.</div>
          </div>
        ) : owes ? (
          <>
            <div className="row" style={{ gap: 10 }}>
              <Avatar person={person(owes.from)} size="big" />
              <Icon name="arrow-right" size={22} className="muted" />
              <Avatar person={person(owes.to)} size="big" />
            </div>
            <div className="balance-text">
              <span>{person(owes.from)?.name}</span> schuldet <span>{person(owes.to)?.name}</span>
            </div>
            <div className="balance-amount">{money(owes.amount)}</div>
            <Button variant="primary" icon="hand-coins" onClick={() => setSettle(true)}>
              Ausgleichen
            </Button>
          </>
        ) : (
          <>
            <div className="balance-even">
              <Icon name="check-circle" size={34} />
            </div>
            <div className="balance-text">Ihr seid quitt</div>
            <div className="small muted">Niemand schuldet etwas.</div>
          </>
        )}
        {(bal.data?.settlements.length ?? 0) > 0 && (
          <details className="more" style={{ width: '100%' }}>
            <summary>
              <Icon name="chevron-right" size={16} /> Letzte Ausgleiche
            </summary>
            {bal.data!.settlements.slice(0, 5).map((t) => (
              <div key={t.id} className="row small" style={{ padding: '4px 0' }}>
                {fmtDate(t.date, { short: true })} · {person(Object.keys(t.paid)[0])?.name} → {person(Object.keys(t.shares)[0])?.name}
                <span className="spacer" />
                {money(t.amount)}
              </div>
            ))}
          </details>
        )}
      </div>

      <div className="card col" style={{ gap: 12 }}>
        <button type="button" className="row stat-link" onClick={() => nav('/finanzen/auswertung')} aria-label="Zur Auswertung">
          <div className="grow">
            <div className="small muted">Ausgaben im {monthName}</div>
            <div className="stat-num">{s?.spent !== undefined ? money(s.spent) : '–'}</div>
          </div>
          <Icon name="chevron-right" className="muted" />
        </button>
        {(s?.budgets ?? []).map((b) => (
          <div key={b.categoryId} className="col" style={{ gap: 4 }}>
            <div className="row small">
              <span className="pdot" style={{ '--pc': b.color } as CSSProperties} />
              <span className="grow">{b.name}</span>
              <span className={b.spent > b.budget ? 'strong' : 'muted'} style={b.spent > b.budget ? { color: 'var(--danger)' } : undefined}>
                {money(b.spent)} / {money(b.budget)}
              </span>
            </div>
            <Progress value={b.spent} max={b.budget} color={b.color} over={b.spent > b.budget} />
          </div>
        ))}
      </div>

      <div className="card col" style={{ gap: 10 }}>
        <div className="qa-tiles">
          <Button variant="primary" icon="plus" className="qa-tile" onClick={() => setNewTx({ kind: 'expense' })}>
            Ausgabe
          </Button>
          <Button icon="trending-up" className="qa-tile" onClick={() => setNewTx({ kind: 'income' })}>
            Einnahme
          </Button>
          <ReceiptButtons compact onUploaded={setReceipt} />
        </div>
        {openReceipts.length > 0 && (
          <button type="button" className="banner" onClick={() => nav('/finanzen/belege')} style={{ cursor: 'pointer', textAlign: 'left' }}>
            <Icon name="receipt" size={18} />
            <span className="grow">
              {openReceipts.length} {openReceipts.length === 1 ? 'Beleg wartet' : 'Belege warten'} auf Prüfung
            </span>
            <Icon name="chevron-right" size={16} />
          </button>
        )}
      </div>

      <div className="card fin-recent">
        <h3 style={{ marginBottom: 6 }}>Zuletzt</h3>
        {txs.isLoading && <Skeleton rows={4} />}
        {txs.data && txs.data.length === 0 && <div className="small muted">Noch keine Buchungen</div>}
        {(txs.data ?? []).slice(0, 8).map((t) => (
          <TxRow key={t.id} t={t} cats={cats.data} onOpen={setOpen} />
        ))}
      </div>

      {settle && owes && <SettleSheet from={owes.from} to={owes.to} amount={owes.amount} onClose={() => setSettle(false)} />}
      {newTx && <TxSheet preset={newTx} onClose={() => setNewTx(null)} />}
      {open && <TxSheet tx={open} onClose={() => setOpen(null)} />}
      {receipt && <ReceiptSheet receipt={receipt} onClose={() => setReceipt(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Buchungen

type KindFilter = 'all' | Tx['kind'] | 'mine';

function TxPage() {
  const { acting } = useSession();
  const txs = useTxList();
  const cats = useCategories();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const [cat, setCat] = useState<string | null>(null);
  const [open, setOpen] = useState<Tx | null>(null);
  const [newTx, setNewTx] = useState(false);
  const catObj = (cats.data ?? []).find((c) => c.id === cat);

  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const list = (txs.data ?? []).filter(
      (t) =>
        (kind === 'all' || (kind === 'mine' ? t.visibility === 'private' || Object.keys(t.paid).includes(acting ?? '') : t.kind === kind)) &&
        (!cat || t.categoryId === cat) &&
        (!needle || `${t.description} ${t.merchant ?? ''} ${t.note ?? ''} ${(t.amount / 100).toFixed(2).replace('.', ',')}`.toLowerCase().includes(needle)),
    );
    const m = new Map<string, Tx[]>();
    for (const t of list) {
      const k = t.date.slice(0, 7);
      m.set(k, [...(m.get(k) ?? []), t]);
    }
    return [...m.entries()];
  }, [txs.data, search, kind, cat, acting]);

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="quick-add">
        <Icon name="search" className="muted" />
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Suchen (Text oder Betrag)" aria-label="Buchungen durchsuchen" />
        <IconButton icon="plus" label="Buchung" variant="accent" size="small" onClick={() => setNewTx(true)} />
      </div>
      <div className="filter-bar">
        {(cats.data?.length ?? 0) > 0 && (
          <label className={`chip chip-select${cat ? ' on' : ''}`}>
            {catObj ? <span className="pdot" style={{ '--pc': catObj.color } as CSSProperties} /> : <Icon name="filter" size={14} />}
            <span>{catObj?.name ?? 'Kategorie'}</span>
            <select value={cat ?? ''} onChange={(e) => setCat(e.target.value || null)} aria-label="Kategorie">
              <option value="">Alle Kategorien</option>
              {(cats.data ?? [])
                .filter((c) => c.active)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        {(
          [
            ['all', 'Alle'],
            ['expense', 'Ausgaben'],
            ['income', 'Einnahmen'],
            ['refund', 'Erstattungen'],
            ['settlement', 'Ausgleiche'],
            ['mine', 'Von mir bezahlt'],
          ] as Array<[KindFilter, string]>
        ).map(([v, l]) => (
          <button key={v} type="button" className="chip" aria-pressed={kind === v} onClick={() => setKind(kind === v ? 'all' : v)}>
            {l}
          </button>
        ))}
      </div>
      {txs.isLoading && <Skeleton rows={6} />}
      {txs.error && <ErrorBox error={txs.error} retry={() => void txs.refetch()} />}
      {txs.data && groups.length === 0 && <Empty icon="wallet" title={search || kind !== 'all' || cat ? 'Nichts gefunden' : 'Noch keine Buchungen'} />}
      {groups.map(([month, list]) => {
        const spent = list.reduce((s, t) => s + (t.status === 'cancelled' ? 0 : t.kind === 'expense' ? t.amount : t.kind === 'refund' ? -t.amount : 0), 0);
        return (
          <section key={month}>
            <div className="row section-title">
              <span className="grow">
                {MONTHS_LONG[Number(month.slice(5, 7)) - 1]} {month.slice(0, 4)}
              </span>
              <span className="small muted">{money(spent)}</span>
            </div>
            <div className="card tx-list">
              {list.map((t) => (
                <TxRow key={t.id} t={t} cats={cats.data} onOpen={setOpen} />
              ))}
            </div>
          </section>
        );
      })}
      {open && <TxSheet tx={open} onClose={() => setOpen(null)} />}
      {newTx && <TxSheet onClose={() => setNewTx(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Planen

function PlanPage() {
  const [tab, setTab] = useState<'fix' | 'budget' | 'goals'>(() => (sessionStorage.getItem('zw.fin.plan') as 'fix') || 'fix');
  return (
    <div className="col" style={{ gap: 14 }}>
      <Segmented<'fix' | 'budget' | 'goals'>
        value={tab}
        onChange={(v) => (sessionStorage.setItem('zw.fin.plan', v), setTab(v))}
        options={[
          { value: 'fix', label: 'Fixkosten', icon: 'repeat' },
          { value: 'budget', label: 'Budgets', icon: 'pie' },
          { value: 'goals', label: 'Sparziele', icon: 'piggy-bank' },
        ]}
      />
      {tab === 'fix' && <RecurringList />}
      {tab === 'budget' && <Budgets />}
      {tab === 'goals' && <Goals />}
    </div>
  );
}

export { KIND_LABEL };
