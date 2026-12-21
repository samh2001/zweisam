/**
 * Produkterkennung: eigene Zuordnungen zuerst, dann (optional) die offene Datenbank Open Food Facts
 * und ihre Schwesterprojekte. Es werden nie Produktdaten erfunden – unbekannt bleibt unbekannt.
 * Übertragen wird nur der Barcode.
 */
import { config } from '../config';
import { db, json, nowIso } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { storeFile } from '../lib/files';
import { getHousehold } from '../lib/settings';
import { guessCategory, isValidGtin, normalizeName } from '@shared/shopping';
import type { Product } from '@shared/types';

export interface ProductRow {
  id: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string;
  unit: string | null;
  qty: number | null;
  image_file: string | null;
  source: 'off' | 'manual' | 'history';
  times_bought: number;
  last_bought: string | null;
}

export function productDto(r: ProductRow): Product {
  return {
    id: r.id,
    barcode: r.barcode,
    name: r.name,
    brand: r.brand,
    category: r.category,
    unit: r.unit,
    qty: r.qty,
    image: r.image_file,
    source: r.source,
    timesBought: r.times_bought,
    lastBought: r.last_bought,
  };
}

export function productByBarcode(code: string): ProductRow | undefined {
  return db().prepare('SELECT * FROM products WHERE barcode = ?').get(code) as ProductRow | undefined;
}

export function productByName(name: string): ProductRow | undefined {
  return db()
    .prepare('SELECT * FROM products WHERE norm(name) = ? ORDER BY times_bought DESC, barcode IS NOT NULL DESC LIMIT 1')
    .get(normalizeName(name)) as ProductRow | undefined;
}

/** Produkt-Historie pflegen: beim Hinzufügen/Kaufen (ohne Barcode, Name als Schlüssel). */
export function touchHistory(name: string, category: string, unit: string | null, bought: boolean): string {
  const existing = productByName(name);
  const now = nowIso();
  if (existing) {
    if (bought) db().prepare('UPDATE products SET times_bought = times_bought + 1, last_bought = ?, updated_at = ? WHERE id = ?').run(now, now, existing.id);
    return existing.id;
  }
  const id = uuid();
  db()
    .prepare(
      `INSERT INTO products (id, barcode, name, brand, category, unit, qty, image_file, source, times_bought, last_bought, created_at, updated_at)
       VALUES (?, NULL, ?, NULL, ?, ?, NULL, NULL, 'history', ?, ?, ?, ?)`,
    )
    .run(id, name, category, unit, bought ? 1 : 0, bought ? now : null, now, now);
  return id;
}

/** Kategorie für einen Produktnamen: bekannte Produkte → Wörterbuch → Sonstiges */
export function categoryFor(name: string): string {
  const p = productByName(name);
  if (p) return p.category;
  return guessCategory(name) ?? 'Sonstiges';
}

const OFF_CATEGORY_MAP: Array<[RegExp, string]> = [
  [/fruits|vegetables|fresh-vegetables|legumes-and-their-products/, 'Obst & Gemüse'],
  [/breads|bakery|viennoiseries|cakes/, 'Brot & Backwaren'],
  [/dairies|cheeses|milks|yogurts|butters|creams|eggs/, 'Milch & Käse'],
  [/meats|fishes|seafood|sausages|hams|poultry/, 'Fleisch & Fisch'],
  [/frozen/, 'Tiefkühl'],
  [/beverages|waters|juices|sodas|beers|wines|coffees|teas/, 'Getränke'],
  [/snacks|sweets|chocolates|biscuits|confectioneries|chips/, 'Süßes & Snacks'],
  [/condiments|spices|sugars|flours|baking/, 'Gewürze & Backen'],
  [/pastas|rices|cereals|canned|sauces|spreads|oils|breakfasts/, 'Vorrat & Konserven'],
  [/pet-food|cat-food|dog-food/, 'Tier'],
];

interface OffHit {
  name: string;
  brand: string | null;
  category: string;
  qty: number | null;
  unit: string | null;
  imageUrl: string | null;
  source: string;
}

function parseQuantity(q: string | undefined): { qty: number | null; unit: string | null } {
  if (!q) return { qty: null, unit: null };
  const m = q.replace(',', '.').match(/(\d+(?:\.\d+)?)\s*(g|kg|ml|cl|l)\b/i);
  if (!m) return { qty: null, unit: null };
  let n = Number(m[1]);
  let u = m[2].toLowerCase();
  if (u === 'cl') {
    n = n * 10;
    u = 'ml';
  }
  return { qty: n, unit: u === 'l' ? 'l' : u };
}

