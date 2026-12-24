// Browser-Abnahme nach §19 des Auftrags: zwei Personen (Handy), Wandtablet, echte Oberfläche gegen echten Server.
// Startet selbst einen frischen Server (eigener Datenordner) und eine Attrappe für Google, Produktdatenbank,
// Wetter und WhatsApp. Aufruf (nach `npm run build`): node e2e/acceptance.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, PHONE, WALL, check, summary, assert, shot, watch, waitFor, api, setBase, makeEanY4m, onFail } from './lib.mjs';
import { startMock, PRODUCTS } from './mock.mjs';

const PORT = Number(process.env.E2E_PORT || 8091);
const BASE = `http://localhost:${PORT}`;
setBase(BASE);
const mock = await startMock();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zweisam-e2e-'));
const appEnv = {
  NODE_ENV: 'production',
  PORT: String(PORT),
  DATA_DIR: dataDir,
  PUBLIC_URL: BASE,
  SETUP_TOKEN: 'TESTCODE',
  APP_SECRET: 'e2e-nur-fuer-tests-0123456789abcdef',
  LOG_LEVEL: 'warn',
  ZWEISAM_OFFLINE: 'false',
  GOOGLE_CLIENT_ID: 'e2e-client.apps.zweisam.example',
  GOOGLE_CLIENT_SECRET: 'e2e-nur-fuer-tests',
  GOOGLE_AUTH_URL: `${mock.base}/auth`,
  GOOGLE_TOKEN_URL: `${mock.base}/token`,
  GOOGLE_USERINFO_URL: `${mock.base}/userinfo`,
  GOOGLE_REVOKE_URL: `${mock.base}/revoke`,
  GOOGLE_API_BASE: mock.base,
  PRODUCT_DB_BASES: mock.base,
  WEATHER_BASE: mock.base,
  GEOCODING_BASE: mock.base,
  WHATSAPP_API_BASE: mock.base,
  WHATSAPP_PHONE_NUMBER_ID: '100000000000001',
  WHATSAPP_TOKEN: 'e2e-nur-fuer-tests',
  ANTHROPIC_BASE_URL: mock.base,
  OPENAI_BASE_URL: mock.base,
  RECIPE_IMPORT_ALLOW_LOCAL: '1',
  MAP_TILE_URL: `${mock.base}/tiles/{z}/{x}/{y}.png`,
};
const env = { ...process.env, ...appEnv };
delete env.ANTHROPIC_API_KEY;
delete env.OPENAI_API_KEY;
// E2E_IMAGE=zweisam:test → Abnahme gegen den fertigen Container (schreibgeschützt, wie auf dem Server)
const IMAGE = process.env.E2E_IMAGE;
if (IMAGE) fs.chownSync(dataDir, 1000, 1000);
let serverLog = '';
let server;
async function startServer(extra = {}) {
  server = IMAGE
    ? spawn(
        'docker',
        [
          ...['run', '--rm', '--init', '--name', 'zweisam-e2e', '--network', 'host', '--read-only', '--tmpfs', '/tmp:size=64m,mode=1777'],
          ...['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '-v', `${dataDir}:/data`],
          ...Object.entries({ ...appEnv, DATA_DIR: '/data' }).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
          IMAGE,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      )
    : spawn(process.execPath, ['dist/server/index.js'], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));
  await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, { timeout: 15000, msg: 'Server startet nicht' });
}
async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const done = new Promise((r) => server.once('exit', r));
  server.kill('SIGTERM');
  await done;
}
await startServer();
process.on('exit', () => {
  server?.kill('SIGKILL');
  if (IMAGE) spawnSync('docker', ['rm', '-f', 'zweisam-e2e'], { stdio: 'ignore' });
});

const PW_A = 'Kaffee-Bohne-2026!';
const PW_B = 'Tee-Kanne-2026!';

const field = (page, label) => page.locator('.field').filter({ has: page.locator('.label', { hasText: new RegExp(`^${label}`) }) }).locator('input, select, textarea').first();

