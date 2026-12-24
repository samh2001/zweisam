// Rundgang durch alle Bereiche auf Handy, Wandtablet (quer + hoch) und PC: Layout-Prüfung + Bildschirmfotos.
import { check, assert, shot, layoutProblems, PC, calView } from './lib.mjs';

const PAGES = [
  ['/', 'uebersicht'],
  ['/kalender', 'kalender'],
  ['/aufgaben', 'aufgaben'],
  ['/einkauf', 'einkauf'],
  ['/muell', 'muell'],
  ['/essen', 'essen'],
  ['/sterne', 'sterne'],
  ['/regeln', 'regeln'],
  ['/ziele', 'ziele'],
  ['/rauchen', 'rauchen'],
  ['/buero', 'buero'],
  ['/finanzen', 'finanzen'],
  ['/finanzen/buchungen', 'finanzen-buchungen'],
  ['/finanzen/planen', 'finanzen-planen'],
  ['/pinnwand', 'pinnwand'],
  ['/standort', 'standort'],
  ['/benachrichtigungen', 'benachrichtigungen'],
  ['/einstellungen', 'einstellungen'],
  ['/einstellungen/benachrichtigungen', 'einstellungen-benachrichtigungen'],
  ['/einstellungen/design', 'einstellungen-design'],
  ['/einstellungen/daten', 'einstellungen-daten'],
];
/** Nur mit eigenem Konto (Handy/PC), nicht am Wandtablet */
const PERSONAL = [
  ['/chat', 'chat'],
  ['/spicy', 'spicy'],
  ['/finanzen/belege', 'finanzen-belege'],
  ['/pinnwand/countdowns', 'pinnwand-countdowns'],
  ['/buero/dokumente', 'buero-dokumente'],
  ['/buero/formulare', 'buero-formulare'],
  ['/einstellungen/profil', 'einstellungen-profil'],
  ['/einstellungen/ausblenden', 'einstellungen-ausblenden'],
  ['/einstellungen/personen', 'einstellungen-personen'],
  ['/einstellungen/haushalt', 'einstellungen-haushalt'],
  ['/einstellungen/module', 'einstellungen-module'],
  ['/einstellungen/kalender', 'einstellungen-kalender'],
  ['/einstellungen/wandtablet', 'einstellungen-wandtablet'],
  ['/einstellungen/sitzungen', 'einstellungen-sitzungen'],
  ['/einstellungen/verbindungen', 'einstellungen-verbindungen'],
  ['/einstellungen/ki', 'einstellungen-ki'],
  ['/einstellungen/papierkorb', 'einstellungen-papierkorb'],
];

async function tour(page, prefix, pages) {
  const problems = [];
  for (const [p, name] of pages) {
    await page.goto(page.url().replace(/^(https?:\/\/[^/]+).*$/, '$1') + p);
    await page.locator('.page-head, .dash, h1').first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(450);
    const pr = await layoutProblems(page);
    if (pr.length) problems.push(`${p}: ${pr.join(' | ')}`);
    await shot(page, `${prefix}-${name}`);
  }
  return problems;
}

export async function runTour(c) {
  const { A, W, browser, BASE } = c;
  console.log('\nRundgang (Layout)');
  await check('Handy 390 px: alle Bereiche ohne Überlappung/Überlauf', async () => {
    const pr = await tour(A, 'handy', [...PAGES, ...PERSONAL]);
    assert(pr.length === 0, pr.join('\n'));
  });
  await check('Kalender-Woche am Handy: Tage bleiben beim Scrollen oben stehen', async () => {
    await A.goto(A.url().replace(/^(https?:\/\/[^/]+).*$/, '$1') + '/kalender');
    await calView(A, 'Woche');
    const sc = A.locator('.tl-scroll');
    await sc.waitFor({ timeout: 5000 });
    await sc.evaluate((el) => (el.scrollTop = 0));
    await A.waitForTimeout(200);
    const head0 = await A.locator('.tl-head').nth(1).boundingBox();
    await sc.evaluate((el) => (el.scrollTop = 400));
    await A.waitForTimeout(200);
    const head1 = await A.locator('.tl-head').nth(1).boundingBox();
    const box = await sc.boundingBox();
    assert(head0 && head1 && Math.abs(head0.y - head1.y) < 2, `Tageszeile verschoben: ${head0?.y} → ${head1?.y}`);
    assert(box && box.y + box.height <= 844 - 60, `Woche zu lang: endet bei ${box && box.y + box.height}`);
    await shot(A, 'handy-kalender-woche');
    await calView(A, 'Liste');
  });
  await check('Wandtablet quer 1280×800: alle Bereiche ohne Überlappung/Überlauf', async () => {
    const pr = await tour(
      W,
      'wand',
      PAGES.filter(([p]) => !p.startsWith('/einstellungen/daten') && p !== '/standort'),
    );
    const over = await W.locator('.rail').evaluate((el) => el.scrollHeight - el.clientHeight);
    if (over > 1) pr.push(`Leiste ${over} px zu hoch`);
    assert(pr.length === 0, pr.join('\n'));
  });
  await check('Wandtablet hochkant 800×1280', async () => {
    await W.setViewportSize({ width: 800, height: 1280 });
    const pr = await tour(W, 'wand-hoch', PAGES.slice(0, 9));
    await W.setViewportSize({ width: 1280, height: 800 });
    assert(pr.length === 0, pr.join('\n'));
  });
  await check('PC 1440 px', async () => {
    const ctx = await browser.newContext({ ...PC, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    const p = await ctx.newPage();
    await p.goto(BASE + '/');
    await p.locator('.field').first().waitFor();
    await p.locator('.field').nth(0).locator('input').fill('sam');
    await p.locator('.field').nth(1).locator('input').fill(c.PW_B);
    await p.getByRole('button', { name: 'Anmelden' }).click();
    await p.locator('.dash, .page-head').first().waitFor({ timeout: 10000 });
    const pr = await tour(p, 'pc', [...PAGES.slice(0, 12), ...PERSONAL.filter(([x]) => /chat|kalender|ki|daten|profil/.test(x)), PAGES[PAGES.length - 1]]);
    await ctx.close();
    assert(pr.length === 0, pr.join('\n'));
  });
  await check('Dunkelmodus (Handy)', async () => {
    await A.emulateMedia({ colorScheme: 'dark' });
    await A.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    const pr = await tour(A, 'handy-dunkel', [PAGES[0], PAGES[3], PAGES[8]]);
    await A.emulateMedia({ colorScheme: 'light' });
    assert(pr.length === 0, pr.join('\n'));
  });
}
