/** Rezepte: Zutatenzeilen verstehen, Portionen umrechnen, Zutaten für den Einkauf zusammenfassen. */
import type { Dish, Ingredient, Meal } from './types';
import { normalizeName } from './shopping';

/** Einheiten im Rezept-Editor (Küche + Einkauf) */
export const RECIPE_UNITS = ['g', 'kg', 'ml', 'l', 'EL', 'TL', 'Prise', 'Stk', 'Zehe', 'Bund', 'Dose', 'Pck', 'Becher', 'Scheibe', 'Tasse', 'Glas'];

/** Küchenmaße, die man nicht so einkauft – auf der Einkaufsliste nur der Name */
const KITCHEN_ONLY = new Set(['EL', 'TL', 'Prise', 'Msp', 'Tasse', 'Spritzer', 'Schuss', 'etwas']);

/** Typischer Vorrat: beim Einkaufen standardmäßig abgewählt */
const PANTRY = ['salz', 'pfeffer', 'wasser', 'öl', 'olivenöl', 'rapsöl', 'sonnenblumenöl', 'zucker', 'essig', 'paprikapulver', 'muskat', 'oregano', 'zimt', 'backpulver', 'brühe', 'gemüsebrühe'];

export function isPantry(name: string): boolean {
  const n = normalizeName(name);
  return PANTRY.some((p) => n === p || n.endsWith(` ${p}`) || n.startsWith(`${p} `));
}

const UNIT_WORDS: Record<string, string> = {
  g: 'g', gr: 'g', gramm: 'g', kg: 'kg', kilo: 'kg', kilogramm: 'kg',
  ml: 'ml', milliliter: 'ml', l: 'l', liter: 'l', cl: 'cl', dl: 'dl',
  el: 'EL', esslöffel: 'EL', essl: 'EL', tl: 'TL', teelöffel: 'TL', teel: 'TL',
  prise: 'Prise', prisen: 'Prise', msp: 'Msp', messerspitze: 'Msp',
  stk: 'Stk', stück: 'Stk', st: 'Stk',
  zehe: 'Zehe', zehen: 'Zehe', bund: 'Bund', dose: 'Dose', dosen: 'Dose',
  pck: 'Pck', pckg: 'Pck', packung: 'Pck', packungen: 'Pck', päckchen: 'Pck', pk: 'Pck',
  becher: 'Becher', scheibe: 'Scheibe', scheiben: 'Scheibe', tasse: 'Tasse', tassen: 'Tasse',
  glas: 'Glas', gläser: 'Glas', handvoll: 'Handvoll', spritzer: 'Spritzer', schuss: 'Schuss', etwas: 'etwas',
  tbsp: 'EL', tsp: 'TL', cup: 'Tasse', cups: 'Tasse',
};

const FRACTIONS: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };

