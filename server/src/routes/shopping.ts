import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import { actor, auth, badRequest, conflict, idParam, notFound, parse, requireSensitive, zId } from '../lib/http';
import { partnerDid, shoppingAdded } from '../services/activity';
import { assertFile } from '../lib/files';
import { getHousehold } from '../lib/settings';
import { logActivity } from '../lib/activity';
import { categoryFor, productByBarcode, productDto, resolveBarcode, touchHistory, type ProductRow } from '../services/products';
import { cleanBarcode, normalizeName } from '@shared/shopping';
import type { ScanResult, ShoppingItem } from '@shared/types';

interface ItemRow {
  id: string;
  name: string;
  qty: number | null;
  unit: string | null;
  category: string;
  brand: string | null;
  note: string | null;
  image_file: string | null;
  product_id: string | null;
  status: 'open' | 'done';
  done_at: string | null;
  done_by: string | null;
  added_by: string | null;
  via: ShoppingItem['via'];
  created_at: string;
  updated_at: string;
  version: number;
  deleted_at: string | null;
}

export function itemDto(r: ItemRow): ShoppingItem {
  return {
    id: r.id,
    name: r.name,
    qty: r.qty,
    unit: r.unit,
    category: r.category,
    brand: r.brand,
    note: r.note,
    image: r.image_file,
    productId: r.product_id,
    status: r.status,
    doneAt: r.done_at,
    doneBy: r.done_by,
    addedBy: r.added_by,
    via: r.via,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}

const getItem = (id: string) => db().prepare('SELECT * FROM shopping_items WHERE id = ?').get(id) as ItemRow | undefined;

const zItem = z.object({
  name: z.string().trim().min(1, 'Name fehlt').max(120),
  qty: z.number().positive().max(100000).nullable().optional(),
  unit: z.string().trim().max(20).nullable().optional(),
  category: z.string().trim().max(60).optional(),
  brand: z.string().trim().max(80).nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
  image: z.string().max(64).nullable().optional(),
  productId: zId.nullable().optional(),
});

function validCategory(c: string | undefined, name: string): string {
  const cats = getHousehold().shopping.categories;
  if (c && cats.includes(c)) return c;
  const guess = categoryFor(name);
  return cats.includes(guess) ? guess : 'Sonstiges';
}

export interface AddInput {
  id?: string;
  name: string;
  qty?: number | null;
  unit?: string | null;
  category?: string;
  brand?: string | null;
  note?: string | null;
  image?: string | null;
  productId?: string | null;
  via: ShoppingItem['via'];
  by: string | null;
}

/**
 * Produkt zur Liste hinzufügen. Steht dasselbe Produkt schon offen auf der Liste, wird zusammengeführt
 * (Menge addiert) statt doppelt angelegt.
 */
export function addItem(input: AddInput): { item: ItemRow; merged: boolean } {
  const existingId = input.id ? getItem(input.id) : undefined;
  if (existingId) return { item: existingId, merged: false };
  const open = (
    input.productId
      ? db().prepare("SELECT * FROM shopping_items WHERE product_id = ? AND status = 'open' AND deleted_at IS NULL").get(input.productId)
      : db()
          .prepare("SELECT * FROM shopping_items WHERE norm(name) = ? AND status = 'open' AND deleted_at IS NULL")
          .get(normalizeName(input.name))
  ) as ItemRow | undefined;
  const now = nowIso();
  if (open) {
    if (input.qty && (open.unit ?? null) === (input.unit ?? null)) {
      const q = (open.qty ?? 1) + input.qty;
      db().prepare('UPDATE shopping_items SET qty = ?, version = version + 1, updated_at = ? WHERE id = ?').run(q, now, open.id);
    }
    return { item: getItem(open.id)!, merged: true };
  }
  const id = input.id ?? uuid();
  const category = validCategory(input.category, input.name);
  db()
    .prepare(
      `INSERT INTO shopping_items (id, name, qty, unit, category, brand, note, image_file, product_id, status, added_by, via, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
    )
    .run(id, input.name, input.qty ?? null, input.unit ?? null, category, input.brand ?? null, input.note ?? null, input.image ?? null, input.productId ?? null, input.by, input.via, now, now);
  if (!input.productId) touchHistory(input.name, category, input.unit ?? null, false);
  shoppingAdded(input.by, input.name);
  return { item: getItem(id)!, merged: false };
}

function scanDto(scanId: string, barcode: string, result: ScanResult['result'], item: ItemRow | undefined | null, product: ProductRow | undefined | null, source?: string): ScanResult {
  return { scanId, barcode, result, item: item ? itemDto(item) : null, product: product ? productDto(product) : null, source };
}

export async function shoppingRoutes(app: FastifyInstance) {
  app.get('/api/shopping', async (req) => {
    auth(req);
    const since = new Date(Date.now() - 3 * 86400000).toISOString();
    const rows = db()
      .prepare(
        `SELECT * FROM shopping_items WHERE deleted_at IS NULL AND (status = 'open' OR done_at >= ?)
         ORDER BY status, category, created_at`,
      )
      .all(since) as ItemRow[];
    return rows.map(itemDto);
  });

  app.post('/api/shopping', async (req) => {
    auth(req);
    const b = parse(zItem.extend({ id: zId.optional(), via: z.enum(['manual', 'quick', 'meal']).default('manual') }), req.body);
    if (b.image) assertFile(b.image);
    const res = tx(() => addItem({ ...b, by: actor(req) }))();
    emit(['shopping']);
    return { item: itemDto(res.item), merged: res.merged };
  });

  app.post('/api/shopping/bulk', async (req) => {
    auth(req);
    const b = parse(z.object({ items: z.array(zItem.extend({ id: zId.optional() })).min(1).max(100), via: z.enum(['manual', 'meal']).default('manual') }), req.body);
    const out = tx(() => b.items.map((i) => addItem({ ...i, via: b.via, by: actor(req) })))();
    emit(['shopping']);
    return { items: out.map((o) => itemDto(o.item)), merged: out.filter((o) => o.merged).length };
  });

  app.patch('/api/shopping/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zItem.partial().extend({ baseVersion: z.number().int().optional() }), req.body);
    const cur = getItem(id);
    if (!cur || cur.deleted_at) throw notFound('Produkt nicht mehr auf der Liste');
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Wurde inzwischen geändert', itemDto(cur));
    if (b.image) assertFile(b.image);
    const name = b.name ?? cur.name;
    db()
      .prepare(
        `UPDATE shopping_items SET name = ?, qty = ?, unit = ?, category = ?, brand = ?, note = ?, image_file = ?,
         version = version + 1, updated_at = ? WHERE id = ?`,
      )
      .run(
        name,
        b.qty !== undefined ? b.qty : cur.qty,
        b.unit !== undefined ? b.unit : cur.unit,
        b.category ? validCategory(b.category, name) : cur.category,
        b.brand !== undefined ? b.brand : cur.brand,
        b.note !== undefined ? b.note : cur.note,
        b.image !== undefined ? b.image : cur.image_file,
        nowIso(),
        id,
      );
    // Kategorie für das Produkt merken
    if (b.category && cur.product_id) db().prepare('UPDATE products SET category = ? WHERE id = ?').run(b.category, cur.product_id);
    else if (b.category) {
      const pid = touchHistory(name, b.category, b.unit ?? cur.unit, false);
      db().prepare("UPDATE products SET category = ? WHERE id = ? AND source = 'history'").run(b.category, pid);
    }
    emit(['shopping']);
    return itemDto(getItem(id)!);
  });

  /** Abhaken / wieder aktivieren – idempotent (Zielzustand statt Umschalten). */
  app.post('/api/shopping/:id/check', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ done: z.boolean() }), req.body);
    const cur = getItem(id);
    if (!cur || cur.deleted_at) throw notFound('Produkt nicht mehr auf der Liste');
    const target = b.done ? 'done' : 'open';
    if (cur.status === target) return itemDto(cur);
    const now = nowIso();
    tx(() => {
      if (b.done) {
        db()
          .prepare("UPDATE shopping_items SET status = 'done', done_at = ?, done_by = ?, version = version + 1, updated_at = ? WHERE id = ?")
          .run(now, actor(req), now, id);
        if (cur.product_id) db().prepare('UPDATE products SET times_bought = times_bought + 1, last_bought = ? WHERE id = ?').run(now, cur.product_id);
        else touchHistory(cur.name, cur.category, cur.unit, true);
        partnerDid(actor(req), 'bought', cur.name);
      } else {
        // Ist inzwischen dasselbe Produkt neu auf der Liste? Dann zusammenführen statt Duplikat
        const dup = db()
          .prepare("SELECT id FROM shopping_items WHERE norm(name) = ? AND status = 'open' AND deleted_at IS NULL AND id <> ?")
          .get(normalizeName(cur.name), id) as { id: string } | undefined;
        if (dup) db().prepare('UPDATE shopping_items SET deleted_at = ? WHERE id = ?').run(now, id);
        else
          db()
            .prepare("UPDATE shopping_items SET status = 'open', done_at = NULL, done_by = NULL, version = version + 1, updated_at = ? WHERE id = ?")
            .run(now, id);
      }
    })();
    emit(['shopping']);
    return itemDto(getItem(id)!);
  });

  app.delete('/api/shopping/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const cur = getItem(id);
    if (!cur) throw notFound();
    if (!cur.deleted_at) db().prepare('UPDATE shopping_items SET deleted_at = ?, version = version + 1 WHERE id = ?').run(nowIso(), id);
    emit(['shopping']);
    return { ok: true };
  });

  app.post('/api/shopping/restore', async (req) => {
    auth(req);
    const b = parse(z.object({ ids: z.array(zId).min(1).max(500) }), req.body);
    tx(() => {
      for (const id of b.ids) db().prepare('UPDATE shopping_items SET deleted_at = NULL, version = version + 1 WHERE id = ?').run(id);
    })();
    emit(['shopping']);
    return { ok: true };
  });

  /** Erledigte Produkte aus der Ansicht entfernen (rückgängig machbar). */
  app.post('/api/shopping/clear-done', async (req) => {
    auth(req);
    const ids = (db().prepare("SELECT id FROM shopping_items WHERE status = 'done' AND deleted_at IS NULL").all() as Array<{ id: string }>).map((r) => r.id);
    const now = nowIso();
    tx(() => {
      for (const id of ids) db().prepare('UPDATE shopping_items SET deleted_at = ? WHERE id = ?').run(now, id);
    })();
    emit(['shopping']);
    return { ids };
  });

  // ------------------------------------------------------------ Produkte / Historie
  app.get('/api/products', async (req) => {
    auth(req);
    const q = parse(z.object({ q: z.string().trim().max(80).optional(), limit: z.coerce.number().int().min(1).max(500).default(20), barcodes: z.enum(['0', '1']).optional() }), req.query);
    let rows: ProductRow[];
    if (q.barcodes === '1') rows = db().prepare('SELECT * FROM products WHERE barcode IS NOT NULL ORDER BY name COLLATE NOCASE LIMIT ?').all(q.limit) as ProductRow[];
    else if (q.q)
      rows = db()
        .prepare(
          `SELECT * FROM products WHERE norm(name) LIKE ? ESCAPE '\\' OR norm(brand) LIKE ? ESCAPE '\\' OR barcode = ?
           ORDER BY (norm(name) LIKE ? ESCAPE '\\') DESC, times_bought DESC, name LIMIT ?`,
        )
        .all(`%${esc(normalizeName(q.q))}%`, `%${esc(normalizeName(q.q))}%`, q.q, `${esc(normalizeName(q.q))}%`, q.limit) as ProductRow[];
    else rows = db().prepare('SELECT * FROM products ORDER BY times_bought DESC, updated_at DESC LIMIT ?').all(q.limit) as ProductRow[];
    return rows.map(productDto);
  });

  /** Häufig gekauft und gerade nicht auf der Liste */
  app.get('/api/products/frequent', async (req) => {
    auth(req);
    const rows = db()
      .prepare(
        `SELECT p.* FROM products p
         WHERE p.times_bought > 0 AND NOT EXISTS (
           SELECT 1 FROM shopping_items s WHERE s.status = 'open' AND s.deleted_at IS NULL AND (s.product_id = p.id OR norm(s.name) = norm(p.name)))
         ORDER BY p.times_bought DESC, p.last_bought DESC LIMIT 16`,
      )
      .all() as ProductRow[];
    return rows.map(productDto);
  });

  app.post('/api/products', async (req) => {
    auth(req);
    const b = parse(
      z.object({
        barcode: z.string().trim().max(40).nullable().optional(),
        name: z.string().trim().min(1).max(120),
        brand: z.string().trim().max(80).nullable().optional(),
        category: z.string().trim().max(60).optional(),
        unit: z.string().trim().max(20).nullable().optional(),
        qty: z.number().positive().nullable().optional(),
      }),
      req.body,
    );
    const code = b.barcode ? cleanBarcode(b.barcode) : null;
    if (b.barcode && !code) throw badRequest('Ungültiger Barcode');
    if (code && productByBarcode(code)) throw badRequest('Für diesen Barcode gibt es schon ein Produkt', 'barcode_taken');
    const id = uuid();
    const now = nowIso();
    db()
      .prepare(
        `INSERT INTO products (id, barcode, name, brand, category, unit, qty, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
      )
      .run(id, code, b.name, b.brand ?? null, validCategory(b.category, b.name), b.unit ?? null, b.qty ?? null, now, now);
    emit(['products']);
    return productDto(db().prepare('SELECT * FROM products WHERE id = ?').get(id) as ProductRow);
  });

  app.patch('/api/products/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({
        name: z.string().trim().min(1).max(120).optional(),
        brand: z.string().trim().max(80).nullable().optional(),
        category: z.string().trim().max(60).optional(),
        unit: z.string().trim().max(20).nullable().optional(),
        barcode: z.string().trim().max(40).nullable().optional(),
      }),
      req.body,
    );
    const cur = db().prepare('SELECT * FROM products WHERE id = ?').get(id) as ProductRow | undefined;
    if (!cur) throw notFound();
    const code = b.barcode === undefined ? cur.barcode : b.barcode ? cleanBarcode(b.barcode) : null;
    if (code && code !== cur.barcode && productByBarcode(code)) throw badRequest('Barcode gehört schon zu einem anderen Produkt', 'barcode_taken');
    db()
      .prepare("UPDATE products SET name = ?, brand = ?, category = ?, unit = ?, barcode = ?, source = CASE WHEN source = 'history' THEN 'manual' ELSE source END, updated_at = ? WHERE id = ?")
      .run(b.name ?? cur.name, b.brand !== undefined ? b.brand : cur.brand, b.category ? validCategory(b.category, cur.name) : cur.category, b.unit !== undefined ? b.unit : cur.unit, code, nowIso(), id);
    emit(['products', 'shopping']);
    return productDto(db().prepare('SELECT * FROM products WHERE id = ?').get(id) as ProductRow);
  });

  app.delete('/api/products/:id', async (req) => {
    auth(req);
    const { id } = parse(idParam, req.params);
    db().prepare('UPDATE shopping_items SET product_id = NULL WHERE product_id = ?').run(id);
    db().prepare('DELETE FROM products WHERE id = ?').run(id);
    emit(['products']);
    return { ok: true };
  });

  // ------------------------------------------------------------ Scanner
  /**
   * Scan verarbeiten: bekanntes Produkt → sofort auf die Liste (oder Menge erhöhen je Regel),
   * unbekannt → als offener Scan zur Zuordnung. Gleiche scanId = gleiche Antwort (kein Doppel-Eintrag).
   */
  app.post('/api/scan', async (req) => {
    const a = auth(req);
    const b = parse(
      z.object({
        scanId: zId,
        barcode: z.string().min(1).max(60),
        source: z.enum(['wall', 'phone', 'test']).default('phone'),
        /** bewusster erneuter Scan desselben Produkts */
        deliberate: z.boolean().optional(),
      }),
      req.body,
    );
    const code = cleanBarcode(b.barcode);
    if (!code) throw badRequest('Barcode nicht lesbar', 'bad_barcode');
    const prev = db().prepare('SELECT * FROM scans WHERE id = ?').get(b.scanId) as
      | { barcode: string; result: ScanResult['result']; item_id: string | null }
      | undefined;
    if (prev) {
      const item = prev.item_id ? getItem(prev.item_id) : null;
      return scanDto(b.scanId, prev.barcode, prev.result, item, productByBarcode(prev.barcode));
    }
    if (b.source === 'test') {
      const { product } = await resolveBarcode(code);
      return scanDto(b.scanId, code, product ? 'ignored' : 'unknown', null, product);
    }
    // Schutz gegen Mehrfacherkennung: gleicher Code vom gleichen Gerät innerhalb von 2 s
    const recent = db()
      .prepare('SELECT id, result, item_id FROM scans WHERE barcode = ? AND COALESCE(device_id, user_id, \'\') = ? AND at > ? ORDER BY at DESC LIMIT 1')
      .get(code, a.deviceId ?? a.userId ?? '', new Date(Date.now() - 2000).toISOString()) as
      | { id: string; result: ScanResult['result']; item_id: string | null }
      | undefined;
    if (recent && !b.deliberate) {
      return scanDto(b.scanId, code, 'duplicate', recent.item_id ? getItem(recent.item_id) : null, productByBarcode(code));
    }

    const { product, source } = await resolveBarcode(code);
    const by = actor(req);
    const now = nowIso();
    const result = tx(() => {
      // nach dem await erneut prüfen (parallele Wiederholung mit derselben scanId)
      if (db().prepare('SELECT 1 FROM scans WHERE id = ?').get(b.scanId)) return null;
      let res: ScanResult['result'];
      let item: ItemRow | undefined;
      if (!product) {
        res = 'unknown';
      } else {
        const open = db()
          .prepare("SELECT * FROM shopping_items WHERE (product_id = ? OR norm(name) = ?) AND status = 'open' AND deleted_at IS NULL ORDER BY created_at LIMIT 1")
          .get(product.id, normalizeName(product.name)) as ItemRow | undefined;
        const rule = getHousehold().shopping.scanRule;
        if (open && rule === 'ignore') {
          res = 'ignored';
          item = open;
        } else if (open && rule === 'increment') {
          db()
            .prepare('UPDATE shopping_items SET qty = COALESCE(qty, 1) + 1, product_id = COALESCE(product_id, ?), version = version + 1, updated_at = ? WHERE id = ?')
            .run(product.id, now, open.id);
          res = 'incremented';
          item = getItem(open.id);
        } else {
          const id = uuid();
          db()
            .prepare(
              `INSERT INTO shopping_items (id, name, qty, unit, category, brand, image_file, product_id, status, added_by, via, created_at, updated_at)
               VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, 'open', ?, 'scan', ?, ?)`,
            )
            .run(id, product.name, product.category, product.brand, product.image_file, product.id, by, now, now);
          res = 'added';
          item = getItem(id);
        }
      }
      db()
        .prepare('INSERT INTO scans (id, barcode, at, user_id, device_id, result, item_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(b.scanId, code, now, by, a.deviceId, res, item?.id ?? null);
      return { res, item };
    })();
    if (!result) {
      const again = db().prepare('SELECT * FROM scans WHERE id = ?').get(b.scanId) as { result: ScanResult['result']; item_id: string | null };
      return scanDto(b.scanId, code, again.result, again.item_id ? getItem(again.item_id) : null, product);
    }
    emit(result.res === 'unknown' ? ['scans'] : ['shopping', 'scans', 'products']);
    return scanDto(b.scanId, code, result.res, result.item, product, source);
  });

  /** Scan rückgängig machen */
  app.post('/api/scan/:scanId/undo', async (req) => {
    auth(req);
    const { scanId } = parse(z.object({ scanId: zId }), req.params);
    const s = db().prepare('SELECT * FROM scans WHERE id = ?').get(scanId) as
      | { result: string; item_id: string | null; resolved_at: string | null }
      | undefined;
    if (!s) throw notFound();
    tx(() => {
      if (s.result === 'added' && s.item_id) db().prepare('UPDATE shopping_items SET deleted_at = ?, version = version + 1 WHERE id = ?').run(nowIso(), s.item_id);
      if (s.result === 'incremented' && s.item_id)
        db().prepare('UPDATE shopping_items SET qty = CASE WHEN qty > 2 THEN qty - 1 ELSE NULL END, version = version + 1 WHERE id = ?').run(s.item_id);
      db().prepare("UPDATE scans SET result = 'undone', resolved_at = ? WHERE id = ?").run(nowIso(), scanId);
    })();
    emit(['shopping', 'scans']);
    return { ok: true };
  });

  app.get('/api/scan/unknown', async (req) => {
    auth(req);
    const since = new Date(Date.now() - 14 * 86400000).toISOString();
    const rows = db()
      .prepare(
        `SELECT s.id, s.barcode, s.at, s.user_id, d.name AS device FROM scans s LEFT JOIN devices d ON d.id = s.device_id
         WHERE s.result = 'unknown' AND s.resolved_at IS NULL AND s.at >= ?
           AND NOT EXISTS (SELECT 1 FROM products p WHERE p.barcode = s.barcode)
         ORDER BY s.at DESC LIMIT 50`,
      )
      .all(since) as Array<{ id: string; barcode: string; at: string; user_id: string | null; device: string | null }>;
    // pro Barcode nur der jüngste
    const seen = new Set<string>();
    return rows
      .filter((r) => (seen.has(r.barcode) ? false : (seen.add(r.barcode), true)))
      .map((r) => ({ id: r.id, barcode: r.barcode, at: r.at, by: r.user_id, device: r.device }));
  });

  /** Unbekannten Barcode einem Produkt zuordnen (und merken) – optional gleich auf die Liste. */
  app.post('/api/scan/:scanId/assign', async (req) => {
    auth(req);
    const { scanId } = parse(z.object({ scanId: zId }), req.params);
    const b = parse(
      z.object({
        name: z.string().trim().min(1).max(120),
        category: z.string().trim().max(60).optional(),
        brand: z.string().trim().max(80).nullable().optional(),
        unit: z.string().trim().max(20).nullable().optional(),
        productId: zId.optional(),
        addToList: z.boolean().default(true),
      }),
      req.body,
    );
    const s = db().prepare('SELECT * FROM scans WHERE id = ?').get(scanId) as { barcode: string; item_id: string | null } | undefined;
    if (!s) throw notFound('Scan nicht gefunden');
    const now = nowIso();
    const out = tx(() => {
      let product = productByBarcode(s.barcode);
      if (!product && b.productId) {
        // vorhandenes Produkt (z. B. aus Historie) bekommt den Barcode
        db().prepare('UPDATE products SET barcode = ?, source = CASE WHEN source = \'history\' THEN \'manual\' ELSE source END, updated_at = ? WHERE id = ? AND barcode IS NULL').run(s.barcode, now, b.productId);
        product = productByBarcode(s.barcode);
      }
      if (!product) {
        const pid = uuid();
        db()
          .prepare(`INSERT INTO products (id, barcode, name, brand, category, unit, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?)`)
          .run(pid, s.barcode, b.name, b.brand ?? null, validCategory(b.category, b.name), b.unit ?? null, now, now);
        product = productByBarcode(s.barcode)!;
      }
      let item: ItemRow | null = null;
      if (b.addToList && !s.item_id) {
        item = addItem({ name: product.name, category: product.category, brand: product.brand, productId: product.id, via: 'scan', by: actor(req) }).item;
      }
      db().prepare("UPDATE scans SET resolved_at = ?, result = CASE WHEN ? IS NOT NULL THEN 'added' ELSE result END, item_id = COALESCE(item_id, ?) WHERE barcode = ? AND resolved_at IS NULL").run(now, item?.id ?? null, item?.id ?? null, s.barcode);
      logActivity(req, 'product', product.id, 'assign', `Barcode ${s.barcode} → ${product.name}`);
      return { product, item };
    })();
    emit(['shopping', 'scans', 'products']);
    return { product: productDto(out.product), item: out.item ? itemDto(out.item) : null };
  });

  app.post('/api/scan/:scanId/dismiss', async (req) => {
    auth(req);
    const { scanId } = parse(z.object({ scanId: zId }), req.params);
    const s = db().prepare('SELECT barcode FROM scans WHERE id = ?').get(scanId) as { barcode: string } | undefined;
    if (s) db().prepare("UPDATE scans SET resolved_at = ? WHERE barcode = ? AND result = 'unknown' AND resolved_at IS NULL").run(nowIso(), s.barcode);
    emit(['scans']);
    return { ok: true };
  });

  app.get('/api/scan/recent', async (req) => {
    auth(req);
    const rows = db()
      .prepare(
        `SELECT s.id, s.barcode, s.at, s.result, s.item_id, s.user_id, p.name FROM scans s LEFT JOIN products p ON p.barcode = s.barcode
         ORDER BY s.at DESC LIMIT 30`,
      )
      .all() as Array<Record<string, string | null>>;
    return rows;
  });

  // Einstellungen am Wandtablet für Produkte erfordern ggf. PIN – Löschen der Zuordnungsliste
  app.post('/api/products/reset-history', async (req: FastifyRequest) => {
    requireSensitive(req, 'delete');
    db().prepare("DELETE FROM products WHERE source = 'history' AND barcode IS NULL").run();
    emit(['products']);
    return { ok: true };
  });
}

function esc(s: string) {
  return s.replace(/[%_\\]/g, (c) => '\\' + c);
}
