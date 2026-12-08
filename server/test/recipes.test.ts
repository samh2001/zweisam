import { describe, it, expect, beforeAll } from 'vitest';
import { household, today, addDays, type Household } from './helpers';
import { collectIngredients, formatAmount, parseIngredientLine, parseIngredientLines, scaleQty } from '@shared/meals';
import { parseRecipeHtml } from '../src/services/recipeImport';
import type { Dish, Meal } from '@shared/types';

let h: Household;
beforeAll(async () => {
  h = await household();
});

describe('Zutatenzeilen verstehen', () => {
  it('übliche Schreibweisen', () => {
    expect(parseIngredientLine('200 g Mehl')).toMatchObject({ name: 'Mehl', qty: 200, unit: 'g' });
    expect(parseIngredientLine('2 EL Olivenöl')).toMatchObject({ name: 'Olivenöl', qty: 2, unit: 'EL' });
    expect(parseIngredientLine('½ Bund Petersilie')).toMatchObject({ name: 'Petersilie', qty: 0.5, unit: 'Bund' });
    expect(parseIngredientLine('1 Prise Salz')).toMatchObject({ name: 'Salz', qty: 1, unit: 'Prise' });
    expect(parseIngredientLine('3-4 Tomaten, gewürfelt')).toMatchObject({ name: 'Tomaten', qty: 4, unit: null, note: 'gewürfelt' });
    expect(parseIngredientLine('1 Dose (400 g) gehackte Tomaten')).toMatchObject({ name: 'Gehackte Tomaten', qty: 1, unit: 'Dose', note: '400 g' });
    expect(parseIngredientLine('1,5 l Milch')).toMatchObject({ name: 'Milch', qty: 1.5, unit: 'l' });
    expect(parseIngredientLine('2 Zehen Knoblauch')).toMatchObject({ name: 'Knoblauch', qty: 2, unit: 'Zehe' });
    expect(parseIngredientLine('Salz und Pfeffer')).toMatchObject({ name: 'Salz und Pfeffer', qty: null, unit: null });
    expect(parseIngredientLine('  ')).toBe(null);
    expect(parseIngredientLines('200 g Mehl\n\n- 3 Eier\n• 1 Pck. Backpulver')).toHaveLength(3);
  });

  it('Mengen anzeigen und umrechnen', () => {
    expect(formatAmount(0.5)).toBe('½');
    expect(formatAmount(1.25)).toBe('1¼');
    expect(formatAmount(200)).toBe('200');
    expect(scaleQty(500, 4, 2, 'g')).toBe(250);
    expect(scaleQty(3, 4, 2, null)).toBe(1.5);
    expect(scaleQty(1, 2, 3, 'Zehe')).toBe(1.5);
  });

  it('Einkauf: Portionen, zusammenfassen, Küchenmaße ohne Menge, Vorrat abgewählt', () => {
    const dish = (id: string, servings: number, ingredients: Dish['ingredients']): Dish =>
      ({ id, name: id, servings, ingredients, steps: [], prepMinutes: null, tags: [], favorite: false, notes: null, photo: null, recipeUrl: null, lastPlanned: null, timesPlanned: 0, version: 1 }) as Dish;
    const meal = (dishId: string, servings: number | null): Meal => ({ id: dishId + servings, date: today(), slot: 'any', dishId, title: dishId, note: null, sort: 0, servings, shoppedAt: null, version: 1 });
    const a = dish('Pasta', 2, [
      { name: 'Spaghetti', qty: 250, unit: 'g' },
      { name: 'Olivenöl', qty: 2, unit: 'EL' },
      { name: 'Salz', qty: 1, unit: 'Prise' },
    ]);
    const b = dish('Auflauf', 4, [{ name: 'spaghetti', qty: 1, unit: 'kg' }]);
    const l = collectIngredients([meal('Pasta', 4), meal('Auflauf', null)], [a, b]);
    const sp = l.find((x) => x.name.toLowerCase() === 'spaghetti')!;
    expect(sp).toMatchObject({ qty: 1.5, unit: 'kg' });
    expect(sp.from).toEqual(['Pasta', 'Auflauf']);
    expect(l.find((x) => x.name === 'Olivenöl')).toMatchObject({ qty: null, unit: null, pantry: true });
    expect(l.find((x) => x.name === 'Salz')?.pantry).toBe(true);
  });
});

