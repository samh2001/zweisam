/** Essensplanung: Wochenplan, eigene Rezepte (Recipe.tsx), Zutaten der Woche auf die Einkaufsliste. */
import { useNewParam } from '../../lib/deeplink';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Dish, Meal } from '@shared/types';
import { addDays, fmtDate, startOfWeek, WEEKDAYS_SHORT, isoWeek } from '@shared/dates';
import { formatMinutes } from '@shared/meals';
import { act } from '../../lib/actions';
import { burst } from '../../lib/fx';
import { fileUrl, uuid } from '../../lib/api';
import { addToList, removeFromList, useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { useHidden } from '../../lib/hidden';
import { today } from '../../lib/format';
import { PageHead } from '../../shell/Shell';
import { Fab } from '../../ui/Fab';
import { Icon } from '../../ui/icons';
import { Button, Empty, Field, IconButton, Segmented, Sheet, Skeleton, Stepper } from '../../ui/kit';
import { toast } from '../../lib/toast';
import { RecipeEditor, RecipeLibrary, RecipeView, ShopIngredients, useDishes } from './Recipe';

export { useDishes };

const SLOT_LABEL: Record<Meal['slot'], string> = { breakfast: 'Frühstück', lunch: 'Mittag', dinner: 'Abend', any: '' };

export function useMeals(from: string, to: string) {
  return useApi<Meal[]>(['meals', from, to], `/api/meals?from=${from}&to=${to}`);
}

export default function Meals() {
  const [params, setParams] = useSearchParams();
  // Verweis (z. B. aus dem Chat): ?rezept=<id> öffnet das Rezept
  const [openId, setOpenId] = useState<string | null>(() => params.get('rezept'));
  const [tab, setTab] = useState<'plan' | 'dishes'>(() => (params.get('rezept') ? 'dishes' : 'plan'));
  const hidden = useHidden();
  useEffect(() => {
    const id = params.get('rezept');
    if (!id) return;
    setOpenId(id);
    setTab('dishes');
    const next = new URLSearchParams(params);
    next.delete('rezept');
    setParams(next, { replace: true });
  }, [params, setParams]);
  return (
    <>
      <PageHead
        title="Essen"
        tabs={
          (!hidden('meals.recipes') || tab === 'dishes') && (
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: 'plan', label: 'Woche' },
              { value: 'dishes', label: 'Rezepte' },
            ]}
          />
          )
        }
      />
      {tab === 'plan' ? <WeekPlan /> : <RecipeLibrary openId={openId} onOpened={() => setOpenId(null)} />}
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
  const [editId, setEditId] = useState<string | null>(null);
  const [shop, setShop] = useState(false);
  const slots: Meal['slot'][] = me.household.meals.useSlots ? me.household.meals.slots : ['any'];
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const t0 = today();
  const dish = (id: string | null) => dishes.data?.find((d) => d.id === id);
  const withIng = (meals.data ?? []).filter((m) => dish(m.dishId)?.ingredients.length);
  const open = withIng.filter((m) => !m.shoppedAt);
  const edit = (meals.data ?? []).find((m) => m.id === editId) ?? null;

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
      {withIng.length > 0 && (
        <button type="button" className={`banner click shop-banner${open.length ? '' : ' done'}`} onClick={() => setShop(true)}>
          <span className="shop-banner-ic">
            <Icon name={open.length ? 'shopping-cart' : 'check'} size={18} strokeWidth={open.length ? undefined : 3} />
          </span>
          <span className="grow">
            <span className="strong">{open.length ? 'Wocheneinkauf' : 'Einkauf erledigt'}</span>
            <span className="tiny muted" style={{ display: 'block' }}>
              {open.length ? `Zutaten für ${open.length} Essen auf die Einkaufsliste` : 'Alle Zutaten dieser Woche sind auf der Liste'}
            </span>
          </span>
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
                        <button key={m.id} type="button" className="meal-pill" onClick={() => setEditId(m.id)}>
                          {ds?.photo ? <img src={fileUrl(ds.photo)} alt="" /> : <Icon name="utensils" size={15} />}
                          <span className="meal-name grow">{m.title || ds?.name}</span>
                          {m.shoppedAt && ds?.ingredients.length ? (
                            <span className="meal-shopped" title="Zutaten eingekauft" aria-label="Zutaten eingekauft">
                              <Icon name="check" size={11} strokeWidth={3} />
                            </span>
                          ) : ds?.favorite ? (
                            <Icon name="heart" size={12} />
                          ) : null}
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
      {edit && <MealSheet key={edit.id} meal={edit} dish={dish(edit.dishId)} slots={slots} onClose={() => setEditId(null)} />}
      {shop && <WeekShopping meals={withIng} dishes={dishes.data ?? []} onClose={() => setShop(false)} />}
      <NewMeal run={() => setAdd({ date: days.includes(t0) ? t0 : week, slot: slots[0] })} />
      <Fab
        label="Essen planen"
        actions={[
          { label: 'Wocheneinkauf', icon: 'shopping-cart', onClick: () => setShop(true), hidden: !withIng.length },
          { label: 'Essen planen', icon: 'utensils', onClick: () => setAdd({ date: days.includes(t0) ? t0 : week, slot: slots[0] }) },
        ]}
      />
    </div>
  );
}