/** `sure` = alle Quellen haben geantwortet (nicht nur Zeitüberschreitung/Netzfehler) */
async function fetchOff(code: string): Promise<{ hit: OffHit | null; sure: boolean }> {
  let sure = true;
  for (const base of config.productDb.bases) {
    try {
      const r = await fetch(
        `${base}/api/v2/product/${encodeURIComponent(code)}.json?lc=de&cc=de&fields=product_name,product_name_de,generic_name_de,brands,categories_tags,quantity,image_front_small_url`,
        { headers: { 'User-Agent': 'Zweisam/1.0 (private Haushalts-App)' }, signal: AbortSignal.timeout(6000) },
      );
      if (r.status === 404) continue;
      if (!r.ok) {
        sure = false;
        continue;
      }
      const j = (await r.json()) as {
        status?: number;
        product?: {
          product_name?: string;
          product_name_de?: string;
          generic_name_de?: string;
          brands?: string;
          categories_tags?: string[];
          quantity?: string;
          image_front_small_url?: string;
        };
      };
      const p = j.product;
      if (!j.status || !p) continue;
      const name = (p.product_name_de || p.product_name || p.generic_name_de || '').trim();
      if (!name) continue;
      const tags = (p.categories_tags || []).join(' ');
      const cat = OFF_CATEGORY_MAP.find(([re]) => re.test(tags))?.[1] ?? guessCategory(name) ?? 'Sonstiges';
      const brand = p.brands?.split(',')[0]?.trim() || null;
      return { hit: { name, brand, category: cat, ...parseQuantity(p.quantity), imageUrl: p.image_front_small_url || null, source: new URL(base).hostname }, sure: true };
    } catch {
      sure = false; // nächste Quelle
    }
  }
  return { hit: null, sure };
}

async function fetchImage(url: string | null): Promise<string | null> {
  if (!url || !/^https:\/\/images\.open(food|beauty|products|petfood)facts\.org\//.test(url)) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 600_000) return null;
    return storeFile(buf, { name: 'produkt.jpg' }).id;
  } catch {
    return null;
  }
}

/**
 * Barcode auflösen. Gibt das (ggf. neu angelegte) Produkt zurück oder null, wenn unbekannt.
 * Negative Ergebnisse werden 3 Tage gemerkt.
 */
export async function resolveBarcode(code: string): Promise<{ product: ProductRow | null; source?: string }> {
  const local = productByBarcode(code);
  if (local) return { product: local };
  if (!getHousehold().shopping.productLookup || config.offline || !isValidGtin(code)) return { product: null };
  const cached = db().prepare('SELECT found, data, checked_at FROM barcode_cache WHERE barcode = ?').get(code) as
    | { found: number; data: string | null; checked_at: string }
    | undefined;
  let hit: OffHit | null = null;
  if (cached && Date.now() - Date.parse(cached.checked_at) < 3 * 86400000) {
    if (!cached.found) return { product: null };
    hit = json<OffHit | null>(cached.data, null);
  } else {
    const r = await fetchOff(code);
    hit = r.hit;
    // nur sichere Ergebnisse merken – bei Netzproblemen beim nächsten Scan erneut fragen
    if (hit || r.sure)
      db()
        .prepare('INSERT INTO barcode_cache (barcode, found, data, checked_at) VALUES (?, ?, ?, ?) ON CONFLICT(barcode) DO UPDATE SET found = excluded.found, data = excluded.data, checked_at = excluded.checked_at')
        .run(code, hit ? 1 : 0, hit ? JSON.stringify(hit) : null, nowIso());
  }
  if (!hit) return { product: null };
  const again = productByBarcode(code); // parallel angelegt?
  if (again) return { product: again };
  const id = uuid();
  const now = nowIso();
  db()
    .prepare(
      `INSERT OR IGNORE INTO products (id, barcode, name, brand, category, unit, qty, image_file, source, times_bought, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'off', 0, ?, ?)`,
    )
    .run(id, code, hit.name, hit.brand, hit.category, hit.unit, hit.qty, now, now);
  // Produktbild im Hintergrund – die Antwort auf den Scan wartet nicht darauf
  const imageUrl = hit.imageUrl;
  if (imageUrl)
    void fetchImage(imageUrl)
      .then((image) => {
        if (!image) return;
        const p = productByBarcode(code);
        if (!p || p.image_file) return;
        db().prepare('UPDATE products SET image_file = ? WHERE id = ?').run(image, p.id);
        db().prepare('UPDATE shopping_items SET image_file = ? WHERE product_id = ? AND image_file IS NULL AND deleted_at IS NULL').run(image, p.id);
        emit(['shopping', 'products']);
      })
      .catch(() => undefined);
  return { product: productByBarcode(code) ?? null, source: hit.source };
}
