/**
 * Belegerkennung.
 *
 * Vier Wege, alle liefern dasselbe Ergebnis (ReceiptOcr):
 *  - 'pdf-text': PDF mit eingebettetem Text (Online-Rechnungen) → Text auslesen, lokal auswerten.
 *  - 'local':    Foto → Tesseract (läuft auf dem eigenen Server, keine Daten verlassen das Haus).
 *  - 'claude':   Foto/PDF → Claude (nur wenn in den Einstellungen gewählt und ein Schlüssel hinterlegt ist).
 *  - 'openai':   Foto/PDF → ChatGPT-Modell über die OpenAI-API (ebenso).
 *
 * Grundsatz: nichts erfinden. Was nicht sicher gelesen wurde, wird als unsicher markiert
 * oder leer gelassen; die Oberfläche zeigt das zur Prüfung an.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import { integrations } from '../lib/settings';
import { parseMoney, type Cents } from '@shared/money';
import { toDateStr, type DateStr } from '@shared/dates';
import type { ReceiptOcr } from '@shared/types';

const req = createRequire(import.meta.url);

// ---------------------------------------------------------------- Verfügbarkeit

let langDir: string | null | undefined;

function findLangDir(): string | null {
  if (langDir !== undefined) return langDir;
  const candidates: string[] = [];
  if (config.ocrLangPath) candidates.push(config.ocrLangPath);
  try {
    const pkg = path.dirname(req.resolve('@tesseract.js-data/deu/package.json'));
    candidates.push(path.join(pkg, '4.0.0_best_int'), path.join(pkg, '4.0.0'));
  } catch {
    /* Sprachdaten nicht installiert */
  }
  langDir = candidates.find((d) => fs.existsSync(path.join(d, 'deu.traineddata.gz'))) ?? null;
  return langDir;
}

export function localOcrAvailable(): boolean {
  try {
    req.resolve('tesseract.js');
  } catch {
    return false;
  }
  return !!findLangDir();
}

// ---------------------------------------------------------------- Tesseract (lokal)

type TesseractWorker = { recognize: (img: Buffer) => Promise<{ data: { text: string; confidence: number } }>; terminate: () => Promise<unknown> };
let workerPromise: Promise<TesseractWorker> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function getWorker(): Promise<TesseractWorker> {
  if (!workerPromise) {
    const dir = findLangDir();
    if (!dir) throw new Error('Lokale Texterkennung ist nicht installiert');
    const { createWorker } = (await import('tesseract.js')) as unknown as {
      createWorker: (lang: string, oem?: number, opts?: Record<string, unknown>) => Promise<TesseractWorker>;
    };
    // errorHandler ist Pflicht: ohne ihn wirft tesseract.js bei einem kaputten Bild außerhalb des Promise → der ganze Server stürzt ab
    workerPromise = createWorker('deu', 1, { langPath: dir, cacheMethod: 'none', gzip: true, errorHandler: () => undefined }).catch((e) => {
      workerPromise = null;
      throw e;
    });
  }
  return workerPromise;
}

/** Worker nach 3 Minuten Leerlauf beenden (spart Arbeitsspeicher auf kleinen Servern). */
function scheduleIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    const w = workerPromise;
    workerPromise = null;
    if (w) await (await w).terminate().catch(() => undefined);
  }, 180_000);
  idleTimer.unref();
}

async function tesseract(img: Buffer): Promise<{ text: string; confidence: number }> {
  // Nacheinander abarbeiten – zwei gleichzeitige Erkennungen würden den kleinen Server überlasten.
  const run = queue.then(async () => {
    const w = await getWorker();
    const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Texterkennung dauerte zu lange')), 120_000).unref());
    const job = w.recognize(img).catch(() => {
      throw new OcrError('Das Bild konnte nicht gelesen werden – bitte neu fotografieren');
    });
    const r = await Promise.race([job, timeout]);
    return { text: r.data.text, confidence: r.data.confidence };
  });
  queue = run.catch(() => undefined);
  try {
    return await run;
  } finally {
    scheduleIdle();
  }
}

