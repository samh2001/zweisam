import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { unzipSync, strFromU8 } from 'fflate';
import { household, upload, makePdf, PNG_1PX, today, PW_A, type Household } from './helpers';
import { config } from '../src/config';
import { parseReceiptText } from '../src/services/ocr';

let h: Household;
let mock: http.Server;
const requests: Array<{ headers: http.IncomingHttpHeaders; body: any; url: string }> = [];
let nextReply: 'ok' | 'refusal' | 'unreadable' | 'auth' | 'quota' = 'ok';

beforeAll(async () => {
  mock = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    requests.push({ headers: req.headers, body, url: req.url! });
    const oai = req.url!.startsWith('/v1/responses');
    if (oai && nextReply === 'quota') {
      res.writeHead(429, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }));
    }
    if (nextReply === 'auth') {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
    }
    const out =
      nextReply === 'unreadable'
        ? { readable: false, merchant: null, merchant_certain: false, date: null, date_certain: false, total_cents: null, total_certain: false, items: [], warnings: [] }
        : {
            readable: true,
            merchant: 'Bäckerei Krume',
            merchant_certain: true,
            date: '2026-11-28',
            date_certain: true,
            total_cents: 735,
            total_certain: true,
            items: [
              { name: 'Roggenbrot', amount_cents: 420, qty: 1, kind: 'item', certain: true },
              { name: 'Croissant', amount_cents: 315, qty: 3, kind: 'item', certain: false },
            ],
            warnings: [],
          };
    res.writeHead(200, { 'content-type': 'application/json' });
    if (oai)
      return res.end(
        JSON.stringify({
          status: 'completed',
          output: [
            { type: 'reasoning', summary: [] },
            { type: 'message', content: [nextReply === 'refusal' ? { type: 'refusal', refusal: 'nein' } : { type: 'output_text', text: JSON.stringify(out) }] },
          ],
        }),
      );
    res.end(
      JSON.stringify({
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: nextReply === 'refusal' ? [] : [{ type: 'text', text: JSON.stringify(out) }],
        stop_reason: nextReply === 'refusal' ? 'refusal' : 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
    );
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
  config.anthropic.baseUrl = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
  config.openai.baseUrl = config.anthropic.baseUrl;
  h = await household();
});
afterAll(async () => {
  config.offline = true;
  await new Promise((r) => mock.close(r));
});

describe('Belegtext auswerten (ohne erfundene Werte)', () => {
  const rewe = (qtyFirst: boolean) =>
    [
      'REWE Markt GmbH',
      'Musterstraße 1',
      'EUR',
      'BIO VOLLMILCH 1,19 B',
      ...(qtyFirst ? ['2 x 0,89', 'BROETCHEN 1,78 B'] : ['BROETCHEN 1,78 B', '2 Stk x 0,89']),
      'KAFFEE CREMA 5,99 B',
      'RABATT KAFFEE -0,50 B',
      'PFAND 0,25 A',
      '--------------------------------',
      'SUMME EUR 8,71',
      'Geg. Karte EUR 8,71',
      'Datum: 12.11.2026 Uhrzeit: 18:03',
    ].join('\n');

  it.each([true, false])('Positionen, Rabatt, Pfand, Summe, Datum (Menge %s)', (qtyFirst) => {
    const r = parseReceiptText(rewe(qtyFirst), 'local', 90);
    expect(r.merchant.value).toBe('REWE');
    expect(r.date.value).toBe('2026-11-12');
    expect(r.total).toEqual({ value: 871, confidence: 'high' });
    expect(r.items.map((i) => [i.name, i.amount, i.kind, i.qty])).toEqual([
      ['BIO VOLLMILCH', 119, 'item', null],
      ['BROETCHEN', 178, 'item', 2],
      ['KAFFEE CREMA', 599, 'item', null],
      ['RABATT KAFFEE', -50, 'discount', null],
      ['PFAND', 25, 'deposit', null],
    ]);
    expect(r.warnings).toEqual([]);
  });

  it('Unstimmige Summe wird als unsicher markiert', () => {
    const r = parseReceiptText(rewe(true).replace('SUMME EUR 8,71', 'SUMME EUR 9,71'), 'local', 90);
    expect(r.total.confidence).toBe('low');
    expect(r.warnings.join(' ')).toMatch(/Positionen ergeben 8,71 €/);
  });

  it('Unlesbares bleibt leer statt geraten', () => {
    const r = parseReceiptText('xx\n§§ 12', 'local', 30);
    expect(r.total.value).toBeNull();
    expect(r.date.value).toBeNull();
    expect(r.items).toEqual([]);
    expect(r.warnings.length).toBeGreaterThan(0);
  });
});

