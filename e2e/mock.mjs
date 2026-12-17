// Attrappe externer Dienste für die Browser-Abnahme: Google (OAuth + Kalender), Produktdatenbank, Wetter, WhatsApp.
// Nur für Tests – keine echten Konten, alle Adressen auf .example.
import http from 'node:http';

export function gtin(base12) {
  const d = base12.split('').map(Number);
  const sum = d.reduce((s, n, i) => s + n * (i % 2 ? 3 : 1), 0);
  return base12 + ((10 - (sum % 10)) % 10);
}

export const PRODUCTS = {
  [gtin('400000000001')]: { product_name_de: 'Hafermilch Barista', brands: 'Testmarke', quantity: '1 l', categories_tags: ['en:plant-based-milks'] },
  [gtin('400000000002')]: { product_name_de: 'Vollkorn-Spaghetti', brands: 'Testmarke', quantity: '500 g', categories_tags: ['en:pastas'] },
};
export const UNKNOWN_CODE = gtin('400000000099');

export function startMock() {
  const state = {
    events: {},
    cals: {
      alex: [{ id: 'alex@zweisam.example', summary: 'Alex', accessRole: 'owner', primary: true, backgroundColor: '#e8684a' }],
      sam: [{ id: 'sam@zweisam.example', summary: 'Sam', accessRole: 'owner', primary: true, backgroundColor: '#3d74c5' }],
    },
    writes: [],
    whatsapp: [],
    productHits: [],
    seq: 100,
  };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    const url = new URL(req.url, 'http://x');
    const send = (status, j) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(j === undefined ? '' : JSON.stringify(j));
    };
    const who = () => /Bearer tok-(\w+)/.exec(String(req.headers.authorization ?? ''))?.[1] ?? null;

    // ---- Google-Anmeldung: Kontoauswahl wie bei Google
    if (url.pathname === '/auth') {
      const back = (u) => `${url.searchParams.get('redirect_uri')}?code=code-${u}&state=${encodeURIComponent(url.searchParams.get('state'))}`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><meta name=viewport content="width=device-width"><h1>Konto auswählen</h1>
        <a href="${back('alex')}">alex@zweisam.example</a><br><a href="${back('sam')}">sam@zweisam.example</a><br>
        <a href="${url.searchParams.get('redirect_uri')}?error=access_denied&state=${encodeURIComponent(url.searchParams.get('state'))}">Abbrechen</a>`);
    }
    if (url.pathname === '/token') {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'authorization_code') {
        const u = /^code-(\w+)$/.exec(p.get('code') ?? '')?.[1];
        if (!u || !state.cals[u]) return send(400, { error: 'invalid_grant' });
        return send(200, {
          access_token: `tok-${u}`,
          refresh_token: `ref-${u}`,
          expires_in: 3600,
          scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly',
        });
      }
      const u = /ref-(\w+)/.exec(p.get('refresh_token') ?? '')?.[1];
      return u ? send(200, { access_token: `tok-${u}`, expires_in: 3600 }) : send(400, { error: 'invalid_grant' });
    }
    // Kartenkacheln (1×1-PNG, hellgrau)
    if (/^\/tiles\/\d+\/\d+\/\d+\.png$/.test(url.pathname)) {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4//9/PQAJewN9w0eUcQAAAABJRU5ErkJggg==', 'base64'));
      return;
    }
    if (url.pathname === '/userinfo') return send(200, { email: `${who()}@zweisam.example` });
    if (url.pathname === '/revoke') return send(200, {});
    if (url.pathname.startsWith('/calendar/v3/')) {
      const u = who();
      if (!u) return send(401, { error: { message: 'unauthenticated' } });
      if (url.pathname === '/calendar/v3/users/me/calendarList') return send(200, { items: state.cals[u] });
      const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname);
      if (m) {
        const calId = decodeURIComponent(m[1]);
        if (!state.cals[u].some((c) => c.id === calId)) return send(403, { error: { message: 'forbidden' } });
        const list = (state.events[calId] ??= []);
        const evId = m[2] ? decodeURIComponent(m[2]) : null;
        if (req.method === 'GET' && !evId) return send(200, { items: list });
        if (req.method === 'POST') {
          const b = JSON.parse(body);
          const ev = { id: `n${state.seq++}`, etag: '"1"', iCalUID: `n${state.seq}@zweisam.example`, ...b };
          list.push(ev);
          state.writes.push(`POST ${calId} ${ev.summary}`);
          return send(200, ev);
        }
        const ev = list.find((e) => e.id === evId);
        if (!ev) return send(404, { error: { message: 'not found' } });
        if (req.method === 'GET') return send(200, ev);
        if (req.method === 'PATCH') {
          Object.assign(ev, JSON.parse(body));
          ev.etag = `"${Number(ev.etag.replace(/"/g, '')) + 1}"`;
          state.writes.push(`PATCH ${calId} ${ev.id} ${ev.summary}`);
          return send(200, ev);
        }
        if (req.method === 'DELETE') {
          list.splice(list.indexOf(ev), 1);
          state.writes.push(`DELETE ${calId} ${ev.id}`);
          res.writeHead(204);
          return res.end();
        }
      }
      return send(404, { error: { message: 'unbekannt' } });
    }

    // ---- Produktdatenbank
    const pm = /^\/api\/v2\/product\/(\d+)\.json$/.exec(url.pathname);
    if (pm) {
      state.productHits.push(pm[1]);
      const p = PRODUCTS[pm[1]];
      return p ? send(200, { status: 1, product: p }) : send(404, { status: 0 });
    }

    // ---- Wetter
    if (url.pathname === '/v1/forecast') {
      const days = [...Array(5)].map((_, i) => new Date(Date.now() + i * 86400000).toISOString().slice(0, 10));
      return send(200, {
        current: { temperature_2m: 7.4, weather_code: 3, is_day: 1 },
        daily: { time: days, weather_code: [3, 61, 1, 0, 71], temperature_2m_max: [9, 8, 11, 12, 3], temperature_2m_min: [2, 3, 4, 1, -2], precipitation_probability_max: [10, 80, 5, 0, 60] },
      });
    }
    if (url.pathname === '/v1/search') return send(200, { results: [{ name: 'Musterstadt', latitude: 50.1, longitude: 8.6, admin1: 'Hessen', country: 'Deutschland' }] });

    // ---- Rezeptseite mit schema.org-Daten (Rezept-Import)
    if (url.pathname === '/rezept/linsensuppe') {
      const ld = { '@context': 'https://schema.org', '@type': 'Recipe', name: 'Rote Linsensuppe', recipeYield: '4 Portionen', totalTime: 'PT35M',
        recipeIngredient: ['250 g rote Linsen', '1 Zwiebel', '2 EL Olivenöl', '800 ml Gemüsebrühe', '1 Dose Kokosmilch (400 ml)', '1 TL Kreuzkümmel'],
        recipeInstructions: [{ '@type': 'HowToStep', text: 'Zwiebel würfeln und im Öl glasig dünsten.' }, { '@type': 'HowToStep', text: 'Linsen und Brühe dazu, 20 Minuten köcheln.' }, { '@type': 'HowToStep', text: 'Kokosmilch einrühren, pürieren, abschmecken.' }] };
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><html><head><title>Linsensuppe</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body>Rezept</body></html>`);
    }

    // ---- WhatsApp Cloud API
    const wm = /^\/([^/]+)\/messages$/.exec(url.pathname);
    if (wm && req.method === 'POST') {
      const b = JSON.parse(body);
      state.whatsapp.push(b);
      return send(200, { messages: [{ id: `wamid.${state.whatsapp.length}` }] });
    }
    send(404, { error: { message: `unbekannt ${req.method} ${url.pathname}` } });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({ base, state, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
