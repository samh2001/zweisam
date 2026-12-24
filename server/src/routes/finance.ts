import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { zipSync, strToU8 } from 'fflate';
import { db, json, nowIso, tx } from '../db/db';
import { uuid } from '../lib/crypto';
import { emit } from '../lib/bus';
import {
  actor,
  auth,
  badRequest,
  conflict,
  financeVisible,
  forbidden,
  idParam,
  notFound,
  parse,
  requireSensitive,
  unavailable,
  zCents,
  zColor,
  zDate,
  zIcon,
  zId,
  zName,
  zRule,
} from '../lib/http';
import { memberIds, memberName } from '../lib/auth';
import { fileInfo, readFileBuf } from '../lib/files';
import { getHousehold, getMeta, householdTz, integrations, setMeta } from '../lib/settings';
import { logActivity } from '../lib/activity';
import { partnerDid } from '../services/activity';
import { notify } from '../services/notify';
import { OcrError, localOcrAvailable, recognizeReceipt } from '../services/ocr';
import {
  allocate,
  computeShares,
  formatMoney,
  netBalances,
  spendOf,
  sumValues,
  whoOwes,
  type Cents,
  type SplitSpec,
  type TxKind,
} from '@shared/money';
import { nextOccurrence, validateRule, type Rule } from '@shared/recurrence';
import { addDays, diffDays, todayIn } from '@shared/dates';
import type { FinAnalysis, FinCategory, Goal, Receipt, ReceiptOcr, Recurring, Tx } from '@shared/types';

