/** Rezepte: Sammlung, Ansicht (Portionen umrechnen, Kochmodus) und Editor (Zutaten eintippen/einfügen, Schritte, Import). */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Dish, Ingredient, Meal } from '@shared/types';
import { addDays, fmtDate, startOfWeek } from '@shared/dates';
import { DISH_TAGS, RECIPE_UNITS, collectIngredients, formatAmount, formatMinutes, formatQtyUnit, parseIngredientLine, parseIngredientLines, scaleQty, type ShopLine } from '@shared/meals';
import { act } from '../../lib/actions';
import { api, errorText, fileUrl, shrinkImage, uploadFile, uuid } from '../../lib/api';
import { addToList, useApi } from '../../lib/query';
import { today } from '../../lib/format';
import { burst } from '../../lib/fx';
import { keepInView } from '../../lib/keyboard';
import { toast, toastError } from '../../lib/toast';
import { Icon } from '../../ui/icons';
import { Wizard } from '../../ui/Wizard';
import { usePhotoPick } from '../../ui/PhotoPick';
import { LinkedItems } from '../../ui/Links';
import { Glyph } from '../../ui/Glyph';
import { Fab } from '../../ui/Fab';
import { Button, Empty, Field, Help, IconButton, NumInput, Sheet, Skeleton, Stepper, confirmDialog } from '../../ui/kit';
import { ShareButton } from '../chat/share';

export function useDishes() {
  return useApi<Dish[]>(['dishes'], '/api/dishes');
}

const portions = (n: number) => (n === 1 ? 'Portion' : 'Portionen');

// ---------------------------------------------------------------- Sammlung

export function RecipeLibrary({ openId, onOpened }: { openId?: string | null; onOpened?: () => void } = {}) {
  const dishes = useDishes();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [view, setView] = useState<Dish | null>(null);
  const [edit, setEdit] = useState<Dish | 'new' | null>(null);
  const all = dishes.data ?? [];
  const tags = useMemo(() => [...new Set(all.flatMap((d) => d.tags))].sort((a, b) => a.localeCompare(b, 'de')), [all]);
  const s = q.trim().toLowerCase();
  const list = all.filter(
    (d) =>
      (tag === null || (tag === '♥' ? d.favorite : d.tags.includes(tag))) &&
      (!s || d.name.toLowerCase().includes(s) || d.tags.some((t) => t.toLowerCase().includes(s)) || d.ingredients.some((i) => i.name.toLowerCase().includes(s))),
  );
  // Verweis öffnen, sobald die Rezepte geladen sind
  useEffect(() => {
    if (!openId || !dishes.data) return;
    const d = dishes.data.find((x) => x.id === openId);
    if (d) setView(d);
    else toast('Rezept nicht gefunden', { kind: 'error' });
    onOpened?.();
  }, [openId, dishes.data, onOpened]);
  // nach dem Speichern die frische Fassung zeigen
  const current = view ? (all.find((d) => d.id === view.id) ?? view) : null;
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="quick-add" role="search">
        <Icon name="search" className="muted" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rezept oder Zutat suchen" aria-label="Rezepte durchsuchen" />
        {q && <IconButton icon="x" size="small" label="Suche leeren" onClick={() => setQ('')} />}
      </div>
      {(all.some((d) => d.favorite) || tags.length > 0) && (
        <div className="filter-bar" role="group" aria-label="Filter">
          <button type="button" className="chip" aria-pressed={tag === null} onClick={() => setTag(null)}>
            Alle
          </button>
          {all.some((d) => d.favorite) && (
            <button type="button" className="chip" aria-pressed={tag === '♥'} onClick={() => setTag(tag === '♥' ? null : '♥')}>
              <Icon name="heart" size={14} /> Lieblinge
            </button>
          )}
          {tags.map((t) => (
            <button key={t} type="button" className="chip" aria-pressed={tag === t} onClick={() => setTag(tag === t ? null : t)}>
              {t}
            </button>
          ))}
        </div>
      )}
      {dishes.isLoading && <Skeleton rows={4} />}
      <div className="recipe-grid">
        {list.map((d) => (
          <RecipeCard key={d.id} d={d} onOpen={() => setView(d)} />
        ))}
      </div>
      {dishes.data && !all.length && (
        <Empty icon="chef-hat" title="Euer Kochbuch ist noch leer" />
      )}
      {dishes.data && all.length > 0 && !list.length && <Empty icon="search" title="Nichts gefunden" />}
      <Fab label="Neues Rezept" onClick={() => setEdit('new')} />
      {current && !edit && <RecipeView dish={current} onClose={() => setView(null)} onEdit={() => setEdit(current)} />}
      {edit && (
        <RecipeEditor
          dish={edit === 'new' ? null : edit}
          onClose={(saved) => {
            setEdit(null);
            if (saved) setView(saved);
          }}
        />
      )}
    </div>
  );
}