export async function shutdownOcr() {
  if (idleTimer) clearTimeout(idleTimer);
  const w = workerPromise;
  workerPromise = null;
  if (w) await (await w).terminate().catch(() => undefined);
}

// ---------------------------------------------------------------- PDF-Text

export async function pdfText(buf: Buffer): Promise<string> {
  const { extractTextItems } = await import('unpdf');
  const { items } = await extractTextItems(new Uint8Array(buf));
  const pages: string[] = [];
  for (const page of items.slice(0, 10)) {
    // Zeilen über die y-Position rekonstruieren
    const rows: Array<{ y: number; parts: Array<{ x: number; s: string }> }> = [];
    for (const it of page) {
      if (!it.str.trim()) continue;
      const row = rows.find((r) => Math.abs(r.y - it.y) < Math.max(2, (it.fontSize || 10) * 0.4));
      if (row) row.parts.push({ x: it.x, s: it.str });
      else rows.push({ y: it.y, parts: [{ x: it.x, s: it.str }] });
    }
    rows.sort((a, b) => b.y - a.y);
    pages.push(rows.map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.s.trim()).join('  ')).join('\n'));
  }
  return pages.join('\n');
}

// ---------------------------------------------------------------- Textauswertung (lokal + PDF)

const CHAINS = [
  'REWE', 'EDEKA', 'ALDI SÜD', 'ALDI NORD', 'ALDI', 'LIDL', 'PENNY', 'NETTO', 'KAUFLAND', 'NORMA', 'GLOBUS', 'TEGUT', 'MARKTKAUF',
  'HIT', 'REAL', 'DM-DROGERIE', 'DM', 'ROSSMANN', 'MÜLLER', 'BUDNI', 'IKEA', 'OBI', 'BAUHAUS', 'HORNBACH', 'TOOM', 'HAGEBAU',
  'FRESSNAPF', 'DEICHMANN', 'TEDI', 'ACTION', 'WOOLWORTH', 'KIK', 'H&M', 'C&A', 'PRIMARK', 'SATURN', 'MEDIAMARKT', 'MEDIA MARKT',
  'APOTHEKE', 'BÄCKEREI', 'SHELL', 'ARAL', 'ESSO', 'TOTAL', 'JET', 'AGIP', 'STAR', 'BIOMARKT', 'DENNS', 'ALNATURA', 'BASIC',
  'CAP', 'NAH UND GUT', 'NAH & GUT', 'SPAR', 'METRO', 'SELGROS', 'THOMAS PHILIPPS', 'DECATHLON', 'ZARA', 'AMAZON',
];

const TOTAL_RE = /\b(summe|gesamtsumme|gesamt|total|zu\s*zahlen|zahlbetrag|endbetrag|rechnungsbetrag|betrag)\b/i;
const PAY_RE = /\b(bar|ec[- ]?karte|girocard|kartenzahlung|visa|mastercard|maestro|kreditkarte|gegeben)\b/i;
const SKIP_RE =
  /\b(mwst|mw\.st|ust|umsatzsteuer|steuer|netto|brutto|rückgeld|rueckgeld|wechselgeld|zwischensumme|datum|uhrzeit|kasse|bon[- ]?nr|beleg[- ]?nr|trace|terminal|tse|signatur|seriennummer|transaktion|kundenbeleg|händlerbeleg|genehmigung|vu[- ]?nr|steuer[- ]?nr|st\.?[- ]?nr|tel|fax|www|danke|vielen dank|öffnungszeiten|punkte|payback|coupon|bonus)\b/i;
