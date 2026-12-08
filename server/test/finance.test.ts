import { describe, it, expect, beforeAll } from 'vitest';
import { household, today, addDays, type Household } from './helpers';
import { bookDueRecurring } from '../src/routes/finance';

let h: Household;
beforeAll(async () => {
  h = await household();
});

describe('Finanzen – Abnahmebeispiel und Regeln', () => {
  let groceryId = '';

  it('A zahlt 60 €, Anteil A 20 € / B 40 € → B schuldet A genau 40 €', async () => {
    const r = await h.a.post('/api/finance/tx', {
      kind: 'expense',
      date: today(),
      amount: 6000,
      description: 'Wocheneinkauf',
      payer: h.aId,
      split: { mode: 'amount', amounts: { [h.aId]: 2000, [h.bId]: 4000 } },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    groceryId = r.body.id;
    const bal = await h.b.get('/api/finance/balance');
    expect(bal.body.owes).toEqual({ from: h.bId, to: h.aId, amount: 4000 });
  });

  it('Aufteilung, die nicht centgenau aufgeht, wird abgelehnt', async () => {
    const r = await h.a.post('/api/finance/tx', {
      date: today(),
      amount: 6000,
      description: 'Falsch',
      payer: h.aId,
      split: { mode: 'amount', amounts: { [h.aId]: 2000, [h.bId]: 3999 } },
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('split_invalid');
  });

  it('50/50 bei ungeraden Cent-Beträgen ergibt exakt die Summe', async () => {
    const r = await h.b.post('/api/finance/tx', { date: today(), amount: 1001, description: 'Bäcker', payer: h.bId, split: { mode: 'equal' } });
    expect(r.status).toBe(200);
    const shares = Object.values(r.body.shares as Record<string, number>);
    expect(shares.reduce((s, v) => s + v, 0)).toBe(1001);
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
    // wieder rausnehmen, damit das Beispiel unten exakt bleibt
    expect((await h.b.del(`/api/finance/tx/${r.body.id}`)).status).toBe(200);
  });

  it('Ausgleichszahlung zählt nicht als Ausgabe, danach Saldo 0', async () => {
    const s = await h.b.post('/api/finance/tx', { kind: 'settlement', date: today(), amount: 4000, description: 'Ausgleich', payer: h.bId, to: h.aId });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const bal = await h.a.get('/api/finance/balance');
    expect(bal.body.owes).toBeNull();
    expect(bal.body.net[h.aId]).toBe(0);
    expect(bal.body.net[h.bId]).toBe(0);
    const rep = await h.a.get(`/api/finance/report?year=${today().slice(0, 4)}`);
    expect(rep.body.total).toBe(6000);
  });

  it('Teil-Erstattung wird wie die Ausgabe verteilt, Ausgaben sinken', async () => {
    const r = await h.a.post('/api/finance/tx', { kind: 'refund', date: today(), amount: 600, description: 'Pfand zurück', payer: h.aId, refundOf: groceryId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.shares).toEqual({ [h.aId]: 200, [h.bId]: 400 });
    const rep = await h.a.get(`/api/finance/report?year=${today().slice(0, 4)}`);
    expect(rep.body.total).toBe(5400);
    const too = await h.a.post('/api/finance/tx', { kind: 'refund', date: today(), amount: 6000, description: 'zu viel', payer: h.aId, refundOf: groceryId });
    expect(too.status).toBe(400);
    expect((await h.a.del(`/api/finance/tx/${r.body.id}`)).status).toBe(200);
  });

  it('Storno nimmt die Buchung aus Saldo und Auswertung, Rücknahme stellt her', async () => {
    const t = await h.a.post('/api/finance/tx', { date: today(), amount: 2500, description: 'Kino', payer: h.aId, split: { mode: 'equal' } });
    let bal = await h.a.get('/api/finance/balance');
    expect(bal.body.owes).toEqual({ from: h.bId, to: h.aId, amount: 1250 });
    const c = await h.a.post(`/api/finance/tx/${t.body.id}/cancel`, { cancelled: true });
    expect(c.status).toBe(200);
    bal = await h.a.get('/api/finance/balance');
    expect(bal.body.owes).toBeNull();
    await h.a.post(`/api/finance/tx/${t.body.id}/cancel`, { cancelled: false });
    bal = await h.a.get('/api/finance/balance');
    expect(bal.body.owes?.amount).toBe(1250);
    await h.a.post(`/api/finance/tx/${t.body.id}/cancel`, { cancelled: true });
  });

  it('Gleiche Buchungs-ID (Wiederholung nach Verbindungsabbruch) bucht nur einmal', async () => {
    const id = '0f6f5c7e-6a52-4a8e-9d3b-1b2c3d4e5f60';
    const body = { id, date: today(), amount: 999, description: 'Doppelt?', payer: h.bId, split: { mode: 'equal' } };
    await h.b.post('/api/finance/tx', body);
    await h.b.post('/api/finance/tx', body);
    const list = await h.b.get('/api/finance/tx');
    expect(list.body.filter((t: { description: string }) => t.description === 'Doppelt?')).toHaveLength(1);
    await h.b.del(`/api/finance/tx/${id}`);
  });

  it('Private Buchungen sieht nur die eigene Person, Saldo bleibt unberührt', async () => {
    const p = await h.a.post('/api/finance/tx', { date: today(), amount: 4200, description: 'Geheimes Geschenk', visibility: 'private' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const listB = await h.b.get('/api/finance/tx');
    expect(listB.body.some((t: { id: string }) => t.id === p.body.id)).toBe(false);
    expect((await h.b.get(`/api/finance/tx/${p.body.id}`)).status).toBe(404);
    const bal = await h.a.get('/api/finance/balance');
    expect(bal.body.owes).toBeNull();
  });

  it('Fixkosten werden genau einmal pro Termin gebucht', async () => {
    const start = addDays(today(), -3);
    const r = await h.a.post('/api/finance/recurring', {
      name: 'Streaming',
      amount: 1299,
      rule: { freq: 'month', interval: 1, start },
      payer: h.aId,
      split: { mode: 'equal' },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    bookDueRecurring();
    bookDueRecurring();
    const list = await h.a.get('/api/finance/tx');
    const booked = list.body.filter((t: { description: string }) => t.description === 'Streaming');
    expect(booked).toHaveLength(1);
    expect(booked[0].date).toBe(start);
    // einen Monat später: genau eine weitere Buchung
    bookDueRecurring(addDays(start, 31));
    bookDueRecurring(addDays(start, 31));
    const list2 = await h.a.get('/api/finance/tx?limit=5000');
    expect(list2.body.filter((t: { description: string }) => t.description === 'Streaming')).toHaveLength(2);
  });

  it('Wandtablet zeigt keine Beträge ohne PIN', async () => {
    const s = await h.wall.get('/api/finance/summary');
    expect(s.status).toBe(200);
    expect(s.body.hidden).toBe(true);
    expect(JSON.stringify(s.body)).not.toMatch(/6000|4000/);
    expect((await h.wall.get('/api/finance/balance')).status).toBe(403);
  });

  it('CSV-Export enthält Buchungen und schützt vor Formeln', async () => {
    await h.a.post('/api/finance/tx', { date: today(), amount: 100, description: '=HYPERLINK("x")', payer: h.aId, split: { mode: 'equal' } });
    const r = await h.a.call('GET', '/api/finance/export.csv');
    expect(r.status).toBe(200);
    expect(String(r.headers['content-type'])).toMatch(/csv/);
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    expect(text).toContain('Wocheneinkauf');
    expect(text).toContain('60,00');
    expect(text).not.toMatch(/;=HYPERLINK/);
  });
});
