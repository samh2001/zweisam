import { describe, it, expect, beforeAll } from 'vitest';
import { household, today, addDays, upload, type Household } from './helpers';

let h: Household;
let url = '';
let readUrl = '';

async function rpc(path: string, method: string, params: Record<string, unknown> = {}, id: number | null = 1, headers: Record<string, string> = {}) {
  const res = await h.app.inject({
    method: 'POST',
    url: path,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    payload: JSON.stringify(id === null ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params }),
  });
  let body: any = null;
  try {
    body = res.json();
  } catch {
    /* leer */
  }
  return { status: res.statusCode, body };
}
const tool = async (path: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(path, 'tools/call', { name, arguments: args });
  expect(r.status).toBe(200);
  const res = r.body.result;
  return { error: res.isError as boolean, text: res.content[0].text as string, data: res.isError ? null : JSON.parse(res.content[0].text) };
};
const pathOf = (u: string) => new URL(u).pathname;

beforeAll(async () => {
  h = await household();
});

describe('KI-Anbindung (MCP)', () => {
  it('Zugang anlegen: Schlüssel nur einmal, Liste ohne Schlüssel; Wandtablet darf nicht', async () => {
    const r = await h.a.post('/api/ai/tokens', { name: 'Claude', access: 'write', perms: { chat: true, finance: true, media: true } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.token).toMatch(/^zwk_/);
    expect(r.body.url).toContain('/mcp/zwk_');
    url = pathOf(r.body.url);
    const list = await h.a.get('/api/ai/tokens');
    expect(list.body.tokens).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(r.body.token);
    expect((await h.b.get('/api/ai/tokens')).body.tokens).toHaveLength(0);
    expect((await h.wall.post('/api/ai/tokens', { name: 'x' })).status).toBe(403);
    const ro = await h.a.post('/api/ai/tokens', { name: 'Nur lesen', access: 'read' });
    readUrl = pathOf(ro.body.url);
  });

  it('initialize, Benachrichtigung ohne Antwort, ping, tools/list', async () => {
    const init = await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.status).toBe(200);
    expect(init.body.result.protocolVersion).toBe('2025-06-18');
    expect(init.body.result.capabilities.tools).toBeTruthy();
    expect(init.body.result.serverInfo.name).toBe('zweisam');
    const old = await rpc(url, 'initialize', { protocolVersion: '1999-01-01' });
    expect(old.body.result.protocolVersion).toBe('2025-06-18');
    const note = await rpc(url, 'notifications/initialized', {}, null);
    expect(note.status).toBe(202);
    expect((await rpc(url, 'ping')).body.result).toEqual({});
    const list = await rpc(url, 'tools/list');
    const names = list.body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('aufgabe_anlegen');
    expect(names).toContain('api_anfrage');
    for (const t of list.body.result.tools) expect(t.inputSchema.type).toBe('object');
    // Nur-Lesen-Zugang bekommt keine schreibenden Werkzeuge
    const ro = await rpc(readUrl, 'tools/list');
    const roNames = ro.body.result.tools.map((t: { name: string }) => t.name);
    expect(roNames).toContain('aufgaben_liste');
    expect(roNames).not.toContain('aufgabe_anlegen');
    expect((await rpc(url, 'gibt/es/nicht')).body.error.code).toBe(-32601);
  });

  it('ungültiger oder fehlender Schlüssel → 401; Bearer-Kopfzeile geht auch', async () => {
    expect((await rpc('/mcp/zwk_falsch', 'ping')).status).toBe(401);
    expect((await rpc('/mcp', 'ping')).status).toBe(401);
    const token = url.split('/').pop()!;
    expect((await rpc('/mcp', 'ping', {}, 1, { authorization: `Bearer ${token}` })).status).toBe(200);
    expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(405);
  });

  it('Aufgabe anlegen → erscheint in der App für beide, Benachrichtigung an Ben', async () => {
    const r = await tool(url, 'aufgabe_anlegen', { titel: 'Fenster putzen', fuer: 'partner', faellig: addDays(today(), 1) });
    expect(r.error, r.text).toBe(false);
    expect(r.data.fuer).toBe('Ben');
    const list = (await h.b.get('/api/tasks')).body as Array<{ title: string; assignee: string; createdBy: string }>;
    const t = list.find((x) => x.title === 'Fenster putzen');
    expect(t?.assignee).toBe(h.bId);
    const done = await tool(url, 'aufgabe_aendern', { id: r.data.id, erledigt: true });
    expect(done.error, done.text).toBe(false);
    expect(done.data.status).toBe('erledigt');
    const open = await tool(url, 'aufgaben_liste', {});
    expect(open.data.find((x: { titel: string }) => x.titel === 'Fenster putzen')).toBeUndefined();
  });

  it('private Einträge der anderen Person bleiben unsichtbar', async () => {
    await h.b.post('/api/tasks', { title: 'Geheime Überraschung', visibility: 'private', assignee: h.bId });
    const list = await tool(url, 'aufgaben_liste', { erledigte: true });
    expect(list.text).not.toContain('Geheime Überraschung');
  });

  it('Termin, Einkauf, Essen, Buchung, Chat, Überblick', async () => {
    const d = addDays(today(), 2);
    const ev = await tool(url, 'termin_anlegen', { titel: 'Zahnarzt', datum: d, beginn: '09:30', kategorie: 'arzt' });
    expect(ev.error, ev.text).toBe(false);
    const evs = await tool(url, 'termine_liste', { von: d, bis: d });
    const z = evs.data.find((e: { titel: string }) => e.titel === 'Zahnarzt');
    expect(z.zeit).toBe('09:30–10:30');
    expect(z.kategorie).toBe('arzt');
    const ch = await tool(url, 'termin_aendern', { key: z.key, beginn: '11:00', ende: '11:45' });
    expect(ch.error, ch.text).toBe(false);
    expect((await tool(url, 'termine_liste', { von: d, bis: d })).data.find((e: { titel: string }) => e.titel === 'Zahnarzt').zeit).toBe('11:00–11:45');

    const sh = await tool(url, 'einkauf_hinzufuegen', { artikel: [{ name: 'Milch', menge: 2, einheit: 'l' }, { name: 'Brot' }] });
    expect(sh.error, sh.text).toBe(false);
    const items = (await tool(url, 'einkaufsliste')).data as Array<{ id: string; name: string }>;
    expect(items.map((i) => i.name)).toEqual(expect.arrayContaining(['Milch', 'Brot']));
    expect((await tool(url, 'einkauf_abhaken', { id: items.find((i) => i.name === 'Brot')!.id })).error).toBe(false);
    expect((await tool(url, 'einkaufsliste')).data.map((i: { name: string }) => i.name)).not.toContain('Brot');

    const meal = await tool(url, 'essen_planen', { datum: today(), essen: 'Pfannkuchen' });
    expect(meal.error, meal.text).toBe(false);
    const rec = await tool(url, 'rezept_anlegen', { name: 'Linsensuppe', zutaten: ['200 g Linsen', '1 Zwiebel'], schritte: ['Kochen'] });
    expect(rec.error, rec.text).toBe(false);
    const found = await tool(url, 'rezepte', { suche: 'linsen', details: true });
    expect(found.data[0].zutaten[0].name).toBe('Linsen');

    const tx = await tool(url, 'buchung_anlegen', { art: 'ausgabe', betrag: 12.5, beschreibung: 'Bäcker' });
    expect(tx.error, tx.text).toBe(false);
    expect(tx.data.gebucht).toContain('12,50');
    const an = await tool(url, 'finanzen_auswertung', {});
    expect(an.error, an.text).toBe(false);

    const msg = await tool(url, 'chat_senden', { text: 'Denk an den Zahnarzt', verweisTyp: 'event', verweisId: z.key });
    expect(msg.error, msg.text).toBe(false);
    const chat = (await h.b.get('/api/chat')).body.messages as Array<{ text: string; kind: string }>;
    expect(chat.at(-1)?.text).toBe('🤖 Denk an den Zahnarzt');
    expect(chat.at(-1)?.kind).toBe('ref');

    const ov = await tool(url, 'uebersicht');
    expect(ov.error, ov.text).toBe(false);
    expect(ov.data.ich).toBe('Anna');
    expect(ov.data.essenHeute).toContain('Pfannkuchen');
  });

  it('allgemeine Anfrage: erlaubte Bereiche ja, Einstellungen/Sicherungen/Zugänge nein', async () => {
    expect((await tool(url, 'api_anfrage', { methode: 'GET', pfad: '/api/finance/categories' })).error).toBe(false);
    const cd = await tool(url, 'api_anfrage', { methode: 'POST', pfad: '/api/countdowns', daten: { title: 'Urlaub', date: addDays(today(), 30), yearly: false, icon: 'plane', color: '#2f9fb8' } });
    expect(cd.error, cd.text).toBe(false);
    for (const p of ['/api/settings/household', '/api/backups', '/api/ai/tokens', '/api/me/password', '/api/users', '/api/../api/backups', '/api/export'])
      expect((await tool(url, 'api_anfrage', { methode: 'GET', pfad: p })).error, p).toBe(true);
    expect((await tool(url, 'api_anfrage', { methode: 'PATCH', pfad: '/api/me', daten: {} })).error).toBe(true);
  });

  it('Nur-Lesen-Zugang kann nichts ändern', async () => {
    expect((await tool(readUrl, 'aufgabe_anlegen', { titel: 'x' })).error).toBe(true);
    expect((await tool(readUrl, 'api_anfrage', { methode: 'POST', pfad: '/api/tasks', daten: { title: 'x' } })).error).toBe(true);
    expect((await tool(readUrl, 'aufgaben_liste')).error).toBe(false);
  });

  it('Einzelrechte: ab Werk kein Chat, keine Finanzen, keine Bilder – freigeben und entziehen', async () => {
    const list = (await h.a.get('/api/ai/tokens')).body.tokens as Array<{ id: string; name: string; perms: Record<string, boolean> }>;
    const ro = list.find((t) => t.name === 'Nur lesen')!;
    expect(ro.perms).toEqual({ chat: false, finance: false, media: false });
    const names = (await rpc(readUrl, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name) as string[];
    for (const n of ['chat_lesen', 'chat_senden', 'finanzen_auswertung', 'buchungen', 'bild_ansehen']) expect(names, n).not.toContain(n);
    expect(names).toContain('aufgaben_liste');
    expect((await tool(readUrl, 'chat_lesen')).error).toBe(true);
    expect((await tool(readUrl, 'finanzen_auswertung')).error).toBe(true);
    expect((await tool(readUrl, 'bild_ansehen', { id: 'a'.repeat(32) })).error).toBe(true);
    for (const p of ['/api/chat', '/api/finance/categories', '/api/documents', `/api/files/${'a'.repeat(32)}`, '/api/activity/finance'])
      expect((await tool(readUrl, 'api_anfrage', { methode: 'GET', pfad: p })).error, p).toBe(true);
    expect((await tool(readUrl, 'uebersicht')).data).not.toHaveProperty('ungeleseneChatnachrichten');

    expect((await h.b.patch(`/api/ai/tokens/${ro.id}`, { perms: { finance: true } })).status).toBe(404);
    const on = await h.a.patch(`/api/ai/tokens/${ro.id}`, { perms: { finance: true } });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.perms).toEqual({ chat: false, finance: true, media: false });
    expect((await tool(readUrl, 'finanzen_auswertung')).error).toBe(false);
    expect((await tool(readUrl, 'chat_lesen')).error).toBe(true);
    await h.a.patch(`/api/ai/tokens/${ro.id}`, { perms: { finance: false } });
    expect((await tool(readUrl, 'finanzen_auswertung')).error).toBe(true);
  });

  it('interner Zugang lässt sich von außen nicht nachmachen', async () => {
    const r = await h.app.inject({ method: 'GET', url: '/api/tasks', headers: { 'x-zw-internal': 'a'.repeat(64), 'x-zw-user': h.aId } });
    expect(r.statusCode).toBe(401);
  });

  it('Widerrufen → Zugang sofort ungültig', async () => {
    const list = (await h.a.get('/api/ai/tokens')).body.tokens as Array<{ id: string; name: string }>;
    const id = list.find((t) => t.name === 'Claude')!.id;
    expect((await h.b.del(`/api/ai/tokens/${id}`)).status).toBe(404);
    expect((await h.a.del(`/api/ai/tokens/${id}`)).status).toBe(200);
    expect((await rpc(url, 'ping')).status).toBe(401);
  });
});

