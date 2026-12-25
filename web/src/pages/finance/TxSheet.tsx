/** Buchung anlegen/bearbeiten: Betrag, wer bezahlt hat, Aufteilung (Hälfte, Prozent, Beträge, Positionen, eine Person), Erstattung, Storno. */
import { useMemo, useState, type CSSProperties } from 'react';
import type { FinCategory, Person, Tx } from '@shared/types';
import { computeShares, sumValues, type Cents, type SplitSpec, type TxItem } from '@shared/money';
import { fmtDate } from '@shared/dates';
import { act } from '../../lib/actions';
import { fireworks } from '../../lib/fx';
import { uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { money, today } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Wizard } from '../../ui/Wizard';
import { Avatar, Button, Chips, Field, IconButton, Menu, MoneyInput, PersonPicker, Segmented, Sheet, Skeleton, ToggleRow, confirmDialog, NumInput } from '../../ui/kit';
import { ShareButton } from '../chat/share';
import { History } from '../../ui/History';
import { KIND_LABEL, useCategories } from './fin';

// ---------------------------------------------------------------- Listenzeile

export function TxRow({ t, cats, onOpen }: { t: Tx; cats?: FinCategory[]; onOpen: (t: Tx) => void }) {
  const { person, members } = useSession();
  const cat = cats?.find((c) => c.id === t.categoryId);
  const payers = Object.keys(t.paid);
  const sign = t.kind === 'income' || t.kind === 'refund' ? '+' : t.kind === 'settlement' ? '' : '−';
  const icon = t.kind === 'settlement' ? 'repeat' : t.kind === 'refund' ? 'undo' : (cat?.icon ?? (t.kind === 'income' ? 'trending-up' : 'receipt'));
  const color = t.kind === 'settlement' ? 'var(--muted)' : (cat?.color ?? 'var(--accent)');
  const to = t.kind === 'settlement' ? Object.keys(t.shares)[0] : null;
  return (
    <div className={`tx-row${t.status === 'cancelled' ? ' cancelled' : ''}`} role="button" tabIndex={0} onClick={() => onOpen(t)} onKeyDown={(e) => e.key === 'Enter' && onOpen(t)}>
      <span className="tx-ico" style={{ '--pc': color } as CSSProperties}>
        <Icon name={icon} size={18} />
      </span>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="strong ellipsis">
          {t.kind === 'settlement' ? `${person(payers[0])?.name ?? '?'} → ${person(to)?.name ?? '?'}` : t.description}
        </div>
        <div className="small muted row" style={{ gap: 6 }}>
          <span style={{ whiteSpace: 'nowrap', flex: 'none' }}>{fmtDate(t.date, { short: true })}</span>
          {t.kind !== 'expense' && <span style={{ whiteSpace: 'nowrap', flex: 'none' }}>· {KIND_LABEL[t.kind]}</span>}
          {cat && t.kind !== 'settlement' && <span className="ellipsis">· {cat.name}</span>}
          {t.receiptId && <Icon name="paperclip" size={13} />}
          {t.recurringId && <Icon name="repeat" size={13} />}
          {t.visibility === 'private' && <Icon name="lock" size={13} />}
          {t.status === 'cancelled' && <span className="badge warn">storniert</span>}
        </div>
      </div>
      {members.length > 1 && t.kind !== 'settlement' && (payers.length === 1 ? <Avatar person={person(payers[0])} size="small" title={`bezahlt von ${person(payers[0])?.name}`} /> : <Avatar both={[members[0], members[1]]} size="small" />)}
      <div className={`tx-amt${sign === '+' ? ' plus' : ''}`}>
        {sign}
        {money(t.amount)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Entwurf

export interface TxPreset {
  kind?: 'expense' | 'income' | 'refund';
  amount?: Cents | null;
  date?: string;
  description?: string;
  merchant?: string | null;
  categoryId?: string | null;
  receiptId?: string | null;
  refundOf?: string | null;
  items?: TxItem[];
}

type PayMode = string | 'both';

function initialSplit(members: string[], fin: { defaultSplit: 'equal' | 'percent'; defaultPercent: Record<string, number> | null; jointWeights: Record<string, number> | null }): SplitSpec {
  if (fin.defaultSplit === 'percent' && fin.defaultPercent) return { mode: 'percent', percent: { ...fin.defaultPercent } };
  return { mode: 'equal', jointWeights: fin.jointWeights ?? undefined, percent: Object.fromEntries(members.map((m) => [m, Math.round(100 / Math.max(1, members.length))])) };
}

export function TxSheet({ tx, preset, onClose, onSaved }: { tx?: Tx; preset?: TxPreset; onClose: () => void; onSaved?: () => void }) {
  const { me, members, acting, isWall } = useSession();
  const ids = members.map((m) => m.id);
  const cats = useCategories();
  const fin = me.household.finance;
  const editing = !!tx;
  const detail = useApi<{ tx: Tx; refunds: Tx[] }>(['finance', 'tx', 'one', tx?.id ?? ''], tx ? `/api/finance/tx/${tx.id}` : null);

  const [kind, setKind] = useState<'expense' | 'income' | 'refund'>((tx?.kind as 'expense' | 'income' | 'refund') ?? preset?.kind ?? 'expense');
  const [amount, setAmount] = useState<Cents | null>(tx?.amount ?? preset?.amount ?? null);
  const [description, setDescription] = useState(tx?.description ?? preset?.description ?? '');
  const [merchant, setMerchant] = useState(tx?.merchant ?? preset?.merchant ?? '');
  const [date, setDate] = useState(tx?.date ?? preset?.date ?? today());
  const [categoryId, setCategoryId] = useState<string | null>(tx?.categoryId ?? preset?.categoryId ?? null);
  const [payer, setPayer] = useState<PayMode>(() => {
    if (tx) return Object.keys(tx.paid).length > 1 ? 'both' : (Object.keys(tx.paid)[0] ?? acting ?? ids[0]);
    return acting ?? ids[0];
  });
  const [paid, setPaid] = useState<Record<string, Cents | null>>(() => (tx && Object.keys(tx.paid).length > 1 ? { ...tx.paid } : {}));
  const [split, setSplit] = useState<SplitSpec>(() => {
    if (tx) return { ...tx.split, percent: tx.split.percent ?? Object.fromEntries(ids.map((m) => [m, 50])) };
    if (preset?.items?.length) return { mode: 'items', items: preset.items };
    return initialSplit(ids, fin);
  });
  const [inherit, setInherit] = useState(!tx && (preset?.kind === 'refund' || kind === 'refund'));
  const [priv, setPriv] = useState(tx?.visibility === 'private');
  const [note, setNote] = useState(tx?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [refundFor, setRefundFor] = useState<Tx | null>(null);

  const catOptions = (cats.data ?? []).filter((c) => c.active && c.kind === (kind === 'income' ? 'income' : 'expense'));
  const total = amount ?? 0;
  const multi = members.length > 1 && !priv;

  const preview = useMemo(() => (total > 0 && multi && !inherit ? computeShares(total, cleanSplit(split), ids) : null), [total, split, multi, inherit, ids]);
  const paidSum = sumValues(Object.fromEntries(Object.entries(paid).map(([k, v]) => [k, v ?? 0])));

  const save = async () => {
    setErr(null);
    if (!amount || amount <= 0) return setErr('Betrag fehlt');
    if (!description.trim() && !merchant.trim()) return setErr('Wofür? Bitte kurz beschreiben');
    if (payer === 'both' && paidSum !== amount) return setErr(`„Bezahlt“ ergibt ${money(paidSum)}, Betrag ist ${money(amount)}`);
    if (preview?.error) return setErr(preview.error);
    const body: Record<string, unknown> = {
      date,
      amount,
      categoryId,
      description: description.trim() || merchant.trim(),
      merchant: merchant.trim() || null,
      visibility: priv ? 'private' : 'shared',
      note: note.trim() || null,
    };
    if (!priv) {
      if (payer === 'both') body.paid = Object.fromEntries(Object.entries(paid).filter(([, v]) => v));
      else body.payer = payer;
      if (!inherit && members.length > 1) body.split = cleanSplit(split);
    } else body.payer = acting ?? undefined;
    setBusy(true);
    const r = editing
      ? await act('PATCH', `/api/finance/tx/${tx!.id}`, { ...body, baseVersion: tx!.version }, { closes: true, topics: ['finance'], label: 'Buchung ändern', ok: 'Gespeichert', queue: true })
      : await act(
          'POST',
          '/api/finance/tx',
          { ...body, id: uuid(), kind, receiptId: preset?.receiptId ?? null, refundOf: preset?.refundOf ?? null },
          { closes: true, topics: ['finance'], label: KIND_LABEL[kind], ok: `${KIND_LABEL[kind]} gespeichert`, queue: true },
        );
    setBusy(false);
    if (r.ok || ('queued' in r && r.queued)) (onSaved ?? onClose)();
  };

  const cur = detail.data?.tx ?? tx;
  const cancel = (cancelled: boolean) =>
    act('POST', `/api/finance/tx/${tx!.id}/cancel`, { cancelled }, { topics: ['finance'], label: cancelled ? 'Stornieren' : 'Storno aufheben', ok: cancelled ? 'Storniert – zählt nicht mehr' : 'Storno aufgehoben' });
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Buchung löschen?', text: 'Stornieren lässt sie sichtbar, Löschen entfernt sie aus allen Summen.', ok: 'Löschen', danger: true }))) return;
    const r = await act('DELETE', `/api/finance/tx/${tx!.id}`, undefined, {
      closes: true, topics: ['finance'],
      label: 'Buchung löschen',
      ok: 'Gelöscht',
      undo: () => void act('POST', `/api/finance/tx/${tx!.id}/restore`, {}, { topics: ['finance'], label: 'Wiederherstellen', ok: 'Wiederhergestellt' }),
    });
    if (r.ok) onClose();
  };

  if (refundFor) return <TxSheet preset={{ kind: 'refund', refundOf: refundFor.id, description: `Erstattung: ${refundFor.description}`, merchant: refundFor.merchant, categoryId: refundFor.categoryId }} onClose={onClose} />;

  const whoVisible = multi || (!!acting && (!editing || tx!.visibility === 'private' || tx!.ownerId === acting || !tx!.ownerId));
  const payOk = payer !== 'both' || paidSum === (amount ?? 0);
  const isIncome = kind === 'income';
  const typeLabel = editing ? KIND_LABEL[tx!.kind] : kind === 'refund' ? 'Erstattung' : isIncome ? 'Neue Einnahme' : 'Neue Ausgabe';

  return (
    <Wizard
      title={editing ? `${typeLabel} bearbeiten` : typeLabel}
      editing={editing}
      busy={busy}
      error={err}
      onClose={onClose}
      onFinish={() => void save()}
      finishLabel={editing ? 'Speichern' : isIncome ? 'Einnahme speichern' : 'Ausgabe speichern'}
      menu={
        editing ? (
          <>
          {tx!.visibility !== 'private' && <ShareButton type="tx" id={tx!.id} />}
          <Menu
            size="small"
            items={[
              { label: 'Erstattung erfassen', icon: 'undo', onClick: () => setRefundFor(tx!), hidden: tx!.kind !== 'expense' || tx!.status === 'cancelled' },
              { label: cur?.status === 'cancelled' ? 'Storno aufheben' : 'Stornieren', icon: 'x-circle', onClick: () => void cancel(cur?.status !== 'cancelled').then((r) => r.ok && onClose()) },
              { label: 'Löschen', icon: 'trash-2', danger: true, onClick: () => void remove() },
            ]}
          />
          </>
        ) : undefined
      }
      steps={[
        {
          key: 'amount',
          label: 'Betrag',
          title: isIncome ? 'Wie viel kam rein?' : kind === 'refund' ? 'Wie viel kam zurück?' : 'Wie viel wurde ausgegeben?',
          valid: !!amount && amount > 0 && !!(description.trim() || merchant.trim()),
          content: (
            <>
              {!editing && kind !== 'refund' && (
                <Segmented
                  full
                  label="Art"
                  value={kind === 'income' ? 'income' : 'expense'}
                  onChange={(k) => (setKind(k), setCategoryId(null))}
                  options={[
                    { value: 'expense', label: 'Ausgabe', icon: 'minus' },
                    { value: 'income', label: 'Einnahme', icon: 'plus' },
                  ]}
                />
              )}
              {cur?.status === 'cancelled' && <div className="banner warn">Storniert – zählt nicht mehr in den Summen.</div>}
              <MoneyInput value={amount} onChange={setAmount} big autoFocus={!editing && !preset?.amount} />
              <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={isIncome ? 'Wofür? z. B. Gehalt' : 'Wofür? z. B. Wocheneinkauf'} aria-label="Wofür" maxLength={160} />
            </>
          ),
        },
        {
          key: 'cat',
          label: 'Kategorie',
          title: isIncome ? 'Was für eine Einnahme?' : 'In welche Kategorie?',
          content: (
            <>
              {catOptions.length > 0 ? (
                <Chips value={categoryId} onChange={(v) => setCategoryId(categoryId === v ? null : v)} options={catOptions.map((c) => ({ value: c.id, label: c.name, icon: c.icon, color: c.color }))} />
              ) : (
                <div className="small muted">Noch keine Kategorien – unter Planen anlegen.</div>
              )}
              <div className="grid-2">
                <Field label="Datum">
                  <input className="input" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
                </Field>
                <Field label={isIncome ? 'Von' : 'Händler'}>
                  <input className="input" value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="optional" maxLength={120} />
                </Field>
              </div>
            </>
          ),
        },
        {
          key: 'who',
          label: 'Wer',
          title: isIncome ? 'Wer hat es bekommen?' : 'Wer hat bezahlt?',
          hidden: !whoVisible,
          valid: payOk && !preview?.error,
          content: (
            <>
              {multi && (
                <>
                  <PersonPicker
                    members={members}
                    value={payer}
                    allowNone={false}
                    onChange={(v) => {
                      setPayer(v as PayMode);
                      if (v === 'both' && amount) {
                        const half = Math.floor(amount / 2);
                        setPaid({ [ids[0]]: amount - half, [ids[1]]: half });
                      }
                    }}
                  />
                  {payer === 'both' && (
                    <div className="grid-2">
                      {members.map((m) => (
                        <Field key={m.id} label={`${m.name} hat bezahlt`}>
                          <MoneyInput value={paid[m.id] ?? null} onChange={(c) => setPaid((p) => ({ ...p, [m.id]: c }))} />
                        </Field>
                      ))}
                      {amount !== null && paidSum !== amount && <div className="small" style={{ color: 'var(--warn)' }}>Summe {money(paidSum)} – es fehlen {money(amount - paidSum)}</div>}
                    </div>
                  )}
                  {kind === 'refund' && !editing && <ToggleRow label="Wie die ursprüngliche Ausgabe aufteilen" checked={inherit} onChange={setInherit} />}
                  {!inherit && <SplitEditor split={split} onChange={setSplit} members={members} total={total} income={isIncome} onSetTotal={(c) => setAmount(c)} />}
                  {preview && !preview.error && (
                    <div className="split-preview">
                      {members.map((m) => (
                        <span key={m.id} className="row" style={{ gap: 6 }}>
                          <Avatar person={m} size="small" /> {m.name.split(' ')[0]} trägt <strong>{money(preview.shares[m.id] ?? 0)}</strong>
                        </span>
                      ))}
                    </div>
                  )}
                  {preview?.error && <div className="small" style={{ color: 'var(--danger)' }}>{preview.error}</div>}
                </>
              )}
              {acting && (!editing || tx!.visibility === 'private' || tx!.ownerId === acting || !tx!.ownerId) && (
                <ToggleRow label="Privat" icon="lock" sub={priv ? 'nur für dich sichtbar' : undefined} checked={priv} onChange={setPriv} disabled={isWall && !acting} />
              )}
            </>
          ),
        },
        {
          key: 'more',
          label: 'Notiz',
          title: 'Noch etwas dazu?',
          content: (
            <>
              <Field label="Notiz">
                <textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
              </Field>
              {cur?.receiptId && (
                <div className="small muted row">
                  <Icon name="paperclip" size={14} /> Beleg verknüpft (unter Belege)
                </div>
              )}
              {editing && detail.data && detail.data.refunds.length > 0 && (
                <Field label="Erstattungen">
                  {detail.data.refunds.map((r) => (
                    <div key={r.id} className="row small">
                      <Icon name="undo" size={14} /> {fmtDate(r.date, { short: true })} · {r.description}
                      <span className="spacer" />+{money(r.amount)}
                    </div>
                  ))}
                </Field>
              )}
              {editing && detail.isLoading && <Skeleton rows={1} />}
              {editing && <History type="finance" id={tx!.id} />}
            </>
          ),
        },
      ]}
    />
  );
}

/** Nur die Felder senden, die zum gewählten Modus gehören */
function cleanSplit(s: SplitSpec): SplitSpec {
  switch (s.mode) {
    case 'equal':
      return { mode: 'equal', ...(s.jointWeights ? { jointWeights: s.jointWeights } : {}) };
    case 'percent':
      return { mode: 'percent', percent: s.percent ?? {} };
    case 'amount':
      return { mode: 'amount', amounts: s.amounts ?? {} };
    case 'person':
      return { mode: 'person', person: s.person };
    case 'items':
      return { mode: 'items', items: (s.items ?? []).filter((i) => i.name.trim() && i.amount !== 0), ...(s.jointWeights ? { jointWeights: s.jointWeights } : {}) };
  }
}

// ---------------------------------------------------------------- Aufteilung

export function SplitEditor({
  split,
  onChange,
  members,
  total,
  income,
  onSetTotal,
}: {
  split: SplitSpec;
  onChange: (s: SplitSpec) => void;
  members: Person[];
  total: Cents;
  income?: boolean;
  onSetTotal?: (c: Cents) => void;
}) {
  const ids = members.map((m) => m.id);
  const set = (p: Partial<SplitSpec>) => onChange({ ...split, ...p });
  const pct = split.percent ?? Object.fromEntries(ids.map((m) => [m, 50]));
  const amounts = split.amounts ?? {};
  const items = split.items ?? [];
  const itemsTotal = items.reduce((s, i) => s + (i.amount || 0), 0);
  const pctSum = ids.reduce((s, m) => s + (pct[m] ?? 0), 0);
  const amtSum = ids.reduce((s, m) => s + (amounts[m] ?? 0), 0);

  return (
    <Field label={income ? 'Gehört' : 'Aufteilung'}>
      <Segmented<SplitSpec['mode']>
        value={split.mode}
        onChange={(mode) => {
          if (mode === 'items' && !items.length) set({ mode, items: [{ id: uuid(), name: '', amount: 0, alloc: { mode: 'joint' } }] });
          else if (mode === 'person' && !split.person) set({ mode, person: ids[0] });
          else if (mode === 'amount' && !split.amounts) {
            const half = Math.floor(total / 2);
            set({ mode, amounts: { [ids[0]]: total - half, [ids[1]]: half } });
          } else set({ mode });
        }}
        options={[
          { value: 'equal', label: 'Hälfte' },
          { value: 'percent', label: '%' },
          { value: 'amount', label: '€' },
          { value: 'items', label: 'Positionen' },
          { value: 'person', label: 'Eine Person' },
        ]}
      />
      {split.mode === 'percent' && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={pct[ids[0]] ?? 50}
            onChange={(e) => {
              const a = Number(e.target.value);
              set({ percent: { [ids[0]]: a, [ids[1]]: 100 - a } });
            }}
            aria-label="Verhältnis"
          />
          <div className="grid-2">
            {members.map((m, i) => (
              <label key={m.id} className="row small" style={{ gap: 6 }}>
                <Avatar person={m} size="small" />
                <NumInput
                  decimals
                  min={0}
                  max={100}
                  value={pct[m.id] ?? 0}
                  onChange={(n) => {
                    if (n === null) return;
                    const v = n;
                    set({ percent: { ...pct, [m.id]: v, ...(ids.length === 2 ? { [ids[1 - i]]: Math.round((100 - v) * 100) / 100 } : {}) } });
                  }}
                  style={{ maxWidth: 90 }}
                />
                %
              </label>
            ))}
          </div>
          {Math.abs(pctSum - 100) > 0.001 && <div className="small" style={{ color: 'var(--danger)' }}>Summe {pctSum} % statt 100 %</div>}
        </div>
      )}
      {split.mode === 'amount' && (
        <div className="grid-2" style={{ marginTop: 8 }}>
          {members.map((m) => (
            <Field key={m.id} label={m.name}>
              <MoneyInput value={amounts[m.id] ?? null} onChange={(c) => set({ amounts: { ...amounts, [m.id]: c ?? 0 } })} />
            </Field>
          ))}
          {amtSum !== total && <div className="small" style={{ color: 'var(--warn)' }}>{amtSum < total ? `Noch ${money(total - amtSum)} offen` : `${money(amtSum - total)} zu viel`}</div>}
        </div>
      )}
      {split.mode === 'person' && (
        <div style={{ marginTop: 8 }}>
          <PersonPicker members={members} value={split.person ?? null} allowBoth={false} allowNone={false} onChange={(v) => set({ person: v as string })} />
        </div>
      )}
      {split.mode === 'items' && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          {items.map((it, i) => (
            <div key={it.id} className={`item-row${it.uncertain ? ' uncertain' : ''}`}>
              <input
                className="input"
                value={it.name}
                placeholder="Position"
                onChange={(e) => set({ items: items.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
              />
              <div style={{ width: 110 }}>
                <MoneyInput allowNegative value={it.amount || null} onChange={(c) => set({ items: items.map((x, j) => (j === i ? { ...x, amount: c ?? 0, uncertain: false } : x)) })} />
              </div>
              <div className="chips" style={{ flexWrap: 'nowrap' }}>
                <button type="button" className="chip" aria-pressed={it.alloc.mode === 'joint'} onClick={() => set({ items: items.map((x, j) => (j === i ? { ...x, alloc: { mode: 'joint' } } : x)) })}>
                  Gem.
                </button>
                {members.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="chip"
                    aria-pressed={it.alloc.mode === 'person' && it.alloc.uid === m.id}
                    onClick={() => set({ items: items.map((x, j) => (j === i ? { ...x, alloc: { mode: 'person', uid: m.id } } : x)) })}
                    title={m.name}
                  >
                    <Avatar person={m} size="small" />
                  </button>
                ))}
              </div>
              <IconButton icon="x" label="Position entfernen" size="small" onClick={() => set({ items: items.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <div className="row wrap">
            <Button size="small" icon="plus" onClick={() => set({ items: [...items, { id: uuid(), name: '', amount: 0, alloc: { mode: 'joint' } }] })}>
              Position
            </Button>
            <span className="spacer" />
            <span className={`small${itemsTotal !== total ? ' strong' : ' muted'}`} style={itemsTotal !== total ? { color: 'var(--warn)' } : undefined}>
              Positionen {money(itemsTotal)}
              {itemsTotal !== total && total > 0 && ` · Differenz ${money(total - itemsTotal)}`}
            </span>
            {itemsTotal !== total && itemsTotal > 0 && onSetTotal && (
              <Button size="small" variant="ghost" onClick={() => onSetTotal(itemsTotal)}>
                Als Betrag
              </Button>
            )}
          </div>
        </div>
      )}
    </Field>
  );
}

// ---------------------------------------------------------------- Ausgleich

export function SettleSheet({ from, to, amount, onClose }: { from: string; to: string; amount: Cents; onClose: () => void }) {
  const { members, person } = useSession();
  const [payer, setPayer] = useState(from);
  const [value, setValue] = useState<Cents | null>(amount);
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const receiver = members.find((m) => m.id !== payer)?.id ?? to;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Ausgleichen"
      footer={
        <Button
          variant="primary"
          block
          size="big"
          loading={busy}
          disabled={!value}
          onClick={async () => {
            setBusy(true);
            const r = await act(
              'POST',
              '/api/finance/tx',
              { id: uuid(), kind: 'settlement', amount: value, date, payer, to: receiver, description: 'Ausgleich', note: note.trim() || null },
              { closes: true, topics: ['finance'], label: 'Ausgleich', ok: 'Ausgleich gebucht', queue: true },
            );
            setBusy(false);
            if (r.ok || ('queued' in r && r.queued)) {
              onClose();
              setTimeout(() => fireworks(), 200);
            }
          }}
        >
          {person(payer)?.name} zahlt {value ? money(value) : '…'} an {person(receiver)?.name}
        </Button>
      }
    >
      <Field label="Wer zahlt?">
        <PersonPicker members={members} value={payer} allowBoth={false} allowNone={false} onChange={(v) => setPayer(v as string)} />
      </Field>
      <Field label="Betrag">
        <MoneyInput value={value} onChange={setValue} big />
      </Field>
      {value !== null && value !== amount && payer === from && <div className="small muted">Offen sind {money(amount)} – ein Teilbetrag ist möglich.</div>}
      <div className="grid-2">
        <Field label="Datum">
          <input className="input" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </Field>
        <Field label="Notiz">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="z. B. PayPal" />
        </Field>
      </div>
    </Sheet>
  );
}