function addMonthKey(m: string, n: number): string {
  const [y, mo] = m.split('-').map(Number);
  const t = y * 12 + (mo - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- Zeilen + DTOs

interface CatRow {
  id: string;
  name: string;
  color: string;
  icon: string;
  kind: 'expense' | 'income';
  budget: number | null;
  active: number;
  sort: number;
}
export interface TxRow {
  id: string;
  kind: TxKind;
  date: string;
  amount: number;
  category_id: string | null;
  description: string;
  merchant: string | null;
  paid: string;
  shares: string;
  split: string;
  receipt_id: string | null;
  recurring_id: string | null;
  recurring_period: string | null;
  refund_of: string | null;
  status: 'active' | 'cancelled';
  visibility: 'shared' | 'private';
  owner_id: string | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  deleted_at: string | null;
}
interface ReceiptRow {
  id: string;
  file_id: string;
  status: Receipt['status'];
  merchant: string | null;
  date: string | null;
  total: number | null;
  ocr: string | null;
  sha256: string | null;
  tx_id: string | null;
  uploaded_by: string | null;
  created_at: string;
  deleted_at: string | null;
}
interface RecRow {
  id: string;
  name: string;
  amount: number;
  category_id: string | null;
  kind: 'expense' | 'income';
  rule: string;
  paid: string | null;
  payer: string | null;
  split: string;
  next_date: string | null;
  active: number;
  note: string | null;
}
interface GoalRow {
  id: string;
  name: string;
  target: number;
  color: string;
  icon: string;
  deadline: string | null;
  archived: number;
}

const catDto = (r: CatRow): FinCategory => ({
  id: r.id,
  name: r.name,
  color: r.color,
  icon: r.icon,
  kind: r.kind,
  budget: r.budget,
  active: !!r.active,
  sort: r.sort,
});

export const txDto = (r: TxRow): Tx => ({
  id: r.id,
  kind: r.kind,
  date: r.date,
  amount: r.amount,
  categoryId: r.category_id,
  description: r.description,
  merchant: r.merchant,
  paid: json(r.paid, {}),
  shares: json(r.shares, {}),
  split: json<SplitSpec>(r.split, { mode: 'equal' }),
  receiptId: r.receipt_id,
  recurringId: r.recurring_id,
  refundOf: r.refund_of,
  status: r.status,
  visibility: r.visibility,
  ownerId: r.owner_id,
  note: r.note,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  version: r.version,
});

function receiptDto(r: ReceiptRow): Receipt {
  const f = fileInfo(r.file_id);
  const dup = r.sha256
    ? (db().prepare('SELECT id FROM fin_receipts WHERE sha256 = ? AND id <> ? AND deleted_at IS NULL ORDER BY created_at LIMIT 1').get(r.sha256, r.id) as
        | { id: string }
        | undefined)
    : undefined;
  return {
    id: r.id,
    file: r.file_id,
    mime: f?.mime ?? 'application/octet-stream',
    status: r.status,
    merchant: r.merchant,
    date: r.date,
    total: r.total,
    ocr: json<ReceiptOcr | null>(r.ocr, null),
    txId: r.tx_id,
    uploadedBy: r.uploaded_by,
    createdAt: r.created_at,
    duplicateOf: dup?.id ?? null,
  };
}

function recDto(r: RecRow): Recurring {
  return {
    id: r.id,
    name: r.name,
    amount: r.amount,
    categoryId: r.category_id,
    kind: r.kind,
    rule: json<Rule>(r.rule, { freq: 'month', interval: 1, start: '2026-01-01' }),
    paid: json<Record<string, Cents> | null>(r.paid, null),
    payer: r.payer,
    split: json<SplitSpec>(r.split, { mode: 'equal' }),
    nextDate: r.next_date,
    active: !!r.active,
    note: r.note,
  };
}

function goalDto(r: GoalRow): Goal {
  const s = db().prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM fin_goal_entries WHERE goal_id = ?').get(r.id) as { s: number };
  return { id: r.id, name: r.name, target: r.target, saved: s.s, color: r.color, icon: r.icon, deadline: r.deadline, archived: !!r.archived };
}

// ---------------------------------------------------------------- Zugriff

/**
 * Finanzbereich: persönlich immer; am Wandtablet nur, wenn Beträge freigegeben sind
 * oder die ausgewählte Person ihre PIN bestätigt hat.
 */
function finAccess(req: FastifyRequest): string | null {
  const who = requireSensitive(req, 'finance');
  if (!financeVisible(req)) throw forbidden('Beträge sind am Wandtablet ausgeblendet – mit PIN anzeigen', 'pin_required');
  return who;
}

/** Private Buchungen sieht nur die eigene Person. */
function visibleTx(req: FastifyRequest, r: TxRow): boolean {
  if (r.visibility !== 'private') return true;
  const a = auth(req);
  if (a.kind === 'user') return a.userId === r.owner_id;
  return !!r.owner_id && a.elevated.has(r.owner_id);
}

function getTx(id: string): TxRow | undefined {
  return db().prepare('SELECT * FROM fin_tx WHERE id = ?').get(id) as TxRow | undefined;
}

// ---------------------------------------------------------------- Validierung

const zMoneyMap = z.record(z.string(), z.number().int().min(0).max(100_000_000));
const zAlloc = z.union([
  z.object({ mode: z.literal('joint') }),
  z.object({ mode: z.literal('person'), uid: zId }),
  z.object({ mode: z.literal('weights'), weights: z.record(z.string(), z.number().min(0).max(1000)) }),
]);
const zItem = z.object({
  id: z.string().max(64),
  name: z.string().trim().min(1).max(120),
  amount: zCents,
  qty: z.number().min(0).max(100000).nullable().optional(),
  kind: z.enum(['item', 'discount', 'deposit', 'tax', 'other']).optional(),
  alloc: zAlloc,
  uncertain: z.boolean().optional(),
});
const zSplit = z.object({
  mode: z.enum(['equal', 'percent', 'amount', 'items', 'person']),
  percent: z.record(z.string(), z.number().min(0).max(100)).optional(),
  amounts: zMoneyMap.optional(),
  person: zId.optional(),
  items: z.array(zItem).max(300).optional(),
  jointWeights: z.record(z.string(), z.number().min(0).max(1000)).optional(),
});

const zTxBody = z.object({
  id: zId.optional(),
  kind: z.enum(['expense', 'income', 'refund', 'settlement']).default('expense'),
  date: zDate,
  amount: z.number().int().min(1, 'Betrag muss größer als 0 sein').max(100_000_000),
  categoryId: zId.nullable().optional(),
  description: z.string().trim().max(160).default(''),
  merchant: z.string().trim().max(120).nullable().optional(),
  /** wer bezahlt (Einnahme: wer das Geld bekommen hat) */
  payer: zId.optional(),
  paid: zMoneyMap.optional(),
  split: zSplit.optional(),
  /** Ausgleich: Empfänger */
  to: zId.optional(),
  receiptId: zId.nullable().optional(),
  refundOf: zId.nullable().optional(),
  visibility: z.enum(['shared', 'private']).default('shared'),
  note: z.string().trim().max(1000).nullable().optional(),
});
type TxBody = z.infer<typeof zTxBody>;

function cleanMap(m: Record<string, number>, members: string[]): Record<string, Cents> {
  const out: Record<string, Cents> = {};
  for (const [k, v] of Object.entries(m)) {
    if (!members.includes(k)) throw badRequest('Unbekannte Person in der Aufteilung');
    if (v) out[k] = v;
  }
  return out;
}

/** Bezahlt/Anteile berechnen und streng prüfen – Summen müssen centgenau stimmen. */
function buildMoney(
  b: Pick<TxBody, 'kind' | 'amount' | 'payer' | 'paid' | 'split' | 'to' | 'refundOf' | 'visibility'>,
  owner: string | null,
): { paid: Record<string, Cents>; shares: Record<string, Cents>; split: SplitSpec } {
  const members = memberIds();
  let paid: Record<string, Cents>;
  if (b.paid && Object.keys(b.paid).length) paid = cleanMap(b.paid, members);
  else if (b.payer) {
    if (!members.includes(b.payer)) throw badRequest('Unbekannte Person');
    paid = { [b.payer]: b.amount };
  } else if (owner) paid = { [owner]: b.amount };
  else throw badRequest('Bitte angeben, wer bezahlt hat', 'payer_required');
  if (sumValues(paid) !== b.amount)
    throw badRequest(`„Bezahlt“ ergibt ${formatMoney(sumValues(paid))}, Betrag ist ${formatMoney(b.amount)}`, 'paid_mismatch');

  if (b.kind === 'settlement') {
    const from = Object.keys(paid);
    if (from.length !== 1) throw badRequest('Ausgleich: genau eine Person zahlt');
    const to = b.to ?? members.find((m) => m !== from[0]);
    if (!to || !members.includes(to) || to === from[0]) throw badRequest('Ausgleich: Empfänger fehlt');
    return { paid, shares: { [to]: b.amount }, split: { mode: 'person', person: to } };
  }

  let split: SplitSpec = (b.split as SplitSpec | undefined) ?? defaultSplit();
  if (b.kind === 'refund' && !b.split && b.refundOf) {
    // Erstattung wird wie die ursprüngliche Ausgabe verteilt
    const orig = getTx(b.refundOf);
    if (orig) {
      const os = json<Record<string, Cents>>(orig.shares, {});
      const shares = allocate(b.amount, members.map((m) => [m, Math.max(0, os[m] ?? 0)] as [string, number]));
      split = { mode: 'amount', amounts: shares };
    }
  }
  if (b.visibility === 'private') {
    if (!owner) throw badRequest('Private Buchungen nur mit ausgewählter Person');
    if (Object.keys(paid).some((k) => k !== owner)) throw badRequest('Private Buchung: nur die eigene Person zahlt');
    split = { mode: 'person', person: owner };
  }
  const r = computeShares(b.amount, split, members);
  if (r.error) throw badRequest(r.error, 'split_invalid', { diff: r.diff ?? null, itemsTotal: r.itemsTotal ?? null });
  if (sumValues(r.shares) !== b.amount) throw badRequest('Aufteilung ergibt nicht den Gesamtbetrag', 'split_invalid');
  const shares: Record<string, Cents> = {};
  for (const [k, v] of Object.entries(r.shares)) if (v) shares[k] = v;
  return { paid, shares, split };
}

function defaultSplit(): SplitSpec {
  const f = getHousehold().finance;
  if (f.defaultSplit === 'percent' && f.defaultPercent) return { mode: 'percent', percent: f.defaultPercent };
  return { mode: 'equal', jointWeights: f.jointWeights ?? undefined };
}

// ---------------------------------------------------------------- Auswertung

function activeTxs(from?: string, to?: string): TxRow[] {
  if (from && to)
    return db().prepare("SELECT * FROM fin_tx WHERE deleted_at IS NULL AND date BETWEEN ? AND ? ORDER BY date, created_at").all(from, to) as TxRow[];
  return db().prepare('SELECT * FROM fin_tx WHERE deleted_at IS NULL ORDER BY date, created_at').all() as TxRow[];
}

export function balanceNow() {
  const members = memberIds();
  const txs = activeTxs().filter((t) => t.visibility === 'shared');
  const net = netBalances(
    txs.map((t) => ({ kind: t.kind, amount: t.amount, paid: json(t.paid, {}), shares: json(t.shares, {}), status: t.status })),
    members,
  );
  return { net, owes: whoOwes(net) };
}

function monthSpendByCategory(month: string): Map<string | null, Cents> {
  const rows = activeTxs(`${month}-01`, `${month}-31`);
  const m = new Map<string | null, Cents>();
  for (const t of rows) {
    const s = spendOf(t);
    if (!s) continue;
    let cat = t.category_id;
    if (t.kind === 'refund' && !cat && t.refund_of) cat = getTx(t.refund_of)?.category_id ?? null;
    m.set(cat, (m.get(cat) ?? 0) + s);
  }
  return m;
}

/** Budget-Hinweis, sobald eine Kategorie im Monat ihr Budget überschreitet (einmal je Monat). */
function checkBudget(categoryId: string | null, date: string) {
  checkTotalBudget(date);
  if (!categoryId) return;
  const cat = db().prepare('SELECT * FROM fin_categories WHERE id = ?').get(categoryId) as CatRow | undefined;
  if (!cat?.budget) return;
  const month = date.slice(0, 7);
  const spent = monthSpendByCategory(month).get(categoryId) ?? 0;
  if (spent <= cat.budget) return;
  for (const uid of memberIds())
    notify({
      userId: uid,
      type: 'finance',
      title: `Budget „${cat.name}“ überschritten`,
      body: `${formatMoney(spent)} von ${formatMoney(cat.budget)} in diesem Monat`,
      reduced: { title: 'Budget überschritten', body: `Kategorie „${cat.name}“` },
      link: '/finanzen',
      dedupe: `budget:${categoryId}:${month}`,
    });
}

/** Gesamtbudget je Monat (Cent) – null = keins. Liegt in `meta`, damit es nicht mit den Haushaltsdaten ans Wandtablet geht. */
const BUDGET_KEY = 'finance.monthBudget';
function totalBudget(): number | null {
  const n = Number(getMeta(BUDGET_KEY) || 0);
  return n > 0 ? n : null;
}

/** Gesamtbudget: einmal je Monat bei 80 % und einmal beim Überschreiten melden */
function checkTotalBudget(date: string) {
  const total = totalBudget();
  const month = date.slice(0, 7);
  if (!total || month !== todayIn(householdTz()).slice(0, 7)) return;
  const spent = [...monthSpendByCategory(month).values()].reduce((s, v) => s + v, 0);
  const level = spent > total ? 'over' : spent >= total * 0.8 ? 'near' : null;
  if (!level) return;
  for (const uid of memberIds())
    notify({
      userId: uid,
      type: 'finance',
      title: level === 'over' ? 'Monatsbudget überschritten' : 'Monatsbudget fast aufgebraucht',
      body: level === 'over' ? `${formatMoney(spent)} von ${formatMoney(total)} ausgegeben` : `Noch ${formatMoney(total - spent)} von ${formatMoney(total)} übrig`,
      reduced: { title: level === 'over' ? 'Monatsbudget überschritten' : 'Monatsbudget fast aufgebraucht', body: 'In der App ansehen' },
      link: '/finanzen',
      dedupe: `budget:total:${level}:${month}`,
    });
}

// ---------------------------------------------------------------- Buchen (auch für Fixkosten)

function insertTx(
  b: TxBody & { recurringId?: string | null; recurringPeriod?: string | null },
  by: string | null,
): TxRow {
  const owner = b.visibility === 'private' ? by : null;
  const money = buildMoney(b, b.visibility === 'private' ? owner : (b.payer ?? by));
  if (b.categoryId && !db().prepare('SELECT 1 FROM fin_categories WHERE id = ?').get(b.categoryId)) throw badRequest('Kategorie nicht gefunden');
  if (b.kind === 'refund') {
    if (!b.refundOf) throw badRequest('Erstattung: ursprüngliche Ausgabe angeben', 'refund_of_required');
    const orig = getTx(b.refundOf);
    if (!orig || orig.deleted_at || orig.kind !== 'expense') throw badRequest('Ursprüngliche Ausgabe nicht gefunden');
    const already = (
      db()
        .prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM fin_tx WHERE refund_of = ? AND deleted_at IS NULL AND status = 'active'")
        .get(b.refundOf) as { s: number }
    ).s;
    if (already + b.amount > orig.amount)
      throw badRequest(`Erstattung übersteigt die Ausgabe (noch offen: ${formatMoney(orig.amount - already)})`, 'refund_too_high');
  }
  if (b.receiptId) {
    const rc = db().prepare('SELECT * FROM fin_receipts WHERE id = ? AND deleted_at IS NULL').get(b.receiptId) as ReceiptRow | undefined;
    if (!rc) throw badRequest('Beleg nicht gefunden');
    if (rc.tx_id && rc.tx_id !== b.id) {
      const linked = getTx(rc.tx_id);
      if (linked && !linked.deleted_at) throw conflict('Beleg ist bereits gebucht', txDto(linked));
    }
  }
  const id = b.id ?? uuid();
  const now = nowIso();
  db()
    .prepare(
      `INSERT INTO fin_tx (id, kind, date, amount, category_id, description, merchant, paid, shares, split, receipt_id, recurring_id, recurring_period,
        refund_of, status, visibility, owner_id, note, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      b.kind,
      b.date,
      b.amount,
      b.kind === 'settlement' ? null : (b.categoryId ?? null),
      b.description || defaultDescription(b),
      b.merchant ?? null,
      JSON.stringify(money.paid),
      JSON.stringify(money.shares),
      JSON.stringify(money.split),
      b.receiptId ?? null,
      b.recurringId ?? null,
      b.recurringPeriod ?? null,
      b.refundOf ?? null,
      b.visibility,
      owner,
      b.note ?? null,
      by,
      now,
      now,
    );
  if (b.receiptId) db().prepare("UPDATE fin_receipts SET status = 'booked', tx_id = ? WHERE id = ?").run(id, b.receiptId);
  return getTx(id)!;
}

// ---------------------------------------------------------------- Belege erkennen / im Hintergrund buchen

/** laufende Erkennungen je Beleg – Fenster und Hintergrund teilen sich eine */
const ocrRuns = new Map<string, Promise<ReceiptRow>>();
function runOcr(r: ReceiptRow, engine: 'local' | 'claude' | 'openai', log: FastifyRequest['log']): Promise<ReceiptRow> {
  const key = `${r.id}|${engine}`;
  const cur = ocrRuns.get(key);
  if (cur) return cur;
  const run = (async () => {
    const f = fileInfo(r.file_id);
    const buf = readFileBuf(r.file_id);
    if (!f || !buf) throw badRequest('Datei fehlt', 'file_missing');
    let ocr: ReceiptOcr;
    try {
      ocr = await recognizeReceipt(buf, f.mime, engine);
    } catch (e) {
      if (e instanceof OcrError) throw badRequest(e.message, 'ocr_failed');
      log.error({ err: e }, 'Belegerkennung fehlgeschlagen');
      throw badRequest('Erkennung fehlgeschlagen – bitte Werte von Hand eintragen', 'ocr_failed');
    }
    db()
      .prepare("UPDATE fin_receipts SET ocr = ?, merchant = ?, date = ?, total = ?, status = CASE status WHEN 'booked' THEN 'booked' ELSE 'recognized' END WHERE id = ?")
      .run(JSON.stringify(ocr), ocr.merchant.value, ocr.date.value, ocr.total.value, r.id);
    emit(['finance']);
    return db().prepare('SELECT * FROM fin_receipts WHERE id = ?').get(r.id) as ReceiptRow;
  })().finally(() => ocrRuns.delete(key));
  ocrRuns.set(key, run);
  return run;
}

async function autoBook(id: string, who: string, typed: { merchant?: string | null; date?: string; total?: number }, req: FastifyRequest) {
  const load = () => db().prepare('SELECT * FROM fin_receipts WHERE id = ? AND deleted_at IS NULL').get(id) as ReceiptRow | undefined;
  let r = load();
  if (!r) return;
  const engine = getHousehold().receipts.engine;
  if (!r.ocr && !typed.total && engine !== 'off') r = await runOcr(r, engine, req.log).catch(() => r);
  // während der Erkennung gelöscht oder von Hand gebucht?
  r = load();
  if (!r || r.status === 'booked') return;
  const ocr = json<ReceiptOcr | null>(r.ocr, null);
  const total = typed.total ?? (ocr && (ocr.total.confidence !== 'low' || ocr.totalClear) ? ocr.total.value : null);
  const merchant = (typed.merchant ?? r.merchant)?.trim() || null;
  const date = typed.date ?? (ocr && ocr.date.confidence !== 'low' ? ocr.date.value : null) ?? todayIn(householdTz());
  const tell = (title: string, body: string, link: string) => {
    notify({ userId: who, type: 'finance', title, body, reduced: { title, body: 'In der App ansehen' }, link, dedupe: `receipt:${id}:${Date.now()}` });
    emit(['finance', 'notifications']);
  };
  const check = (why: string) => tell('Beleg bitte prüfen', why, `/finanzen/belege?beleg=${id}`);
  if (!total) return check(`${merchant ?? 'Neuer Beleg'}: Summe nicht sicher erkannt`);
  const dup =
    receiptDto(r).duplicateOf ||
    db()
      .prepare("SELECT 1 FROM fin_tx WHERE deleted_at IS NULL AND status = 'active' AND kind = 'expense' AND amount = ? AND date BETWEEN ? AND ?")
      .get(total, addDays(date, -1), addDays(date, 1));
  if (dup) return check(`${merchant ?? 'Beleg'} ${formatMoney(total)}: vielleicht schon gebucht`);
  // Kategorie wie beim letzten Mal in diesem Laden
  const last = merchant
    ? (db()
        .prepare(
          `SELECT t.category_id AS c FROM fin_tx t JOIN fin_categories k ON k.id = t.category_id AND k.active = 1
           WHERE t.deleted_at IS NULL AND t.kind = 'expense' AND t.visibility = 'shared' AND lower(t.merchant) = lower(?) ORDER BY t.created_at DESC LIMIT 1`,
        )
        .get(merchant) as { c: string } | undefined)
    : undefined;
  const row = tx(() => {
    const t = insertTx({ kind: 'expense', date, amount: total, description: merchant ?? 'Einkauf', merchant, payer: who, receiptId: id, categoryId: last?.c ?? null, visibility: 'shared' }, who);
    logActivity(req, 'finance', t.id, 'create', `Beleg gebucht: ${t.description} ${formatMoney(t.amount)}`);
    return t;
  })();
  checkBudget(row.category_id, row.date);
  partnerDid(who, 'money', `${row.description} ${formatMoney(row.amount)}`);
  tell('Beleg gebucht', `${row.description} ${formatMoney(row.amount)}${!typed.total && ocr?.total.confidence === 'low' ? ' – bitte kurz gegenprüfen' : ''}`, `/finanzen/buchungen?b=${row.id}`);
}

function defaultDescription(b: TxBody): string {
  if (b.kind === 'settlement') return 'Ausgleich';
  if (b.kind === 'refund') return 'Erstattung';
  if (b.kind === 'income') return 'Einnahme';
  return b.merchant || 'Ausgabe';
}

/** Fällige Fixkosten buchen – idempotent je Zeitraum (eindeutiger Index recurring_id + Datum). */
export function bookDueRecurring(today = todayIn(householdTz())): number {
  const rows = db()
    .prepare('SELECT * FROM fin_recurring WHERE active = 1 AND next_date IS NOT NULL AND next_date <= ?')
    .all(today) as RecRow[];
  let booked = 0;
  for (const r of rows) {
    const rule = json<Rule>(r.rule, null as unknown as Rule);
    if (!rule) continue;
    let date: string | null = r.next_date;
    let guard = 0;
    while (date && date <= today && guard++ < 24) {
      const exists = db().prepare('SELECT id FROM fin_tx WHERE recurring_id = ? AND recurring_period = ?').get(r.id, date);
      if (!exists) {
        try {
          tx(() => {
            const t = insertTx(
              {
                kind: r.kind,
                date: date!,
                amount: r.amount,
                categoryId: r.category_id,
                description: r.name,
                merchant: null,
                payer: r.payer ?? undefined,
                paid: json<Record<string, Cents> | null>(r.paid, null) ?? undefined,
                split: json<SplitSpec>(r.split, { mode: 'equal' }),
                visibility: 'shared',
                note: null,
                recurringId: r.id,
                recurringPeriod: date,
              } as TxBody & { recurringId: string; recurringPeriod: string },
              null,
            );
            logActivity(null, 'finance', t.id, 'create', `Fixkosten gebucht: ${r.name} ${formatMoney(r.amount)}`);
          })();
          booked++;
          for (const uid of memberIds())
            notify({
              userId: uid,
              type: 'finance',
              title: `Fixkosten gebucht: ${r.name}`,
              body: `${formatMoney(r.amount)} am ${date.split('-').reverse().join('.')}`,
              reduced: { title: 'Fixkosten gebucht', body: r.name },
              link: '/finanzen',
              dedupe: `rec:${r.id}:${date}`,
            });
        } catch (e) {
          // z. B. Person ausgetreten → Fixkosten pausieren statt endlos zu scheitern
          db().prepare('UPDATE fin_recurring SET active = 0, note = ? WHERE id = ?').run(`Pausiert: ${(e as Error).message}`.slice(0, 300), r.id);
          break;
        }
      }
      date = nextOccurrence(rule, date, false);
    }
    db().prepare('UPDATE fin_recurring SET next_date = ?, updated_at = ? WHERE id = ?').run(date, nowIso(), r.id);
  }
  if (booked) emit(['finance']);
  return booked;
}

// ---------------------------------------------------------------- CSV

function csvCell(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Formel-Injektion in Tabellenprogrammen verhindern
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const eur = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const KIND_DE: Record<TxKind, string> = { expense: 'Ausgabe', income: 'Einnahme', refund: 'Erstattung', settlement: 'Ausgleich' };

// ---------------------------------------------------------------- Routen

export async function financeRoutes(app: FastifyInstance) {
  // ---------- Kurzüberblick (Dashboard-Widget): am Wandtablet ohne Freigabe nur „ausgeblendet“
  app.get('/api/finance/summary', async (req) => {
    auth(req);
    if (!financeVisible(req)) return { hidden: true };
    const month = todayIn(householdTz()).slice(0, 7);
    const byCat = monthSpendByCategory(month);
    const spent = [...byCat.values()].reduce((s, v) => s + v, 0);
    const cats = db().prepare('SELECT * FROM fin_categories WHERE budget IS NOT NULL AND active = 1').all() as CatRow[];
    const budgets = cats.map((c) => ({ categoryId: c.id, name: c.name, color: c.color, budget: c.budget!, spent: byCat.get(c.id) ?? 0 }));
    return { hidden: false, month, spent, total: totalBudget(), budgets, ...balanceNow() };
  });

  /** Budget festlegen: gesamt je Monat und (freiwillig) je Kategorie; null = kein Budget */
  app.put('/api/finance/budget', async (req) => {
    finAccess(req);
    const zBudget = z.number().int().min(0).max(100_000_000).nullable();
    const b = parse(z.object({ total: zBudget.optional(), categories: z.record(zId, zBudget).default({}) }), req.body);
    const known = db().prepare("SELECT id FROM fin_categories WHERE kind = 'expense'").all() as Array<{ id: string }>;
    for (const id of Object.keys(b.categories)) if (!known.some((k) => k.id === id)) throw badRequest('Unbekannte Kategorie');
    tx(() => {
      if (b.total !== undefined) setMeta(BUDGET_KEY, b.total ? String(b.total) : '');
      for (const [id, v] of Object.entries(b.categories)) db().prepare('UPDATE fin_categories SET budget = ? WHERE id = ?').run(v || null, id);
      logActivity(req, 'finance', 'budget', 'update', b.total !== undefined ? (b.total ? `Monatsbudget: ${formatMoney(b.total)}` : 'Monatsbudget entfernt') : 'Budgets geändert');
    })();
    emit(['finance']);
    return { ok: true, total: totalBudget() };
  });

  // ---------- Kategorien
  app.get('/api/finance/categories', async (req) => {
    auth(req);
    return (db().prepare('SELECT * FROM fin_categories ORDER BY sort, name').all() as CatRow[]).map(catDto);
  });

  const zCat = z.object({
    name: zName(60),
    color: zColor,
    icon: zIcon,
    kind: z.enum(['expense', 'income']).default('expense'),
    budget: z.number().int().min(0).max(100_000_000).nullable().optional(),
  });
  app.post('/api/finance/categories', async (req) => {
    finAccess(req);
    const b = parse(zCat.extend({ id: zId.optional() }), req.body);
    const id = b.id ?? uuid();
    if (!db().prepare('SELECT 1 FROM fin_categories WHERE id = ?').get(id)) {
      const sort = (db().prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM fin_categories').get() as { n: number }).n;
      db()
        .prepare('INSERT INTO fin_categories (id, name, color, icon, kind, budget, sort) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.name, b.color, b.icon, b.kind, b.budget ?? null, sort);
    }
    emit(['finance']);
    return catDto(db().prepare('SELECT * FROM fin_categories WHERE id = ?').get(id) as CatRow);
  });
  app.patch('/api/finance/categories/:id', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zCat.partial().extend({ active: z.boolean().optional(), sort: z.number().int().optional() }), req.body);
    const cur = db().prepare('SELECT * FROM fin_categories WHERE id = ?').get(id) as CatRow | undefined;
    if (!cur) throw notFound();
    db()
      .prepare('UPDATE fin_categories SET name = ?, color = ?, icon = ?, kind = ?, budget = ?, active = ?, sort = ? WHERE id = ?')
      .run(
        b.name ?? cur.name,
        b.color ?? cur.color,
        b.icon ?? cur.icon,
        b.kind ?? cur.kind,
        b.budget !== undefined ? b.budget : cur.budget,
        b.active === undefined ? cur.active : b.active ? 1 : 0,
        b.sort ?? cur.sort,
        id,
      );
    emit(['finance']);
    return catDto(db().prepare('SELECT * FROM fin_categories WHERE id = ?').get(id) as CatRow);
  });

  // ---------- Buchungen
  app.get('/api/finance/tx', async (req) => {
    finAccess(req);
    const q = parse(
      z.object({ from: zDate.optional(), to: zDate.optional(), q: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(5000).default(1000) }),
      req.query,
    );
    const rows = (
      q.from
        ? db()
            .prepare('SELECT * FROM fin_tx WHERE deleted_at IS NULL AND date BETWEEN ? AND ? ORDER BY date DESC, created_at DESC LIMIT ?')
            .all(q.from, q.to ?? '9999-12-31', q.limit)
        : db().prepare('SELECT * FROM fin_tx WHERE deleted_at IS NULL ORDER BY date DESC, created_at DESC LIMIT ?').all(q.limit)
    ) as TxRow[];
    const needle = q.q?.toLowerCase();
    return rows
      .filter((r) => visibleTx(req, r))
      .filter((r) => !needle || `${r.description} ${r.merchant ?? ''} ${r.note ?? ''}`.toLowerCase().includes(needle))
      .map(txDto);
  });

  app.get('/api/finance/tx/:id', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const r = getTx(id);
    if (!r || !visibleTx(req, r)) throw notFound();
    const refunds = (db().prepare('SELECT * FROM fin_tx WHERE refund_of = ? AND deleted_at IS NULL ORDER BY date').all(id) as TxRow[]).map(txDto);
    return { tx: txDto(r), refunds };
  });

  app.post('/api/finance/tx', async (req) => {
    const who = finAccess(req);
    const b = parse(zTxBody, req.body);
    if (b.id) {
      const prev = getTx(b.id);
      if (prev) return txDto(prev); // gleiche ID = bereits gespeichert (Wiederholung nach Verbindungsabbruch)
    }
    if (b.visibility === 'private' && !who) throw forbidden('Private Buchung: bitte Person auswählen', 'person_required');
    const row = tx(() => {
      const r = insertTx(b, who ?? actor(req));
      logActivity(req, 'finance', r.id, 'create', `${KIND_DE[r.kind]}: ${r.description} ${formatMoney(r.amount)}`);
      return r;
    })();
    if (row.kind === 'expense') checkBudget(row.category_id, row.date);
    if (row.visibility !== 'private') partnerDid(who ?? actor(req), 'money', `${row.description} ${formatMoney(row.amount)}`);
    emit(['finance']);
    return txDto(row);
  });

  app.patch('/api/finance/tx/:id', async (req) => {
    const who = finAccess(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zTxBody.partial().extend({ baseVersion: z.number().int().optional() }), req.body);
    const cur = getTx(id);
    if (!cur || cur.deleted_at || !visibleTx(req, cur)) throw notFound();
    if (b.baseVersion !== undefined && b.baseVersion !== cur.version) throw conflict('Buchung wurde inzwischen geändert', txDto(cur));
    if (b.kind && b.kind !== cur.kind) throw badRequest('Art der Buchung kann nicht geändert werden – bitte neu anlegen');
    const merged: TxBody = {
      kind: cur.kind,
      date: b.date ?? cur.date,
      amount: b.amount ?? cur.amount,
      categoryId: b.categoryId !== undefined ? b.categoryId : cur.category_id,
      description: b.description ?? cur.description,
      merchant: b.merchant !== undefined ? b.merchant : cur.merchant,
      payer: b.payer,
      paid: b.paid ?? (b.payer || b.amount !== undefined ? undefined : json(cur.paid, {})),
      split: b.split ?? json<SplitSpec>(cur.split, { mode: 'equal' }),
      to: b.to ?? (cur.kind === 'settlement' ? Object.keys(json(cur.shares, {}))[0] : undefined),
      refundOf: cur.refund_of,
      visibility: b.visibility ?? cur.visibility,
      note: b.note !== undefined ? b.note : cur.note,
    };
    if (!merged.paid && !merged.payer) {
      // Betrag geändert, Zahler unverändert → bisherige(n) Zahler übernehmen
      const p = Object.keys(json(cur.paid, {}));
      if (p.length === 1) merged.payer = p[0];
      else throw badRequest('Bei geteilter Zahlung bitte „Bezahlt“ neu angeben', 'paid_required');
    }
    const owner = merged.visibility === 'private' ? (cur.owner_id ?? who) : null;
    const money = buildMoney(merged, owner ?? merged.payer ?? who);
    if (cur.kind === 'refund' && cur.refund_of) {
      const orig = getTx(cur.refund_of);
      const others = (
        db()
          .prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM fin_tx WHERE refund_of = ? AND id <> ? AND deleted_at IS NULL AND status = 'active'")
          .get(cur.refund_of, id) as { s: number }
      ).s;
      if (orig && others + merged.amount > orig.amount) throw badRequest('Erstattung übersteigt die Ausgabe', 'refund_too_high');
    }
    db()
      .prepare(
        `UPDATE fin_tx SET date = ?, amount = ?, category_id = ?, description = ?, merchant = ?, paid = ?, shares = ?, split = ?,
          visibility = ?, owner_id = ?, note = ?, version = version + 1, updated_at = ? WHERE id = ?`,
      )
      .run(
        merged.date,
        merged.amount,
        cur.kind === 'settlement' ? null : (merged.categoryId ?? null),
        merged.description || cur.description,
        merged.merchant ?? null,
        JSON.stringify(money.paid),
        JSON.stringify(money.shares),
        JSON.stringify(money.split),
        merged.visibility,
        owner,
        merged.note ?? null,
        nowIso(),
        id,
      );
    logActivity(req, 'finance', id, 'update', `Buchung geändert: ${merged.description || cur.description}`);
    const row = getTx(id)!;
    if (row.kind === 'expense') checkBudget(row.category_id, row.date);
    emit(['finance']);
    return txDto(row);
  });

  /** Stornieren: bleibt sichtbar, zählt aber nicht mehr (weder Ausgabe noch Saldo). */
  app.post('/api/finance/tx/:id/cancel', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ cancelled: z.boolean().default(true), note: z.string().trim().max(200).nullable().optional() }), req.body ?? {});
    const cur = getTx(id);
    if (!cur || cur.deleted_at || !visibleTx(req, cur)) throw notFound();
    const status = b.cancelled ? 'cancelled' : 'active';
    if (cur.status !== status) {
      db().prepare('UPDATE fin_tx SET status = ?, version = version + 1, updated_at = ? WHERE id = ?').run(status, nowIso(), id);
      logActivity(req, 'finance', id, b.cancelled ? 'cancel' : 'uncancel', `${b.cancelled ? 'Storniert' : 'Storno aufgehoben'}: ${cur.description}${b.note ? ` (${b.note})` : ''}`);
      emit(['finance']);
    }
    return txDto(getTx(id)!);
  });

  app.delete('/api/finance/tx/:id', async (req) => {
    finAccess(req);
    requireSensitive(req, 'delete');
    const { id } = parse(idParam, req.params);
    const cur = getTx(id);
    if (!cur || !visibleTx(req, cur)) throw notFound();
    if (!cur.deleted_at) {
      tx(() => {
        db().prepare('UPDATE fin_tx SET deleted_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), id);
        if (cur.receipt_id) db().prepare("UPDATE fin_receipts SET status = 'recognized', tx_id = NULL WHERE id = ? AND tx_id = ?").run(cur.receipt_id, id);
        logActivity(req, 'finance', id, 'delete', `Gelöscht: ${cur.description} ${formatMoney(cur.amount)}`);
      })();
      emit(['finance']);
    }
    return { ok: true };
  });

  app.post('/api/finance/tx/:id/restore', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const cur = getTx(id);
    if (!cur || !visibleTx(req, cur)) throw notFound();
    tx(() => {
      db().prepare('UPDATE fin_tx SET deleted_at = NULL, updated_at = ? WHERE id = ?').run(nowIso(), id);
      if (cur.receipt_id) db().prepare("UPDATE fin_receipts SET status = 'booked', tx_id = ? WHERE id = ?").run(id, cur.receipt_id);
    })();
    emit(['finance']);
    return txDto(getTx(id)!);
  });

  // ---------- Saldo
  app.get('/api/finance/balance', async (req) => {
    finAccess(req);
    const settlements = (
      db()
        .prepare("SELECT * FROM fin_tx WHERE kind = 'settlement' AND deleted_at IS NULL ORDER BY date DESC, created_at DESC LIMIT 50")
        .all() as TxRow[]
    ).map(txDto);
    return { ...balanceNow(), settlements };
  });

  // ---------- Auswertung
  // ---------- Auswertung: Einnahmen, Ausgaben, Bilanz je Monat/Jahr (Haushaltssicht, unabhängig davon wer zahlt)
  app.get('/api/finance/analysis', async (req) => {
    finAccess(req);
    const q = parse(z.object({ period: z.enum(['month', 'year']).default('month'), at: z.string().regex(/^\d{4}(-\d{2})?$/).optional() }), req.query);
    const tz = householdTz();
    const now = todayIn(tz);
    const key = q.at ? (q.period === 'month' ? q.at.slice(0, 7) : q.at.slice(0, 4)) : q.period === 'month' ? now.slice(0, 7) : now.slice(0, 4);
    if (q.period === 'month' && key.length !== 7) throw badRequest('Monat erwartet (JJJJ-MM)');
    const monthEnd = (m: string) => addDays(`${addMonthKey(m, 1)}-01`, -1);
    const range = (k: string) => (k.length === 7 ? { from: `${k}-01`, to: monthEnd(k) } : { from: `${k}-01-01`, to: `${k}-12-31` });
    const prevKey = key.length === 7 ? addMonthKey(key, -1) : String(Number(key) - 1);
    const { from, to } = range(key);
    const trendKeys = key.length === 7 ? Array.from({ length: 12 }, (_, i) => addMonthKey(key, i - 11)) : Array.from({ length: 12 }, (_, i) => `${key}-${String(i + 1).padStart(2, '0')}`);
    const allFrom = [range(trendKeys[0]).from, range(prevKey).from, key.length === 7 ? range(addMonthKey(key, -6)).from : from].sort()[0];
    const rows = activeTxs(allFrom, to).filter((r) => visibleTx(req, r) && r.status !== 'cancelled');
    const catOf = (t: TxRow) => (t.kind === 'refund' && !t.category_id && t.refund_of ? (getTx(t.refund_of)?.category_id ?? null) : t.category_id);
    const sum = (f: string, t: string) => {
      let income = 0;
      let expense = 0;
      for (const r of rows) {
        if (r.date < f || r.date > t) continue;
        if (r.kind === 'income') income += r.amount;
        else expense += spendOf(r);
      }
      return { income, expense, balance: income - expense };
    };
    const cur = sum(from, to);
    const pr = range(prevKey);
    const prev = { key: prevKey, ...sum(pr.from, pr.to) };
    const inRange = rows.filter((r) => r.date >= from && r.date <= to);
    const exp = new Map<string | null, { amount: number; prev: number; count: number }>();
    const inc = new Map<string | null, { amount: number; count: number }>();
    let fixed = 0;
    for (const r of inRange) {
      if (r.kind === 'income') {
        const e = inc.get(r.category_id) ?? { amount: 0, count: 0 };
        e.amount += r.amount;
        e.count++;
        inc.set(r.category_id, e);
        continue;
      }
      const s = spendOf(r);
      if (!s) continue;
      if (r.recurring_id) fixed += s;
      const c = catOf(r);
      const e = exp.get(c) ?? { amount: 0, prev: 0, count: 0 };
      e.amount += s;
      e.count++;
      exp.set(c, e);
    }
    for (const r of rows) {
      if (r.date < pr.from || r.date > pr.to) continue;
      const s = spendOf(r);
      if (!s) continue;
      const c = catOf(r);
      const e = exp.get(c) ?? { amount: 0, prev: 0, count: 0 };
      e.prev += s;
      exp.set(c, e);
    }
    const trend = trendKeys.map((k) => {
      const r = range(k);
      const s = sum(r.from, r.to);
      return { key: k, income: s.income, expense: s.expense };
    });
    let avgExpense: number | null = null;
    let projected: number | null = null;
    const daysTotal = diffDays(from, to) + 1;
    const daysElapsed = now < from ? 0 : now > to ? daysTotal : diffDays(from, now) + 1;
    if (key.length === 7) {
      const before = Array.from({ length: 6 }, (_, i) => addMonthKey(key, -6 + i)).map((k) => sum(range(k).from, range(k).to).expense);
      const withData = before.filter((v) => v > 0);
      avgExpense = withData.length ? Math.round(withData.reduce((a, b) => a + b, 0) / withData.length) : null;
      if (daysElapsed > 0 && daysElapsed < daysTotal) {
        const variable = cur.expense - fixed;
        projected = Math.round(fixed + (variable / daysElapsed) * daysTotal);
      }
    }
    const largest = inRange
      .filter((r) => r.kind === 'expense')
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5)
      .map(txDto);
    const result: FinAnalysis = {
      period: q.period,
      key,
      from,
      to,
      ...cur,
      savingsRate: cur.income > 0 ? Math.round((cur.balance / cur.income) * 1000) / 1000 : null,
      prev,
      fixed,
      variable: cur.expense - fixed,
      expenseByCategory: [...exp.entries()]
        .filter(([, v]) => v.amount > 0 || v.prev > 0)
        .map(([id, v]) => ({ id, ...v }))
        .sort((a, b) => b.amount - a.amount),
      incomeByCategory: [...inc.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.amount - a.amount),
      trend,
      largest,
      avgExpense,
      projected,
      daysElapsed,
      daysTotal,
    };
    return result;
  });

  app.get('/api/finance/report', async (req) => {
    finAccess(req);
    const q = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100) }), req.query);
    const members = memberIds();
    const rows = activeTxs(`${q.year}-01-01`, `${q.year}-12-31`).filter((r) => visibleTx(req, r));
    const months = Array.from({ length: 12 }, (_, i) => ({
      month: `${q.year}-${String(i + 1).padStart(2, '0')}`,
      spent: 0,
      income: 0,
      byCategory: {} as Record<string, Cents>,
      byPerson: Object.fromEntries(members.map((m) => [m, 0])) as Record<string, Cents>,
    }));
    const byCategory: Record<string, Cents> = {};
    for (const t of rows) {
      if (t.status === 'cancelled') continue;
      const mo = months[Number(t.date.slice(5, 7)) - 1];
      const shares = json<Record<string, Cents>>(t.shares, {});
      if (t.kind === 'income') {
        mo.income += t.amount;
        continue;
      }
      const s = spendOf(t);
      if (!s) continue;
      let cat = t.category_id;
      if (t.kind === 'refund' && !cat && t.refund_of) cat = getTx(t.refund_of)?.category_id ?? null;
      const key = cat ?? 'none';
      mo.spent += s;
      mo.byCategory[key] = (mo.byCategory[key] ?? 0) + s;
      byCategory[key] = (byCategory[key] ?? 0) + s;
      const sign = t.kind === 'refund' ? -1 : 1;
      for (const m of members) mo.byPerson[m] += sign * (shares[m] ?? 0);
    }
    const prevYear = activeTxs(`${q.year - 1}-01-01`, `${q.year - 1}-12-31`)
      .filter((r) => visibleTx(req, r))
      .reduce((s, t) => s + spendOf(t), 0);
    return {
      year: q.year,
      months,
      byCategory,
      total: months.reduce((s, m) => s + m.spent, 0),
      income: months.reduce((s, m) => s + m.income, 0),
      previousYearTotal: prevYear,
    };
  });

  // ---------- Fixkosten
  const zRec = z.object({
    name: zName(120),
    amount: z.number().int().min(1).max(100_000_000),
    categoryId: zId.nullable().optional(),
    kind: z.enum(['expense', 'income']).default('expense'),
    rule: zRule,
    payer: zId.nullable().optional(),
    paid: zMoneyMap.nullable().optional(),
    split: zSplit.default({ mode: 'equal' }),
    active: z.boolean().default(true),
    note: z.string().trim().max(500).nullable().optional(),
  });

  function checkRec(b: z.infer<typeof zRec>) {
    const err = validateRule(b.rule as Rule);
    if (err) throw badRequest(err);
    // Prüfen wie eine echte Buchung (gleiche Regeln)
    buildMoney({ kind: b.kind, amount: b.amount, payer: b.payer ?? undefined, paid: b.paid ?? undefined, split: b.split, visibility: 'shared' }, b.payer ?? null);
  }

  app.get('/api/finance/recurring', async (req) => {
    finAccess(req);
    return (db().prepare('SELECT * FROM fin_recurring ORDER BY active DESC, name').all() as RecRow[]).map(recDto);
  });
  app.post('/api/finance/recurring', async (req) => {
    finAccess(req);
    const b = parse(zRec.extend({ id: zId.optional() }), req.body);
    checkRec(b);
    const id = b.id ?? uuid();
    if (!db().prepare('SELECT 1 FROM fin_recurring WHERE id = ?').get(id)) {
      // Weit zurückliegende Termine nicht nachbuchen (höchstens rund einen Monat)
      const today = todayIn(householdTz());
      const after = [addDays(b.rule.start, -1), addDays(today, -32)].sort().pop()!;
      const next = nextOccurrence(b.rule as Rule, after, false);
      const now = nowIso();
      db()
        .prepare(
          `INSERT INTO fin_recurring (id, name, amount, category_id, kind, rule, paid, payer, split, next_date, active, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, b.name, b.amount, b.categoryId ?? null, b.kind, JSON.stringify(b.rule), b.paid ? JSON.stringify(b.paid) : null, b.payer ?? null, JSON.stringify(b.split), next, b.active ? 1 : 0, b.note ?? null, now, now);
      logActivity(req, 'finance', id, 'create', `Fixkosten angelegt: ${b.name}`);
    }
    bookDueRecurring();
    emit(['finance']);
    return recDto(db().prepare('SELECT * FROM fin_recurring WHERE id = ?').get(id) as RecRow);
  });
  app.put('/api/finance/recurring/:id', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zRec, req.body);
    checkRec(b);
    const cur = db().prepare('SELECT * FROM fin_recurring WHERE id = ?').get(id) as RecRow | undefined;
    if (!cur) throw notFound();
    const today = todayIn(householdTz());
    // Bereits gebuchte Zeiträume nicht doppelt buchen: nächster Termin ab heute bzw. nach der letzten Buchung
    const last = (db().prepare('SELECT MAX(recurring_period) AS d FROM fin_tx WHERE recurring_id = ?').get(id) as { d: string | null }).d;
    const after = [addDays(b.rule.start, -1), last, addDays(today, -1)].filter(Boolean).sort().pop()!;
    const next = nextOccurrence(b.rule as Rule, after, false);
    db()
      .prepare(
        `UPDATE fin_recurring SET name = ?, amount = ?, category_id = ?, kind = ?, rule = ?, paid = ?, payer = ?, split = ?, next_date = ?, active = ?, note = ?, updated_at = ? WHERE id = ?`,
      )
      .run(b.name, b.amount, b.categoryId ?? null, b.kind, JSON.stringify(b.rule), b.paid ? JSON.stringify(b.paid) : null, b.payer ?? null, JSON.stringify(b.split), next, b.active ? 1 : 0, b.note ?? null, nowIso(), id);
    logActivity(req, 'finance', id, 'update', `Fixkosten geändert: ${b.name}`);
    bookDueRecurring();
    emit(['finance']);
    return recDto(db().prepare('SELECT * FROM fin_recurring WHERE id = ?').get(id) as RecRow);
  });
  app.delete('/api/finance/recurring/:id', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    // Gebuchte Beträge bleiben erhalten; nur die Vorlage verschwindet
    db().prepare('DELETE FROM fin_recurring WHERE id = ?').run(id);
    emit(['finance']);
    return { ok: true };
  });

  // ---------- Sparziele
  const zGoal = z.object({ name: zName(80), target: z.number().int().min(1).max(1_000_000_000), color: zColor, icon: zIcon, deadline: zDate.nullable().optional() });
  app.get('/api/finance/goals', async (req) => {
    finAccess(req);
    return (db().prepare('SELECT * FROM fin_goals ORDER BY archived, created_at').all() as GoalRow[]).map(goalDto);
  });
  app.post('/api/finance/goals', async (req) => {
    finAccess(req);
    const b = parse(zGoal.extend({ id: zId.optional() }), req.body);
    const id = b.id ?? uuid();
    if (!db().prepare('SELECT 1 FROM fin_goals WHERE id = ?').get(id))
      db()
        .prepare('INSERT INTO fin_goals (id, name, target, color, icon, deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.name, b.target, b.color, b.icon, b.deadline ?? null, nowIso());
    emit(['finance']);
    return goalDto(db().prepare('SELECT * FROM fin_goals WHERE id = ?').get(id) as GoalRow);
  });
  app.patch('/api/finance/goals/:id', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const b = parse(zGoal.partial().extend({ archived: z.boolean().optional() }), req.body);
    const cur = db().prepare('SELECT * FROM fin_goals WHERE id = ?').get(id) as GoalRow | undefined;
    if (!cur) throw notFound();
    db()
      .prepare('UPDATE fin_goals SET name = ?, target = ?, color = ?, icon = ?, deadline = ?, archived = ? WHERE id = ?')
      .run(b.name ?? cur.name, b.target ?? cur.target, b.color ?? cur.color, b.icon ?? cur.icon, b.deadline !== undefined ? b.deadline : cur.deadline, b.archived === undefined ? cur.archived : b.archived ? 1 : 0, id);
    emit(['finance']);
    return goalDto(db().prepare('SELECT * FROM fin_goals WHERE id = ?').get(id) as GoalRow);
  });
  app.delete('/api/finance/goals/:id', async (req) => {
    finAccess(req);
    requireSensitive(req, 'delete');
    const { id } = parse(idParam, req.params);
    tx(() => {
      db().prepare('DELETE FROM fin_goal_entries WHERE goal_id = ?').run(id);
      db().prepare('DELETE FROM fin_goals WHERE id = ?').run(id);
    })();
    emit(['finance']);
    return { ok: true };
  });
  app.get('/api/finance/goals/:id/entries', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    return db()
      .prepare('SELECT id, user_id AS userId, amount, date, note, created_at AS createdAt FROM fin_goal_entries WHERE goal_id = ? ORDER BY date DESC, created_at DESC')
      .all(id);
  });
  app.post('/api/finance/goals/:id/entries', async (req) => {
    const who = finAccess(req);
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({ entryId: zId.optional(), amount: zCents.refine((v) => v !== 0, 'Betrag fehlt'), date: zDate.optional(), note: z.string().trim().max(200).nullable().optional() }),
      req.body,
    );
    const g = db().prepare('SELECT * FROM fin_goals WHERE id = ?').get(id) as GoalRow | undefined;
    if (!g) throw notFound();
    const eid = b.entryId ?? uuid();
    if (!db().prepare('SELECT 1 FROM fin_goal_entries WHERE id = ?').get(eid)) {
      const saved = goalDto(g).saved;
      if (saved + b.amount < 0) throw badRequest('Mehr entnommen als angespart');
      db()
        .prepare('INSERT INTO fin_goal_entries (id, goal_id, user_id, amount, date, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(eid, id, who ?? actor(req), b.amount, b.date ?? todayIn(householdTz()), b.note ?? null, nowIso());
    }
    emit(['finance']);
    return goalDto(g);
  });
  app.delete('/api/finance/goals/:id/entries/:entryId', async (req) => {
    finAccess(req);
    const p = parse(z.object({ id: zId, entryId: zId }), req.params);
    db().prepare('DELETE FROM fin_goal_entries WHERE id = ? AND goal_id = ?').run(p.entryId, p.id);
    emit(['finance']);
    return { ok: true };
  });

  // ---------- Belege
  app.get('/api/finance/receipts', async (req) => {
    finAccess(req);
    const q = parse(z.object({ status: z.enum(['new', 'recognized', 'booked', 'open']).optional() }), req.query);
    const rows = (
      q.status === 'open'
        ? db().prepare("SELECT * FROM fin_receipts WHERE deleted_at IS NULL AND status <> 'booked' ORDER BY created_at DESC").all()
        : q.status
          ? db().prepare('SELECT * FROM fin_receipts WHERE deleted_at IS NULL AND status = ? ORDER BY created_at DESC').all(q.status)
          : db().prepare('SELECT * FROM fin_receipts WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 500').all()
    ) as ReceiptRow[];
    return rows.map(receiptDto);
  });

  app.post('/api/finance/receipts', async (req) => {
    const who = finAccess(req);
    const b = parse(z.object({ id: zId.optional(), fileId: z.string().regex(/^[0-9a-f]{32}$/) }), req.body);
    const f = fileInfo(b.fileId);
    if (!f) throw badRequest('Datei nicht gefunden – bitte erneut hochladen', 'file_missing');
    const id = b.id ?? uuid();
    const prev = db().prepare('SELECT * FROM fin_receipts WHERE id = ?').get(id) as ReceiptRow | undefined;
    if (prev) return receiptDto(prev);
    db()
      .prepare('INSERT INTO fin_receipts (id, file_id, status, sha256, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, b.fileId, 'new', f.sha256, who ?? actor(req), nowIso());
    // Beleg gehört dem Haushalt (nicht privat), Zugriff nur über den Finanzbereich
    db().prepare('UPDATE files SET private = 0 WHERE id = ?').run(b.fileId);
    emit(['finance']);
    return receiptDto(db().prepare('SELECT * FROM fin_receipts WHERE id = ?').get(id) as ReceiptRow);
  });

  app.post('/api/finance/receipts/:id/recognize', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ engine: z.enum(['local', 'claude', 'openai']).optional(), force: z.boolean().optional() }), req.body ?? {});
    const r = db().prepare('SELECT * FROM fin_receipts WHERE id = ? AND deleted_at IS NULL').get(id) as ReceiptRow | undefined;
    if (!r) throw notFound();
    if (r.ocr && !b.force) return receiptDto(r);
    const configured = getHousehold().receipts.engine;
    const engine = b.engine ?? (configured === 'off' ? null : configured);
    if (!engine) throw badRequest('Belegerkennung ist ausgeschaltet', 'ocr_off');
    if (engine === 'claude' && !integrations().anthropic.apiKey) throw unavailable('Für Claude ist kein Schlüssel hinterlegt', 'ocr_unavailable');
    if (engine === 'openai' && !integrations().openai.apiKey) throw unavailable('Für ChatGPT ist kein Schlüssel hinterlegt', 'ocr_unavailable');
    if (engine === 'local' && !localOcrAvailable()) throw unavailable('Lokale Texterkennung ist nicht verfügbar', 'ocr_unavailable');
    return receiptDto(await runOcr(r, engine, req.log));
  });

  /**
   * Beleg-Fenster geschlossen → im Hintergrund fertig machen: erkennen, buchen, Bescheid geben. Antwortet sofort.
   * Gebucht wird nur, wenn die Summe sicher gelesen (oder eingetippt) ist und keine Doppelbuchung droht – sonst bleibt der Beleg unter „Zu prüfen“.
   */
  app.post('/api/finance/receipts/:id/auto', async (req) => {
    const who = finAccess(req) ?? actor(req);
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({ merchant: z.string().trim().max(120).nullable().optional(), date: zDate.optional(), total: z.number().int().min(1).max(100_000_000).optional() }),
      req.body ?? {},
    );
    if (!who) throw forbidden('Bitte Person auswählen', 'person_required');
    const r = db().prepare('SELECT * FROM fin_receipts WHERE id = ? AND deleted_at IS NULL').get(id) as ReceiptRow | undefined;
    if (!r) throw notFound();
    if (r.status !== 'booked') void autoBook(id, who, b, req).catch((e) => req.log.error({ err: e }, 'Beleg im Hintergrund fehlgeschlagen'));
    return { ok: true };
  });

  /** Mögliche Doppelbuchung: gleiche Summe, Datum ±1 Tag (und ggf. gleicher Händler). */
  app.get('/api/finance/receipts/:id/duplicates', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const r = db().prepare('SELECT * FROM fin_receipts WHERE id = ?').get(id) as ReceiptRow | undefined;
    if (!r) throw notFound();
    if (!r.total || !r.date) return [];
    const rows = db()
      .prepare("SELECT * FROM fin_tx WHERE deleted_at IS NULL AND amount = ? AND date BETWEEN ? AND ? AND kind = 'expense'")
      .all(r.total, addDays(r.date, -1), addDays(r.date, 1)) as TxRow[];
    return rows.filter((t) => visibleTx(req, t) && t.id !== r.tx_id).map(txDto);
  });

  app.delete('/api/finance/receipts/:id', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const r = db().prepare('SELECT * FROM fin_receipts WHERE id = ?').get(id) as ReceiptRow | undefined;
    if (!r) throw notFound();
    tx(() => {
      db().prepare('UPDATE fin_receipts SET deleted_at = ? WHERE id = ?').run(nowIso(), id);
      if (r.tx_id) db().prepare('UPDATE fin_tx SET receipt_id = NULL WHERE id = ? AND receipt_id = ?').run(r.tx_id, id);
    })();
    emit(['finance']);
    return { ok: true };
  });
  app.post('/api/finance/receipts/:id/restore', async (req) => {
    finAccess(req);
    const { id } = parse(idParam, req.params);
    const r = db().prepare('SELECT * FROM fin_receipts WHERE id = ?').get(id) as ReceiptRow | undefined;
    if (!r) throw notFound();
    tx(() => {
      db().prepare('UPDATE fin_receipts SET deleted_at = NULL WHERE id = ?').run(id);
      if (r.tx_id) db().prepare('UPDATE fin_tx SET receipt_id = ? WHERE id = ? AND receipt_id IS NULL').run(id, r.tx_id);
    })();
    emit(['finance']);
    return receiptDto(db().prepare('SELECT * FROM fin_receipts WHERE id = ?').get(id) as ReceiptRow);
  });

  // ---------- Export
  app.get('/api/finance/export.csv', async (req, reply) => {
    finAccess(req);
    const q = parse(z.object({ from: zDate.optional(), to: zDate.optional() }), req.query);
    const members = memberIds();
    const cats = new Map((db().prepare('SELECT id, name FROM fin_categories').all() as Array<{ id: string; name: string }>).map((c) => [c.id, c.name]));
    const rows = activeTxs(q.from ?? '0000-01-01', q.to ?? '9999-12-31').filter((r) => visibleTx(req, r));
    const head = ['Datum', 'Art', 'Beschreibung', 'Händler', 'Kategorie', 'Betrag (EUR)', 'Bezahlt von', ...members.map((m) => `Anteil ${memberName(m)}`), 'Status', 'Privat', 'Beleg', 'Notiz'];
    const lines = [head.map(csvCell).join(';')];
    for (const t of rows) {
      const paid = json<Record<string, Cents>>(t.paid, {});
      const shares = json<Record<string, Cents>>(t.shares, {});
      lines.push(
        [
          t.date.split('-').reverse().join('.'),
          KIND_DE[t.kind],
          t.description,
          t.merchant ?? '',
          t.category_id ? (cats.get(t.category_id) ?? '') : '',
          eur(t.amount),
          Object.entries(paid).map(([k, v]) => `${memberName(k)} ${eur(v)}`).join(', '),
          ...members.map((m) => eur(shares[m] ?? 0)),
          t.status === 'cancelled' ? 'storniert' : '',
          t.visibility === 'private' ? 'ja' : '',
          t.receipt_id ? 'ja' : '',
          t.note ?? '',
        ]
          .map(csvCell)
          .join(';'),
      );
    }
    const name = `zweisam-finanzen-${q.from ?? 'alle'}${q.to ? `-bis-${q.to}` : ''}.csv`;
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${name}"`);
    return '﻿' + lines.join('\r\n') + '\r\n';
  });

  app.get('/api/finance/receipts.zip', async (req, reply) => {
    finAccess(req);
    const q = parse(z.object({ from: zDate.optional(), to: zDate.optional() }), req.query);
    const rows = db().prepare('SELECT * FROM fin_receipts WHERE deleted_at IS NULL ORDER BY created_at').all() as ReceiptRow[];
    const files: Record<string, Uint8Array> = {};
    const index = [['Datei', 'Datum', 'Händler', 'Betrag (EUR)', 'Status'].map(csvCell).join(';')];
    let total = 0;
    for (const r of rows) {
      const t = r.tx_id ? getTx(r.tx_id) : undefined;
      if (t && !visibleTx(req, t)) continue;
      const date = t?.date ?? r.date ?? r.created_at.slice(0, 10);
      if ((q.from && date < q.from) || (q.to && date > q.to)) continue;
      const f = fileInfo(r.file_id);
      const buf = readFileBuf(r.file_id);
      if (!f || !buf) continue;
      total += buf.length;
      if (total > 300 * 1024 * 1024) throw badRequest('Zu viele Belege für einen Export – bitte Zeitraum verkleinern');
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' }[f.mime] ?? 'bin';
      const merchant = (t?.merchant ?? r.merchant ?? 'beleg').replace(/[^\wäöüÄÖÜß-]+/g, '-').slice(0, 30);
      const amount = t?.amount ?? r.total;
      let name = `${date}_${merchant}${amount ? `_${eur(amount)}` : ''}.${ext}`;
      let n = 2;
      while (files[name]) name = `${date}_${merchant}_${n++}.${ext}`;
      files[name] = new Uint8Array(buf);
      index.push([name, date.split('-').reverse().join('.'), t?.merchant ?? r.merchant ?? '', amount ? eur(amount) : '', r.status === 'booked' ? 'gebucht' : 'offen'].map(csvCell).join(';'));
    }
    files['belege.csv'] = strToU8('﻿' + index.join('\r\n') + '\r\n');
    const zip = zipSync(files, { level: 0 });
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="zweisam-belege-${q.from ?? 'alle'}.zip"`);
    return Buffer.from(zip);
  });
}
