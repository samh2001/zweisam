/**
 * Geldbeträge immer als ganze Cent (Integer). Aufteilungen per Größte-Reste-Verfahren,
 * damit die Summe der Anteile exakt dem Gesamtbetrag entspricht.
 */
export type Cents = number;

const eur = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const num = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatMoney(c: Cents, opts: { sign?: boolean; plain?: boolean } = {}): string {
  const s = opts.plain ? num.format(c / 100) : eur.format(c / 100);
  return opts.sign && c > 0 ? `+${s}` : s;
}

/** „12,34“, „12.34“, „1.234,56“, „-3,5“, „12 €“ → Cent; null bei ungültiger Eingabe. */
export function parseMoney(input: string | number | null | undefined): Cents | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input * 100) : null;
  let s = input.trim().replace(/\s|€|EUR/gi, '');
  if (!s) return null;
  let neg = false;
  if (s.startsWith('-') || s.startsWith('−')) {
    neg = true;
    s = s.slice(1);
  }
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, '');
  else s = s.replace(',', '.');
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  const c = Number(i) * 100 + Number((f + '00').slice(0, 2));
  return neg ? -c : c;
}

export function centsToInput(c: Cents | null | undefined): string {
  if (c === null || c === undefined) return '';
  const neg = c < 0;
  const a = Math.abs(c);
  return `${neg ? '-' : ''}${Math.floor(a / 100)},${String(a % 100).padStart(2, '0')}`;
}

/**
 * Betrag nach Gewichten aufteilen (Größte-Reste-Verfahren, deterministisch nach Reihenfolge).
 * Negative Beträge (Rabatte) werden spiegelbildlich verteilt.
 */
export function allocate<K extends string>(total: Cents, weights: Array<[K, number]>): Record<K, Cents> {
  const out = {} as Record<K, Cents>;
  const valid = weights.filter(([, w]) => w > 0);
  for (const [k] of weights) out[k] = 0;
  if (!valid.length || total === 0) return out;
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const sum = valid.reduce((s, [, w]) => s + w, 0);
  let given = 0;
  const rems: Array<[K, number, number]> = [];
  valid.forEach(([k, w], i) => {
    const exact = (abs * w) / sum;
    const fl = Math.floor(exact + 1e-9);
    out[k] = fl;
    given += fl;
    rems.push([k, exact - fl, i]);
  });
  rems.sort((a, b) => (b[1] - a[1] > 1e-9 ? 1 : a[1] - b[1] > 1e-9 ? -1 : a[2] - b[2]));
  for (let i = 0; i < abs - given; i++) out[rems[i % rems.length][0]] += 1;
  if (sign < 0) for (const k of Object.keys(out) as K[]) out[k] = -out[k];
  return out;
}

// ---------------------------------------------------------------- Aufteilung

export type Alloc =
  | { mode: 'joint' }
  | { mode: 'person'; uid: string }
  | { mode: 'weights'; weights: Record<string, number> };

export interface TxItem {
  id: string;
  name: string;
  /** Gesamtpreis der Position in Cent (Rabatte negativ) */
  amount: Cents;
  qty?: number | null;
  kind?: 'item' | 'discount' | 'deposit' | 'tax' | 'other';
  alloc: Alloc;
  /** Belegerkennung war unsicher */
  uncertain?: boolean;
}

export interface SplitSpec {
  mode: 'equal' | 'percent' | 'amount' | 'items' | 'person';
  /** Prozent je Person (Summe 100) */
  percent?: Record<string, number>;
  /** feste Beträge je Person (Summe = Gesamtbetrag) */
  amounts?: Record<string, Cents>;
  person?: string;
  items?: TxItem[];
  /** Wie „gemeinsam“ verteilt wird (Standard: gleich) */
  jointWeights?: Record<string, number>;
}

export interface ShareResult {
  shares: Record<string, Cents>;
  error?: string;
  /** Summe der Positionen (bei mode 'items') */
  itemsTotal?: Cents;
  diff?: Cents;
}

function weightsFor(alloc: Alloc, members: string[], joint?: Record<string, number>): Array<[string, number]> {
  if (alloc.mode === 'person') return members.map((m) => [m, m === alloc.uid ? 1 : 0]);
  if (alloc.mode === 'weights') return members.map((m) => [m, Math.max(0, alloc.weights[m] ?? 0)]);
  return members.map((m) => [m, joint ? Math.max(0, joint[m] ?? 0) : 1]);
}