/** Wocheneinkauf: welche Essen sollen mit? (Standard: noch nicht eingekaufte) */
function WeekShopping({ meals, dishes, onClose }: { meals: Meal[]; dishes: Dish[]; onClose: () => void }) {
  const [incl, setIncl] = useState<Set<string>>(() => new Set(meals.filter((m) => !m.shoppedAt).map((m) => m.id)));
  const [step, setStep] = useState<'pick' | 'items'>(meals.some((m) => m.shoppedAt) ? 'pick' : 'items');
  const chosen = meals.filter((m) => incl.has(m.id));
  const name = (m: Meal) => m.title || dishes.find((d) => d.id === m.dishId)?.name || 'Essen';
  if (step === 'items' && chosen.length) return <ShopIngredients meals={chosen} dishes={dishes} onClose={onClose} markMeals />;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Welche Essen einkaufen?"
      footer={
        <Button variant="primary" icon="chevron-right" onClick={() => setStep('items')} disabled={!chosen.length}>
          Zutaten ansehen
        </Button>
      }
    >
      <div className="list">
        {meals.map((m) => (
          <div
            key={m.id}
            className="list-item click shop-pick"
            onClick={() => {
              const n = new Set(incl);
              if (n.has(m.id)) n.delete(m.id);
              else n.add(m.id);
              setIncl(n);
            }}
          >
            <span className="check" role="checkbox" aria-checked={incl.has(m.id)} aria-label={name(m)}>
              <Icon name="check" size={15} strokeWidth={3} />
            </span>
            <span className="grow">
              <span className="strong">{name(m)}</span>
              <span className="tiny muted" style={{ display: 'block' }}>
                {fmtDate(m.date, { weekday: true, short: true })}
                {m.shoppedAt ? ' · schon eingekauft' : ''}
              </span>
            </span>
          </div>
        ))}
      </div>
    </Sheet>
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
    const wk = startOfWeek(target.date);
    addToList<Meal>(['meals', wk, addDays(wk, 6)], { id, date: target.date, slot: target.slot, dishId, title: title ?? '', note: null, sort: 99, servings: null, shoppedAt: null, version: 0 });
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
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rezept suchen oder frei eintippen" aria-label="Rezept suchen" />
        {q.trim() && !list.some((d) => d.name.toLowerCase() === q.trim().toLowerCase()) && (
          <Button type="submit" size="small" variant="primary">
            Eintragen
          </Button>
        )}
      </form>
      <div className="list">
        {list.map((d) => (
          <div key={d.id} className="list-item click" onClick={() => void plan(d.id)}>
            {d.photo ? (
              <img src={fileUrl(d.photo)} alt="" className="pick-thumb" />
            ) : (
              <span className="pick-thumb">
                <Icon name="utensils" />
              </span>
            )}
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="strong ellipsis">{d.name}</div>
              <div className="small muted ellipsis">
                {[d.prepMinutes ? formatMinutes(d.prepMinutes) : null, d.ingredients.length ? `${d.ingredients.length} Zutaten` : null, d.lastPlanned ? `zuletzt ${fmtDate(d.lastPlanned, { short: true })}` : 'noch nie geplant']
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
            {d.favorite && <Icon name="heart" size={16} style={{ color: 'var(--danger)' }} />}
          </div>
        ))}
      </div>
      {!dishes.length && (
        <Empty icon="utensils" title="Noch keine Rezepte" />
      )}
      <Button icon="plus" variant="ghost" onClick={() => setNewDish(true)}>
        Neues Rezept anlegen
      </Button>
      {newDish && (
        <RecipeEditor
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
  const [d, setD] = useState({ date: meal.date, slot: meal.slot, title: meal.title, note: meal.note ?? '', servings: meal.servings ?? dish?.servings ?? 2 });
  const [shop, setShop] = useState(false);
  const [view, setView] = useState(false);
  const servingsOut = () => (dish && d.servings !== dish.servings ? d.servings : null);
  const save = async () => {
    const r = await act('PATCH', `/api/meals/${meal.id}`, { date: d.date, slot: d.slot, title: d.title, note: d.note || null, servings: servingsOut(), baseVersion: meal.version }, { closes: true, topics: ['meals'], label: 'Essen ändern', queue: true, ok: 'Gespeichert' });
    if (r.ok || r.queued) onClose();
  };
  const remove = async () => {
    removeFromList<Meal>(['meals'], meal.id);
    onClose();
    const r = await act<{ deleted: Meal | null }>('DELETE', `/api/meals/${meal.id}`, undefined, { topics: ['meals'], label: 'Essen entfernen', queue: true, silent: true });
    if (r.ok) {
      toast('Entfernt', {
        action: {
          label: 'Rückgängig',
          run: () => void act('POST', '/api/meals', { id: meal.id, date: meal.date, slot: meal.slot, dishId: meal.dishId, title: meal.title, note: meal.note, servings: meal.servings }, { topics: ['meals'], label: 'Wiederherstellen' }),
        },
      });
    }
  };
  const unshop = () => void act('PATCH', `/api/meals/${meal.id}`, { shopped: false, baseVersion: meal.version }, { topics: ['meals'], label: 'Einkauf zurücksetzen', queue: true, ok: 'Wieder offen' });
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
      {dish && (
        <button type="button" className="meal-recipe" onClick={() => setView(true)}>
          {dish.photo ? (
            <img src={fileUrl(dish.photo)} alt="" className="pick-thumb" />
          ) : (
            <span className="pick-thumb">
              <Icon name="chef-hat" />
            </span>
          )}
          <span className="grow">
            <span className="strong">Rezept ansehen</span>
            <span className="tiny muted" style={{ display: 'block' }}>
              {[dish.ingredients.length ? `${dish.ingredients.length} Zutaten` : null, dish.steps.length ? `${dish.steps.length} Schritte` : null, dish.prepMinutes ? formatMinutes(dish.prepMinutes) : null].filter(Boolean).join(' · ') ||
                'Noch ohne Details'}
            </span>
          </span>
          <Icon name="chevron-right" size={16} />
        </button>
      )}
      {!meal.dishId && (
        <Field label="Gericht">
          <input className="input" value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} />
        </Field>
      )}
      {dish && (
        <div className="row between">
          <span className="strong">Portionen</span>
          <Stepper value={d.servings} onChange={(servings) => setD({ ...d, servings })} min={1} max={50} label="Portionen" />
        </div>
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
        <input className="input" value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} placeholder="z. B. Reste für Mittwoch" />
      </Field>
      {dish &&
        dish.ingredients.length > 0 &&
        (meal.shoppedAt ? (
          <div className="banner small">
            <Icon name="check" size={16} />
            <span className="grow">Zutaten sind eingekauft</span>
            <Button size="small" variant="ghost" onClick={unshop}>
              Zurücksetzen
            </Button>
          </div>
        ) : (
          <Button icon="shopping-cart" onClick={() => setShop(true)}>
            Zutaten auf die Einkaufsliste
          </Button>
        ))}
      {shop && dish && <ShopIngredients meals={[{ ...meal, servings: d.servings }]} dishes={[dish]} title={dish.name} markMeals onClose={() => setShop(false)} />}
      {view && dish && <RecipeView dish={dish} servings={d.servings} onClose={() => setView(false)} />}
    </Sheet>
  );
}

/** ?neu=1 (Plus der Übersicht) – erst, wenn die Woche steht */
function NewMeal({ run }: { run: () => void }) {
  useNewParam(run);
  return null;
}
