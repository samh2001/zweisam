/** Rezept von einer Webseite übernehmen: liest die strukturierten Rezeptdaten (schema.org/Recipe, JSON-LD). */
import { safeFetchText } from '../lib/netguard';
import { badRequest } from '../lib/http';
import { config } from '../config';
import { isoMinutes, parseIngredientLine } from '@shared/meals';
import type { Ingredient } from '@shared/types';

export interface RecipeDraft {
  name: string;
  ingredients: Ingredient[];
  steps: string[];
  servings: number | null;
  prepMinutes: number | null;
  recipeUrl: string;
  found: boolean;
}

const ENT: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', ndash: '–', hellip: '…' };

export function cleanText(s: unknown): string {
  if (typeof s !== 'string') return '';
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+\d*);/gi, (m, n) => ENT[n] ?? m)
    .replace(/[ \t ]+/g, ' ')
    .trim();
}

function isRecipe(o: unknown): o is Record<string, unknown> {
  if (!o || typeof o !== 'object') return false;
  const t = (o as Record<string, unknown>)['@type'];
  return t === 'Recipe' || (Array.isArray(t) && t.includes('Recipe'));
}

function findRecipe(node: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 6 || !node) return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findRecipe(n, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (typeof node !== 'object') return null;
  if (isRecipe(node)) return node as Record<string, unknown>;
  const o = node as Record<string, unknown>;
  return findRecipe(o['@graph'], depth + 1) ?? findRecipe(o.mainEntity, depth + 1);
}

function steps(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || !v) return out;
  if (typeof v === 'string') {
    for (const line of cleanText(v).split(/\n+/)) if (line.trim()) out.push(line.trim());
  } else if (Array.isArray(v)) {
    for (const x of v) steps(x, out, depth + 1);
  } else if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (o.itemListElement) steps(o.itemListElement, out, depth + 1);
    else steps(o.text ?? o.name, out, depth + 1);
  }
  return out;
}

function servingsOf(v: unknown): number | null {
  const first = Array.isArray(v) ? v[0] : v;
  const m = String(first ?? '').match(/\d+/);
  const n = m ? Number(m[0]) : NaN;
  return n > 0 && n <= 50 ? n : null;
}

export function parseRecipeHtml(html: string, url: string): RecipeDraft {
  const blocks = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  let rec: Record<string, unknown> | null = null;
  for (const b of blocks) {
    try {
      rec = findRecipe(JSON.parse(b.trim()));
    } catch {
      rec = null;
    }
    if (rec) break;
  }
  if (!rec) {
    const title = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i)?.[1] ?? html.match(/<title[^>]*>([^<]+)/i)?.[1] ?? '';
    return { name: cleanText(title).slice(0, 120), ingredients: [], steps: [], servings: null, prepMinutes: null, recipeUrl: url, found: false };
  }
  const ingredients = (Array.isArray(rec.recipeIngredient) ? rec.recipeIngredient : Array.isArray(rec.ingredients) ? rec.ingredients : [])
    .map((x) => parseIngredientLine(cleanText(x)))
    .filter((i): i is Ingredient => !!i)
    .slice(0, 80);
  const total = isoMinutes(rec.totalTime) ?? ((isoMinutes(rec.prepTime) ?? 0) + (isoMinutes(rec.cookTime) ?? 0) || null);
  return {
    name: cleanText(rec.name).slice(0, 120),
    ingredients,
    steps: steps(rec.recipeInstructions)
      .map((s) => s.slice(0, 2000))
      .slice(0, 40),
    servings: servingsOf(rec.recipeYield),
    prepMinutes: total,
    recipeUrl: url,
    found: true,
  };
}

export async function importRecipe(url: string): Promise<RecipeDraft> {
  if (config.offline) throw badRequest('Ohne Internet nicht möglich (Offline-Modus)');
  const html = await safeFetchText(url, 4_000_000, { what: 'Rezept', allowLocalHttp: process.env.RECIPE_IMPORT_ALLOW_LOCAL === '1' });
  return parseRecipeHtml(html, url.trim());
}
