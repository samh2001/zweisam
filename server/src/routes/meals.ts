import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, json, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { actor, auth, badRequest, conflict, idParam, notFound, parse, zDate, zId } from '../lib/http';
import { assertFile } from '../lib/files';
import { addItem, itemDto } from './shopping';
import { addDays, fmtDate } from '@shared/dates';
import { partnerDid } from '../services/activity';
import { importRecipe } from '../services/recipeImport';
import type { Dish, Ingredient, Meal } from '@shared/types';

interface DishRow {
  id: string;
  name: string;
  ingredients: string;
  recipe_url: string | null;
  photo_file: string | null;
  favorite: number;
  tags: string;
  notes: string | null;
  servings: number;
  prep_minutes: number | null;
  steps: string;
  version: number;
  deleted_at: string | null;
}
interface MealRow {
  id: string;
  date: string;
  slot: Meal['slot'];
  dish_id: string | null;
  title: string;
  note: string | null;
  sort: number;
  servings: number | null;
  shopped_at: string | null;
  version: number;
}

function dishDto(r: DishRow): Dish {
  const stats = db().prepare('SELECT MAX(date) AS last, COUNT(*) AS n FROM meals WHERE dish_id = ?').get(r.id) as { last: string | null; n: number };
  return {
    id: r.id,
    name: r.name,
    ingredients: json<Ingredient[]>(r.ingredients, []),
    recipeUrl: r.recipe_url,
    photo: r.photo_file,
    favorite: !!r.favorite,
    tags: json<string[]>(r.tags, []),
    notes: r.notes,
    servings: r.servings || 2,
    prepMinutes: r.prep_minutes,
    steps: json<string[]>(r.steps, []),
    lastPlanned: stats.last,
    timesPlanned: stats.n,
    version: r.version,
  };
}

const mealDto = (r: MealRow): Meal => ({ id: r.id, date: r.date, slot: r.slot, dishId: r.dish_id, title: r.title, note: r.note, sort: r.sort, servings: r.servings, shoppedAt: r.shopped_at, version: r.version });

