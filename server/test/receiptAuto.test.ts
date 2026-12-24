/** Beleg im Hintergrund hinzufügen: sicher erkannt → gebucht, sonst „Zu prüfen“ mit Bescheid. */
import { beforeAll, describe, expect, it } from 'vitest';
import { household, makePdf, today, upload, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

const pdf = async (lines: string[]) => {
  const f = await upload(h.a, '/api/files', { private: 'true' }, { name: 'beleg.pdf', type: 'application/pdf', data: makePdf(lines) });
  return (await h.a.post('/api/finance/receipts', { fileId: f.body.id })).body.id as string;
};
const get = async (id: string) => (await h.a.get('/api/finance/receipts')).body.find((r: { id: string }) => r.id === id);
const until = async <T>(fn: () => Promise<T | undefined | false | null>): Promise<T> => {
  for (let i = 0; i < 100; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('nichts passiert');
};
const notice = (title: string) =>
  until(async () => (await h.a.get('/api/notifications')).body.items.find((n: { title: string }) => n.title === title));
const de = today().split('-').reverse().join('.');

describe('Beleg im Hintergrund', () => {
  it('erkennt, bucht, übernimmt die Kategorie des Ladens und gibt Bescheid', async () => {
    const cat = (await h.a.get('/api/finance/categories')).body[0].id;
    await h.a.post('/api/finance/tx', { date: '2026-01-02', amount: 500, description: 'früher', merchant: 'REWE', categoryId: cat, payer: h.aId });
    const id = await pdf(['REWE Markt GmbH', `Datum: ${de}`, 'Milch 1,19', 'Brot 11,15', 'Summe EUR 12,34']);
    expect((await h.a.post(`/api/finance/receipts/${id}/auto`, {})).status).toBe(200);
    const r = await until(async () => {
      const x = await get(id);
      return x.status === 'booked' && x;
    });
    const t = (await h.a.get(`/api/finance/tx/${r.txId}`)).body.tx;
    expect(t).toMatchObject({ amount: 1234, paid: { [h.aId]: 1234 }, categoryId: cat, receiptId: id });
    expect((await notice('Beleg gebucht')).link).toContain(r.txId);
    // zweimal senden (Warteschlange) bucht nicht doppelt
    await h.a.post(`/api/finance/receipts/${id}/auto`, {});
    await new Promise((x) => setTimeout(x, 150));
    expect((await h.a.get('/api/finance/tx')).body.filter((x: { amount: number }) => x.amount === 1234)).toHaveLength(1);
  });

  it('mögliche Doppelbuchung und fehlende Summe werden nicht gebucht, sondern gemeldet', async () => {
    const dup = await pdf(['REWE Markt GmbH', `Datum: ${de}`, 'Zweiter Bon', 'Summe EUR 12,34', 'Bon 4711']);
    await h.a.post(`/api/finance/receipts/${dup}/auto`, {});
    expect((await notice('Beleg bitte prüfen')).link).toContain(dup);
    expect((await get(dup)).status).not.toBe('booked');
    const none = await pdf(['Nur ein langer Text ohne irgendeinen Betrag', 'Vielen Dank fuer Ihren Besuch bei uns']);
    await h.a.post(`/api/finance/receipts/${none}/auto`, {});
    await until(async () => (await h.a.get('/api/notifications')).body.items.some((n: { link: string | null }) => n.link?.includes(none)));
    expect((await get(none)).status).not.toBe('booked');
  });

  it('Summe klar lesbar, Posten falsch gelesen → trotzdem gebucht, mit Hinweis', async () => {
    const id = await pdf(['EDEKA Center', `Datum: ${de}`, 'Milch 1,19', 'Brot 9,99', 'Summe EUR 43,21']);
    await h.a.post(`/api/finance/receipts/${id}/auto`, {});
    const n = await until(async () => (await h.a.get('/api/notifications')).body.items.find((x: { body: string }) => x.body.includes('43,21')));
    expect(n.title).toBe('Beleg gebucht');
    expect(n.body).toContain('gegenprüfen');
  });

  it('von Hand Eingetipptes gilt; gelöschter Beleg wird nicht gebucht', async () => {
    const id = await pdf(['Nur ein langer Text ohne irgendeinen Betrag', 'noch ein Text dazu, damit er lang genug ist']);
    await h.a.post(`/api/finance/receipts/${id}/auto`, { total: 777, merchant: 'Kiosk' });
    const r = await until(async () => {
      const x = await get(id);
      return x.status === 'booked' && x;
    });
    expect((await h.a.get(`/api/finance/tx/${r.txId}`)).body.tx).toMatchObject({ amount: 777, description: 'Kiosk' });
    await h.a.del(`/api/finance/receipts/${id}`);
    expect((await h.a.post(`/api/finance/receipts/${id}/auto`, {})).status).toBe(404);
  });
});
