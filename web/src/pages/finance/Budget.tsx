/** Monatsbudget: insgesamt und (freiwillig) je Kategorie – Karte mit „noch übrig“ und Blatt zum Festlegen. */
import { useState, type CSSProperties } from 'react';
import type { Cents } from '@shared/money';
import { diffDays, endOfMonth } from '@shared/dates';
import { act } from '../../lib/actions';
import { money, today } from '../../lib/format';
import { Icon } from '../../ui/icons';
import { Button, Field, IconButton, MoneyInput, Progress, Sheet } from '../../ui/kit';
import { useCategories, useSummary } from './fin';

export function budgetText(spent: Cents, total: Cents) {
  const left = total - spent;
  const days = diffDays(today(), endOfMonth(today())) + 1;
  return {
    over: left < 0,
    head: left < 0 ? `${money(-left)} drüber` : `Noch ${money(left)} übrig`,
    perDay: left > 0 ? `${money(Math.floor(left / days))} pro Tag` : null,
  };
}

export function BudgetCard({ totalOnly }: { totalOnly?: boolean }) {
  const s = useSummary();
  const [edit, setEdit] = useState(false);
  if (!s.data || s.data.hidden) return null;
  const budgets = totalOnly ? [] : (s.data.budgets ?? []);
  const total = s.data.total ?? null;
  const spent = s.data.spent ?? 0;
  const t = total ? budgetText(spent, total) : null;
  const sheet = edit && <BudgetSheet total={total} onClose={() => setEdit(false)} />;
  if (!t && !budgets.length)
    return (
      <>
        <button type="button" className="card row fin-budget-new" onClick={() => setEdit(true)}>
          <Icon name="pie" size={18} className="muted" />
          <span className="grow strong small">Budget festlegen</span>
          <Icon name="chevron-right" size={16} className="muted" />
        </button>
        {sheet}
      </>
    );
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="fin-card-head">
        <h3>Budget</h3>
        <IconButton icon="pencil" label="Budget festlegen" size="small" onClick={() => setEdit(true)} />
      </div>
      {t && total ? (
        <div className="col" style={{ gap: 6 }}>
          <div className="row">
            <span className={`budget-left grow${t.over ? ' over' : ''}`}>{t.head}</span>
            {t.perDay && <span className="small muted">{t.perDay}</span>}
          </div>
          <Progress value={spent} max={total} over={t.over} />
          <div className="small muted">
            {money(spent)} von {money(total)}
          </div>
        </div>
      ) : null}
      {budgets.map((b) => (
        <div key={b.categoryId} className="col" style={{ gap: 4 }}>
          <div className="row small">
            <span className="pdot" style={{ '--pc': b.color } as CSSProperties} />
            <span className="grow">{b.name}</span>
            <span className={b.spent > b.budget ? 'strong' : 'muted'}>
              {money(b.spent)} / {money(b.budget)}
            </span>
          </div>
          <Progress value={b.spent} max={b.budget} color={b.color} over={b.spent > b.budget} />
        </div>
      ))}
      {sheet}
    </div>
  );
}

function BudgetSheet({ total: total0, onClose }: { total: Cents | null; onClose: () => void }) {
  const cats = useCategories();
  const list = (cats.data ?? []).filter((c) => c.active && c.kind === 'expense');
  const [total, setTotal] = useState<Cents | null>(total0);
  /** nur geänderte Kategorien */
  const [changed, setChanged] = useState<Record<string, Cents | null>>({});
  const [busy, setBusy] = useState(false);
  const valueOf = (id: string, cur: Cents | null | undefined) => (id in changed ? changed[id] : (cur ?? null));
  const sum = list.reduce((n, c) => n + (valueOf(c.id, c.budget) ?? 0), 0);
  const save = async () => {
    setBusy(true);
    const r = await act('PUT', '/api/finance/budget', { total: total || null, categories: changed }, { closes: true, topics: ['finance'], label: 'Budget', ok: 'Budget gespeichert' });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Budget im Monat"
      footer={
        <Button variant="primary" block loading={busy} onClick={() => void save()}>
          Speichern
        </Button>
      }
    >
      <Field label="Insgesamt" help="Bei 80 % und beim Überschreiten bekommt ihr einmal im Monat einen Hinweis.">
        <MoneyInput value={total} onChange={setTotal} big placeholder="kein Budget" />
      </Field>
      <Field label="Je Kategorie">
        <div className="budget-cats">
          {list.map((c) => (
            <div key={c.id} className="row">
              <span className="fin-cat-ico" style={{ '--pc': c.color } as CSSProperties}>
                <Icon name={c.icon} size={15} />
              </span>
              <span className="grow ellipsis">{c.name}</span>
              <div className="budget-in">
                <MoneyInput value={valueOf(c.id, c.budget)} onChange={(v) => setChanged((x) => ({ ...x, [c.id]: v || null }))} placeholder="–" />
              </div>
            </div>
          ))}
        </div>
      </Field>
      {!!total && sum > total && (
        <div className="small row" style={{ color: 'var(--warn)', gap: 6 }}>
          <Icon name="alert" size={16} /> Kategorien zusammen: {money(sum)}
        </div>
      )}
    </Sheet>
  );
}