describe('KI-Anbindung: Umwege und Spicy', () => {
  const hex = (n: number) => 'ab'.repeat(n);
  it('verschlüsselte Zeichen im Pfad umgehen keine Sperre', async () => {
    const r = await h.a.post('/api/ai/tokens', { name: 'Ohne Rechte', access: 'write' });
    const u = pathOf(r.body.url);
    for (const pfad of [
      '/api/tasks/%2e%2e/finance/tx',
      '/api/tasks/%2E%2e/chat',
      '/api/tasks/.%2e/settings/household',
      '/api/tasks/%2e%2e/spicy',
      '/api/tasks/%2e%2e/export',
      '/api/tasks/%2e%2e/ai/tokens',
      '/api/tasks/..%2fspicy',
      '/api/%73picy/items',
      '/api/spicy',
      '/api/spicy/items',
      '/api/spicy/wishes',
      '/api/me/%73essions',
      '/api/activity/%66inance',
      '/api/tasks\\..\\spicy',
    ]) {
      const t = await tool(u, 'api_anfrage', { methode: 'GET', pfad });
      expect(t.error, `${pfad} → ${t.text.slice(0, 120)}`).toBe(true);
    }
  });

  it('auch mit allen Freigaben: vom Spicy-Bereich ist nichts zu sehen, nicht einmal dass es ihn gibt', async () => {
    const all = await h.a.post('/api/ai/tokens', { name: 'Alles', access: 'write', perms: { chat: true, finance: true, media: true } });
    const url = pathOf(all.body.url);
    const box = Buffer.alloc(60, 7).toString('base64');
    await h.b.post('/api/spicy/vault', { checkBox: box, device: { id: hex(16), auth: hex(32), share: hex(32) } });
    const id = hex(16);
    expect((await upload(h.b, '/api/spicy/items', { id, metaBox: box }, { name: 'box', type: 'application/octet-stream', data: Buffer.alloc(99, 3) })).status).toBe(200);
    await h.b.post('/api/spicy/wishes', { id: 'wunsch-ki-1', bodyBox: box });
    const m = await h.b.post('/api/chat', { id: 'spicy-ki-1', kind: 'spicy', spicyId: id });
    await h.b.post('/api/chat/spicy-ki-1/pin', { pinned: true });
    expect(m.status).toBe(200);
    for (const [name, args] of [
      ['chat_lesen', { anzahl: 200 }],
      ['api_anfrage', { methode: 'GET', pfad: '/api/chat?limit=200' }],
      ['api_anfrage', { methode: 'GET', pfad: `/api/chat/search?q=${id.slice(0, 12)}` }],
      ['api_anfrage', { methode: 'GET', pfad: '/api/notifications?all=1' }],
      ['api_anfrage', { methode: 'GET', pfad: '/api/me' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const t = await tool(url, name, args);
      expect(t.error, t.text).toBe(false);
      expect(t.text.toLowerCase(), name).not.toContain('spicy');
      expect(t.text).not.toContain(id);
    }
    expect((await tool(url, 'bild_ansehen', { id })).error).toBe(true);
    for (const a of [
      { methode: 'POST', pfad: '/api/chat', daten: { id: 'spicy-ki-2', kind: 'spicy', spicyId: id } },
      { methode: 'POST', pfad: '/api/chat/spicy-ki-1/react', daten: { emoji: '❤️' } },
      { methode: 'DELETE', pfad: '/api/chat/spicy-ki-1' },
      { methode: 'DELETE', pfad: `/api/spicy/items/${id}` },
    ])
      expect((await tool(url, 'api_anfrage', a)).error, a.pfad).toBe(true);
    // Der Chat selbst funktioniert für die Personen weiter
    expect((await h.a.get('/api/chat')).body.messages.at(-1)).toMatchObject({ kind: 'spicy', reactions: {} });
  });
});