function parseNumber(s: string): number | null {
  let t = s.trim();
  for (const [f, v] of Object.entries(FRACTIONS)) {
    if (t === f) return v;
    if (t.endsWith(f)) return (Number(t.slice(0, -1)) || 0) + v;
  }
  const frac = t.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : null;
  const mixed = t.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  t = t.replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * „200 g Mehl“, „2 EL Olivenöl“, „½ Bund Petersilie“, „1 Prise Salz“, „3-4 Tomaten, gewürfelt“,
 * „1 Dose (400 g) Tomaten“, „Salz und Pfeffer“ → Zutat mit Menge, Einheit, Name und Hinweis.
 */
export function parseIngredientLine(raw: string): Ingredient | null {
  let s = raw.replace(/^[\s\-–•*·▢□☐]+/, '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  let note: string | null = null;
  // Hinweis nach Komma: „Zwiebel, fein gehackt“
  // Komma als Dezimaltrenner („1,5 l“) nicht als Hinweis werten
  const comma = s.search(/,(?!\d)/);
  if (comma > 0) {
    note = s.slice(comma + 1).trim() || null;
    s = s.slice(0, comma).trim();
  }
  // Klammern: „1 Dose (400 g) Tomaten“ → Hinweis
  const par = s.match(/\(([^)]*)\)/);
  if (par) {
    note = [par[1].trim(), note].filter(Boolean).join(', ') || null;
    s = s.replace(par[0], ' ').replace(/\s+/g, ' ').trim();
  }
  const numRe = '(\\d+\\s+\\d+\\/\\d+|\\d+\\s*\\/\\s*\\d+|\\d*[½¼¾⅓⅔⅛]|\\d+(?:[.,]\\d+)?)';
  const m = s.match(new RegExp(`^${numRe}(?:\\s*[-–]\\s*${numRe})?\\s*(.*)$`));
  let qty: number | null = null;
  let rest = s;
  if (m) {
    qty = parseNumber(m[2] ?? m[1]);
    rest = m[3].trim();
  }
  let unit: string | null = null;
  const um = rest.match(/^([A-Za-zÄÖÜäöüß]+)\.?(?:\s+|$)(.*)$/);
  if (um && UNIT_WORDS[um[1].toLowerCase()] && (um[2] || qty !== null)) {
    unit = UNIT_WORDS[um[1].toLowerCase()];
    rest = um[2].trim();
  }
  if (unit === 'cl' && qty !== null) [qty, unit] = [qty * 10, 'ml'];
  if (unit === 'dl' && qty !== null) [qty, unit] = [qty * 100, 'ml'];
  if (unit === 'Stk' && !rest) return null;
  const name = cap(rest.replace(/^(von|vom)\s+/i, '').trim());
  if (!name) return null;
  return { name: name.slice(0, 100), qty: qty !== null ? Math.round(qty * 1000) / 1000 : null, unit, note: note ? note.slice(0, 120) : null };
}

/** Mehrere Zeilen (z. B. eingefügt) → Zutaten */
export function parseIngredientLines(text: string): Ingredient[] {
  return text
    .split(/\r?\n/)
    .map(parseIngredientLine)
    .filter((i): i is Ingredient => !!i);
}

/** Menge hübsch: 0,5 → „½“, 1.25 → „1¼“, 200 → „200“ */
export function formatAmount(qty: number | null): string {
  if (qty === null || qty === undefined) return '';
  const whole = Math.floor(qty + 1e-9);
  const rest = qty - whole;
  const f = Object.entries(FRACTIONS).find(([, v]) => Math.abs(v - rest) < 0.02);
  if (f && whole < 10) return `${whole || ''}${f[0]}`;
  const r = qty >= 100 ? Math.round(qty) : Math.round(qty * 10) / 10;
  return String(r).replace('.', ',');
}

export function formatIngredient(i: Ingredient): string {
  return [formatAmount(i.qty), i.unit, i.name].filter(Boolean).join(' ');
}

/** Menge für andere Portionenzahl; Stückzahlen auf halbe runden */
export function scaleQty(qty: number | null, from: number, to: number, unit: string | null = null): number | null {
  if (qty === null || !from || from === to) return qty;
  const v = (qty * to) / from;
  if (!unit || unit === 'Stk' || unit === 'Zehe' || unit === 'Dose' || unit === 'Bund' || unit === 'Pck') return Math.max(0.5, Math.round(v * 2) / 2);
  if (unit === 'g' || unit === 'ml') return v >= 50 ? Math.round(v / 5) * 5 : Math.round(v);
  return Math.round(v * 100) / 100;
}

/** g/kg und ml/l zusammenführen */
function base(unit: string | null, qty: number | null): { unit: string | null; qty: number | null } {
  if (qty === null) return { unit, qty };
  if (unit === 'kg') return { unit: 'g', qty: qty * 1000 };
  if (unit === 'l') return { unit: 'ml', qty: qty * 1000 };
  return { unit, qty };
}
function pretty(unit: string | null, qty: number | null): { unit: string | null; qty: number | null } {
  if (qty === null) return { unit, qty };
  if (unit === 'g' && qty >= 1000) return { unit: 'kg', qty: Math.round(qty / 10) / 100 };
  if (unit === 'ml' && qty >= 1000) return { unit: 'l', qty: Math.round(qty / 10) / 100 };
  return { unit, qty: Math.round(qty * 100) / 100 };
}

/** Menge + Einheit für die Anzeige (1000 g → 1 kg) */
export function formatQtyUnit(qty: number | null, unit: string | null): string {
  const p = pretty(unit, qty);
  return [formatAmount(p.qty), p.unit].filter(Boolean).join(' ');
}

export interface ShopLine extends Ingredient {
  key: string;
  /** Gerichte, die die Zutat brauchen */
  from: string[];
  /** Vorrat (Salz, Öl …) – standardmäßig nicht ausgewählt */
  pantry: boolean;
}

/**
 * Zutaten mehrerer geplanter Essen für den Einkauf: nach Portionen umgerechnet, gleiche Zutaten zusammengefasst,
 * Küchenmaße (EL, TL, Prise) ohne Menge.
 */
export function collectIngredients(meals: Meal[], dishes: Dish[]): ShopLine[] {
  const m = new Map<string, ShopLine>();
  for (const meal of meals) {
    const d = dishes.find((x) => x.id === meal.dishId);
    if (!d) continue;
    const want = meal.servings ?? d.servings ?? 2;
    for (const i of d.ingredients) {
      const kitchen = !!i.unit && KITCHEN_ONLY.has(i.unit);
      const scaled = kitchen ? null : scaleQty(i.qty, d.servings || 2, want, i.unit);
      const b = kitchen ? { unit: null, qty: null } : base(i.unit, scaled);
      const key = `${normalizeName(i.name)}|${b.unit ?? ''}`;
      const prev = m.get(key);
      if (prev) {
        prev.qty = prev.qty !== null && b.qty !== null ? prev.qty + b.qty : (prev.qty ?? b.qty);
        if (!prev.from.includes(d.name)) prev.from.push(d.name);
      } else {
        m.set(key, { name: i.name, qty: b.qty, unit: b.unit, category: i.category ?? null, key, from: [d.name], pantry: isPantry(i.name) });
      }
    }
  }
  return [...m.values()].map((l) => ({ ...l, ...pretty(l.unit, l.qty) })).sort((a, b) => Number(a.pantry) - Number(b.pantry) || a.name.localeCompare(b.name, 'de'));
}

/** ISO-8601-Dauer (PT1H30M) → Minuten */
export function isoMinutes(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = s.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m) return null;
  const v = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return v > 0 && v < 10000 ? v : null;
}

export function formatMinutes(min: number | null): string {
  if (!min) return '';
  if (min < 60) return `${min} Min.`;
  const h = Math.floor(min / 60);
  const r = min % 60;
  return r ? `${h} Std. ${r} Min.` : `${h} Std.`;
}

/** Vorschläge für Schlagworte */
export const DISH_TAGS = ['schnell', 'vegetarisch', 'vegan', 'Pasta', 'Fleisch', 'Fisch', 'Suppe', 'Salat', 'Ofen', 'Backen', 'Frühstück', 'Meal Prep', 'Gäste', 'Lieblingsessen'];
