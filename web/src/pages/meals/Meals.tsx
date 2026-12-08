/** Essensplanung: Wochenplan, Gerichte mit Zutaten, Zutaten auf die Einkaufsliste. */
import { useMemo, useState } from 'react';
import type { Dish, Ingredient, Meal } from '@shared/types';
import { addDays, fmtDate, startOfWeek, WEEKDAYS_SHORT, isoWeek } from '@shared/dates';
import { UNITS } from '@shared/shopping';
import { act } from '../../lib/actions';
import { burst } from '../../lib/fx';
import { fileUrl, uuid } from '../../lib/api';
import { addToList, removeFromList, useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { today } from '../../lib/format';
import { PageHead } from '../../shell/Shell';
import { Icon } from '../../ui/icons';
import { Button, Chips, Empty, Field, IconButton, Segmented, Sheet, Skeleton, confirmDialog } from '../../ui/kit';
import { PhotoField } from '../../ui/PhotoField';
import { toast } from '../../lib/toast';

const SLOT_LABEL: Record<Meal['slot'], string> = { breakfast: 'Frühstück', lunch: 'Mittag', dinner: 'Abend', any: '' };

export function useMeals(from: string, to: string) {
  return useApi<Meal[]>(['meals', from, to], `/api/meals?from=${from}&to=${to}`);
}
export function useDishes() {
  return useApi<Dish[]>(['dishes'], '/api/dishes');
}

export default function Meals() {
  const [tab, setTab] = useState<'plan' | 'dishes'>('plan');
  return (
    <>
      <PageHead
        title="Essensplanung"
        tabs={
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: 'plan', label: 'Woche' },
              { value: 'dishes', label: 'Gerichte' },
            ]}
          />
        }
      />
      {tab === 'plan' ? <WeekPlan /> : <DishLibrary />}
    </>
  );
}