const AMOUNT_AT_END = /(-?\s?\d{1,5}(?:[.,]\d{3})*[.,]\d{2})\s*(?:€|eur)?\s*(?:[*#]?\s*[A-D12]?|[A-D12]\s*\*?)?\s*$/i;

function toCents(s: string): Cents | null {
  return parseMoney(s.replace(/\s/g, ''));
}

function findDate(text: string): { value: DateStr | null; sure: boolean } {
  const found = new Set<DateStr>();
  const re = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})\b/g;
  const today = new Date();
  for (const m of text.matchAll(re)) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    const mo = Number(m[2]);
    const d = Number(m[1]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCMonth() !== mo - 1) continue;
    const ageDays = (today.getTime() - dt.getTime()) / 86400000;
    if (ageDays < -2 || ageDays > 3 * 365) continue;
    found.add(toDateStr(y, mo, d));
  }
  // ISO-Datum (z. B. Online-Rechnungen)
  for (const m of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) found.add(`${m[1]}-${m[2]}-${m[3]}`);
  const list = [...found];
  if (!list.length) return { value: null, sure: false };
  return { value: list[0], sure: list.length === 1 };
}

function findMerchant(lines: string[]): { value: string | null; sure: boolean } {
  const head = lines.slice(0, 8).join(' \n ').toUpperCase();
  for (const c of CHAINS) {
    const re = new RegExp(`(^|[^A-ZÄÖÜ])${c.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')}([^A-ZÄÖÜ]|$)`);
    if (re.test(head)) {
      const pretty = c.length <= 4 ? c : c.charAt(0) + c.slice(1).toLowerCase();
      return { value: pretty.replace('Dm-drogerie', 'dm-drogerie markt'), sure: true };
    }
  }
  const first = lines.find((l) => /[A-Za-zÄÖÜäöü]{3,}/.test(l) && !AMOUNT_AT_END.test(l) && l.length <= 40);
  return { value: first ? first.replace(/\s{2,}/g, ' ').trim() : null, sure: false };
}

