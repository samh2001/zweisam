/** Planung: Fixkosten (wiederkehrende Buchungen), Kategorien mit Budgets, Sparziele. */
import { useState, type CSSProperties } from 'react';
import type { FinCategory, Goal, Recurring } from '@shared/types';
import type { Rule } from '@shared/recurrence';
import { describeRule } from '@shared/recurrence';
import type { Cents, SplitSpec } from '@shared/money';
import { fmtDate } from '@shared/dates';
import { act } from '../../lib/actions';
import { uuid } from '../../lib/api';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { money, today } from '../../lib/format';
import { Wizard } from '../../ui/Wizard';
import { BudgetCard } from './Budget';
import { Icon, PICKABLE } from '../../ui/icons';
import { Avatar, Button, COLORS, Chips, Empty, Field, IconButton, IconPick, MoneyInput, PersonPicker, Progress, Segmented, Sheet, Skeleton, Swatches, ToggleRow, confirmDialog } from '../../ui/kit';
import { useOpenParam } from '../../lib/deeplink';
import { ShareButton } from '../chat/share';
import { RuleEditor } from '../../ui/RuleEditor';
import { Fab } from '../../ui/Fab';
import { SplitEditor } from './TxSheet';
import { useCategories, useGoals, useRecurring, useSummary, type GoalEntry } from './fin';

// ---------------------------------------------------------------- Fixkosten