describe('Belege: hochladen, erkennen, prüfen, buchen', () => {
  let pdfReceipt = '';

  it('PDF mit Text wird ohne Cloud ausgelesen', async () => {
    const pdf = makePdf(['EDEKA Center', 'Datum 30.11.2026', 'Aepfel 2,49 A', 'Milch 1,15 A', 'Summe 3,64', 'Karte 3,64']);
    const f = await upload(h.a, '/api/files', {}, { name: 'beleg.pdf', type: 'application/pdf', data: pdf });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    expect(f.body.mime).toBe('application/pdf');
    const r = await h.a.post('/api/finance/receipts', { fileId: f.body.id });
    expect(r.status).toBe(200);
    pdfReceipt = r.body.id;
    const before = requests.length;
    const o = await h.a.post(`/api/finance/receipts/${r.body.id}/recognize`, { engine: 'local' });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    expect(requests.length).toBe(before); // nichts an Claude gesendet
    expect(o.body.ocr.engine).toBe('pdf-text');
    expect(o.body.total).toBe(364);
    expect(o.body.merchant).toBe('Edeka');
    expect(o.body.date).toBe('2026-11-30');
  });

  it('Buchung aus Beleg mit Aufteilung nach Positionen – centgenau', async () => {
    const o = (await h.a.get('/api/finance/receipts')).body.find((r: { id: string }) => r.id === pdfReceipt);
    const items = o.ocr.items.map((i: { name: string; amount: number }, n: number) => ({
      id: `i${n}`,
      name: i.name,
      amount: i.amount,
      alloc: n === 0 ? { mode: 'person', uid: h.bId } : { mode: 'joint' },
    }));
    const t = await h.a.post('/api/finance/tx', {
      date: o.date,
      amount: o.total,
      description: 'Einkauf',
      merchant: o.merchant,
      payer: h.aId,
      receiptId: pdfReceipt,
      split: { mode: 'items', items },
    });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    // Äpfel 2,49 → Ben; Milch 1,15 → je 0,57/0,58
    expect(t.body.shares[h.bId] + t.body.shares[h.aId]).toBe(364);
    expect([249 + 57, 249 + 58]).toContain(t.body.shares[h.bId]);
    // derselbe Beleg kann nicht doppelt gebucht werden
    const again = await h.a.post('/api/finance/tx', { date: o.date, amount: o.total, description: 'nochmal', payer: h.aId, receiptId: pdfReceipt });
    expect(again.status).toBe(409);
    const st = (await h.a.get('/api/finance/receipts')).body.find((r: { id: string }) => r.id === pdfReceipt);
    expect(st.status).toBe('booked');
  });

  it('Positionen, die nicht zum Betrag passen, werden abgelehnt', async () => {
    const t = await h.a.post('/api/finance/tx', {
      date: today(),
      amount: 1000,
      description: 'falsch',
      payer: h.aId,
      split: { mode: 'items', items: [{ id: 'x', name: 'A', amount: 900, alloc: { mode: 'joint' } }] },
    });
    expect(t.status).toBe(400);
    expect(t.body.error).toBe('split_invalid');
  });

  it('Doppelt hochgeladener Beleg wird erkannt', async () => {
    const f1 = await upload(h.b, '/api/files', {}, { name: 'a.png', type: 'image/png', data: PNG_1PX });
    const f2 = await upload(h.b, '/api/files', {}, { name: 'b.png', type: 'image/png', data: PNG_1PX });
    await h.b.post('/api/finance/receipts', { fileId: f1.body.id });
    const r2 = await h.b.post('/api/finance/receipts', { fileId: f2.body.id });
    expect(r2.body.duplicateOf).toBeTruthy();
  });

  it('Claude-Erkennung: Schlüssel nötig, Anfrage mit Modell, Fallback und JSON-Schema; unsichere Werte markiert', async () => {
    const f = await upload(h.a, '/api/files', {}, { name: 'bon.png', type: 'image/png', data: Buffer.concat([PNG_1PX, Buffer.from('x')]) });
    const r = await h.a.post('/api/finance/receipts', { fileId: f.body.id });
    // ohne Schlüssel: klare Meldung
    const no = await h.a.post(`/api/finance/receipts/${r.body.id}/recognize`, { engine: 'claude' });
    expect(no.status).toBe(503);
    expect(no.body.error).toBe('ocr_unavailable');

    expect((await h.a.put('/api/settings/integrations/claude', { apiKey: 'sk-ant-test-key-123' })).status).toBe(200);
    const ig = await h.a.get('/api/settings/integrations');
    expect(JSON.stringify(ig.body)).not.toContain('sk-ant-test-key-123');
    config.offline = false;
    nextReply = 'ok';
    const o = await h.a.post(`/api/finance/receipts/${r.body.id}/recognize`, { engine: 'claude' });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    const req = requests.at(-1)!;
    expect(req.url).toContain('/v1/messages');
    expect(`${req.headers['x-api-key'] ?? ''} ${req.headers.authorization ?? ''}`).toContain('sk-ant-test-key-123');
    expect(req.body.model).toBe('claude-opus-5-5');
    expect(String(req.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
    expect(req.body.fallbacks).toBe('default');
    expect(req.body.output_config.format.type).toBe('json_schema');
    expect(req.body.messages[0].content[0].type).toBe('image');
    expect(o.body.merchant).toBe('Bäckerei Krume');
    expect(o.body.total).toBe(735);
    expect(o.body.ocr.items[1]).toMatchObject({ name: 'Croissant', amount: 315, uncertain: true });
    expect(o.body.ocr.engine).toBe('claude');

    // Ablehnung / unlesbar / falscher Schlüssel → ehrliche Meldung, keine erfundenen Werte
    nextReply = 'refusal';
    const ref = await h.a.post(`/api/finance/receipts/${r.body.id}/recognize`, { engine: 'claude', force: true });
    expect(ref.status).toBe(400);
    expect(ref.body.message).toMatch(/abgelehnt/);
    nextReply = 'unreadable';
    const un = await h.a.post(`/api/finance/receipts/${r.body.id}/recognize`, { engine: 'claude', force: true });
    expect(un.body.total).toBeNull();
    expect(un.body.ocr.warnings[0]).toMatch(/Kein lesbarer Beleg/);
    nextReply = 'auth';
    const au = await h.a.post(`/api/finance/receipts/${r.body.id}/recognize`, { engine: 'claude', force: true });
    expect(au.body.message).toMatch(/ungültig/);
    nextReply = 'ok';
    config.offline = true;
  });

  it('ChatGPT-Erkennung: günstigstes Modell als Standard, Bild/PDF, nichts gespeichert, ehrliche Fehlermeldungen', async () => {
    const f = await upload(h.a, '/api/files', {}, { name: 'bon2.png', type: 'image/png', data: Buffer.concat([PNG_1PX, Buffer.from('oai')]) });
    const r = await h.a.post('/api/finance/receipts', { fileId: f.body.id });
    const rec = () => h.a.post(`/api/finance/receipts/${r.body.id}/recognize`, { engine: 'openai', force: true });
    expect((await rec()).status).toBe(503);
    expect((await h.a.put('/api/settings/integrations/openai', { apiKey: 'quatsch' })).status).toBe(400);
    const key = 'sk-proj-test_key-1234567890';
    expect((await h.a.put('/api/settings/integrations/openai', { apiKey: key })).body.model).toBe('gpt-6-luna');
    const ig = await h.a.get('/api/settings/integrations');
    expect(ig.body.receipts.openai).toMatchObject({ configured: true, model: 'gpt-6-luna' });
    expect(JSON.stringify(ig.body)).not.toContain(key);
    config.offline = false;
    nextReply = 'ok';
    const o = await rec();
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    const q = requests.at(-1)!;
    expect(q.url).toBe('/v1/responses');
    expect(q.headers.authorization).toBe(`Bearer ${key}`);
    expect(q.body).toMatchObject({ model: 'gpt-6-luna', store: false, text: { format: { type: 'json_schema', strict: true } } });
    expect(q.body.input[0].content[1].image_url).toMatch(/^data:image\/png;base64,/);
    expect(o.body).toMatchObject({ merchant: 'Bäckerei Krume', total: 735 });
    expect(o.body.ocr.engine).toBe('openai');
    expect(o.body.ocr.items[1]).toMatchObject({ name: 'Croissant', uncertain: true });

    for (const [reply, msg] of [['refusal', /abgelehnt/], ['auth', /ungültig/], ['quota', /Guthaben/]] as const) {
      nextReply = reply;
      const e = await rec();
      expect(e.status).toBe(400);
      expect(e.body.message).toMatch(msg);
    }
    nextReply = 'ok';
    expect((await h.a.put('/api/settings/integrations/openai', { model: 'gpt-6.1-terra' })).status).toBe(200);
    await rec();
    expect(requests.at(-1)!.body.model).toBe('gpt-6.1-terra');
    expect((await h.a.put('/api/settings/integrations/openai', { apiKey: null })).status).toBe(200);
    expect((await rec()).status).toBe(503);
    config.offline = true;
  });

  it('Belege als ZIP exportieren', async () => {
    const r = await h.a.app.inject({ method: 'GET', url: '/api/finance/receipts.zip', headers: { cookie: h.a.cookie } });
    expect(r.statusCode).toBe(200);
    const z = unzipSync(new Uint8Array(r.rawPayload));
    expect(Object.keys(z).some((k) => k.endsWith('.pdf'))).toBe(true);
    expect(strFromU8(z['belege.csv'])).toContain('Edeka;3,64;gebucht');
  });
});

describe('Sicherung, Wiederherstellung, Export, Löschen', () => {
  it('Sicherung anlegen und wiederherstellen', async () => {
    const b = await h.a.post('/api/backups');
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    await h.a.post('/api/tasks', { title: 'Nach der Sicherung' });
    expect((await h.a.get('/api/tasks')).body.some((t: { title: string }) => t.title === 'Nach der Sicherung')).toBe(true);
    // falsches Passwort
    const bad = await upload(h.a, '/api/backups/restore', { name: b.body.name, password: 'falsch-falsch' });
    expect(bad.status).toBe(401);
    const ok = await upload(h.a, '/api/backups/restore', { name: b.body.name, password: PW_A });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await h.a.get('/api/tasks')).body.some((t: { title: string }) => t.title === 'Nach der Sicherung')).toBe(false);
    const list = await h.a.get('/api/backups');
    expect(list.body.backups.some((x: { name: string }) => x.name.includes('vorher'))).toBe(true);
  });

  it('Vollsicherung (ZIP) lässt sich wieder einspielen', async () => {
    const r = await h.a.app.inject({ method: 'GET', url: '/api/backup/full', headers: { cookie: h.a.cookie } });
    expect(r.statusCode).toBe(200);
    const z = unzipSync(new Uint8Array(r.rawPayload));
    expect(Object.keys(z)).toContain('zweisam.db');
    await h.a.post('/api/shopping', { name: 'Nach Vollsicherung', via: 'manual' });
    const ok = await upload(h.a, '/api/backups/restore', { password: PW_A }, { name: 'sicherung.zip', type: 'application/zip', data: Buffer.from(r.rawPayload) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await h.a.get('/api/shopping')).body.some((i: { name: string }) => i.name === 'Nach Vollsicherung')).toBe(false);
  });

  it('Kaputte Datei wird abgelehnt, Daten bleiben', async () => {
    const r = await upload(h.a, '/api/backups/restore', { password: PW_A }, { name: 'x.db', type: 'application/octet-stream', data: Buffer.from('keine datenbank') });
    expect(r.status).toBe(400);
    expect((await h.a.get('/api/me')).status).toBe(200);
  });

  it('Datenexport ohne Geheimnisse und ohne private Daten der anderen Person', async () => {
    await h.b.post('/api/tasks', { title: 'Bens Geheimnis', visibility: 'private' });
    await h.b.post('/api/finance/tx', { date: today(), amount: 999, description: 'Bens private Ausgabe', visibility: 'private' });
    const r = await h.a.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: h.a.cookie } });
    expect(r.statusCode).toBe(200);
    const z = unzipSync(new Uint8Array(r.rawPayload));
    const all = Object.values(z).map((u) => strFromU8(u)).join('\n');
    expect(all).not.toContain('Bens Geheimnis');
    expect(all).not.toContain('Bens private Ausgabe');
    expect(all).not.toMatch(/password_hash|pin_hash|sk-ant-test/);
    expect(z['tasks.json']).toBeTruthy();
    // Ben selbst sieht seine Daten im Export
    const rb = await h.b.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: h.b.cookie } });
    expect(Object.values(unzipSync(new Uint8Array(rb.rawPayload))).map((u) => strFromU8(u)).join('\n')).toContain('Bens Geheimnis');
  });

  it('Konto löschen nur bei ausgeglichenen Finanzen', async () => {
    await h.a.post('/api/finance/tx', { date: today(), amount: 2000, description: 'Pizza', payer: h.aId, split: { mode: 'equal' } });
    const r = await h.b.post('/api/me/delete', { password: 'Fahrradweg-Regen-42', confirm: 'LÖSCHEN' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('balance_open');
  });
});