export function parseReceiptText(text: string, engine: ReceiptOcr['engine'], quality = 100): ReceiptOcr {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/[|]/g, ' ').replace(/\s+$/g, '').trim())
    .filter((l) => l.length > 0);
  const warnings: string[] = [];

  // Gesamtbetrag: Zeile mit Schlüsselwort + Betrag; bevorzugt „Summe“/„zu zahlen“
  let total: Cents | null = null;
  let totalLine = -1;
  let totalSure = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!TOTAL_RE.test(l) || /zwischensumme|netto|mwst|steuer/i.test(l)) continue;
    const m = l.match(AMOUNT_AT_END) ?? lines[i + 1]?.match(/^\s*(-?\d{1,5}(?:[.,]\d{3})*[.,]\d{2})\s*(?:€|eur)?\s*$/i);
    if (!m) continue;
    const c = toCents(m[1]);
    if (c === null || c <= 0) continue;
    total = c;
    totalLine = i;
    totalSure = true;
    break;
  }
  if (total === null) {
    // Ersatz: Zahlungszeile (Bar/Karte) – unsicher
    for (let i = 0; i < lines.length; i++) {
      if (!PAY_RE.test(lines[i]) || /rückgeld|wechselgeld/i.test(lines[i])) continue;
      const m = lines[i].match(AMOUNT_AT_END);
      const c = m ? toCents(m[1]) : null;
      if (c && c > 0) {
        total = c;
        totalLine = i;
        totalSure = false;
        break;
      }
    }
  }

  // Positionen: Zeilen vor dem Gesamtbetrag, die mit einem Betrag enden
  const items: ReceiptOcr['items'] = [];
  const end = totalLine >= 0 ? totalLine : lines.length;
  // „2 x 0,89“ steht je nach Kasse über oder unter der Position → dem Nachbarn zuordnen, dessen Betrag passt
  let pendingQty: { n: number; expected: Cents | null } | null = null;
  for (let i = 0; i < end; i++) {
    const l = lines[i];
    const qtyOnly = l.match(/^(\d{1,3})\s*(?:stk\.?|st\.?)?\s*[x×*]\s*(\d{1,4}[.,]\d{2})\s*(?:€|eur)?$/i);
    if (qtyOnly) {
      const n = Number(qtyOnly[1]);
      const unit = toCents(qtyOnly[2]);
      const expected = unit !== null ? n * unit : null;
      const prev = items[items.length - 1];
      if (prev && prev.qty === null && expected !== null && prev.amount === expected) {
        prev.qty = n;
        pendingQty = null;
      } else pendingQty = { n, expected };
      continue;
    }
    if (SKIP_RE.test(l) || PAY_RE.test(l) || TOTAL_RE.test(l)) continue;
    const m = l.match(AMOUNT_AT_END);
    if (!m || m.index === undefined) continue;
    let name = l.slice(0, m.index).replace(/\s{2,}/g, ' ').replace(/[*#]+$/, '').trim();
    const inlineQty = name.match(/^(\d{1,3})\s*[x×]\s+(.+)$/i) || name.match(/^(.+?)\s+(\d{1,3})\s*[x×]\s*\d{1,4}[.,]\d{2}$/i);
    const lineAmount = toCents(m[1]);
    let qty: number | null = pendingQty && (pendingQty.expected === null || pendingQty.expected === lineAmount) ? pendingQty.n : null;
    if (inlineQty) {
      if (/^\d/.test(inlineQty[1])) {
        qty = Number(inlineQty[1]);
        name = inlineQty[2];
      } else {
        name = inlineQty[1];
        qty = Number(inlineQty[2]);
      }
    }
    pendingQty = null;
    if (!/[A-Za-zÄÖÜäöü]{2,}/.test(name) || name.length > 60) continue;
    const amount = lineAmount;
    if (amount === null || Math.abs(amount) > 1_000_000) continue;
    let kind: ReceiptOcr['items'][number]['kind'] = 'item';
    if (/pfand|leergut/i.test(name)) kind = 'deposit';
    else if (amount < 0 || /rabatt|preisvorteil|nachlass|coupon|aktion|ersparnis/i.test(name)) kind = 'discount';
    const odd = /[^\wÄÖÜäöüß%.,&+\-/()' ]/.test(name) || quality < 70;
    items.push({ name, amount: kind === 'discount' && amount > 0 ? -amount : amount, qty, kind, uncertain: odd });
  }

  const sum = items.reduce((s, it) => s + it.amount, 0);
  if (total !== null && items.length && sum !== total) {
    warnings.push(`Positionen ergeben ${(sum / 100).toFixed(2).replace('.', ',')} €, Beleg sagt ${(total / 100).toFixed(2).replace('.', ',')} €`);
    totalSure = totalSure && quality >= 80;
  }
  if (total === null) warnings.push('Gesamtbetrag nicht gefunden');
  if (!items.length) warnings.push('Keine Positionen erkannt');
  if (quality < 60) warnings.push('Foto schwer lesbar – bitte alle Werte prüfen');

  const date = findDate(text);
  if (!date.value) warnings.push('Datum nicht gefunden');
  const merchant = findMerchant(lines);

  return {
    engine,
    merchant: { value: merchant.value, confidence: merchant.sure && quality >= 60 ? 'high' : 'low' },
    date: { value: date.value, confidence: date.sure && quality >= 60 ? 'high' : 'low' },
    total: { value: total, confidence: totalSure && (items.length === 0 || sum === total) ? 'high' : 'low' },
    totalClear: total !== null && totalSure,
    items,
    warnings,
    rawText: text.slice(0, 20000),
  };
}

// ---------------------------------------------------------------- KI (Claude / OpenAI): gemeinsames Schema

const nullable = (t: Record<string, unknown>) => ({ anyOf: [t, { type: 'null' }] });

const RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['readable', 'merchant', 'merchant_certain', 'date', 'date_certain', 'total_cents', 'total_certain', 'items', 'warnings'],
  properties: {
    readable: { type: 'boolean', description: 'false, wenn das Dokument kein Kassenbon/keine Rechnung ist oder unlesbar ist' },
    merchant: nullable({ type: 'string' }),
    merchant_certain: { type: 'boolean' },
    date: nullable({ type: 'string', description: 'Kaufdatum als YYYY-MM-DD' }),
    date_certain: { type: 'boolean' },
    total_cents: nullable({ type: 'integer', description: 'Bezahlter Gesamtbetrag in Cent' }),
    total_certain: { type: 'boolean' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'amount_cents', 'qty', 'kind', 'certain'],
        properties: {
          name: { type: 'string' },
          amount_cents: { type: 'integer', description: 'Zeilenbetrag in Cent; Rabatte negativ' },
          qty: nullable({ type: 'number' }),
          kind: { type: 'string', enum: ['item', 'discount', 'deposit', 'tax', 'other'] },
          certain: { type: 'boolean' },
        },
      },
    },
    warnings: { type: 'array', items: { type: 'string' } },
  },
} as const;

