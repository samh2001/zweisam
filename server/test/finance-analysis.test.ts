import { describe, it, expect, beforeAll } from 'vitest';
import { household, today, type Household } from './helpers';

describe('Finanzen – Auswertung (Einnahmen, Ausgaben, Bilanz)', () => {
  let x: Household;
  beforeAll(async () => {
    x = await household();
  });

  it('Monat: Einnahmen − Ausgaben, Sparquote, Kategorien, Vormonat', async () => {
    const d = today();
    const month = d.slice(0, 7);
    const cats = (await x.a.get('/api/finance/categories')).body as Array<{ id: string; kind: string }>;
    const food = cats.find((c) => c.kind === 'expense')!;
    await x.a.post('/api/finance/tx', { kind: 'income', date: d, amount: 300000, description: 'Gehalt', payer: x.aId, split: { mode: 'equal' } });
    await x.a.post('/api/finance/tx', { kind: 'expense', date: d, amount: 12000, description: 'Supermarkt', categoryId: food.id, payer: x.aId, split: { mode: 'equal' } });
    const big = await x.b.post('/api/finance/tx', { kind: 'expense', date: d, amount: 80000, description: 'Miete', payer: x.bId, split: { mode: 'equal' } });
    expect(big.status, JSON.stringify(big.body)).toBe(200);
    // Ausgleich zählt nicht als Ausgabe
    await x.a.post('/api/finance/tx', { kind: 'settlement', date: d, amount: 5000, description: 'Ausgleich', payer: x.aId, split: { mode: 'amount', amounts: { [x.bId]: 5000 } } });
    const r = await x.a.get(`/api/finance/analysis?period=month&at=${month}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.income).toBe(300000);
    expect(r.body.expense).toBe(92000);
    expect(r.body.balance).toBe(208000);
    expect(r.body.savingsRate).toBeCloseTo(0.693, 3);
    expect(r.body.expenseByCategory[0].amount).toBe(80000);
    expect(r.body.expenseByCategory.find((c: { id: string }) => c.id === food.id).amount).toBe(12000);
    expect(r.body.trend).toHaveLength(12);
    expect(r.body.trend[11]).toEqual({ key: month, income: 300000, expense: 92000 });
    expect(r.body.largest[0].description).toBe('Miete');
    const y = await x.a.get(`/api/finance/analysis?period=year&at=${d.slice(0, 4)}`);
    expect(y.body.expense).toBe(92000);
    expect(y.body.trend[0].key).toBe(`${d.slice(0, 4)}-01`);
  });

  it('Private Buchungen der anderen Person zählen nicht mit; Wand ohne PIN gesperrt', async () => {
    await x.b.post('/api/finance/tx', { kind: 'expense', date: today(), amount: 999, description: 'Geheim', payer: x.bId, split: { mode: 'equal' }, visibility: 'private' });
    expect((await x.a.get('/api/finance/analysis')).body.expense).toBe(92000);
    expect((await x.b.get('/api/finance/analysis')).body.expense).toBe(92999);
    expect((await x.wall.get('/api/finance/analysis')).status).toBe(403);
  });
});