const camFile = makeEanY4m(Object.keys(PRODUCTS)[1], path.join(dataDir, 'kamera.y4m'));
const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${camFile}`],
});
const errors = [];
const ctxA = await browser.newContext({ ...PHONE, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
const ctxB = await browser.newContext({ ...PHONE, locale: 'de-DE', timezoneId: 'Europe/Berlin', permissions: ['camera'] });
const ctxW = await browser.newContext({ ...WALL, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
for (const c of [ctxA, ctxB, ctxW]) c.setDefaultTimeout(10000);
const A = await ctxA.newPage();
const B = await ctxB.newPage();
const W = await ctxW.newPage();
const errA = watch(A, 'Handy A');
const errB = watch(B, 'Handy B');
const errW = watch(W, 'Wand');

let ids = {};
let failN = 0;
onFail(async () => {
  failN++;
  for (const [p, n] of [
    [A, 'A'],
    [B, 'B'],
    [W, 'W'],
  ])
    await shot(p, `_fehler-${String(failN).padStart(2, '0')}-${n}`).catch(() => undefined);
});

console.log('Einrichtung');
await check('Ersteinrichtung über den Assistenten', async () => {
  await A.goto(BASE + '/');
  await field(A, 'Einrichtungscode').fill('TESTCODE');
  await field(A, 'Name des Haushalts').fill('Bei Alex & Sam');
  await A.getByRole('button', { name: 'Weiter' }).click();
  await field(A, 'Name').fill('Alex');
  await A.getByRole('button', { name: 'Weiter' }).click();
  await field(A, 'Anmeldename').fill('alex');
  await field(A, 'Passwort').fill(PW_A);
  await field(A, 'Passwort wiederholen').fill(PW_A);
  await A.getByRole('button', { name: 'Fertig' }).click();
  await A.waitForURL(/willkommen/, { timeout: 10000 });
  await A.getByText('Willkommen, Alex!').waitFor();
  await shot(A, 'handy-willkommen');
});

await check('Partner per Einladungslink beitreten', async () => {
  const inv = await api(A, 'POST', '/api/invites', {});
  assert(inv.status === 200 && inv.json.code, `Einladung: ${inv.status}`);
  await B.goto(`${BASE}/einladung/${inv.json.code}`);
  await B.getByText('Einladung von Alex').waitFor();
  await field(B, 'Name').fill('Sam');
  await B.locator('.swatch').nth(3).click();
  await field(B, 'Anmeldename').fill('sam');
  await field(B, 'Passwort').fill(PW_B);
  await field(B, 'Passwort wiederholen').fill(PW_B);
  await B.getByRole('button', { name: 'Konto anlegen' }).click();
  await B.waitForURL((u) => !u.pathname.startsWith('/einladung'), { timeout: 10000 });
  const me = await api(B, 'GET', '/api/me');
  assert(me.json.user?.name === 'Sam', 'Sam nicht angemeldet');
  ids.a = (await api(A, 'GET', '/api/me')).json.user.id;
  ids.b = me.json.user.id;
});

await check('Dritte Person kann nicht beitreten, ohne Anmeldung kein Zugriff', async () => {
  const anon = await browser.newContext();
  const p = await anon.newPage();
  for (const url of ['/api/tasks', '/api/finance/summary', '/api/shopping', '/api/calendar/events?from=2026-01-01&to=2026-12-31', '/api/files/x', '/api/backups', '/api/export']) {
    const r = await api(p, 'GET', url);
    assert(r.status === 401, `${url} → ${r.status}`);
  }
  const inv = await api(A, 'POST', '/api/invites', {});
  assert(inv.status === 400, `dritte Einladung möglich: ${inv.status}`);
  await p.goto(BASE + '/');
  await p.getByRole('button', { name: 'Anmelden' }).waitFor();
  await anon.close();
});

await check('PIN für beide Personen setzen', async () => {
  for (const [p, pw, pin] of [
    [A, PW_A, '1357'],
    [B, PW_B, '2468'],
  ]) {
    const r = await api(p, 'POST', '/api/me/pin', { pin, password: pw });
    assert(r.status === 200, `PIN ${r.status} ${JSON.stringify(r.json)}`);
  }
});

await check('Wandtablet einrichten (Anmeldung → „Als Wandtablet einrichten“)', async () => {
  await W.goto(BASE + '/');
  await field(W, 'Anmeldename').fill('alex');
  await field(W, 'Passwort').fill(PW_A);
  await W.getByRole('button', { name: 'Anmelden' }).click();
  await W.locator('.dash, .page-head, .welcome').first().waitFor();
  await W.goto(BASE + '/einstellungen/wandtablet');
  await W.getByRole('button', { name: 'Als Wandtablet einrichten' }).click();
  await W.getByRole('button', { name: 'Einrichten', exact: true }).click();
  await W.waitForLoadState('load');
  await W.locator('.person-switch').first().waitFor({ timeout: 10000 });
  const me = await api(W, 'GET', '/api/me');
  assert(me.json.kind === 'wall', `kind=${me.json.kind}`);
  await shot(W, 'wand-start-leer');
  assert(await W.locator('.rail .person-switch button').first().isVisible(), 'Personenauswahl nicht sichtbar');
  const box = await W.locator('.rail .person-switch').boundingBox();
  assert(box && box.y + box.height <= 800, `Personenauswahl außerhalb des Bildschirms (${box?.y})`);
});


const ctx = { A, B, W, ctxA, ctxB, ctxW, browser, ids, field, PW_A, PW_B, mock, BASE, startServer, stopServer, dataDir };
const { runScenarios } = await import('./scenarios.mjs');
await runScenarios(ctx);
const { runTour } = await import('./tour.mjs');
await runTour(ctx);

await check('Keine Fehler in der Konsole / keine Serverfehler', async () => {
  const all = [...errA, ...errB, ...errW];
  assert(all.length === 0, all.slice(0, 10).join('\n'));
});

await browser.close();
await stopServer();
await mock.close();
if (process.env.E2E_LOG) console.log(serverLog);
fs.rmSync(dataDir, { recursive: true, force: true });
const ok = summary();
process.exit(ok ? 0 : 1);