describe('Rezept von Webseite', () => {
  it('liest schema.org/Recipe (JSON-LD, @graph, HowToSection)', () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebPage', name: 'x' },
        {
          '@type': ['Recipe'],
          name: 'Linsen&shy;suppe &amp; Brot',
          recipeYield: ['4 Portionen'],
          totalTime: 'PT1H15M',
          recipeIngredient: ['250 g rote Linsen', '1 Zwiebel, gewürfelt', '1 TL Kreuzkümmel'],
          recipeInstructions: [
            { '@type': 'HowToSection', itemListElement: [{ '@type': 'HowToStep', text: 'Zwiebel anschwitzen.' }] },
            { '@type': 'HowToStep', text: 'Linsen dazu und <b>20 Minuten</b> köcheln.' },
          ],
        },
      ],
    })}</script></head><body></body></html>`;
    const r = parseRecipeHtml(html, 'https://rezepte.example/linsen');
    expect(r.found).toBe(true);
    expect(r.name).toContain('suppe & Brot');
    expect(r.servings).toBe(4);
    expect(r.prepMinutes).toBe(75);
    expect(r.ingredients).toHaveLength(3);
    expect(r.ingredients[1]).toMatchObject({ name: 'Zwiebel', qty: 1, note: 'gewürfelt' });
    expect(r.steps).toEqual(['Zwiebel anschwitzen.', 'Linsen dazu und 20 Minuten köcheln.']);
  });

  it('ohne Rezeptdaten: nur der Titel', () => {
    const r = parseRecipeHtml('<html><head><title>Omas Kuchen</title></head></html>', 'https://rezepte.example/k');
    expect(r).toMatchObject({ found: false, name: 'Omas Kuchen', ingredients: [] });
  });

  it('Import ohne Internet wird ehrlich abgelehnt', async () => {
    const r = await h.a.post('/api/dishes/import', { url: 'https://rezepte.example/x' });
    expect(r.status).toBe(400);
  });
});

describe('Rezepte und Wochenplan', () => {
  it('Rezept mit Portionen, Zeit, Schritten; Essen mit Portionen; Einkauf markiert die Woche', async () => {
    const d = await h.a.post('/api/dishes', {
      name: 'Shakshuka',
      servings: 2,
      prepMinutes: 25,
      steps: ['Paprika anbraten', 'Eier hineinschlagen'],
      ingredients: [
        { name: 'Eier', qty: 4, unit: null },
        { name: 'Paprika', qty: 2, unit: null, note: 'rot' },
      ],
    });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body).toMatchObject({ servings: 2, prepMinutes: 25, steps: ['Paprika anbraten', 'Eier hineinschlagen'] });
    expect(d.body.ingredients[1].note).toBe('rot');
    const p = await h.a.patch(`/api/dishes/${d.body.id}`, { servings: 3, steps: ['Alles in eine Pfanne'] });
    expect(p.body).toMatchObject({ servings: 3, prepMinutes: 25, steps: ['Alles in eine Pfanne'] });
    expect((await h.a.post('/api/dishes', { name: 'X', servings: 0 })).status).toBe(400);

    const m = await h.b.post('/api/meals', { date: addDays(today(), 2), dishId: d.body.id, servings: 4 });
    expect(m.body).toMatchObject({ servings: 4, shoppedAt: null });
    const s = await h.b.post('/api/meals/to-shopping', { items: [{ name: 'Eier', qty: 6, unit: null }], mealIds: [m.body.id] });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const list = (await h.a.get(`/api/meals?from=${today()}&to=${addDays(today(), 7)}`)).body as Meal[];
    expect(list.find((x) => x.id === m.body.id)?.shoppedAt).toBeTruthy();
    const u = await h.a.patch(`/api/meals/${m.body.id}`, { shopped: false });
    expect(u.body.shoppedAt).toBe(null);
    expect((await h.a.post('/api/meals/to-shopping', { items: [] })).status).toBe(400);
  });
});