const zIngredient = z.object({
  name: z.string().trim().min(1).max(100),
  qty: z.number().positive().max(100000).nullable().optional().default(null),
  unit: z.string().trim().max(20).nullable().optional().default(null),
  category: z.string().trim().max(60).nullable().optional(),
  note: z.string().trim().max(120).nullable().optional(),
});
const zDish = z.object({
  name: z.string().trim().min(1).max(120),
  ingredients: z.array(zIngredient).max(80).default([]),
  recipeUrl: z
    .string()
    .trim()
    .max(500)
    .refine((s) => !s || /^https?:\/\//.test(s), 'Link muss mit http(s):// beginnen')
    .nullable()
    .optional(),
  photo: z.string().max(64).nullable().optional(),
  favorite: z.boolean().optional(),
  tags: z.array(z.string().trim().max(30)).max(10).optional(),
  notes: z.string().max(2000).nullable().optional(),
  servings: z.number().int().min(1).max(50).optional(),
  prepMinutes: z.number().int().min(1).max(2000).nullable().optional(),
  steps: z.array(z.string().trim().min(1).max(2000)).max(40).optional(),
});
const zServings = z.number().int().min(1).max(50).nullable().optional();
const zSlot = z.enum(['breakfast', 'lunch', 'dinner', 'any']);

export async function mealRoutes(app: FastifyInstance) {
  app.get('/api/meals', async (req) => {
    auth(req);
    const q = parse(z.object({ from: zDate, to: zDate }), req.query);
    if (q.to < q.from || q.to > addDays(q.from, 120)) throw badRequest('Zeitraum ungültig');
    const rows = db().prepare('SELECT * FROM meals WHERE date BETWEEN ? AND ? ORDER BY date, slot, sort').all(q.from, q.to) as MealRow[];
    return rows.map(mealDto);
  });

  app.get('/api/dishes', async (req) => {
    auth(req);
    const rows = db().prepare('SELECT * FROM dishes WHERE deleted_at IS NULL ORDER BY favorite DESC, name COLLATE NOCASE').all() as DishRow[];
    return rows.map(dishDto);
  });

  app.post('/api/dishes', async (req) => {
    auth(req);
    const b = parse(zDish.extend({ id: zId.optional() }), req.body);
    if (b.photo) assertFile(b.photo);
    const id = b.id ?? uuid();
    if (db().prepare('SELECT 1 FROM dishes WHERE id = ?').get(id)) return dishDto(db().prepare('SELECT * FROM dishes WHERE id = ?').get(id) as DishRow);
    const now = nowIso();
    db()
      .prepare(
        `INSERT INTO dishes (id, name, ingredients, recipe_url, photo_file, favorite, tags, notes, servings, prep_minutes, steps, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        b.name,
        JSON.stringify(b.ingredients),
        b.recipeUrl ?? null,
        b.photo ?? null,
        b.favorite ? 1 : 0,
        JSON.stringify(b.tags ?? []),
        b.notes ?? null,
        b.servings ?? 2,
        b.prepMinutes ?? null,
        JSON.stringify(b.steps ?? []),
        now,
        now,
      );
    emit(['meals']);
    return dishDto(db().prepare('SELECT * FROM dishes WHERE id = ?').get(id) as DishRow);
  });

  app.patch('/api/dishes/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zDish.partial().extend({ baseVersion: z.number().int().optional() }), req.body);
    const cur = db().prepare('SELECT * FROM dishes WHERE id = ? AND deleted_at IS NULL').get(id) as DishRow | undefined;
    if (!cur) throw notFound();
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Gericht wurde inzwischen geändert', dishDto(cur));
    if (b.photo) assertFile(b.photo);
    db()
      .prepare(
        `UPDATE dishes SET name = ?, ingredients = ?, recipe_url = ?, photo_file = ?, favorite = ?, tags = ?, notes = ?, servings = ?, prep_minutes = ?, steps = ?,
         version = version + 1, updated_at = ? WHERE id = ?`,
      )
      .run(
        b.name ?? cur.name,
        b.ingredients ? JSON.stringify(b.ingredients) : cur.ingredients,
        b.recipeUrl !== undefined ? b.recipeUrl : cur.recipe_url,
        b.photo !== undefined ? b.photo : cur.photo_file,
        b.favorite === undefined ? cur.favorite : b.favorite ? 1 : 0,
        b.tags ? JSON.stringify(b.tags) : cur.tags,
        b.notes !== undefined ? b.notes : cur.notes,
        b.servings ?? cur.servings,
        b.prepMinutes !== undefined ? b.prepMinutes : cur.prep_minutes,
        b.steps ? JSON.stringify(b.steps) : cur.steps,
        nowIso(),
        id,
      );
    if (b.name && b.name !== cur.name) db().prepare('UPDATE meals SET title = ? WHERE dish_id = ?').run(b.name, id);
    emit(['meals']);
    return dishDto(db().prepare('SELECT * FROM dishes WHERE id = ?').get(id) as DishRow);
  });

  /** Rezept von einer Webseite übernehmen (nur Entwurf – gespeichert wird erst im Editor) */
  app.post('/api/dishes/import', async (req) => {
    auth(req);
    const b = parse(z.object({ url: z.string().trim().min(8).max(500) }), req.body);
    return importRecipe(b.url);
  });

  app.delete('/api/dishes/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('UPDATE dishes SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
    emit(['meals']);
    return { ok: true };
  });

  app.post('/api/dishes/:id/restore', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('UPDATE dishes SET deleted_at = NULL WHERE id = ?').run(id);
    emit(['meals']);
    return { ok: true };
  });

  app.post('/api/meals', async (req) => {
    auth(req);
    const b = parse(
      z.object({
        id: zId.optional(),
        date: zDate,
        slot: zSlot.default('any'),
        dishId: zId.nullable().optional(),
        title: z.string().trim().max(120).optional(),
        note: z.string().trim().max(300).nullable().optional(),
        servings: zServings,
      }),
      req.body,
    );
    const id = b.id ?? uuid();
    const prev = db().prepare('SELECT * FROM meals WHERE id = ?').get(id) as MealRow | undefined;
    if (prev) return mealDto(prev);
    let title = b.title ?? '';
    if (b.dishId) {
      const d = db().prepare('SELECT name FROM dishes WHERE id = ?').get(b.dishId) as { name: string } | undefined;
      if (!d) throw notFound('Gericht nicht gefunden');
      title = d.name;
    }
    if (!title) throw badRequest('Gericht oder Titel angeben');
    const sort = (db().prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM meals WHERE date = ? AND slot = ?').get(b.date, b.slot) as { n: number }).n;
    const now = nowIso();
    db()
      .prepare('INSERT INTO meals (id, date, slot, dish_id, title, note, sort, servings, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, b.date, b.slot, b.dishId ?? null, title, b.note ?? null, sort, b.servings ?? null, actor(req), now, now);
    partnerDid(actor(req), 'meal', `${title} (${fmtDate(b.date, { weekday: true, short: true })})`);
    emit(['meals']);
    return mealDto(db().prepare('SELECT * FROM meals WHERE id = ?').get(id) as MealRow);
  });

  app.patch('/api/meals/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({
        date: zDate.optional(),
        slot: zSlot.optional(),
        dishId: zId.nullable().optional(),
        title: z.string().trim().max(120).optional(),
        note: z.string().trim().max(300).nullable().optional(),
        servings: zServings,
        shopped: z.boolean().optional(),
        baseVersion: z.number().int().optional(),
      }),
      req.body,
    );
    const cur = db().prepare('SELECT * FROM meals WHERE id = ?').get(id) as MealRow | undefined;
    if (!cur) throw notFound();
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Wurde inzwischen geändert', mealDto(cur));
    let title = b.title ?? cur.title;
    if (b.dishId) {
      const d = db().prepare('SELECT name FROM dishes WHERE id = ?').get(b.dishId) as { name: string } | undefined;
      if (!d) throw notFound('Gericht nicht gefunden');
      title = d.name;
    }
    db()
      .prepare('UPDATE meals SET date = ?, slot = ?, dish_id = ?, title = ?, note = ?, servings = ?, shopped_at = ?, version = version + 1, updated_at = ? WHERE id = ?')
      .run(
        b.date ?? cur.date,
        b.slot ?? cur.slot,
        b.dishId !== undefined ? b.dishId : cur.dish_id,
        title,
        b.note !== undefined ? b.note : cur.note,
        b.servings !== undefined ? b.servings : cur.servings,
        b.shopped === undefined ? cur.shopped_at : b.shopped ? (cur.shopped_at ?? nowIso()) : null,
        nowIso(),
        id,
      );
    emit(['meals']);
    return mealDto(db().prepare('SELECT * FROM meals WHERE id = ?').get(id) as MealRow);
  });

  /** Zwei Tage/Mahlzeiten tauschen */
  app.post('/api/meals/swap', async (req) => {
    auth(req);
    const b = parse(z.object({ a: zId, b: zId }), req.body);
    const ma = db().prepare('SELECT * FROM meals WHERE id = ?').get(b.a) as MealRow | undefined;
    const mb = db().prepare('SELECT * FROM meals WHERE id = ?').get(b.b) as MealRow | undefined;
    if (!ma || !mb) throw notFound();
    tx(() => {
      const now = nowIso();
      db().prepare('UPDATE meals SET date = ?, slot = ?, version = version + 1, updated_at = ? WHERE id = ?').run(mb.date, mb.slot, now, ma.id);
      db().prepare('UPDATE meals SET date = ?, slot = ?, version = version + 1, updated_at = ? WHERE id = ?').run(ma.date, ma.slot, now, mb.id);
    })();
    emit(['meals']);
    return { ok: true };
  });

  app.delete('/api/meals/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const cur = db().prepare('SELECT * FROM meals WHERE id = ?').get(id) as MealRow | undefined;
    db().prepare('DELETE FROM meals WHERE id = ?').run(id);
    emit(['meals']);
    return { ok: true, deleted: cur ? mealDto(cur) : null };
  });

  /** Ausgewählte Zutaten auf die Einkaufsliste */
  app.post('/api/meals/to-shopping', async (req) => {
    auth(req);
    const b = parse(z.object({ items: z.array(zIngredient).max(120), mealIds: z.array(zId).max(60).optional() }), req.body);
    if (!b.items.length && !b.mealIds?.length) throw badRequest('Keine Zutaten ausgewählt');
    const res = tx(() => {
      const r = b.items.map((i) =>
        addItem({ name: i.name, qty: i.qty ?? null, unit: i.unit ?? null, category: i.category ?? undefined, via: 'meal', by: actor(req) }),
      );
      // geplante Essen als „eingekauft“ markieren, damit nichts doppelt auf die Liste kommt
      const now = nowIso();
      for (const id of b.mealIds ?? []) db().prepare('UPDATE meals SET shopped_at = ?, version = version + 1, updated_at = ? WHERE id = ?').run(now, now, id);
      return r;
    })();
    emit(['shopping', 'meals']);
    return { items: res.map((r) => itemDto(r.item)), merged: res.filter((r) => r.merged).length };
  });
}