const PROMPT = `Lies diesen Kassenbon bzw. diese Rechnung aus (meist deutsch, Beträge in Euro).

Regeln:
- Übernimm nur, was tatsächlich auf dem Beleg steht. Rate nichts dazu. Unlesbares: Feld null bzw. certain=false.
- merchant: Name des Geschäfts, wie er oben auf dem Beleg steht (kurz, ohne Adresse).
- date: Kaufdatum (YYYY-MM-DD).
- total_cents: tatsächlich bezahlter Gesamtbetrag („Summe“, „zu zahlen“) in Cent.
- items: jede gekaufte Position in Belegreihenfolge mit Zeilenbetrag in Cent (Menge × Einzelpreis bereits ausgerechnet, wie auf dem Beleg). Rabatte/Preisvorteile als eigene Position mit negativem Betrag und kind="discount", Pfand kind="deposit". Keine Zwischensummen, Steuerzeilen, Zahlungs- oder Rückgeldzeilen.
- certain=false für jede Zahl oder jeden Namen, den du nicht eindeutig lesen kannst.
- warnings: kurze deutsche Hinweise, z. B. wenn die Positionen nicht zum Gesamtbetrag passen oder der Beleg abgeschnitten ist.
- Ist es kein Beleg oder gar nicht lesbar: readable=false.`;

export class OcrError extends Error {}

interface AiReceipt {
  readable: boolean;
  merchant: string | null;
  merchant_certain: boolean;
  date: string | null;
  date_certain: boolean;
  total_cents: number | null;
  total_certain: boolean;
  items: Array<{ name: string; amount_cents: number; qty: number | null; kind: ReceiptOcr['items'][number]['kind']; certain: boolean }>;
  warnings: string[];
}

/** Antwort der KI prüfen und in das gemeinsame Ergebnis übersetzen */
function fromAi(text: string, engine: 'claude' | 'openai'): ReceiptOcr {
  let out: AiReceipt;
  try {
    out = JSON.parse(text);
  } catch {
    throw new OcrError(`Antwort von ${engine === 'openai' ? 'OpenAI' : 'Claude'} war unvollständig`);
  }
  if (!out.readable) {
    return {
      engine,
      merchant: { value: null, confidence: 'low' },
      date: { value: null, confidence: 'low' },
      total: { value: null, confidence: 'low' },
      items: [],
      warnings: ['Kein lesbarer Beleg erkannt', ...(out.warnings ?? [])],
    };
  }
  const date = out.date && /^\d{4}-\d{2}-\d{2}$/.test(out.date) ? out.date : null;
  const items = (out.items ?? [])
    .filter((i) => i.name && Number.isInteger(i.amount_cents) && Math.abs(i.amount_cents) < 1_000_000)
    .slice(0, 200)
    .map((i) => ({ name: String(i.name).slice(0, 80), amount: i.amount_cents, qty: i.qty ?? null, kind: i.kind, uncertain: !i.certain }));
  const total = Number.isInteger(out.total_cents) ? (out.total_cents as number) : null;
  const sum = items.reduce((s, i) => s + i.amount, 0);
  const warnings = [...(out.warnings ?? [])].map((w) => String(w).slice(0, 200)).slice(0, 10);
  if (total !== null && items.length && sum !== total && !warnings.some((w) => /positionen/i.test(w)))
    warnings.push(`Positionen ergeben ${(sum / 100).toFixed(2).replace('.', ',')} €, Beleg sagt ${(total / 100).toFixed(2).replace('.', ',')} €`);
  return {
    engine,
    merchant: { value: out.merchant?.slice(0, 80) ?? null, confidence: out.merchant && out.merchant_certain ? 'high' : 'low' },
    date: { value: date, confidence: date && out.date_certain ? 'high' : 'low' },
    total: { value: total, confidence: total !== null && out.total_certain ? 'high' : 'low' },
    items,
    warnings,
  };
}