function WeekPlan() {
  const { me } = useSession();
  const [week, setWeek] = useState(startOfWeek(today()));
  const end = addDays(week, 6);
  const meals = useMeals(week, end);
  const dishes = useDishes();
  const [add, setAdd] = useState<{ date: string; slot: Meal['slot'] } | null>(null);
  const [edit, setEdit] = useState<Meal | null>(null);
  const [shop, setShop] = useState(false);
  const slots: Meal['slot'][] = me.household.meals.useSlots ? me.household.meals.slots : ['any'];
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const t0 = today();
  const dish = (id: string | null) => dishes.data?.find((d) => d.id === id);

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="month-nav" style={{ marginBottom: 0 }}>
        <IconButton icon="chevron-left" label="Vorige Woche" onClick={() => setWeek(addDays(week, -7))} />
        <div className="grow">
          <div className="strong">KW {isoWeek(week)}</div>
          <div className="small muted">
            {fmtDate(week, { short: true })} – {fmtDate(end, { short: true })}
          </div>
        </div>
        {week !== startOfWeek(t0) && (
          <Button size="small" variant="soft" onClick={() => setWeek(startOfWeek(t0))}>
            Heute
          </Button>
        )}
        <IconButton icon="chevron-right" label="Nächste Woche" onClick={() => setWeek(addDays(week, 7))} />
      </div>
      {meals.data?.some((m) => dish(m.dishId)?.ingredients.length) && (
        <button type="button" className="banner click" onClick={() => setShop(true)}>
          <Icon name="shopping-cart" size={18} />
          <span className="grow">Zutaten dieser Woche auf die Einkaufsliste</span>
          <Icon name="chevron-right" size={16} />
        </button>
      )}
      {meals.isLoading && <Skeleton rows={7} />}
      <div className="meal-week">
        {days.map((d, i) => {
          const dayMeals = (meals.data ?? []).filter((m) => m.date === d);
          return (
            <div key={d} className={`card meal-day${d === t0 ? ' tinted' : ''}`}>
              <div className="row meal-head" style={{ marginBottom: 6 }}>
                <span className="strong">{WEEKDAYS_SHORT[i]}</span>
                <span className="small muted">{fmtDate(d, { short: true })}</span>
                {d === t0 && <span className="badge accent">Heute</span>}
              </div>
              {slots.map((slot) => {
                const list = dayMeals.filter((m) => (slots.length === 1 ? true : m.slot === slot));
                return (
                  <div key={slot} className="col" style={{ gap: 4, marginBottom: 6 }}>
                    {SLOT_LABEL[slot] && <div className="tiny muted strong">{SLOT_LABEL[slot]}</div>}
                    {list.map((m) => {
                      const ds = dish(m.dishId);
                      return (
                        <button key={m.id} type="button" className="meal-pill" onClick={() => setEdit(m)}>
                          {ds?.photo ? <img src={fileUrl(ds.photo)} alt="" /> : <Icon name="utensils" size={15} />}
                          <span className="ellipsis">{m.title || ds?.name}</span>
                          {ds?.favorite && <Icon name="heart" size={12} />}
                        </button>
                      );
                    })}
                    <button type="button" className="meal-add" onClick={() => setAdd({ date: d, slot })} aria-label={`Essen am ${fmtDate(d)} planen`}>
                      <Icon name="plus" size={15} />
                    </button>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {add && <PickDish target={add} dishes={dishes.data ?? []} onClose={() => setAdd(null)} />}
      {edit && <MealSheet meal={edit} dish={dish(edit.dishId)} slots={slots} onClose={() => setEdit(null)} />}
      {shop && <ToShopping meals={meals.data ?? []} dishes={dishes.data ?? []} onClose={() => setShop(false)} />}
    </div>
  );
}

function PickDish({ target, dishes, onClose }: { target: { date: string; slot: Meal['slot'] }; dishes: Dish[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [newDish, setNewDish] = useState(false);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return [...dishes]
      .filter((d) => !s || d.name.toLowerCase().includes(s) || d.tags.some((t) => t.toLowerCase().includes(s)))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || (a.lastPlanned ?? '').localeCompare(b.lastPlanned ?? ''));
  }, [q, dishes]);
  const plan = async (dishId: string | null, title?: string) => {
    const id = uuid();
    const key = ['meals'];
    addToList<Meal>([...key, startOfWeek(target.date), addDays(startOfWeek(target.date), 6)], { id, date: target.date, slot: target.slot, dishId, title: title ?? '', note: null, sort: 99, version: 0 });
    onClose();
    burst('food', null, 7);
    await act('POST', '/api/meals', { id, date: target.date, slot: target.slot, dishId, title }, { topics: ['meals', 'dishes'], label: 'Essen planen', queue: true });
  };
  return (
    <Sheet open onClose={onClose} title={`${fmtDate(target.date, { weekday: true, short: true })}${SLOT_LABEL[target.slot] ? ` · ${SLOT_LABEL[target.slot]}` : ''}`}>
      <form
        className="quick-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) void plan(null, q.trim());
        }}
      >
        <Icon name="search" className="muted" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Gericht suchen oder frei eintippen" autoFocus />
        {q.trim() && !list.some((d) => d.name.toLowerCase() === q.trim().toLowerCase()) && (
          <Button type="submit" size="small" variant="primary">
            Eintragen
          </Button>
        )}
      </form>
      <div className="list">
        {list.map((d) => (
          <div key={d.id} className="list-item click" onClick={() => void plan(d.id)}>
            {d.photo ? <img src={fileUrl(d.photo)} alt="" className="receipt-thumb" style={{ width: 42, height: 42 }} /> : <span className="receipt-thumb" style={{ width: 42, height: 42 }}><Icon name="utensils" /></span>}
            <div className="grow">
              <div className="strong ellipsis">{d.name}</div>
              <div className="small muted ellipsis">
                {d.lastPlanned ? `zuletzt ${fmtDate(d.lastPlanned, { short: true })}` : 'noch nie geplant'}
                {d.ingredients.length ? ` · ${d.ingredients.length} Zutaten` : ''}
              </div>
            </div>
            {d.favorite && <Icon name="heart" size={16} style={{ color: 'var(--danger)' }} />}
          </div>
        ))}
      </div>
      {!dishes.length && <Empty icon="utensils" title="Noch keine Gerichte">Einfach oben eintippen – oder Gerichte mit Zutaten anlegen.</Empty>}
      <Button icon="plus" variant="ghost" onClick={() => setNewDish(true)}>
        Neues Gericht mit Zutaten
      </Button>
      {newDish && (
        <DishSheet
          dish={null}
          initialName={q}
          onClose={(created) => {
            setNewDish(false);
            if (created) void plan(created.id);
          }}
        />
      )}
    </Sheet>
  );
}

function MealSheet({ meal, dish, slots, onClose }: { meal: Meal; dish?: Dish; slots: Meal['slot'][]; onClose: () => void }) {
  const [d, setD] = useState({ date: meal.date, slot: meal.slot, title: meal.title, note: meal.note ?? '' });
  const [shop, setShop] = useState(false);
  const save = async () => {
    const r = await act('PATCH', `/api/meals/${meal.id}`, { ...d, note: d.note || null, baseVersion: meal.version }, { topics: ['meals'], label: 'Essen ändern', queue: true, ok: 'Gespeichert' });
    if (r.ok || r.queued) onClose();
  };
  const remove = async () => {
    removeFromList<Meal>(['meals'], meal.id);
    onClose();
    const r = await act<{ deleted: Meal | null }>('DELETE', `/api/meals/${meal.id}`, undefined, { topics: ['meals'], label: 'Essen entfernen', queue: true, silent: true });
    if (r.ok) {
      toast('Entfernt', { action: { label: 'Rückgängig', run: () => void act('POST', '/api/meals', { id: meal.id, date: meal.date, slot: meal.slot, dishId: meal.dishId, title: meal.title, note: meal.note }, { topics: ['meals'], label: 'Wiederherstellen' }) } });
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={meal.title || dish?.name || 'Essen'}
      footer={
        <>
          <IconButton icon="trash-2" label="Entfernen" onClick={() => void remove()} />
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" onClick={() => void save()}>
            Speichern
          </Button>
        </>
      }
    >
      {dish?.photo && <img src={fileUrl(dish.photo)} alt="" style={{ borderRadius: 16, maxHeight: 220, objectFit: 'cover', width: '100%' }} />}
      {!meal.dishId && (
        <Field label="Gericht">
          <input className="input" value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} />
        </Field>
      )}
      <div className="grid-2">
        <Field label="Tag">
          <input className="input" type="date" value={d.date} onChange={(e) => e.target.value && setD({ ...d, date: e.target.value })} />
        </Field>
        {slots.length > 1 && (
          <Field label="Mahlzeit">
            <select className="select" value={d.slot} onChange={(e) => setD({ ...d, slot: e.target.value as Meal['slot'] })}>
              {slots.map((s) => (
                <option key={s} value={s}>
                  {SLOT_LABEL[s]}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
      <Field label="Notiz">
        <input className="input" value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} placeholder="z. B. doppelte Portion" />
      </Field>
      {dish && dish.ingredients.length > 0 && (
        <div className="col" style={{ gap: 4 }}>
          <div className="small strong">Zutaten</div>
          <div className="small muted">{dish.ingredients.map((i) => [i.qty, i.unit, i.name].filter(Boolean).join(' ')).join(' · ')}</div>
          <Button size="small" icon="shopping-cart" onClick={() => setShop(true)}>
            Auf die Einkaufsliste
          </Button>
        </div>
      )}
      {dish?.recipeUrl && (
        <a className="btn ghost small" href={dish.recipeUrl} target="_blank" rel="noreferrer noopener">
          <Icon name="external" size={16} /> Rezept öffnen
        </a>
      )}
      {shop && dish && <ToShopping meals={[meal]} dishes={[dish]} onClose={() => setShop(false)} />}
    </Sheet>
  );
}

function ToShopping({ meals, dishes, onClose }: { meals: Meal[]; dishes: Dish[]; onClose: () => void }) {
  const items = useMemo(() => {
    const m = new Map<string, Ingredient & { key: string }>();
    for (const meal of meals) {
      const d = dishes.find((x) => x.id === meal.dishId);
      for (const i of d?.ingredients ?? []) {
        const key = `${i.name.toLowerCase()}|${i.unit ?? ''}`;
        const prev = m.get(key);
        if (prev) prev.qty = prev.qty !== null && i.qty !== null ? Math.round((prev.qty + i.qty) * 100) / 100 : (prev.qty ?? i.qty);
        else m.set(key, { ...i, key });
      }
    }
    return [...m.values()];
  }, [meals, dishes]);
  const [sel, setSel] = useState<Set<string>>(() => new Set(items.map((i) => i.key)));
  const send = async () => {
    const list = items.filter((i) => sel.has(i.key)).map(({ key: _k, ...i }) => i);
    if (!list.length) return;
    const r = await act<{ merged: number }>('POST', '/api/meals/to-shopping', { items: list }, { topics: ['shopping'], label: 'Zutaten einkaufen', queue: true, ok: `${list.length} Zutaten auf der Einkaufsliste` });
    if (r.ok || r.queued) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Zutaten einkaufen"
      footer={
        <Button variant="primary" icon="shopping-cart" onClick={() => void send()} disabled={!sel.size}>
          {sel.size} hinzufügen
        </Button>
      }
    >
      <div className="list">
        {items.map((i) => (
          <label key={i.key} className="list-item click">
            <button
              type="button"
              className="check"
              role="checkbox"
              aria-checked={sel.has(i.key)}
              onClick={() => {
                const n = new Set(sel);
                if (n.has(i.key)) n.delete(i.key);
                else n.add(i.key);
                setSel(n);
              }}
            >
              <Icon name="check" size={15} strokeWidth={3} />
            </button>
            <span className="grow">{i.name}</span>
            <span className="muted small num">{[i.qty, i.unit].filter((x) => x !== null && x !== undefined).join(' ')}</span>
          </label>
        ))}
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Gerichte

function DishLibrary() {
  const dishes = useDishes();
  const [q, setQ] = useState('');
  const [fav, setFav] = useState(false);
  const [edit, setEdit] = useState<Dish | 'new' | null>(null);
  const list = (dishes.data ?? []).filter((d) => (!fav || d.favorite) && (!q || d.name.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row">
        <input className="input grow" placeholder="Suchen …" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="chip" aria-pressed={fav} onClick={() => setFav(!fav)}>
          <Icon name="heart" size={15} /> Lieblinge
        </button>
        <Button variant="primary" icon="plus" onClick={() => setEdit('new')}>
          Gericht
        </Button>
      </div>
      {dishes.isLoading && <Skeleton />}
      {dishes.data && !list.length && <Empty icon="chef-hat" title="Keine Gerichte" />}
      <div className="dish-grid">
        {list.map((d) => (
          <button key={d.id} type="button" className="card dish-card" onClick={() => setEdit(d)}>
            {d.photo ? <img src={fileUrl(d.photo)} alt="" /> : <div className="dish-ph"><Icon name="utensils" size={28} /></div>}
            <div className="row" style={{ gap: 6 }}>
              <span className="strong ellipsis grow">{d.name}</span>
              {d.favorite && <Icon name="heart" size={15} style={{ color: 'var(--danger)' }} />}
            </div>
            <div className="tiny muted">{d.timesPlanned ? `${d.timesPlanned}× geplant` : 'neu'}</div>
          </button>
        ))}
      </div>
      {edit && <DishSheet dish={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function DishSheet({ dish, onClose, initialName = '' }: { dish: Dish | null; onClose: (created?: Dish) => void; initialName?: string }) {
  const [d, setD] = useState({
    name: dish?.name ?? initialName,
    ingredients: dish?.ingredients ?? [],
    recipeUrl: dish?.recipeUrl ?? '',
    photo: dish?.photo ?? null,
    favorite: dish?.favorite ?? false,
    tags: dish?.tags ?? [],
    notes: dish?.notes ?? '',
  });
  const [ing, setIng] = useState({ name: '', qty: '', unit: '' });
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);
  const addIng = () => {
    if (!ing.name.trim()) return;
    setD({ ...d, ingredients: [...d.ingredients, { name: ing.name.trim(), qty: ing.qty ? Number(ing.qty.replace(',', '.')) || null : null, unit: ing.unit || null }] });
    setIng({ name: '', qty: '', unit: '' });
  };
  const save = async () => {
    setBusy(true);
    const body = { ...d, name: d.name.trim(), recipeUrl: d.recipeUrl.trim() || null, notes: d.notes || null };
    const r = dish
      ? await act<Dish>('PATCH', `/api/dishes/${dish.id}`, { ...body, baseVersion: dish.version }, { topics: ['dishes', 'meals'], label: 'Gericht', ok: 'Gespeichert' })
      : await act<Dish>('POST', '/api/dishes', { ...body, id: uuid() }, { topics: ['dishes'], label: 'Gericht', ok: 'Gericht angelegt' });
    setBusy(false);
    if (r.ok) onClose(dish ? undefined : r.data);
  };
  return (
    <Sheet
      open
      onClose={() => onClose()}
      title={dish ? dish.name : 'Neues Gericht'}
      footer={
        <>
          {dish && (
            <IconButton
              icon="trash-2"
              label="Löschen"
              onClick={async () => {
                if (!(await confirmDialog({ title: `„${dish.name}“ löschen?`, ok: 'Löschen', danger: true }))) return;
                const r = await act('DELETE', `/api/dishes/${dish.id}`, undefined, {
                  topics: ['dishes'],
                  label: 'Gericht löschen',
                  ok: 'Gelöscht',
                  undo: () => void act('POST', `/api/dishes/${dish.id}/restore`, {}, { topics: ['dishes'], label: 'Wiederherstellen' }),
                });
                if (r.ok) onClose();
              }}
            />
          )}
          <Button onClick={() => onClose()}>Abbrechen</Button>
          <Button variant="primary" onClick={() => void save()} loading={busy} disabled={!d.name.trim()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="row">
        <input className="input grow" style={{ fontWeight: 650 }} value={d.name} placeholder="Name des Gerichts" onChange={(e) => setD({ ...d, name: e.target.value })} />
        <IconButton icon="heart" label="Liebling" variant={d.favorite ? 'accent' : 'filled'} onClick={() => setD({ ...d, favorite: !d.favorite })} />
      </div>
      <Field label="Zutaten">
        <div className="col" style={{ gap: 6 }}>
          {d.ingredients.map((i, n) => (
            <div key={n} className="row">
              <span className="num small muted" style={{ width: 70 }}>
                {[i.qty, i.unit].filter((x) => x !== null && x !== undefined).join(' ')}
              </span>
              <span className="grow">{i.name}</span>
              <IconButton icon="x" size="small" label="Entfernen" onClick={() => setD({ ...d, ingredients: d.ingredients.filter((_, j) => j !== n) })} />
            </div>
          ))}
          <div className="row">
            <input className="input" style={{ width: 70 }} inputMode="decimal" placeholder="Menge" value={ing.qty} onChange={(e) => setIng({ ...ing, qty: e.target.value })} />
            <select className="select" style={{ width: 90 }} value={ing.unit} onChange={(e) => setIng({ ...ing, unit: e.target.value })} aria-label="Einheit">
              <option value="">–</option>
              {UNITS.map((u) => (
                <option key={u}>{u}</option>
              ))}
            </select>
            <input
              className="input grow"
              placeholder="Zutat"
              value={ing.name}
              onChange={(e) => setIng({ ...ing, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addIng();
                }
              }}
            />
            <IconButton icon="plus" label="Zutat hinzufügen" onClick={addIng} disabled={!ing.name.trim()} />
          </div>
        </div>
      </Field>
      <Field label="Rezept-Link">
        <input className="input" value={d.recipeUrl} placeholder="https://…" inputMode="url" onChange={(e) => setD({ ...d, recipeUrl: e.target.value })} />
      </Field>
      <Field label="Foto">
        <PhotoField value={d.photo} onChange={(photo) => setD({ ...d, photo })} />
      </Field>
      <Field label="Schlagworte">
        <Chips value={null} onChange={(t: string) => setD({ ...d, tags: d.tags.filter((x) => x !== t) })} options={d.tags.map((t) => ({ value: t, label: `${t} ✕` }))} />
        <input
          className="input"
          value={tag}
          placeholder="z. B. schnell, vegetarisch"
          onChange={(e) => setTag(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && tag.trim()) {
              e.preventDefault();
              setD({ ...d, tags: [...new Set([...d.tags, tag.trim()])].slice(0, 10) });
              setTag('');
            }
          }}
        />
      </Field>
      <Field label="Notizen">
        <textarea className="textarea" value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} />
      </Field>
    </Sheet>
  );
}
