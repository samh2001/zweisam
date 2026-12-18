import { describe, it, expect, beforeAll } from 'vitest';
import { household, today, addDays, upload, type Household } from './helpers';

let h: Household;
beforeAll(async () => {
  h = await household();
});

const preview = (c: Household['a'], type: string, id: string) => c.get(`/api/chat/ref?type=${type}&id=${encodeURIComponent(id)}`);

describe('Chat: auf alles antworten – Verweise auf weitere Bereiche', () => {
  it('Ganzer Einkaufszettel: offene Artikel live, nur die eine ID', async () => {
    const empty = await preview(h.a, 'list', 'einkauf');
    expect(empty.status, JSON.stringify(empty.body)).toBe(200);
    expect(empty.body.sub).toBe('Alles erledigt');
    for (const name of ['Milch', 'Brot', 'Eier', 'Butter']) expect((await h.a.post('/api/shopping', { name })).status).toBe(200);
    const sent = await h.a.post('/api/chat', { id: 'r7-list', kind: 'ref', ref: { type: 'list', id: 'einkauf' }, text: 'Fehlt noch was?' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.ref).toMatchObject({ title: 'Einkaufszettel', state: 'open', link: '/einkauf' });
    expect(sent.body.ref.sub).toBe('4 offen · Milch, Brot, Eier +1');
    expect(sent.body.text).toBe('Fehlt noch was?');
    expect((await preview(h.a, 'list', 'anderer')).status).toBe(404);
    // Antworten auf den Verweis
    const rep = await h.b.post('/api/chat', { id: 'r7-list-re', kind: 'text', text: 'Kaffee!', replyTo: 'r7-list' });
    expect(rep.body.replyTo).toBe('r7-list');
  });

  it('Countdown: nächster Termin (jährlich) und Link zum Öffnen', async () => {
    const d = addDays(today(), 10);
    const c = await h.a.post('/api/countdowns', { title: 'Urlaub', date: d, kind: 'vacation' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const r = await preview(h.b, 'countdown', c.body.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.title).toBe('Urlaub');
    expect(r.body.sub).toMatch(/^in 10 Tagen · /);
    expect(r.body.link).toBe(`/pinnwand/countdowns?c=${c.body.id}`);
    const last = addDays(today(), -3);
    const y = Number(last.slice(0, 4)) - 30;
    const b = await h.a.post('/api/countdowns', { title: 'Geburtstag Oma', date: `${y}${last.slice(4)}`, kind: 'birthday', yearly: true });
    const rb = await preview(h.a, 'countdown', b.body.id);
    expect(rb.body.state).toBe('open');
    expect(rb.body.sub).toMatch(/^in 36[23] Tagen/);
  });

  it('Dokument: geteilt sichtbar, privates nicht teilbar und für die andere Person verborgen', async () => {
    const f = await upload(h.a, '/api/files', {}, { name: 'ausweis.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n%%EOF\n') });
    const shared = await h.a.post('/api/documents', { title: 'Mietvertrag', category: 'Wohnung', fileId: f.body.id, validUntil: '2030-12-31' });
    expect(shared.status, JSON.stringify(shared.body)).toBe(200);
    const r = await preview(h.b, 'doc', shared.body.id);
    expect(r.body.title).toBe('Mietvertrag');
    expect(r.body.sub).toContain('Wohnung');
    expect(r.body.sub).toContain('gültig bis');
    const f2 = await upload(h.a, '/api/files', {}, { name: 'geheim.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n%%EOF\n') });
    const priv = await h.a.post('/api/documents', { title: 'Arbeitsvertrag', category: 'Verträge', fileId: f2.body.id, visibility: 'private' });
    const p = await preview(h.a, 'doc', priv.body.id);
    expect(p.status).toBe(400);
    expect(p.body.error).toBe('ref_private');
  });

  it('Buchung: Betrag + Kategorie, private Buchung nicht teilbar, Storno als erledigt', async () => {
    const d = today();
    const tx = await h.a.post('/api/finance/tx', { kind: 'expense', date: d, amount: 4599, description: 'Wocheneinkauf', payer: h.aId, split: { mode: 'equal' } });
    expect(tx.status, JSON.stringify(tx.body)).toBe(200);
    const sent = await h.a.post('/api/chat', { id: 'r7-tx-msg', kind: 'ref', ref: { type: 'tx', id: tx.body.id }, text: 'Teilen wir?' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.ref.title).toBe('Wocheneinkauf');
    expect(sent.body.ref.sub).toMatch(/^45,99\s€/);
    expect(sent.body.ref.link).toBe(`/finanzen/buchungen?b=${tx.body.id}`);
    expect((await h.a.post(`/api/finance/tx/${tx.body.id}/cancel`, { cancelled: true })).status).toBe(200);
    const after = (await h.b.get('/api/chat?limit=50')).body.messages.find((m: { id: string }) => m.id === 'r7-tx-msg');
    expect(after.ref.state).toBe('done');
    const priv = await h.a.post('/api/finance/tx', { kind: 'expense', date: d, amount: 1000, description: 'Geschenk', visibility: 'private', split: { mode: 'equal' } });
    expect(priv.status, JSON.stringify(priv.body)).toBe(200);
    expect((await preview(h.a, 'tx', priv.body.id)).body.error).toBe('ref_private');
  });

  it('Sparziel: Fortschritt live', async () => {
    const g = await h.a.post('/api/finance/goals', { name: 'Neues Sofa', target: 80000, color: '#3d74c5', icon: 'piggy-bank' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    await h.a.post(`/api/finance/goals/${g.body.id}/entries`, { entryId: 'r7-goal-e1', amount: 20000 });
    const r = await preview(h.b, 'goal', g.body.id);
    expect(r.body.title).toBe('Neues Sofa');
    expect(r.body.sub).toMatch(/200,00\s€ von 800,00\s€ · 25 %/);
    expect(r.body.state).toBe('open');
  });

  it('Müllabholung: Datum, „rausgestellt“ live, ungültige ID', async () => {
    const t = await h.a.post('/api/waste/types', { name: 'Papier', color: '#3d74c5', icon: 'trash-2', reminders: { eve: false, day: false, custom: [] } });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const d = addDays(today(), 2);
    const id = `${t.body.id}:${d}`;
    const sent = await h.a.post('/api/chat', { id: 'r7-waste', kind: 'ref', ref: { type: 'waste', id } });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.ref).toMatchObject({ title: 'Papier', state: 'open', link: '/muell' });
    expect(sent.body.ref.sub).toMatch(/· in 2 Tagen$/);
    await h.b.post('/api/waste/done', { typeId: t.body.id, date: d, done: true });
    expect((await preview(h.a, 'waste', id)).body.state).toBe('done');
    expect((await preview(h.a, 'waste', `${t.body.id}:kein-datum`)).status).toBe(404);
  });
});