export function computeShares(total: Cents, split: SplitSpec, members: string[]): ShareResult {
  const zero = Object.fromEntries(members.map((m) => [m, 0])) as Record<string, Cents>;
  switch (split.mode) {
    case 'equal':
      return { shares: allocate(total, weightsFor({ mode: 'joint' }, members, split.jointWeights)) };
    case 'person': {
      if (!split.person || !members.includes(split.person)) return { shares: zero, error: 'Person fehlt' };
      return { shares: { ...zero, [split.person]: total } };
    }
    case 'percent': {
      const p = split.percent || {};
      const sum = members.reduce((s, m) => s + (Number(p[m]) || 0), 0);
      if (Math.abs(sum - 100) > 0.001) return { shares: zero, error: `Prozente ergeben ${fmtPct(sum)} statt 100 %` };
      return { shares: allocate(total, members.map((m) => [m, Number(p[m]) || 0])) };
    }
    case 'amount': {
      const a = split.amounts || {};
      const shares = { ...zero };
      let sum = 0;
      for (const m of members) {
        shares[m] = Math.round(Number(a[m]) || 0);
        sum += shares[m];
      }
      if (sum !== total)
        return { shares, error: `Anteile ergeben ${formatMoney(sum)}, Gesamtbetrag ist ${formatMoney(total)}`, diff: total - sum };
      return { shares };
    }
    case 'items': {
      const items = split.items || [];
      if (!items.length) return { shares: zero, error: 'Keine Positionen' };
      const shares = { ...zero };
      let sum = 0;
      for (const it of items) {
        const part = allocate(it.amount, weightsFor(it.alloc, members, split.jointWeights));
        for (const m of members) shares[m] += part[m] ?? 0;
        sum += it.amount;
      }
      if (sum !== total)
        return {
          shares,
          itemsTotal: sum,
          diff: total - sum,
          error: `Positionen ergeben ${formatMoney(sum)}, Gesamtbetrag ist ${formatMoney(total)} (Differenz ${formatMoney(total - sum)})`,
        };
      return { shares, itemsTotal: sum };
    }
  }
}

function fmtPct(n: number) {
  return `${Math.round(n * 100) / 100} %`;
}

export function sumValues(r: Record<string, number>): number {
  return Object.values(r).reduce((s, v) => s + (Number(v) || 0), 0);
}

// ---------------------------------------------------------------- Salden

export type TxKind = 'expense' | 'income' | 'refund' | 'settlement';

export interface BalanceTx {
  kind: TxKind;
  amount: Cents;
  /** wer bezahlt hat (bei Einnahme/Erstattung: wer das Geld bekommen hat) */
  paid: Record<string, Cents>;
  /** wem der Betrag zuzurechnen ist (bei Ausgleich: Empfänger) */
  shares: Record<string, Cents>;
  status?: 'active' | 'cancelled';
}

/**
 * Nettosaldo je Person: > 0 = bekommt Geld, < 0 = schuldet Geld. Summe ist immer 0.
 * Ausgabe/Ausgleich: bezahlt − Anteil. Einnahme/Erstattung: Anteil − erhalten.
 */
export function netBalances(txs: BalanceTx[], members: string[]): Record<string, Cents> {
  const net = Object.fromEntries(members.map((m) => [m, 0])) as Record<string, Cents>;
  for (const t of txs) {
    if (t.status === 'cancelled') continue;
    const sign = t.kind === 'income' || t.kind === 'refund' ? -1 : 1;
    for (const m of members) net[m] += sign * ((t.paid[m] ?? 0) - (t.shares[m] ?? 0));
  }
  return net;
}

/** Für zwei Personen: wer schuldet wem wie viel? */
export function whoOwes(net: Record<string, Cents>): { from: string; to: string; amount: Cents } | null {
  const entries = Object.entries(net).filter(([, v]) => v !== 0);
  const debtor = entries.find(([, v]) => v < 0);
  const creditor = entries.find(([, v]) => v > 0);
  if (!debtor || !creditor) return null;
  return { from: debtor[0], to: creditor[0], amount: Math.min(-debtor[1], creditor[1]) };
}

/** Haushaltsausgabe (für Auswertungen): Ausgaben positiv, Erstattungen negativ, Ausgleich/Einnahmen 0. */
export function spendOf(t: { kind: TxKind; amount: Cents; status?: string }): Cents {
  if (t.status === 'cancelled') return 0;
  if (t.kind === 'expense') return t.amount;
  if (t.kind === 'refund') return -t.amount;
  return 0;
}