// ---------------------------------------------------------------- Claude

/** Server-seitiger Fallback ist nur für einige Modelle erlaubt. */
function supportsFallback(model: string) {
  return /^claude-(opus-5|fable-5|mythos-5|sonnet-5-5)/.test(model);
}

export async function claudeReceipt(buf: Buffer, mime: string): Promise<ReceiptOcr> {
  const ig = integrations().anthropic;
  if (!ig.apiKey) throw new OcrError('Kein Schlüssel für die Belegerkennung mit Claude hinterlegt');
  if (config.offline) throw new OcrError('Server ist im Offline-Modus');
  const isPdf = mime === 'application/pdf';
  if (!isPdf && buf.length > 5 * 1024 * 1024) throw new OcrError('Foto ist zu groß für die Erkennung (max. 5 MB)');
  const client = new Anthropic({ apiKey: ig.apiKey, baseURL: config.anthropic.baseUrl, timeout: 120_000, maxRetries: 2 });
  const data = buf.toString('base64');
  const doc: Anthropic.Beta.BetaContentBlockParam = isPdf
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: mime as 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif', data } };

  let res: Anthropic.Beta.BetaMessage;
  try {
    res = await client.beta.messages.create({
      model: ig.model,
      max_tokens: 16000,
      ...(supportsFallback(ig.model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      output_config: { format: { type: 'json_schema', schema: RECEIPT_SCHEMA as unknown as Record<string, unknown> } },
      messages: [{ role: 'user', content: [doc, { type: 'text', text: PROMPT }] }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new OcrError('Schlüssel für Claude ist ungültig');
    if (e instanceof Anthropic.PermissionDeniedError) throw new OcrError('Schlüssel für Claude hat keine Berechtigung');
    if (e instanceof Anthropic.RateLimitError) throw new OcrError('Claude ist gerade ausgelastet – bitte später erneut versuchen');
    if (e instanceof Anthropic.BadRequestError) throw new OcrError(`Claude hat die Datei abgelehnt: ${e.message.slice(0, 200)}`);
    if (e instanceof Anthropic.APIConnectionError) throw new OcrError('Claude ist nicht erreichbar');
    if (e instanceof Anthropic.APIError) throw new OcrError(`Fehler bei Claude (${e.status ?? '?'})`);
    throw e;
  }
  if (res.stop_reason === 'refusal') throw new OcrError('Claude hat die Erkennung dieses Belegs abgelehnt');
  if (res.stop_reason === 'max_tokens') throw new OcrError('Beleg zu lang für die automatische Erkennung');
  const textBlock = res.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text');
  if (!textBlock) throw new OcrError('Keine Antwort von Claude');
  return fromAi(textBlock.text, 'claude');
}

// ---------------------------------------------------------------- OpenAI (ChatGPT)

interface OpenAiResponse {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }>;
  error?: { code?: string | null; message?: string } | null;
}

export async function openaiReceipt(buf: Buffer, mime: string): Promise<ReceiptOcr> {
  const ig = integrations().openai;
  if (!ig.apiKey) throw new OcrError('Kein Schlüssel für die Belegerkennung mit ChatGPT hinterlegt');
  if (config.offline) throw new OcrError('Server ist im Offline-Modus');
  const url = `data:${mime};base64,${buf.toString('base64')}`;
  const doc =
    mime === 'application/pdf'
      ? { type: 'input_file', filename: 'beleg.pdf', file_data: url }
      : { type: 'input_image', image_url: url, detail: 'auto' }; // Standard des Modells (neuere Modelle: volle Auflösung)
  let res: Response;
  let out: OpenAiResponse;
  try {
    res = await fetch(`${config.openai.baseUrl}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ig.apiKey}` },
      body: JSON.stringify({
        model: ig.model,
        store: false, // Beleg nicht als Verlauf bei OpenAI ablegen
        reasoning: { effort: 'low' },
        max_output_tokens: 16000,
        input: [{ role: 'user', content: [{ type: 'input_text', text: PROMPT }, doc] }],
        text: { format: { type: 'json_schema', name: 'beleg', strict: true, schema: RECEIPT_SCHEMA } },
      }),
      signal: AbortSignal.timeout(120_000),
    });
    out = (await res.json().catch(() => ({}))) as OpenAiResponse;
  } catch (e) {
    throw new OcrError((e as Error).name === 'TimeoutError' ? 'ChatGPT hat zu lange gebraucht – bitte noch einmal versuchen' : 'OpenAI ist nicht erreichbar');
  }
  if (!res.ok) {
    const code = out.error?.code ?? '';
    if (res.status === 401) throw new OcrError('Schlüssel für OpenAI ist ungültig');
    if (code === 'insufficient_quota') throw new OcrError('Kein Guthaben bei OpenAI – bitte unter platform.openai.com aufladen');
    if (res.status === 429) throw new OcrError('OpenAI ist gerade ausgelastet – bitte später erneut versuchen');
    if (res.status === 403 || res.status === 404) throw new OcrError(`Dein OpenAI-Schlüssel darf das Modell ${ig.model} nicht nutzen`);
    if (res.status === 400) throw new OcrError(`OpenAI hat die Datei abgelehnt: ${(out.error?.message ?? '').slice(0, 200)}`);
    throw new OcrError(`Fehler bei OpenAI (${res.status})`);
  }
  if (out.incomplete_details?.reason === 'max_output_tokens') throw new OcrError('Beleg zu lang für die automatische Erkennung');
  const parts = (out.output ?? []).filter((o) => o.type === 'message').flatMap((o) => o.content ?? []);
  if (parts.some((c) => c.type === 'refusal') || out.incomplete_details?.reason === 'content_filter') throw new OcrError('ChatGPT hat die Erkennung dieses Belegs abgelehnt');
  const text = parts
    .filter((c) => c.type === 'output_text')
    .map((c) => c.text ?? '')
    .join('');
  if (!text) throw new OcrError('Keine Antwort von OpenAI');
  return fromAi(text, 'openai');
}

// ---------------------------------------------------------------- Einstieg

export async function recognizeReceipt(buf: Buffer, mime: string, engine: 'local' | 'claude' | 'openai'): Promise<ReceiptOcr> {
  if (engine === 'claude') return claudeReceipt(buf, mime);
  if (engine === 'openai') return openaiReceipt(buf, mime);
  if (mime === 'application/pdf') {
    const text = await pdfText(buf).catch(() => '');
    if (text.replace(/\s/g, '').length > 30) return parseReceiptText(text, 'pdf-text');
    throw new OcrError('PDF enthält keinen lesbaren Text – bitte als Foto hochladen oder die KI-Erkennung nutzen');
  }
  if (!localOcrAvailable()) throw new OcrError('Lokale Texterkennung ist nicht verfügbar');
  if (mime === 'image/gif') throw new OcrError('GIF-Bilder werden nicht erkannt – bitte JPG oder PNG');
  const r = await tesseract(buf);
  return parseReceiptText(r.text, 'local', r.confidence);
}
