/** Finanzen: Übersicht (Einnahmen, Ausgaben, Bilanz, Verlauf, Kategorien), Buchungen, Planung, Belege. */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import type { Receipt, Tx } from '@shared/types';
import { MONTHS_LONG, fmtDate } from '@shared/dates';
import { askForPin } from '../../lib/actions';
import { qc } from '../../lib/query';
import { api, errorText } from '../../lib/api';
import { toastError } from '../../lib/toast';
import { useSession } from '../../lib/session';
import { money } from '../../lib/format';
import { PageHead } from '../../shell/Shell';
import { OfficeHub } from '../office/Office';
import { useHidden } from '../../lib/hidden';
import { Icon } from '../../ui/icons';
import { Button, Empty, ErrorBox, IconButton, Segmented, Skeleton } from '../../ui/kit';
import { KIND_LABEL, useCategories, useTxList, useFinVisible } from './fin';
import { TxRow, TxSheet, type TxPreset } from './TxSheet';
import { ReceiptSheet, Receipts, useReceiptUpload } from './Receipts';
import { Fab } from '../../ui/Fab';
import { Budgets, Goals, RecurringList } from './Plan';
import { FinOverview } from './Overview';

export default function Finance() {
  const visible = useFinVisible();
  const { pathname } = useLocation();
  const plan = pathname.startsWith('/finanzen/planen');
  const receipts = pathname.startsWith('/finanzen/belege');
  const hidden = useHidden();
  const { isWall } = useSession();
  useEffect(() => {
    // Beim Sperren am Wandtablet keine Beträge im Speicher lassen
    if (!visible) qc.removeQueries({ queryKey: ['finance'] });
  }, [visible]);

  return (
    <>
      <PageHead title="Büro" tabs={<OfficeHub />} />
      {visible && (
            <nav className="chips scroll fin-nav" aria-label="Finanzen">
              <NavLink to="/finanzen" end className={({ isActive }) => `chip${isActive ? ' on' : ''}`}>
                Übersicht
              </NavLink>
              <NavLink to="/finanzen/buchungen" className={({ isActive }) => `chip${isActive ? ' on' : ''}`}>
                Buchungen
              </NavLink>
              {(!hidden('finance.plan') || plan) && (
                <NavLink to="/finanzen/planen" className={({ isActive }) => `chip${isActive ? ' on' : ''}`}>
                  Planen
                </NavLink>
              )}
              {(!hidden('finance.receipts') || receipts) && (
                <NavLink to="/finanzen/belege" className={({ isActive }) => `chip${isActive ? ' on' : ''}`}>
                  Belege
                </NavLink>
              )}
            </nav>
      )}
      {!visible ? (
        <Locked wall={isWall} />
      ) : (
        <>
          <Routes>
            <Route index element={<FinOverview />} />
            <Route path="buchungen" element={<TxPage />} />
            <Route path="belege" element={<Receipts />} />
            <Route path="planen" element={<PlanPage />} />
            <Route path="auswertung" element={<Navigate to="/finanzen" replace />} />
          </Routes>
          {/* Planen hat ein eigenes Plus (Fixkosten, Kategorie, Sparziel) */}
          {!plan && <FinFab />}
        </>
      )}
    </>
  );
}

/** Plus unten rechts: Ausgabe, Einnahme oder Beleg fotografieren */
function FinFab() {
  const [preset, setPreset] = useState<TxPreset | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const cam = useRef<HTMLInputElement>(null);
  const { upload } = useReceiptUpload(setReceipt);
  const hidden = useHidden();
  return (
    <>
      <Fab
        label="Buchen"
        actions={[
          { label: 'Beleg fotografieren', icon: 'camera', onClick: () => cam.current?.click(), hidden: hidden('finance.receipts') },
          { label: 'Einnahme', icon: 'plus', onClick: () => setPreset({ kind: 'income' }) },
          { label: 'Ausgabe', icon: 'minus', onClick: () => setPreset({ kind: 'expense' }) },
        ]}
      />
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => (void upload(e.target.files?.[0]), (e.target.value = ''))} />
      {preset && <TxSheet preset={preset} onClose={() => setPreset(null)} />}
      {receipt && <ReceiptSheet receipt={receipt} onClose={() => setReceipt(null)} />}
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

// ---------------------------------------------------------------- Buchungen

type KindFilter = 'all' | Tx['kind'] | 'mine';

function TxPage() {
  const { acting } = useSession();
  const [params, setParams] = useSearchParams();
  const range = params.get('von') && params.get('bis') ? { from: params.get('von')!, to: params.get('bis')! } : null;
  const txs = useTxList(true, range?.from, range?.to);
  const cats = useCategories();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const [cat, setCat] = useState<string | null>(() => params.get('kat'));
  const [open, setOpen] = useState<Tx | null>(null);
  const catObj = (cats.data ?? []).find((c) => c.id === cat);
  // Verknüpfung aus dem Chat: ?b=<id> öffnet die Buchung (auch außerhalb des gezeigten Zeitraums)
  const deepTx = params.get('b');
  useEffect(() => {
    if (!deepTx) return;
    void api<{ tx: Tx }>('GET', `/api/finance/tx/${encodeURIComponent(deepTx)}`)
      .then((r) => setOpen(r.tx))
      .catch((e) => toastError(errorText(e)));
    setParams(
      (p) => {
        p.delete('b');
        return p;
      },
      { replace: true },
    );
  }, [deepTx, setParams]);

  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const list = (txs.data ?? []).filter(
      (t) =>
        (kind === 'all' || (kind === 'mine' ? t.visibility === 'private' || Object.keys(t.paid).includes(acting ?? '') : t.kind === kind)) &&
        (!cat || (cat === 'none' ? !t.categoryId : t.categoryId === cat)) &&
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
      </div>
      {range && (
        <button type="button" className="chip on" style={{ justifySelf: 'start' }} onClick={() => setParams({}, { replace: true })}>
          {fmtDate(range.from, { short: true })} – {fmtDate(range.to, { short: true })} <Icon name="x" size={14} />
        </button>
      )}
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
    </div>
  );
}

// ---------------------------------------------------------------- Planen

function PlanPage() {
  const [params] = useSearchParams();
  const [tab, setTab] = useState<'fix' | 'budget' | 'goals'>(() => (params.get('ziel') ? 'goals' : (sessionStorage.getItem('zw.fin.plan') as 'fix') || 'fix'));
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