export function RecurringList() {
  const q = useRecurring();
  const cats = useCategories();
  const { person } = useSession();
  const [edit, setEdit] = useState<Recurring | 'new' | null>(null);
  const list = q.data ?? [];
  const monthly = list
    .filter((r) => r.active && r.kind === 'expense')
    .reduce((s, r) => s + perMonth(r), 0);
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row">
        {monthly > 0 && <div className="small muted">ca. {money(Math.round(monthly))} pro Monat</div>}
      </div>
      <Fab label="Neue Fixkosten" onClick={() => setEdit('new')} />
      {q.isLoading && <Skeleton rows={3} />}
      {q.data && list.length === 0 && (
        <Empty icon="repeat" title="Keine Fixkosten">
          Miete, Strom, Abos – werden automatisch gebucht.
        </Empty>
      )}
      {list.map((r) => {
        const cat = cats.data?.find((c) => c.id === r.categoryId);
        return (
          <div key={r.id} className={`tx-row${r.active ? '' : ' cancelled'}`} role="button" tabIndex={0} onClick={() => setEdit(r)} onKeyDown={(e) => e.key === 'Enter' && setEdit(r)}>
            <span className="tx-ico" style={{ '--pc': cat?.color ?? 'var(--accent)' } as CSSProperties}>
              <Icon name={cat?.icon ?? 'repeat'} size={18} />
            </span>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="strong ellipsis">{r.name}</div>
              <div className="small muted">
                {describeRule(r.rule)}
                {r.active && r.nextDate ? ` · nächste ${fmtDate(r.nextDate, { short: true })}` : r.active ? '' : ' · pausiert'}
              </div>
            </div>
            {r.payer && <Avatar person={person(r.payer)} size="small" />}
            <div className={`tx-amt${r.kind === 'income' ? ' plus' : ''}`}>
              {r.kind === 'income' ? '+' : '−'}
              {money(r.amount)}
            </div>
          </div>
        );
      })}
      {edit && <RecurringSheet rec={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function perMonth(r: Recurring): number {
  const n = r.rule.interval || 1;
  switch (r.rule.freq) {
    case 'day':
      return (r.amount * 30.4) / n;
    case 'week':
      return (r.amount * 4.35 * Math.max(1, r.rule.weekdays?.length ?? 1)) / n;
    case 'month':
      return r.amount / n;
    case 'year':
      return r.amount / (12 * n);
    default:
      return 0;
  }
}

function RecurringSheet({ rec, onClose }: { rec: Recurring | null; onClose: () => void }) {
  const { members, acting, me } = useSession();
  const ids = members.map((m) => m.id);
  const cats = useCategories();
  const [name, setName] = useState(rec?.name ?? '');
  const [amount, setAmount] = useState<Cents | null>(rec?.amount ?? null);
  const [kind, setKind] = useState<'expense' | 'income'>(rec?.kind ?? 'expense');
  const [categoryId, setCategoryId] = useState<string | null>(rec?.categoryId ?? null);
  const [rule, setRule] = useState<Rule | null>(rec?.rule ?? { freq: 'month', interval: 1, start: today() } as Rule);
  const [payer, setPayer] = useState<string>(rec?.payer ?? acting ?? ids[0]);
  const [split, setSplit] = useState<SplitSpec>(rec?.split ?? (me.household.finance.defaultSplit === 'percent' && me.household.finance.defaultPercent ? { mode: 'percent', percent: me.household.finance.defaultPercent } : { mode: 'equal' }));
  const [active, setActive] = useState(rec?.active ?? true);
  const [note, setNote] = useState(rec?.note ?? '');
  const [busy, setBusy] = useState(false);
  const catOptions = (cats.data ?? []).filter((c) => c.active && c.kind === kind);

  const save = async () => {
    if (!name.trim() || !amount || !rule) return;
    const body = { name: name.trim(), amount, kind, categoryId, rule, payer, split, active, note: note.trim() || null };
    setBusy(true);
    const r = rec
      ? await act('PUT', `/api/finance/recurring/${rec.id}`, body, { closes: true, topics: ['finance'], label: 'Fixkosten', ok: 'Gespeichert' })
      : await act('POST', '/api/finance/recurring', { ...body, id: uuid() }, { closes: true, topics: ['finance'], label: 'Fixkosten', ok: 'Fixkosten angelegt' });
    setBusy(false);
    if (r.ok) onClose();
  };
  const removeRec = async () => {
    if (!rec) return;
    if (await confirmDialog({ title: 'Fixkosten löschen?', text: 'Bereits gebuchte Beträge bleiben erhalten.', ok: 'Löschen', danger: true }))
      void act('DELETE', `/api/finance/recurring/${rec.id}`, undefined, { closes: true, topics: ['finance'], label: 'Fixkosten löschen', ok: 'Gelöscht' }).then((r) => r.ok && onClose());
  };
  return (
    <Wizard
      title={rec ? 'Fixkosten bearbeiten' : 'Neue Fixkosten'}
      editing={!!rec}
      busy={busy}
      onClose={onClose}
      onFinish={() => void save()}
      onDelete={rec ? () => void removeRec() : undefined}
      finishLabel={rec ? 'Speichern' : 'Fixkosten anlegen'}
      steps={[
        {
          key: 'what',
          label: 'Was',
          title: 'Was kommt regelmäßig?',
          valid: !!name.trim() && !!amount,
          content: (
            <>
              <div className="wiz-tiles two">
                {(
                  [
                    ['expense', 'Ausgabe', 'minus'],
                    ['income', 'Einnahme', 'plus'],
                  ] as const
                ).map(([k, l, i]) => (
                  <button key={k} type="button" className="wiz-tile" aria-pressed={kind === k} onClick={() => (setKind(k), setCategoryId(null))}>
                    <Icon name={i} size={20} />
                    <span className="strong">{l}</span>
                  </button>
                ))}
              </div>
              <input className="input wiz-big" value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'income' ? 'z. B. Gehalt' : 'z. B. Miete'} aria-label="Name" maxLength={120} />
              <MoneyInput value={amount} onChange={setAmount} big />
            </>
          ),
        },
        {
          key: 'when',
          label: 'Wann',
          title: 'Wie oft?',
          valid: !!rule,
          content: (
            <>
              <RuleEditor value={rule} onChange={setRule} start={rule?.start ?? today()} />
              {catOptions.length > 0 && (
                <Field label="Kategorie">
                  <Chips value={categoryId} onChange={(v) => setCategoryId(categoryId === v ? null : v)} options={catOptions.map((c) => ({ value: c.id, label: c.name, icon: c.icon, color: c.color }))} />
                </Field>
              )}
            </>
          ),
        },
        {
          key: 'who',
          label: 'Wer',
          title: kind === 'income' ? 'An wen geht es?' : 'Wer bezahlt?',
          hidden: members.length < 2,
          content: (
            <>
              <PersonPicker members={members} value={payer} allowBoth={false} allowNone={false} onChange={(v) => setPayer(v as string)} />
              <SplitEditor split={split} onChange={setSplit} members={members} total={amount ?? 0} income={kind === 'income'} />
            </>
          ),
        },
        {
          key: 'more',
          label: 'Details',
          title: 'Noch etwas dazu?',
          content: (
            <>
              <ToggleRow label="Aktiv" checked={active} onChange={setActive} />
              <Field label="Notiz">
                <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional" />
              </Field>
            </>
          ),
        },
      ]}
    />
  );
}

// ---------------------------------------------------------------- Budgets & Kategorien

export function Budgets() {
  const cats = useCategories();
  const sum = useSummary();
  const [edit, setEdit] = useState<FinCategory | 'new' | null>(null);
  const [showAll, setShowAll] = useState(false);
  const spentOf = (id: string) => sum.data?.budgets?.find((b) => b.categoryId === id)?.spent ?? 0;
  const list = (cats.data ?? []).filter((c) => showAll || c.active);
  return (
    <div className="col" style={{ gap: 12 }}>
      <BudgetCard totalOnly />
      <div className="row">
        <span className="small muted">Kategorien, pro Monat</span>
        <span className="spacer" />
        <Button size="small" variant="ghost" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Nur aktive' : 'Alle zeigen'}
        </Button>
      </div>
      <Fab label="Neue Kategorie" onClick={() => setEdit('new')} />
      {cats.isLoading && <Skeleton rows={4} />}
      {list.map((c) => {
        const spent = spentOf(c.id);
        return (
          <div key={c.id} className={`card budget-row${c.active ? '' : ' cancelled'}`} role="button" tabIndex={0} onClick={() => setEdit(c)} onKeyDown={(e) => e.key === 'Enter' && setEdit(c)}>
            <div className="row">
              <span className="tx-ico" style={{ '--pc': c.color } as CSSProperties}>
                <Icon name={c.icon} size={18} />
              </span>
              <span className="grow strong">{c.name}</span>
              {c.kind === 'income' && <span className="badge">Einnahme</span>}
              {c.budget ? (
                <span className="small">
                  {money(spent)} / {money(c.budget)}
                </span>
              ) : (
                <span className="small muted">kein Budget</span>
              )}
            </div>
            {c.budget ? (
              <div style={{ marginTop: 8 }}>
                <Progress value={spent} max={c.budget} color={c.color} over={spent > c.budget} />
                {spent > c.budget && (
                  <div className="tiny row" style={{ color: 'var(--danger)', marginTop: 4, gap: 4 }}>
                    <Icon name="alert" size={12} /> {money(spent - c.budget)} über Budget
                  </div>
                )}
              </div>
            ) : null}
          </div>
        );
      })}
      {edit && <CategorySheet cat={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function CategorySheet({ cat, onClose }: { cat: FinCategory | null; onClose: () => void }) {
  const [name, setName] = useState(cat?.name ?? '');
  const [color, setColor] = useState(cat?.color ?? COLORS[3]);
  const [icon, setIcon] = useState(cat?.icon ?? 'wallet');
  const [kind, setKind] = useState<'expense' | 'income'>(cat?.kind ?? 'expense');
  const [budget, setBudget] = useState<Cents | null>(cat?.budget ?? null);
  const [active, setActive] = useState(cat?.active ?? true);
  const save = async () => {
    const body = { name: name.trim(), color, icon, kind, budget: budget || null, ...(cat ? { active } : {}) };
    const r = cat
      ? await act('PATCH', `/api/finance/categories/${cat.id}`, body, { closes: true, topics: ['finance'], label: 'Kategorie', ok: 'Gespeichert' })
      : await act('POST', '/api/finance/categories', { ...body, id: uuid() }, { closes: true, topics: ['finance'], label: 'Kategorie', ok: 'Kategorie angelegt' });
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={cat ? 'Kategorie' : 'Neue Kategorie'}
      footer={
        <Button variant="primary" block onClick={() => void save()} disabled={!name.trim()}>
          Speichern
        </Button>
      }
    >
      <input className="input input-big" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" maxLength={60} autoFocus={!cat} />
      <Segmented<'expense' | 'income'>
        value={kind}
        onChange={setKind}
        options={[
          { value: 'expense', label: 'Ausgaben' },
          { value: 'income', label: 'Einnahmen' },
        ]}
      />
      {kind === 'expense' && (
        <Field label="Monatsbudget" help="Bei Überschreitung gibt es einmal im Monat einen Hinweis.">
          <MoneyInput value={budget} onChange={setBudget} placeholder="kein Budget" />
        </Field>
      )}
      <Field label="Farbe">
        <Swatches value={color} onChange={setColor} colors={COLORS} />
      </Field>
      <Field label="Symbol">
        <IconPick value={icon} onChange={setIcon} icons={PICKABLE} />
      </Field>
      {cat && <ToggleRow label="Aktiv" sub={active ? undefined : 'Erscheint nicht mehr bei neuen Buchungen'} checked={active} onChange={setActive} />}
    </Sheet>
  );
}

// ---------------------------------------------------------------- Sparziele

export function Goals() {
  const q = useGoals();
  const [edit, setEdit] = useState<Goal | 'new' | null>(null);
  const [open, setOpen] = useState<Goal | null>(null);
  useOpenParam('ziel', q.data, setOpen);
  const [archived, setArchived] = useState(false);
  const list = (q.data ?? []).filter((g) => g.archived === archived);
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row">
        <span className="spacer" />
        <Button size="small" variant="ghost" icon={archived ? undefined : 'archive'} onClick={() => setArchived(!archived)}>
          {archived ? 'Aktuelle Ziele' : 'Archiv'}
        </Button>
      </div>
      <Fab label="Neues Sparziel" onClick={() => setEdit('new')} />
      {q.isLoading && <Skeleton rows={2} />}
      {q.data && list.length === 0 && <Empty icon="piggy-bank" title={archived ? 'Archiv ist leer' : 'Noch kein Sparziel'} />}
      <div className="goal-grid">
        {list.map((g) => {
          const pct = Math.min(100, Math.round((g.saved / g.target) * 100));
          return (
            <button key={g.id} type="button" className="card goal-card" style={{ '--pc': g.color } as CSSProperties} onClick={() => setOpen(g)}>
              <div className="row">
                <span className="tx-ico" style={{ '--pc': g.color } as CSSProperties}>
                  <Icon name={g.icon} size={20} />
                </span>
                <span className="grow strong ellipsis" style={{ textAlign: 'left' }}>
                  {g.name}
                </span>
                <span className="strong">{pct} %</span>
              </div>
              <Progress value={g.saved} max={g.target} color={g.color} />
              <div className="small muted row">
                <span>
                  {money(g.saved)} von {money(g.target)}
                </span>
                <span className="spacer" />
                {g.deadline && <span>bis {fmtDate(g.deadline, { short: true, year: true })}</span>}
              </div>
            </button>
          );
        })}
      </div>
      {edit && <GoalSheet goal={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {open && <GoalDetail goal={open} onClose={() => setOpen(null)} onEdit={() => (setEdit(open), setOpen(null))} />}
    </div>
  );
}

function GoalSheet({ goal, onClose }: { goal: Goal | null; onClose: () => void }) {
  const [name, setName] = useState(goal?.name ?? '');
  const [target, setTarget] = useState<Cents | null>(goal?.target ?? null);
  const [color, setColor] = useState(goal?.color ?? COLORS[5]);
  const [icon, setIcon] = useState(goal?.icon ?? 'piggy-bank');
  const [deadline, setDeadline] = useState<string | null>(goal?.deadline ?? null);
  const save = async () => {
    if (!name.trim() || !target) return;
    const body = { name: name.trim(), target, color, icon, deadline };
    const r = goal
      ? await act('PATCH', `/api/finance/goals/${goal.id}`, body, { closes: true, topics: ['finance'], label: 'Sparziel', ok: 'Gespeichert' })
      : await act('POST', '/api/finance/goals', { ...body, id: uuid() }, { closes: true, topics: ['finance'], label: 'Sparziel', ok: 'Sparziel angelegt' });
    if (r.ok) onClose();
  };
  return (
    <Wizard
      title={goal ? 'Sparziel bearbeiten' : 'Neues Sparziel'}
      editing={!!goal}
      onClose={onClose}
      onFinish={() => void save()}
      finishLabel={goal ? 'Speichern' : 'Sparziel anlegen'}
      steps={[
        {
          key: 'what',
          label: 'Ziel',
          title: 'Wofür spart ihr?',
          valid: !!name.trim() && !!target,
          content: (
            <>
              <input className="input wiz-big" value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Urlaub Portugal" aria-label="Name" maxLength={80} />
              <Field label="Wie viel?">
                <MoneyInput value={target} onChange={setTarget} big />
              </Field>
              <Field label="Bis wann (optional)">
                <input className="input" type="date" value={deadline ?? ''} onChange={(e) => setDeadline(e.target.value || null)} />
              </Field>
            </>
          ),
        },
        {
          key: 'look',
          label: 'Aussehen',
          title: 'Wie soll es aussehen?',
          content: (
            <>
              <Field label="Farbe">
                <Swatches value={color} onChange={setColor} colors={COLORS} />
              </Field>
              <Field label="Symbol">
                <IconPick value={icon} onChange={setIcon} icons={PICKABLE} />
              </Field>
            </>
          ),
        },
      ]}
    />
  );
}

function GoalDetail({ goal, onClose, onEdit }: { goal: Goal; onClose: () => void; onEdit: () => void }) {
  const { person } = useSession();
  const live = useGoals().data?.find((g) => g.id === goal.id) ?? goal;
  const entries = useApi<GoalEntry[]>(['finance', 'goals', goal.id, 'entries'], `/api/finance/goals/${goal.id}/entries`);
  const [amount, setAmount] = useState<Cents | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const book = async (sign: 1 | -1) => {
    if (!amount) return;
    setBusy(true);
    const r = await act('POST', `/api/finance/goals/${goal.id}/entries`, { entryId: uuid(), amount: sign * amount, note: note.trim() || null }, { topics: ['finance'], label: 'Sparziel', ok: sign > 0 ? 'Eingezahlt' : 'Entnommen', queue: true });
    setBusy(false);
    if (r.ok || ('queued' in r && r.queued)) {
      setAmount(null);
      setNote('');
    }
  };
  const left = Math.max(0, live.target - live.saved);
  return (
    <Sheet
      open
      onClose={onClose}
      title={live.name}
      actions={
        <>
          <ShareButton type="goal" id={goal.id} />
          <IconButton icon="pencil" label="Bearbeiten" className="head-btn" onClick={onEdit} />
        </>
      }
      footer={
        <div className="row" style={{ width: '100%' }}>
          <Button
            variant="ghost"
            icon={live.archived ? 'archive-restore' : 'archive'}
            onClick={() => void act('PATCH', `/api/finance/goals/${goal.id}`, { archived: !live.archived }, { closes: true, topics: ['finance'], label: 'Sparziel', ok: live.archived ? 'Wieder aktiv' : 'Archiviert' }).then(onClose)}
          >
            {live.archived ? 'Zurückholen' : 'Archivieren'}
          </Button>
          <span className="spacer" />
          <Button
            variant="ghost"
            icon="trash-2"
            onClick={async () => {
              if (await confirmDialog({ title: 'Sparziel löschen?', text: 'Alle Einzahlungen dieses Ziels werden mitgelöscht.', ok: 'Löschen', danger: true }))
                void act('DELETE', `/api/finance/goals/${goal.id}`, undefined, { closes: true, topics: ['finance'], label: 'Sparziel löschen', ok: 'Gelöscht' }).then((r) => r.ok && onClose());
            }}
          >
            Löschen
          </Button>
        </div>
      }
    >
      <div className="center col" style={{ gap: 6 }}>
        <div style={{ fontSize: '2rem', fontWeight: 800 }}>{money(live.saved)}</div>
        <div className="small muted">
          von {money(live.target)}
          {left > 0 ? ` · noch ${money(left)}` : ' · erreicht!'}
        </div>
      </div>
      <Progress value={live.saved} max={live.target} color={live.color} />
      <Field label="Betrag">
        <MoneyInput value={amount} onChange={setAmount} />
      </Field>
      <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Notiz (optional)" maxLength={200} />
      <div className="grid-2">
        <Button variant="primary" icon="plus" onClick={() => void book(1)} disabled={!amount} loading={busy}>
          Einzahlen
        </Button>
        <Button icon="minus" onClick={() => void book(-1)} disabled={!amount || amount > live.saved} loading={busy}>
          Entnehmen
        </Button>
      </div>
      {(entries.data?.length ?? 0) > 0 && (
        <Field label="Verlauf">
          <div className="col" style={{ gap: 6 }}>
            {entries.data!.map((e) => (
              <div key={e.id} className="row small">
                <Avatar person={person(e.userId)} size="small" />
                <span className="grow">
                  {fmtDate(e.date, { short: true })}
                  {e.note ? ` · ${e.note}` : ''}
                </span>
                <span className="strong" style={{ color: e.amount < 0 ? 'var(--danger)' : undefined }}>
                  {e.amount > 0 ? '+' : '−'}
                  {money(Math.abs(e.amount))}
                </span>
                <IconButton
                  icon="x"
                  size="small"
                  label="Eintrag löschen"
                  onClick={async () => {
                    if (await confirmDialog({ title: 'Eintrag löschen?', ok: 'Löschen', danger: true }))
                      void act('DELETE', `/api/finance/goals/${goal.id}/entries/${e.id}`, undefined, { topics: ['finance'], label: 'Eintrag löschen', ok: 'Gelöscht' });
                  }}
                />
              </div>
            ))}
          </div>
        </Field>
      )}
    </Sheet>
  );
}