function RecipeCard({ d, onOpen }: { d: Dish; onOpen: () => void }) {
  return (
    <button type="button" className="recipe-card" onClick={onOpen}>
      <div className="recipe-card-img">
        {d.photo ? (
          <img src={fileUrl(d.photo)} alt="" loading="lazy" />
        ) : (
          <span className="recipe-ph">
            <Glyph emoji="🍲" icon="cooking-pot" size={34} level="mark" />
          </span>
        )}
        {d.favorite && (
          <span className="recipe-fav" aria-label="Liebling">
            <Icon name="heart" size={14} />
          </span>
        )}
      </div>
      <div className="recipe-card-body">
        <span className="recipe-card-name">{d.name}</span>
        <span className="recipe-card-meta">
          {d.prepMinutes ? (
            <>
              <Icon name="timer" size={13} /> {formatMinutes(d.prepMinutes)}
            </>
          ) : d.ingredients.length ? (
            `${d.ingredients.length} Zutaten`
          ) : (
            'ohne Zutaten'
          )}
        </span>
      </div>
    </button>
  );
}

// ---------------------------------------------------------------- Ansicht

export function RecipeView({ dish, onClose, onEdit, servings: initial }: { dish: Dish; onClose: () => void; onEdit?: () => void; servings?: number | null }) {
  const [n, setN] = useState(initial ?? dish.servings ?? 2);
  const [done, setDone] = useState<Set<number>>(new Set());
  const [cook, setCook] = useState(false);
  const [plan, setPlan] = useState(false);
  const [shop, setShop] = useState(false);
  useWakeLock(cook);
  const base = dish.servings || 2;
  return (
    <Sheet
      open
      wide
      onClose={onClose}
      title={dish.name}
      actions={<ShareButton type="dish" id={dish.id} />}
      footer={
        <div className="recipe-actions">
          {onEdit && (
            <Button variant="ghost" icon="pencil" onClick={onEdit}>
              Bearbeiten
            </Button>
          )}
          <Button icon="shopping-cart" onClick={() => setShop(true)} disabled={!dish.ingredients.length}>
            Einkaufen
          </Button>
          <Button variant="primary" icon="calendar-plus" onClick={() => setPlan(true)}>
            Planen
          </Button>
        </div>
      }
    >
      <div className={`recipe-view${cook ? ' cooking' : ''}`}>
        {dish.photo && <img className="recipe-hero" src={fileUrl(dish.photo)} alt="" />}
        <div className="recipe-facts">
          {dish.prepMinutes ? (
            <span className="badge">
              <Icon name="timer" size={13} /> {formatMinutes(dish.prepMinutes)}
            </span>
          ) : null}
          {dish.favorite && (
            <span className="badge">
              <Icon name="heart" size={13} /> Liebling
            </span>
          )}
          {dish.tags.map((t) => (
            <span key={t} className="badge">
              {t}
            </span>
          ))}
          {dish.timesPlanned > 0 && <span className="badge muted-badge">{dish.timesPlanned}× gekocht</span>}
        </div>

        {dish.ingredients.length > 0 && (
          <section className="recipe-sec">
            <div className="recipe-sec-head">
              <h3>Zutaten</h3>
              <Stepper value={n} onChange={setN} min={1} max={50} label="Portionen" unit={portions} />
            </div>
            <ul className="ing-list">
              {dish.ingredients.map((i, k) => {
                const q = scaleQty(i.qty, base, n, i.unit);
                return (
                  <li key={k}>
                    <span className="ing-amt num">{formatQtyUnit(q, i.unit)}</span>
                    <span className="ing-name">
                      {i.name}
                      {i.note && <span className="muted"> · {i.note}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {dish.steps.length > 0 && (
          <section className="recipe-sec">
            <div className="recipe-sec-head">
              <h3>Zubereitung</h3>
              <Button size="small" variant={cook ? 'primary' : 'soft'} icon="flame" onClick={() => setCook(!cook)}>
                {cook ? 'Kochmodus an' : 'Kochmodus'}
              </Button>
            </div>
            <ol className="step-list">
              {dish.steps.map((s, k) => (
                <li key={k}>
                  <button
                    type="button"
                    aria-pressed={done.has(k)}
                    onClick={() => {
                      const d = new Set(done);
                      if (d.has(k)) d.delete(k);
                      else d.add(k);
                      setDone(d);
                      if (d.size === dish.steps.length) burst('food', null, 9);
                    }}
                  >
                    <span className="step-no">{done.has(k) ? <Icon name="check" size={15} strokeWidth={3} /> : k + 1}</span>
                    <span className="step-text">{s}</span>
                  </button>
                </li>
              ))}
            </ol>
          </section>
        )}

        {!dish.ingredients.length && !dish.steps.length && (
          <div className="banner small">
            <Icon name="pencil" size={16} />
            <span className="grow">Noch keine Zutaten oder Schritte – über „Bearbeiten“ ergänzen.</span>
          </div>
        )}

        {dish.notes && (
          <section className="recipe-sec">
            <h3>Notizen</h3>
            <p className="recipe-notes">{dish.notes}</p>
          </section>
        )}
        <section className="recipe-sec">
          <h3>Verknüpft</h3>
          <LinkedItems type="dish" id={dish.id} quick="task" />
        </section>
        {dish.recipeUrl && (
          <a className="btn ghost small" href={dish.recipeUrl} target="_blank" rel="noreferrer noopener">
            <Icon name="external" size={16} /> Original-Rezept öffnen
          </a>
        )}
      </div>
      {plan && <PlanDay dish={dish} servings={n} onClose={() => setPlan(false)} onDone={onClose} />}
      {shop && (
        <ShopIngredients
          title={dish.name}
          meals={[{ id: '', date: today(), slot: 'any', dishId: dish.id, title: dish.name, note: null, sort: 0, servings: n, shoppedAt: null, version: 0 }]}
          dishes={[dish]}
          onClose={() => setShop(false)}
        />
      )}
    </Sheet>
  );
}

/** Bildschirm im Kochmodus anlassen (wo unterstützt) */
function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on) return;
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    const get = () =>
      nav.wakeLock
        ?.request('screen')
        .then((l) => (lock = l))
        .catch(() => undefined);
    void get();
    const vis = () => document.visibilityState === 'visible' && void get();
    document.addEventListener('visibilitychange', vis);
    return () => {
      document.removeEventListener('visibilitychange', vis);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

/** Rezept an einem der nächsten Tage einplanen */
function PlanDay({ dish, servings, onClose, onDone }: { dish: Dish; servings: number; onClose: () => void; onDone: () => void }) {
  const t0 = today();
  const days = Array.from({ length: 14 }, (_, i) => addDays(t0, i));
  const plan = async (date: string) => {
    const id = uuid();
    const wk = startOfWeek(date);
    addToList<Meal>(['meals', wk, addDays(wk, 6)], { id, date, slot: 'any', dishId: dish.id, title: dish.name, note: null, sort: 99, servings: servings === dish.servings ? null : servings, shoppedAt: null, version: 0 });
    onClose();
    onDone();
    burst('food', null, 8);
    await act(
      'POST',
      '/api/meals',
      { id, date, slot: 'any', dishId: dish.id, servings: servings === dish.servings ? null : servings },
      { topics: ['meals', 'dishes'], label: 'Essen planen', queue: true, ok: `„${dish.name}“ am ${fmtDate(date, { weekday: true, short: true })} geplant` },
    );
  };
  return (
    <Sheet open onClose={onClose} title="Wann gibt's das?">
      <div className="day-pick">
        {days.map((d, i) => (
          <button key={d} type="button" onClick={() => void plan(d)}>
            <span className="tiny muted">{i === 0 ? 'Heute' : i === 1 ? 'Morgen' : fmtDate(d, { weekday: true, short: true }).split(',')[0]}</span>
            <span className="strong">{fmtDate(d, { short: true })}</span>
          </button>
        ))}
      </div>
      <p className="tiny muted" style={{ textAlign: "center", margin: 0 }}>
        Für {servings} {portions(servings)}
      </p>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Einkaufen


/** Zutaten (umgerechnet, zusammengefasst) auswählen und auf die Einkaufsliste setzen */
export function ShopIngredients({ meals, dishes, onClose, onSent, title, markMeals }: { meals: Meal[]; dishes: Dish[]; onClose: () => void; onSent?: () => void; title?: string; markMeals?: boolean }) {
  const lines = useMemo(() => collectIngredients(meals, dishes), [meals, dishes]);
  const [sel, setSel] = useState<Set<string>>(() => new Set(lines.filter((l) => !l.pantry).map((l) => l.key)));
  const toggle = (k: string) => {
    const n = new Set(sel);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    setSel(n);
  };
  const send = async () => {
    const items = lines.filter((l) => sel.has(l.key)).map(({ name, qty, unit, category }: ShopLine) => ({ name, qty, unit, category: category ?? null }));
    const mealIds = markMeals ? meals.map((m) => m.id).filter(Boolean) : [];
    if (!items.length && !mealIds.length) return;
    const r = await act<{ merged: number }>('POST', '/api/meals/to-shopping', { items, mealIds }, { closes: true, topics: ['shopping', 'meals'], label: 'Zutaten einkaufen', queue: true });
    if (r.ok || r.queued) {
      toast(items.length ? `${items.length} ${items.length === 1 ? 'Zutat' : 'Zutaten'} auf der Einkaufsliste` : 'Als eingekauft markiert');
      burst('sparkle', null, 8);
      onClose();
      onSent?.();
    }
  };
  const multi = meals.length > 1;
  return (
    <Sheet
      open
      onClose={onClose}
      title={title ? `Einkaufen: ${title}` : 'Zutaten einkaufen'}
      footer={
        <Button variant="primary" icon="shopping-cart" onClick={() => void send()} disabled={!sel.size && !markMeals}>
          {sel.size ? `${sel.size} auf die Liste` : 'Nichts nötig – als erledigt markieren'}
        </Button>
      }
    >
      <div className="list">
        {lines.map((l) => (
          <div key={l.key} className="list-item click shop-pick" onClick={() => toggle(l.key)}>
            <span className="check" role="checkbox" aria-checked={sel.has(l.key)} aria-label={l.name}>
              <Icon name="check" size={15} strokeWidth={3} />
            </span>
            <span className="grow">
              <span className={sel.has(l.key) ? 'strong' : 'muted'}>{l.name}</span>
              {(l.pantry || (multi && l.from.length)) && (
                <span className="tiny muted ellipsis" style={{ display: 'block' }}>
                  {[l.pantry ? 'meist im Vorrat' : null, multi ? l.from.join(', ') : null].filter(Boolean).join(' · ')}
                </span>
              )}
            </span>
            <span className="num small strong ing-amt">{formatQtyUnit(l.qty, l.unit)}</span>
          </div>
        ))}
      </div>
      {!lines.length && <Empty icon="shopping-cart" title="Keine Zutaten hinterlegt" />}
    </Sheet>
  );
}

// ---------------------------------------------------------------- Editor

interface Draft {
  name: string;
  photo: string | null;
  favorite: boolean;
  servings: number;
  prepMinutes: number | null;
  ingredients: Ingredient[];
  steps: string[];
  tags: string[];
  recipeUrl: string;
  notes: string;
}

const draftOf = (d: Dish | null, name = ''): Draft => ({
  name: d?.name ?? name,
  photo: d?.photo ?? null,
  favorite: d?.favorite ?? false,
  servings: d?.servings ?? 2,
  prepMinutes: d?.prepMinutes ?? null,
  ingredients: d?.ingredients ?? [],
  steps: d?.steps ?? [],
  tags: d?.tags ?? [],
  recipeUrl: d?.recipeUrl ?? '',
  notes: d?.notes ?? '',
});

export function RecipeEditor({ dish, onClose, initialName = '' }: { dish: Dish | null; onClose: (saved?: Dish) => void; initialName?: string }) {
  const start = useMemo(() => draftOf(dish, initialName), [dish, initialName]);
  const [d, setD] = useState<Draft>(start);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(d) !== JSON.stringify(start);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));

  const save = async () => {
    if (!d.name.trim()) return;
    setBusy(true);
    const body = {
      name: d.name.trim(),
      photo: d.photo,
      favorite: d.favorite,
      servings: d.servings,
      prepMinutes: d.prepMinutes,
      ingredients: d.ingredients.filter((i) => i.name.trim()),
      steps: d.steps.map((s) => s.trim()).filter(Boolean),
      tags: d.tags,
      recipeUrl: d.recipeUrl.trim() || null,
      notes: d.notes.trim() || null,
    };
    const r = dish
      ? await act<Dish>('PATCH', `/api/dishes/${dish.id}`, { ...body, baseVersion: dish.version }, { closes: true, topics: ['dishes', 'meals'], label: 'Rezept', ok: 'Rezept gespeichert' })
      : await act<Dish>('POST', '/api/dishes', { ...body, id: uuid() }, { closes: true, topics: ['dishes'], label: 'Rezept', ok: 'Rezept angelegt' });
    setBusy(false);
    if (r.ok) {
      if (!dish) burst('food', null, 10);
      onClose(r.data);
    }
  };
  const remove = async () => {
    if (!dish) return;
    if (!(await confirmDialog({ title: `„${dish.name}“ löschen?`, ok: 'Löschen', danger: true }))) return;
    const r = await act('DELETE', `/api/dishes/${dish.id}`, undefined, {
      closes: true, topics: ['dishes'],
      label: 'Rezept löschen',
      ok: 'Gelöscht',
      undo: () => void act('POST', `/api/dishes/${dish.id}/restore`, {}, { topics: ['dishes'], label: 'Wiederherstellen' }),
    });
    if (r.ok) onClose();
  };

  return (
    <Wizard
      wide
      title={dish ? 'Rezept bearbeiten' : 'Neues Rezept'}
      editing={!!dish}
      busy={busy}
      dirty={dirty}
      onClose={() => onClose()}
      onFinish={() => void save()}
      onDelete={dish ? () => void remove() : undefined}
      finishLabel={dish ? 'Speichern' : 'Rezept anlegen'}
      steps={[
        {
          key: 'dish',
          label: 'Gericht',
          title: 'Wie heißt das Gericht?',
          valid: !!d.name.trim(),
          content: (
            <div className="recipe-edit">
              {!dish && <ImportBox onDraft={(x) => setD((cur) => ({ ...cur, ...x }))} />}
              <div className="row" style={{ gap: 8 }}>
                <input
                  className="input recipe-title-input"
                  value={d.name}
                  placeholder="z. B. Linsensuppe"
                  aria-label="Name des Rezepts"
                  enterKeyHint="next"
                  maxLength={120}
                  onChange={(e) => set({ name: e.target.value })}
                />
                <IconButton icon="heart" label="Liebling" variant={d.favorite ? 'accent' : 'filled'} aria-pressed={d.favorite} onClick={() => set({ favorite: !d.favorite })} />
              </div>
              <PhotoHero value={d.photo} onChange={(photo) => set({ photo })} />
              <div className="recipe-quick">
                <div className="recipe-quick-box">
                  <span className="tiny muted strong">Portionen</span>
                  <Stepper value={d.servings} onChange={(servings) => set({ servings })} min={1} max={50} label="Portionen" />
                </div>
                <div className="recipe-quick-box">
                  <span className="tiny muted strong">Zeit (Minuten)</span>
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      className="input num"
                      inputMode="numeric"
                      aria-label="Zubereitungszeit in Minuten"
                      placeholder="–"
                      value={d.prepMinutes ?? ''}
                      onChange={(e) => {
                        const v = Number(e.target.value.replace(/\D/g, ''));
                        set({ prepMinutes: v > 0 ? Math.min(2000, v) : null });
                      }}
                    />
                  </div>
                  <div className="mini-chips">
                    {[15, 30, 45, 60].map((m) => (
                      <button key={m} type="button" aria-pressed={d.prepMinutes === m} onClick={() => set({ prepMinutes: d.prepMinutes === m ? null : m })}>
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ),
        },
        {
          key: 'ingredients',
          label: 'Zutaten',
          title: `Was kommt rein? (für ${d.servings} ${portions(d.servings)})`,
          content: (
            <div className="recipe-edit">
              <EditSection title="Zutaten" help="Menge, Einheit und Zutat in einem eintippen, z. B. „2 EL Olivenöl“ oder „½ Bund Petersilie, gehackt“ (nach dem Komma steht ein Hinweis). Ganze Zutatenlisten lassen sich auch einfügen. Salz, Öl, Gewürze & Co. werden beim Einkaufen nicht vorausgewählt.">
                <IngredientEditor value={d.ingredients} onChange={(ingredients) => set({ ingredients })} />
              </EditSection>
            </div>
          ),
        },
        {
          key: 'steps',
          label: 'Zubereitung',
          title: 'Wie wird es gemacht?',
          content: (
            <div className="recipe-edit">
              <EditSection title="Zubereitung" hint={d.steps.length ? `${d.steps.length} Schritte` : undefined} help="Ein Schritt pro Feld. Mehrere Zeilen auf einmal einfügen ergibt mehrere Schritte. In der Rezeptansicht bleibt im Kochmodus der Bildschirm an.">
                <StepEditor value={d.steps} onChange={(steps) => set({ steps })} />
              </EditSection>
            </div>
          ),
        },
        {
          key: 'more',
          label: 'Details',
          title: 'Noch etwas dazu?',
          content: (
            <div className="recipe-edit">
              <EditSection title="Schlagworte">
                <TagPicker value={d.tags} onChange={(tags) => set({ tags })} />
              </EditSection>
              <Field label="Notizen">
                <textarea className="textarea" value={d.notes} placeholder="z. B. Tipps, Varianten, was beim letzten Mal anders war" onChange={(e) => set({ notes: e.target.value })} />
              </Field>
              <Field label="Link zum Original (optional)">
                <input className="input" value={d.recipeUrl} placeholder="https://…" inputMode="url" onChange={(e) => set({ recipeUrl: e.target.value })} />
              </Field>
            </div>
          ),
        },
      ]}
    />
  );
}

function EditSection({ title, hint, help, children }: { title: string; hint?: string; help?: string; children: ReactNode }) {
  return (
    <section className="recipe-sec">
      <div className="recipe-sec-head">
        <h3>
          {title}
          {help && <Help>{help}</Help>}
        </h3>
        {hint && <span className="small muted">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/** Rezept von einer Webseite übernehmen */
function ImportBox({ onDraft }: { onDraft: (d: Partial<Draft>) => void }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!/^https?:\/\/\S+$/i.test(url.trim())) return toastError('Bitte einen vollständigen Link einfügen (https://…)');
    setBusy(true);
    try {
      const r = await api<{ name: string; ingredients: Ingredient[]; steps: string[]; servings: number | null; prepMinutes: number | null; recipeUrl: string; found: boolean }>('POST', '/api/dishes/import', { url: url.trim() });
      onDraft({
        ...(r.name ? { name: r.name } : {}),
        ...(r.ingredients.length ? { ingredients: r.ingredients } : {}),
        ...(r.steps.length ? { steps: r.steps } : {}),
        ...(r.servings ? { servings: r.servings } : {}),
        ...(r.prepMinutes ? { prepMinutes: r.prepMinutes } : {}),
        recipeUrl: r.recipeUrl,
      });
      if (r.found) toast(`Übernommen: ${r.ingredients.length} Zutaten, ${r.steps.length} Schritte – bitte kurz prüfen`);
      else toast('Auf der Seite stehen keine Rezeptdaten – Titel und Link übernommen');
      setOpen(false);
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button type="button" className="banner click" onClick={() => setOpen(true)}>
        <Icon name="globe" size={18} />
        <span className="grow strong">Rezept von Webseite übernehmen</span>
        <Icon name="chevron-right" size={16} />
      </button>
    );
  return (
    <form
      className="quick-add"
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <Icon name="link" className="muted" />
      <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… Link zum Rezept" inputMode="url" aria-label="Link zum Rezept" autoFocus />
      <Button type="submit" size="small" variant="primary" loading={busy} disabled={!url.trim()}>
        Übernehmen
      </Button>
    </form>
  );
}

/** Großes Foto oben: direkt aufnehmen oder aus der Galerie */
function PhotoHero({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const pick = async (f?: File) => {
    if (!f) return;
    setBusy(true);
    try {
      const r = await uploadFile(await shrinkImage(f), f.name);
      onChange(r.id);
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const p = usePhotoPick((files) => void pick(files[0]));
  return (
    <div className={`photo-hero${value ? ' has' : ''}`}>
      {p.inputs}
      {value ? (
        <>
          <img src={fileUrl(value)} alt="" />
          <div className="photo-hero-btns">
            {p.hasCamera && <IconButton icon="camera" label="Neu aufnehmen" size="small" onClick={p.camera} disabled={busy} />}
            <IconButton icon="image" label="Anderes Foto" size="small" onClick={p.gallery} disabled={busy} />
            <IconButton icon="x" label="Foto entfernen" size="small" onClick={() => onChange(null)} />
          </div>
        </>
      ) : busy ? (
        <div className="photo-hero-add">
          <Icon name="camera" size={24} />
          <span>Lädt …</span>
        </div>
      ) : (
        <div className="photo-hero-pick">
          {p.hasCamera && (
            <button type="button" className="photo-hero-add" onClick={p.camera}>
              <Icon name="camera" size={24} />
              <span>Kamera</span>
            </button>
          )}
          <button type="button" className="photo-hero-add" onClick={p.gallery}>
            <Icon name="image" size={24} />
            <span>{p.hasCamera ? 'Galerie' : 'Foto hinzufügen'}</span>
          </button>
        </div>
      )}
    </div>
  );
}

const ingText = (i: Ingredient) => (i.note ? `${i.name}, ${i.note}` : i.name);
function splitNote(text: string): { name: string; note: string | null } {
  const k = text.search(/,(?!\d)/);
  return k > 0 ? { name: text.slice(0, k).trim(), note: text.slice(k + 1).trim() || null } : { name: text, note: null };
}

/** Zutaten: Zeilen bearbeiten; unten „200 g Mehl“ eintippen (Enter) oder eine ganze Liste einfügen */
function IngredientEditor({ value, onChange }: { value: Ingredient[]; onChange: (v: Ingredient[]) => void }) {
  const [line, setLine] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const preview = line.trim() ? parseIngredientLine(line) : null;
  const upd = (k: number, p: Partial<Ingredient>) => onChange(value.map((x, j) => (j === k ? { ...x, ...p } : x)));
  const add = (items: Ingredient[]) => {
    if (!items.length) return;
    onChange([...value, ...items].slice(0, 80));
    setLine('');
    // Tastatur offen lassen (Fokus bleibt im Feld) und das Feld über der Tastatur halten
    inputRef.current?.focus({ preventScroll: true });
    keepInView(boxRef.current);
  };
  return (
    <div className="col" style={{ gap: 6 }}>
      {value.length > 0 && (
        <div className="ing-rows">
          {value.map((i, k) => (
            <div key={k} className="ing-row">
              <NumInput
                className="input num ing-qty"
                decimals
                nullable
                min={0}
                max={99999}
                aria-label={`Menge ${i.name}`}
                placeholder="–"
                value={i.qty ?? null}
                onChange={(v) => upd(k, { qty: v || null })}
              />
              <select className="select ing-unit" aria-label={`Einheit ${i.name}`} value={i.unit ?? ''} onChange={(e) => upd(k, { unit: e.target.value || null })}>
                <option value="">–</option>
                {[...new Set([...(i.unit && !RECIPE_UNITS.includes(i.unit) ? [i.unit] : []), ...RECIPE_UNITS])].map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
              <input className="input ing-name-input" aria-label="Zutat" value={ingText(i)} onChange={(e) => upd(k, { ...splitNote(e.target.value) })} />
              <IconButton icon="x" size="small" label={`${i.name} entfernen`} onClick={() => onChange(value.filter((_, j) => j !== k))} />
            </div>
          ))}
        </div>
      )}
      <div ref={boxRef} className="ing-add-box">
      <form
        className="quick-add ing-add"
        onSubmit={(e) => {
          e.preventDefault();
          const p = parseIngredientLine(line);
          if (p) add([p]);
        }}
      >
        <Icon name="plus" className="muted" />
        <input
          ref={inputRef}
          value={line}
          onChange={(e) => setLine(e.target.value)}
          onPaste={(e) => {
            const t = e.clipboardData.getData('text');
            if (t.includes('\n')) {
              e.preventDefault();
              add(parseIngredientLines(t));
            }
          }}
          placeholder="z. B. 200 g Mehl"
          aria-label="Zutat hinzufügen"
          enterKeyHint="enter"
          autoComplete="off"
        />
        {line.trim() && (
          // Fokus nicht an den Knopf abgeben – sonst klappt am iPhone die Tastatur zu und wieder auf
          <Button type="submit" size="small" variant="primary" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
            Dazu
          </Button>
        )}
      </form>
      {preview ? (
        <div className="tiny muted ing-preview">
          Wird zu: <span className="strong">{[formatAmount(preview.qty), preview.unit].filter(Boolean).join(' ') || 'ohne Menge'}</span> · {preview.name}
          {preview.note ? ` (${preview.note})` : ''}
        </div>
      ) : null}
      </div>
    </div>
  );
}

/** Zubereitungsschritte: nummeriert, verschieben, einfügen von mehreren Zeilen */
function StepEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const add = (items: string[]) => {
    const l = items.map((s) => s.trim()).filter(Boolean);
    if (!l.length) return;
    onChange([...value, ...l].slice(0, 40));
    setText('');
    ref.current?.focus({ preventScroll: true });
    keepInView(ref.current?.parentElement, 52);
  };
  const move = (k: number, dir: -1 | 1) => {
    const l = [...value];
    const j = k + dir;
    if (j < 0 || j >= l.length) return;
    [l[k], l[j]] = [l[j], l[k]];
    onChange(l);
  };
  return (
    <div className="col" style={{ gap: 8 }}>
      {value.map((s, k) => (
        <div key={k} className="step-edit">
          <span className="step-no">{k + 1}</span>
          <textarea className="textarea" rows={2} aria-label={`Schritt ${k + 1}`} value={s} onChange={(e) => onChange(value.map((x, j) => (j === k ? e.target.value : x)))} />
          <div className="step-tools">
            <IconButton icon="chevron-up" size="small" label={`Schritt ${k + 1} nach oben`} disabled={k === 0} onClick={() => move(k, -1)} />
            <IconButton icon="chevron-down" size="small" label={`Schritt ${k + 1} nach unten`} disabled={k === value.length - 1} onClick={() => move(k, 1)} />
            <IconButton icon="x" size="small" label={`Schritt ${k + 1} entfernen`} onClick={() => onChange(value.filter((_, j) => j !== k))} />
          </div>
        </div>
      ))}
      <div className="step-edit step-new">
        <span className="step-no">{value.length + 1}</span>
        <textarea
          ref={ref}
          className="textarea"
          rows={2}
          value={text}
          placeholder={value.length ? 'Nächster Schritt …' : 'Erster Schritt, z. B. „Zwiebeln würfeln und in Öl glasig dünsten.“'}
          aria-label="Neuer Schritt"
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const t = e.clipboardData.getData('text');
            if (t.includes('\n')) {
              e.preventDefault();
              add(t.split(/\r?\n+/).map((x) => x.replace(/^\s*(\d+[.)]|[-•*])\s*/, '')));
            }
          }}
        />
      </div>
      <Button size="small" icon="plus" onClick={() => add([text])} disabled={!text.trim()} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
        Schritt hinzufügen
      </Button>
    </div>
  );
}

function TagPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [t, setT] = useState('');
  const all = [...new Set([...DISH_TAGS, ...value])];
  const toggle = (x: string) => onChange(value.includes(x) ? value.filter((y) => y !== x) : [...value, x].slice(0, 10));
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="chips wrap">
        {all.map((x) => (
          <button key={x} type="button" className="chip" aria-pressed={value.includes(x)} onClick={() => toggle(x)}>
            {x}
          </button>
        ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (t.trim()) toggle(t.trim().slice(0, 30));
          setT('');
        }}
      >
        <input className="input" value={t} placeholder="Eigenes Schlagwort" aria-label="Eigenes Schlagwort" onChange={(e) => setT(e.target.value)} />
        <IconButton icon="plus" label="Schlagwort hinzufügen" disabled={!t.trim()} type="submit" />
      </form>
    </div>
  );
}
