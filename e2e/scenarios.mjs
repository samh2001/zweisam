// Abnahmeszenarien §19 – echte Oberfläche an Handy und Wandtablet.
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, assert, shot, waitFor, api, calView } from './lib.mjs';
import { PRODUCTS, UNKNOWN_CODE } from './mock.mjs';

const KNOWN = Object.keys(PRODUCTS)[0]; // Hafermilch (Produktdatenbank)
const CAMERA = Object.keys(PRODUCTS)[1]; // Spaghetti (vor die Handykamera gehalten)

/** kurz warten, bis Abhaken übertragen ist */
async function calmTrip(p) {
  await p.waitForTimeout(600);
}

function isoToday(offset = 0) {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(d);
}

/** Assistent: nächster Schritt */
async function wizNext(sh) {
  await sh.locator('.wiz-foot').getByRole('button', { name: /^Weiter/ }).click();
}

async function go(page, p) {
  await page.goto(page.url().replace(/^(https?:\/\/[^/]+).*$/, '$1') + p);
  await page.waitForLoadState('domcontentloaded');
  await page.locator('.page-head, .auth-card, .dash, .welcome, h1').first().waitFor({ timeout: 10000 });
}

/** Am Wandtablet eine Person als „bedient gerade“ wählen */
async function actAs(W, name) {
  const btn = W.locator('.person-switch button', { hasText: name }).first();
  if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click();
}

async function enterPin(page, pin) {
  const dlg = page.locator('.pin-dots').first();
  await dlg.waitFor({ timeout: 5000 });
  for (const d of pin) await page.locator('.pinpad button', { hasText: new RegExp(`^${d}$`) }).first().click();
  const ok = page.getByRole('button', { name: 'Bestätigen' });
  if ((await ok.count()) && (await ok.isEnabled().catch(() => false))) await ok.click().catch(() => undefined);
}

async function shoppingItems(page) {
  const r = await api(page, 'GET', '/api/shopping');
  return r.json.items ?? r.json;
}

export async function runScenarios(c) {
  const { A, B, W, ids, field, mock, PW_A, PW_B } = c;

  console.log('\nEchtzeit & Einkauf');
  await check('Handy → Wand ohne Neuladen (Einkauf)', async () => {
    await go(W, '/einkauf');
    await go(A, '/einkauf');
    await A.getByLabel('Produkt hinzufügen').fill('Äpfel');
    await A.getByLabel('Produkt hinzufügen').press('Enter');
    await W.locator('.list-item', { hasText: 'Äpfel' }).waitFor({ timeout: 6000 });
  });

  await check('Wand → Handy ohne Neuladen (Aufgabe)', async () => {
    await go(B, '/aufgaben');
    await actAs(W, 'Alex');
    await go(W, '/aufgaben');
    await W.getByRole('button', { name: 'Neue Aufgabe' }).click();
    const sh = W.locator('.sheet').last();
    await sh.getByRole('textbox', { name: 'Titel' }).fill('Fenster putzen');
    for (let i = 0; i < 3; i++) await wizNext(sh);
    await sh.getByRole('button', { name: 'Aufgabe anlegen' }).click();
    await B.locator('.list-item', { hasText: 'Fenster putzen' }).waitFor({ timeout: 6000 });
  });

  await check('Scanner am Wandtablet, während anderer Bereich offen ist → genau einmal auf der Liste', async () => {
    await go(W, '/kalender');
    await W.keyboard.type(KNOWN, { delay: 8 });
    await W.keyboard.press('Enter');
    await W.locator('.scan-flash-card', { hasText: 'Hafermilch' }).waitFor({ timeout: 8000 });
    await shot(W, 'wand-scan-erkannt');
    // derselbe Code sofort noch einmal (Scanner prellt) → nicht doppelt
    await W.keyboard.type(KNOWN, { delay: 8 });
    await W.keyboard.press('Enter');
    await W.waitForTimeout(1200);
    const items = (await shoppingItems(A)).filter((i) => i.name.includes('Hafermilch') && i.status === 'open');
    assert(items.length === 1, `Hafermilch ${items.length}× offen`);
    assert((items[0].qty ?? 1) === 1, `Menge ${items[0].qty}`);
    assert(W.url().endsWith('/kalender'), 'Bereich gewechselt');
  });

  await check('Scanner stört Texteingabe nicht', async () => {
    await go(W, '/einkauf');
    const inp = W.getByLabel('Produkt hinzufügen');
    await inp.click();
    await inp.pressSequentially('Müll', { delay: 90 });
    await W.waitForTimeout(400); // realistische Pause zwischen Tippen und Scannen
    await W.keyboard.type(KNOWN, { delay: 8 });
    await W.keyboard.press('Enter');
    await W.waitForTimeout(600);
    const v = await inp.inputValue();
    assert(v === 'Müll', `Eingabefeld enthält „${v}“`);
    await inp.fill('');
  });

  await check('Unbekannter Barcode → zuordnen → beim nächsten Scan erkannt', async () => {
    await go(W, '/einkauf');
    await W.keyboard.type(UNKNOWN_CODE, { delay: 8 });
    await W.keyboard.press('Enter');
    const sheet = W.locator('.sheet', { hasText: UNKNOWN_CODE });
    await sheet.waitFor({ timeout: 8000 });
    await shot(W, 'wand-scan-unbekannt');
    await sheet.locator('input').first().fill('Spülmittel');
    await sheet.getByRole('button', { name: 'Merken + hinzufügen' }).click();
    await W.locator('.list-item', { hasText: 'Spülmittel' }).waitFor({ timeout: 6000 });
    // abhaken und erneut scannen → wird ohne Nachfrage erkannt
    const items = await shoppingItems(A);
    const sp = items.find((i) => i.name === 'Spülmittel');
    assert(sp, 'Spülmittel fehlt');
    await api(A, 'POST', `/api/shopping/${sp.id}/check`, { done: true });
    await W.waitForTimeout(2500); // Scanner-Prellschutz: gleicher Code innerhalb von 2 s zählt nicht
    await W.keyboard.type(UNKNOWN_CODE, { delay: 8 });
    await W.keyboard.press('Enter');
    await W.locator('.scan-flash-card', { hasText: 'Spülmittel' }).waitFor({ timeout: 8000 });
    const again = (await shoppingItems(A)).filter((i) => i.name === 'Spülmittel' && i.status === 'open');
    assert(again.length === 1, `Spülmittel ${again.length}× offen`);
  });

  await check('Handy-Kamera scannt dauerhaft – Produkt genau einmal', async () => {
    await go(B, '/einkauf');
    await B.getByRole('button', { name: 'Scannen' }).click();
    const res = B.locator('.scan-screen .ss-result', { hasText: 'Spaghetti' });
    await res.waitFor({ timeout: 20000 });
    await B.waitForTimeout(4000); // Code bleibt sichtbar → darf nicht erneut zählen
    await shot(B, 'handy-kamera-scan');
    const items = (await shoppingItems(B)).filter((i) => i.name.includes('Spaghetti') && i.status === 'open');
    assert(items.length === 1 && (items[0].qty ?? 1) === 1, `Spaghetti: ${JSON.stringify(items.map((i) => i.qty))}`);
    // Menge direkt im Ergebnisfeld erhöhen
    await res.getByRole('button', { name: 'Mehr' }).click();
    await waitFor(async () => (await shoppingItems(B)).find((i) => i.name.includes('Spaghetti') && i.status === 'open')?.qty === 2, { timeout: 5000, msg: 'Menge nicht 2' });
    await B.getByRole('button', { name: /^Fertig/ }).click();
    await B.locator('.scan-screen').waitFor({ state: 'detached', timeout: 4000 });
    assert(B.url().endsWith('/einkauf'), `Fertig hat die Seite verlassen: ${B.url()}`);
  });

  await check('Handy hakt ab → verschwindet zeitgleich aus offener Liste am Tablet', async () => {
    await go(W, '/einkauf');
    await go(B, '/einkauf');
    const rowW = W.locator('.list-item', { hasText: 'Äpfel' }).filter({ has: W.getByRole('checkbox', { name: 'Abhaken' }) });
    await rowW.waitFor();
    await B.locator('.list-item', { hasText: 'Äpfel' }).getByRole('checkbox', { name: 'Abhaken' }).click();
    await waitFor(async () => (await rowW.count()) === 0, { timeout: 5000, msg: 'Äpfel noch offen am Tablet' });
    await shot(W, 'wand-einkauf');
  });

  await check('Speichern im Hintergrund: Blatt sofort weg, neuer Name sofort da, bei Fehler alles wieder da, einmal nachgeladen', async () => {
    await go(B, '/einkauf');
    await B.getByLabel('Produkt hinzufügen').fill('Schnittlauch');
    await B.getByLabel('Produkt hinzufügen').press('Enter');
    await waitFor(async () => (await shoppingItems(B)).some((i) => i.name === 'Schnittlauch'), { msg: 'nicht angelegt' });
    await B.waitForTimeout(500);
    await B.getByText('Schnittlauch', { exact: true }).first().click();
    const name = B.locator('.sheet').getByLabel('Name', { exact: true });
    await name.fill('Schnittlauch frisch');
    let mode = 'fail';
    await B.route('**/api/shopping/*', async (r) => {
      if (r.request().method() !== 'PATCH') return r.continue();
      await new Promise((x) => setTimeout(x, 900));
      return mode === 'fail' ? r.fulfill({ status: 400, contentType: 'application/json', body: '{"message":"Test"}' }) : r.continue();
    });
    const save = B.locator('.sheet').getByRole('button', { name: 'Speichern' });
    await save.click();
    await B.locator('.sheet').waitFor({ state: 'hidden', timeout: 500 });
    await B.getByText('Schnittlauch frisch', { exact: true }).waitFor({ timeout: 500 });
    await B.locator('.sheet').waitFor({ state: 'visible', timeout: 3000 });
    assert((await name.inputValue()) === 'Schnittlauch frisch', 'Eingabe verloren');
    mode = 'ok';
    let loads = 0;
    const count = (r) => r.method() === 'GET' && new URL(r.url()).pathname === '/api/shopping' && loads++;
    B.on('request', count);
    await save.click();
    await B.locator('.sheet').waitFor({ state: 'detached', timeout: 4000 });
    await waitFor(async () => (await shoppingItems(B)).some((i) => i.name === 'Schnittlauch frisch'), { msg: 'nicht gespeichert' });
    await B.waitForTimeout(500);
    B.off('request', count);
    await B.unroute('**/api/shopping/*');
    // eine Abfrage kommt von der Prüfung selbst
    assert(loads <= 2, `${loads}× nachgeladen`);
    const it = (await shoppingItems(B)).find((i) => i.name === 'Schnittlauch frisch');
    await api(B, 'DELETE', `/api/shopping/${it.id}`);
  });

  await check('Einkauf: lange drücken → Menge, entfernen, rückgängig', async () => {
    await go(B, '/einkauf');
    await B.getByLabel('Produkt hinzufügen').fill('Butter');
    await B.getByLabel('Produkt hinzufügen').press('Enter');
    const row = B.locator('.list-item', { hasText: 'Butter' }).first();
    await row.waitFor();
    await B.waitForTimeout(400);
    // echter Finger: ~0,6 s halten (Touch über CDP)
    const cdp = await B.context().newCDPSession(B);
    const bb = await row.locator('.grow').boundingBox();
    const pt = { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
    await B.waitForTimeout(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    const menu = B.locator('.item-menu');
    await menu.waitFor({ timeout: 3000 });
    assert((await B.locator('.sheet').count()) === 0, 'langes Drücken hat zusätzlich das Bearbeiten-Blatt geöffnet');
    await menu.getByRole('button', { name: 'Mehr' }).click();
    await menu.getByRole('button', { name: 'Mehr' }).click();
    await waitFor(async () => (await shoppingItems(B)).find((i) => i.name === 'Butter')?.qty === 3, { timeout: 5000, msg: 'Menge nicht 3' });
    await shot(B, 'handy-einkauf-menue');
    await menu.getByRole('menuitem', { name: 'Entfernen' }).click();
    await waitFor(async () => !(await shoppingItems(B)).some((i) => i.name === 'Butter'), { timeout: 5000, msg: 'Butter noch auf der Liste' });
    await B.getByRole('button', { name: 'Rückgängig' }).first().click();
    await waitFor(async () => (await shoppingItems(B)).some((i) => i.name === 'Butter'), { timeout: 5000, msg: 'Rückgängig hat nicht geklappt' });
    // Rechtsklick (PC) öffnet dasselbe Menü
    await B.locator('.list-item', { hasText: 'Butter' }).first().click({ button: 'right' });
    await menu.waitFor({ timeout: 3000 });
    await B.keyboard.press('Escape');
  });

  console.log('\nAufgaben');
  await check('Wiederkehrende Aufgabe zuweisen, abhaken, neu bereitstellen', async () => {
    await go(A, '/aufgaben');
    await A.getByRole('button', { name: 'Neue Aufgabe' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('textbox', { name: 'Titel' }).fill('Blumen gießen');
    await shot(A, 'handy-assistent-aufgabe');
    await wizNext(sh);
    await sh.locator('.wiz-body').getByRole('button', { name: /Sam/ }).click();
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Wöchentl.' }).click();
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Aufgabe anlegen' }).click();
    await sh.waitFor({ state: 'detached' });
    await go(B, '/aufgaben');
    const row = B.locator('.list-item', { hasText: 'Blumen gießen' });
    await row.waitFor();
    await row.getByRole('checkbox', { name: 'Erledigen' }).click();
    await B.locator('.sheet', { hasText: 'Erledigt?' }).getByRole('button', { name: 'Abhaken', exact: true }).click();
    const t = await waitFor(
      async () => {
        const list = (await api(B, 'GET', '/api/tasks')).json;
        const all = Array.isArray(list) ? list : list.items;
        const open = all.filter((x) => x.title === 'Blumen gießen' && x.status === 'open');
        return open.length === 1 && open[0].dueDate > isoToday() ? open[0] : null;
      },
      { msg: 'keine neue Fälligkeit' },
    );
    assert(t.dueDate === isoToday(7), `nächste Fälligkeit ${t.dueDate}, erwartet ${isoToday(7)}`);
    assert(t.assignee === ids.b || t.assignees?.includes?.(ids.b) || t.assignedTo === ids.b, `zuständig: ${JSON.stringify(t.assignee ?? t.assignees ?? t.assignedTo)}`);
    const hist = (await api(B, 'GET', '/api/tasks-history')).json;
    assert(JSON.stringify(hist).includes('Blumen gießen'), 'Verlauf fehlt');
  });

  await check('Private Aufgabe ist für die andere Person unsichtbar', async () => {
    await go(A, '/aufgaben');
    await A.getByRole('button', { name: 'Neue Aufgabe' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('textbox', { name: 'Titel' }).fill('Geschenk für Sam besorgen');
    await wizNext(sh);
    await sh.getByRole('switch', { name: /Privat/ }).click();
    await wizNext(sh);
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Aufgabe anlegen' }).click();
    await sh.waitFor({ state: 'detached' });
    await A.locator('.list-item', { hasText: 'Geschenk für Sam' }).waitFor();
    const list = (await api(B, 'GET', '/api/tasks')).json;
    assert(!JSON.stringify(list).includes('Geschenk'), 'B sieht private Aufgabe');
    await go(B, '/aufgaben');
    assert((await B.getByText('Geschenk für Sam').count()) === 0, 'B sieht private Aufgabe in der Oberfläche');
    await go(W, '/aufgaben');
    assert((await W.getByText('Geschenk für Sam').count()) === 0, 'Wand zeigt private Aufgabe');
  });

  await check('Aufgabe im Chat teilen: Vorschau, Nachricht dazu, erst dann senden', async () => {
    await api(A, 'POST', '/api/tasks', { title: 'Fahrrad flicken', assignee: ids.b });
    await go(A, '/aufgaben');
    await A.locator('.list-item', { hasText: 'Fahrrad flicken' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('button', { name: 'Im Chat teilen' }).click();
    const share = A.locator('.sheet', { hasText: 'Nachricht dazu' });
    await share.locator('.ref-card', { hasText: 'Fahrrad flicken' }).waitFor({ timeout: 6000 });
    await share.getByRole('textbox', { name: /Nachricht dazu/ }).fill('Bis Sonntag?');
    await shot(A, 'handy-teilen');
    const before = (await api(B, 'GET', '/api/chat')).json.messages.length;
    await share.getByRole('button', { name: 'An Sam senden' }).click();
    await share.waitFor({ state: 'detached' });
    const msgs = await waitFor(async () => {
      const m = (await api(B, 'GET', '/api/chat')).json.messages;
      return m.length > before ? m : null;
    }, { msg: 'nicht im Chat' });
    const last = msgs[msgs.length - 1];
    assert(last.kind === 'ref' && last.ref?.title === 'Fahrrad flicken' && last.text === 'Bis Sonntag?', `geteilt: ${JSON.stringify(last).slice(0, 200)}`);
    await sh.getByRole('button', { name: 'Schließen' }).click();
  });

  await check('Aufgabe ablehnen → geht mit Grund an Alex zurück', async () => {
    const t = (await api(A, 'POST', '/api/tasks', { title: 'Reifen wechseln', assignee: ids.b })).json;
    await go(B, '/aufgaben');
    await B.locator('.list-item', { hasText: 'Reifen wechseln' }).click();
    const sh = B.locator('.sheet').last();
    await sh.getByRole('button', { name: 'Aufgabe ablehnen' }).click();
    const dec = B.getByRole('dialog', { name: 'Aufgabe ablehnen' });
    await dec.getByRole('button', { name: 'Keine Zeit' }).click();
    await dec.getByRole('button', { name: 'Ablehnen', exact: true }).click();
    await dec.waitFor({ state: 'detached' });
    await go(A, '/aufgaben');
    await A.locator('.list-item', { hasText: 'Reifen wechseln' }).getByText(/abgelehnt von Sam/).waitFor({ timeout: 6000 });
    const r = (await api(A, 'GET', `/api/tasks/${t.id}`)).json?.task;
    assert(r.assignee === ids.a && r.declined?.reason === 'Keine Zeit', `nach Ablehnen ${JSON.stringify({ a: r.assignee, d: r.declined })}`);
    await shot(A, 'handy-aufgabe-abgelehnt');
  });

  console.log('\nGute Nudel Board');
  await check('Stern vom Handy → Animation und Historie am Wandtablet', async () => {
    await go(W, '/');
    await go(B, '/sterne');
    await B.getByRole('button', { name: 'Stern geben' }).first().click();
    const sh = B.locator('.sheet').last();
    await sh.getByPlaceholder('Oder eigener Grund').fill('Fahrrad repariert');
    await sh.getByRole('button', { name: 'Stern geben' }).click();
    await W.locator('.celebrate-pop').first().waitFor({ timeout: 6000 });
    await shot(W, 'wand-stern-animation');
    await go(W, '/sterne');
    await W.locator('.nb-star').first().waitFor({ timeout: 6000 });
    await W.waitForTimeout(900);
    await W.locator('.nb-star').first().click();
    await W.locator('.nb-tip').getByText('Fahrrad repariert').waitFor({ timeout: 6000 });
    await shot(W, 'wand-sterne');
  });

  await check('Stern abkratzen (Schaufel) und wieder aufkleben', async () => {
    await go(B, '/sterne');
    await B.getByRole('button', { name: 'Stern abkratzen' }).click();
    await B.locator('.nb-board.scraping .nb-star').first().click({ force: true });
    await B.locator('.nb-shovel').waitFor({ timeout: 3000 });
    await waitFor(async () => (await api(B, 'GET', '/api/stars')).json.stars.some((x) => x.revokedAt), { msg: 'Stern nicht abgekratzt' });
    await B.getByRole('button', { name: 'Rückgängig' }).click();
    await waitFor(async () => (await api(B, 'GET', '/api/stars')).json.stars.every((x) => !x.revokedAt), { msg: 'Stern nicht wieder aufgeklebt' });
    await B.locator('.nb-star').first().waitFor({ timeout: 6000 });
  });

  await check('Stern lange drücken → Bearbeiten; Zwischenziel als Linie auf dem Board', async () => {
    const r = await api(A, 'PATCH', '/api/settings/household', { stars: { milestones: [{ at: 1, label: 'Ein Kuss' }, { at: 5, label: 'Kino nach Wahl' }], milestoneScope: 'total' } });
    assert(r.status === 200, `Zwischenziele ${r.status}`);
    await go(B, '/sterne');
    await B.locator('.nb-star').first().click({ button: 'right' });
    await B.getByRole('menuitem', { name: 'Bearbeiten' }).click();
    const sh = B.locator('.sheet').last();
    await sh.getByPlaceholder('Oder eigener Grund').fill('Fahrrad geflickt');
    await sh.getByRole('button', { name: 'Speichern' }).click();
    await waitFor(async () => (await api(B, 'GET', '/api/stars')).json.stars.some((x) => x.reason === 'Fahrrad geflickt'), { msg: 'Stern nicht geändert' });
    await B.locator('.nb-mark', { hasText: '1' }).first().waitFor({ timeout: 5000 });
    await B.locator('.nb-next', { hasText: 'Kino nach Wahl' }).first().waitFor({ timeout: 5000 });
    await shot(B, 'handy-sterne-zwischenziel');
  });

  console.log('\nChat');
  await check('Chat: Nachricht kommt sofort an, Reaktion, Wandtablet ohne Chat', async () => {
    await go(A, '/chat');
    await go(B, '/chat');
    await A.getByLabel('Nachricht', { exact: true }).fill('Hallo Sam 👋 Kino heute?');
    await A.getByRole('button', { name: 'Senden' }).click();
    const got = B.locator('.msg.theirs', { hasText: 'Kino heute?' });
    await got.waitFor({ timeout: 6000 });
    await got.locator('.bubble').click({ button: 'right' });
    await B.getByRole('button', { name: 'Reaktion ❤️' }).click();
    await A.locator('.msg.mine .msg-reacts', { hasText: '❤️' }).waitFor({ timeout: 6000 });
    await B.getByLabel('Nachricht', { exact: true }).fill('Ja! 🎬');
    await B.getByRole('button', { name: 'Senden' }).click();
    await A.locator('.msg.theirs', { hasText: 'Ja!' }).waitFor({ timeout: 6000 });
    await go(W, '/');
    assert((await W.locator('.rail a', { hasText: 'Chat' }).count()) === 0, 'Wand zeigt Chat');
  });

  await check('Chat: Zeichnung malen (Farbe, Rückgängig) und senden', async () => {
    await go(A, '/chat');
    await A.getByRole('button', { name: 'Anhängen' }).click();
    await A.getByRole('menuitem', { name: 'Zeichnen' }).click();
    const cv = A.locator('.draw-live');
    await cv.waitFor();
    const b = await cv.boundingBox();
    const stroke = async (pts) => {
      await A.mouse.move(b.x + pts[0][0], b.y + pts[0][1]);
      await A.mouse.down();
      for (const [x, y] of pts.slice(1)) await A.mouse.move(b.x + x, b.y + y, { steps: 4 });
      await A.mouse.up();
    };
    await stroke([[60, 120], [120, 80], [180, 120], [120, 200], [60, 120]]);
    await A.getByRole('radio', { name: 'Farbe #1e88e5' }).click();
    await stroke([[200, 220], [260, 160], [320, 240]]);
    await A.getByRole('button', { name: 'Rückgängig' }).click();
    await A.getByRole('button', { name: 'Wiederholen' }).click();
    await A.getByRole('button', { name: 'Sticker' }).click();
    await A.getByRole('button', { name: 'Sticker ❤️' }).click();
    await A.mouse.click(b.x + 120, b.y + 140);
    await shot(A, 'handy-zeichnen');
    await A.locator('.draw-send').click();
    await B.locator('.msg.theirs .bubble.drawing img').last().waitFor({ timeout: 10000 });
    await waitFor(async () => B.locator('.msg.theirs .bubble.drawing img').last().evaluate((i) => i.complete && i.naturalWidth > 100), { msg: 'Zeichnung lädt nicht' });
  });

  await check('Chat: Bild aus der Galerie senden', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAHklEQVR4nGP8z8DAQApgIkn1qIZRDaMaRjUMKw0ANGQBH2V6OlYAAAAASUVORK5CYII=',
      'base64',
    );
    const chooser = A.waitForEvent('filechooser');
    await A.getByRole('button', { name: 'Anhängen' }).click();
    await A.getByRole('menuitem', { name: 'Fotos & Videos' }).click();
    await (await chooser).setFiles({ name: 'foto.png', mimeType: 'image/png', buffer: png });
    await B.locator('.msg.theirs .bubble.media:not(.drawing) img').last().waitFor({ timeout: 10000 });
    await shot(B, 'handy-chat');
  });

  await check('Chat: Ja/Nein-Abstimmung, Verweis auf Aufgabe im Chat erledigen', async () => {
    await go(A, '/chat');
    await A.getByRole('button', { name: 'Anhängen' }).click();
    await A.getByRole('menuitem', { name: 'Abstimmung' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('textbox', { name: 'Frage' }).fill('Pizza heute?');
    await sh.getByRole('button', { name: 'Abstimmung senden' }).click();
    await sh.waitFor({ state: 'detached' });
    const poll = B.getByRole('group', { name: 'Abstimmung: Pizza heute?' });
    await poll.waitFor({ timeout: 6000 });
    await poll.getByRole('button', { name: 'Ja' }).click();
    await A.getByRole('group', { name: 'Abstimmung: Pizza heute?' }).getByText('1 Stimme').waitFor({ timeout: 6000 });
    const t = (await api(A, 'POST', '/api/tasks', { title: 'Keller aufräumen', assignee: ids.b })).json;
    await A.getByRole('button', { name: 'Anhängen' }).click();
    await A.getByRole('menuitem', { name: 'Aufgabe' }).click();
    const pk = A.locator('.sheet').last();
    await pk.getByRole('button', { name: /Keller aufräumen/ }).click();
    // Verweis hängt über dem Eingabefeld – erst mit Nachricht senden
    await A.locator('.compose-ref', { hasText: 'Keller aufräumen' }).waitFor();
    await A.getByLabel('Nachricht', { exact: true }).fill('Schaffst du das heute?');
    await A.getByRole('button', { name: 'Senden' }).click();
    const card = B.locator('.ref-card', { hasText: 'Keller aufräumen' });
    await card.waitFor({ timeout: 6000 });
    await B.locator('.msg.theirs .caption', { hasText: 'Schaffst du das heute?' }).waitFor({ timeout: 6000 });
    await shot(B, 'handy-chat-abstimmung');
    await card.getByRole('button', { name: 'Erledigt' }).click();
    await B.locator('.sheet', { hasText: 'Erledigt?' }).getByRole('button', { name: 'Abhaken', exact: true }).click();
    await A.locator('.ref-card.state-done', { hasText: 'Keller aufräumen' }).waitFor({ timeout: 6000 });
    const done = (await api(B, 'GET', `/api/tasks/${t.id}`)).json?.task;
    assert(done?.status === 'done', `Aufgabe ${done?.status}`);
  });

  await check('Einkaufszettel im Chat teilen, darauf antworten; Chat startet bei der letzten Nachricht', async () => {
    for (let i = 0; i < 25; i++) await api(A, 'POST', '/api/chat', { id: `e2e-viel-${String(i).padStart(2, '0')}xx`, kind: 'text', text: `Zeile ${i} ` + 'bla '.repeat(8) });
    await api(A, 'POST', '/api/shopping', { name: 'Kaffeebohnen' });
    await go(A, '/einkauf');
    await A.locator('.page-head').getByRole('button', { name: 'Mehr' }).click();
    await A.getByRole('menuitem', { name: 'Im Chat teilen' }).click();
    const share = A.locator('.sheet', { hasText: 'Nachricht dazu' });
    await share.locator('.ref-card', { hasText: 'Einkaufszettel' }).waitFor({ timeout: 6000 });
    await share.getByRole('textbox', { name: /Nachricht dazu/ }).fill('Fehlt noch was?');
    await share.getByRole('button', { name: 'An Sam senden' }).click();
    await share.waitFor({ state: 'detached' });
    // Sam kommt über die untere Leiste (mit gespeicherten Daten) in den Chat → steht unten
    await go(B, '/einkauf');
    await B.locator('.bottom-nav').getByRole('link', { name: 'Chat' }).click();
    const card = B.locator('.msg.theirs', { hasText: 'Fehlt noch was?' });
    await card.locator('.ref-card', { hasText: 'Einkaufszettel' }).waitFor({ timeout: 6000 });
    await waitFor(async () => B.evaluate(() => {
      const el = document.querySelector('.chat-list');
      return el && el.scrollHeight > el.clientHeight + 200 && el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    }), { msg: 'Chat steht nicht unten' });
    await card.locator('.bubble').click({ button: 'right' });
    await B.getByRole('menuitem', { name: 'Antworten' }).click();
    await B.locator('.compose-ctx', { hasText: 'Einkaufszettel' }).waitFor();
    await B.getByLabel('Nachricht', { exact: true }).fill('Kaffee!');
    await B.getByRole('button', { name: 'Senden' }).click();
    await B.locator('.msg.mine', { hasText: 'Kaffee!' }).locator('.quote', { hasText: 'Einkaufszettel' }).waitFor({ timeout: 6000 });
    await shot(B, 'handy-chat-einkaufszettel');
    const msgs = (await api(A, 'GET', '/api/chat')).json.messages;
    const ref = msgs.find((m) => m.kind === 'ref' && m.ref?.type === 'list');
    const re = msgs[msgs.length - 1];
    assert(ref && re.replyTo === ref.id && re.text === 'Kaffee!', `Antwort ${JSON.stringify(re).slice(0, 160)}`);
    assert(/offen/.test(ref.ref.sub ?? ''), `Zettel ${ref.ref.sub}`);
  });

  console.log('\nBedienung');
  await check('Blatt am Griff nach unten wischen schließt es (kurzes Ziehen federt zurück)', async () => {
    await go(B, '/');
    await B.getByRole('button', { name: 'Mehr' }).click();
    const sheet = B.locator('.sheet').last();
    await sheet.waitFor();
    const cdp = await B.context().newCDPSession(B);
    const grip = await B.locator('.sheet-grip').last().boundingBox();
    const x = grip.x + grip.width / 2;
    const y0 = grip.y + grip.height / 2;
    const drag = async (dist) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + (dist * i) / 8 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await B.waitForTimeout(350);
    await drag(40);
    await B.waitForTimeout(500);
    assert(await sheet.isVisible(), 'kurzes Ziehen hat das Blatt geschlossen');
    await drag(260);
    await sheet.waitFor({ state: 'detached', timeout: 3000 });
    await cdp.detach();
  });

  console.log('\nHaushaltsbüro');
  let caseId;
  await check('Reparaturauftrag mit Foto einreichen, zuweisen, erinnern, erledigen', async () => {
    const img = path.join(os.tmpdir(), 'zweisam-e2e-foto.png');
    fs.writeFileSync(img, await A.screenshot({ clip: { x: 0, y: 0, width: 300, height: 200 } }));
    await go(A, '/buero');
    await A.getByRole('button', { name: /Neu|Neuer Vorgang|Einreichen/ }).first().click();
    await A.locator('.sheet, .dialog').last().getByText('Reparaturauftrag').first().click();
    const sh = A.locator('.sheet').last();
    await sh.locator('.field', { hasText: 'Gegenstand' }).locator('input').fill('Wasserhahn Küche');
    await sh.locator('.field', { hasText: 'Defekt' }).locator('textarea').fill('Tropft seit gestern');
    await sh.locator('input[type=file]').first().setInputFiles(img);
    await sh.locator('img').first().waitFor({ timeout: 8000 });
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Einreichen' }).click();
    await A.waitForURL(/\/buero\/[0-9a-f-]{36}/, { timeout: 8000 });
    caseId = A.url().split('/').pop();
    const cs = (await api(B, 'GET', `/api/cases/${caseId}`)).json.case;
    assert(cs.assignee === ids.b || cs.assignees?.includes?.(ids.b), `zuständig ${JSON.stringify(cs.assignee ?? cs.assignees)}`);
    assert(JSON.stringify(cs.data).includes('Wasserhahn'), 'Daten fehlen');
    assert(cs.reminder?.enabled !== false, 'Erinnerung aus');
    await shot(A, 'handy-vorgang');
    // Sam erledigt
    await go(B, `/buero/${caseId}`);
    await B.getByRole('button', { name: 'Erledigt', exact: true }).click();
    await B.locator('.sheet').last().getByRole('button', { name: /Stempeln: REPARIERT/ }).click();
    await B.getByText('REPARIERT').first().waitFor({ timeout: 6000 });
    await shot(B, 'handy-vorgang-erledigt');
    const after = (await api(B, 'GET', `/api/cases/${caseId}`)).json.case;
    assert(after.statusKind === 'closed', `nicht geschlossen: ${after.status}`);
    assert(!after.reminder?.nextAt, `weitere Erinnerung geplant: ${after.reminder?.nextAt}`);
  });

  await check('Eigenes Formular ohne Programmierung erstellen und benutzen', async () => {
    await go(A, '/buero/formulare/neu');
    await A.getByPlaceholder('Name, z. B. Urlaubsantrag').fill('Pflanzenpflege');
    await A.getByRole('button', { name: 'Feld hinzufügen' }).click();
    await A.getByPlaceholder('Beschriftung').last().fill('Welche Pflanze?');
    await A.getByRole('button', { name: 'Speichern' }).first().click();
    await A.waitForURL((u) => !u.pathname.endsWith('/neu'), { timeout: 8000 });
    await go(B, '/buero');
    await B.getByRole('button', { name: /Neu|Neuer Vorgang|Einreichen/ }).first().click();
    await B.locator('.sheet, .dialog').last().getByText('Pflanzenpflege').first().click();
    const sh = B.locator('.sheet').last();
    await sh.locator('.field', { hasText: 'Betreff' }).locator('input').fill('Pflanzen gießen im Urlaub');
    await sh.locator('.field', { hasText: 'Welche Pflanze?' }).locator('input').fill('Monstera');
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Einreichen' }).click();
    await B.waitForURL(/\/buero\/[0-9a-f-]{36}/, { timeout: 8000 });
    await B.getByText('Monstera').first().waitFor();
    await shot(B, 'handy-eigenes-formular');
  });

  console.log('\nFinanzen');
  await check('Kassenzettel fotografieren → erkennen → korrigieren → aufteilen → archivieren; 60/20/40 → Sam schuldet 40 €, nach Ausgleich 0', async () => {
    const receipt = path.join(os.tmpdir(), 'zweisam-e2e-beleg.png');
    const dmy = isoToday().split('-').reverse().join('.');
    const png = await A.evaluate(async (dateText) => {
      const lines = ['TESTMARKT', 'Musterstrasse 1', `Datum ${dateText}`, '', 'Kaffeebohnen       18,90', 'Olivenoel          12,50', 'Waschmittel        15,99', 'Hafermilch          2,49', 'Kaese              10,12', '', 'SUMME EUR          60,00', 'BAR                60,00'];
      const cv = document.createElement('canvas');
      cv.width = 760;
      cv.height = 70 + lines.length * 46;
      const g = cv.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, cv.width, cv.height);
      g.fillStyle = '#111';
      g.font = '34px monospace';
      lines.forEach((l, i) => g.fillText(l, 40, 60 + i * 46));
      return cv.toDataURL('image/png');
    }, dmy);
    fs.writeFileSync(receipt, Buffer.from(png.split(',')[1], 'base64'));
    await go(A, '/finanzen');
    const chooser = A.waitForEvent('filechooser');
    await A.getByRole('button', { name: 'Buchen' }).click();
    await A.getByRole('menuitem', { name: 'Beleg fotografieren' }).click();
    await (await chooser).setFiles(receipt);
    const sh = A.locator('.sheet', { hasText: 'Beleg prüfen' });
    await sh.waitFor({ timeout: 10000 });
    await sh.getByText(/Lokal erkannt|nicht erkannt|Erkannt/).first().waitFor({ timeout: 90000 });
    await shot(A, 'handy-beleg-erkannt');
    const totalInput = sh.locator('.field', { hasText: 'Summe' }).locator('input');
    const recognized = await totalInput.inputValue();
    // korrigieren: Händlername und (falls nötig) Summe
    await sh.locator('.field', { hasText: 'Händler' }).locator('input').fill('Testmarkt');
    if (recognized.replace(/\s|€/g, '') !== '60,00') await totalInput.fill('60,00');
    await sh.getByRole('button', { name: 'Weiter zur Buchung' }).click();
    const tx = A.locator('.sheet').last();
    await wizNext(tx);
    await wizNext(tx);
    await tx.getByRole('button', { name: '€', exact: true }).click();
    const alexAmt = tx.locator('.field', { hasText: /^Alex/ }).locator('input');
    const samAmt = tx.locator('.field', { hasText: /^Sam/ }).locator('input');
    await alexAmt.fill('20,00');
    await samAmt.fill('40,00');
    await samAmt.blur();
    await wizNext(tx);
    await tx.getByRole('button', { name: 'Ausgabe speichern' }).click();
    await tx.waitFor({ state: 'detached', timeout: 8000 });
    await go(A, '/finanzen');
    await A.locator('.fin-hero').waitFor({ timeout: 6000 });
    const card = A.locator('.fin-settle');
    await card.getByText(/Sam\s*→\s*Alex/).waitFor({ timeout: 6000 });
    const amount = await card.locator('b').innerText();
    assert(/^40,00\s€$/.test(amount.trim()), `Saldo „${amount}“`);
    await A.locator('.fin-hero-cols').getByText(/60,00\s€/).first().waitFor({ timeout: 6000 });
    const bal = (await api(A, 'GET', '/api/finance/balance')).json;
    assert(bal.owes?.amount === 4000 && bal.owes.from === ids.b && bal.owes.to === ids.a, `API-Saldo ${JSON.stringify(bal.owes)}`);
    await shot(A, 'handy-finanzen-saldo');
    // Ausgleich
    await card.click();
    await A.locator('.sheet').last().getByRole('button', { name: /Sam zahlt 40,00\s€ an Alex/ }).click();
    await card.waitFor({ state: 'detached', timeout: 6000 });
    const bal2 = (await api(A, 'GET', '/api/finance/balance')).json;
    assert(!bal2.owes || bal2.owes.amount === 0, `nach Ausgleich ${JSON.stringify(bal2.owes)}`);
    const an = (await api(A, 'GET', `/api/finance/analysis?period=month&at=${isoToday().slice(0, 7)}`)).json;
    assert(an.expense === 6000, `Haushaltsausgabe ${an.expense} statt 6000 (Ausgleich darf nicht zählen)`);
    const rc = (await api(A, 'GET', '/api/finance/receipts')).json;
    const list = Array.isArray(rc) ? rc : rc.items;
    assert(list.some((r) => r.status === 'booked'), 'Beleg nicht als gebucht archiviert');
    await shot(A, 'handy-finanzen-quitt');
  });

  await check('Finanzbeträge am Wandtablet verborgen, mit PIN sichtbar', async () => {
    await go(W, '/finanzen');
    await W.getByRole('button', { name: 'Mit PIN anzeigen' }).waitFor({ timeout: 6000 });
    assert((await W.getByText(/60,00\s€/).count()) === 0, 'Betrag sichtbar ohne PIN');
    const sum = await api(W, 'GET', '/api/finance/summary');
    assert(sum.json?.hidden === true || sum.status === 403, `Wand-API zeigt Beträge: ${sum.status}`);
    await shot(W, 'wand-finanzen-gesperrt');
    await W.getByRole('button', { name: 'Mit PIN anzeigen' }).click();
    const sheet = W.locator('.sheet').last();
    await sheet.waitFor();
    if (await sheet.getByText('Wer bist du?').count()) await sheet.getByRole('button', { name: /Alex/ }).click();
    await enterPin(W, '1357');
    await W.locator('.fin-hero').waitFor({ timeout: 6000 });
    await W.locator('.fin-hero-cols').getByText(/60,00\s€/).first().waitFor({ timeout: 6000 });
  });

  console.log('\nKalender (Google)');
  await check('Beide Google-Kalender verbinden, gemeinsam anzeigen, gemeinsamer Termin nur einmal', async () => {
    const D = isoToday(3);
    mock.state.events['alex@zweisam.example'] = [
      { id: 'a1', etag: '"1"', iCalUID: 'hochzeit@zweisam.example', summary: 'Hochzeit Lisa', start: { dateTime: `${D}T14:00:00+01:00` }, end: { dateTime: `${D}T20:00:00+01:00` } },
      { id: 'a2', etag: '"1"', iCalUID: 'zahn@zweisam.example', summary: 'Zahnarzt', start: { dateTime: `${isoToday(1)}T08:30:00+01:00` }, end: { dateTime: `${isoToday(1)}T09:00:00+01:00` } },
    ];
    mock.state.events['sam@zweisam.example'] = [
      { id: 's1', etag: '"1"', iCalUID: 'hochzeit@zweisam.example', summary: 'Hochzeit Lisa', start: { dateTime: `${D}T14:00:00+01:00` }, end: { dateTime: `${D}T20:00:00+01:00` } },
      { id: 's2', etag: '"1"', iCalUID: 'kicker@zweisam.example', summary: 'Kicker-Abend', start: { dateTime: `${isoToday(2)}T19:00:00+01:00` }, end: { dateTime: `${isoToday(2)}T21:00:00+01:00` } },
      { id: 's3', etag: '"1"', iCalUID: 'arzt@zweisam.example', summary: 'Hautarzt', visibility: 'private', start: { dateTime: `${isoToday(2)}T09:00:00+01:00` }, end: { dateTime: `${isoToday(2)}T09:30:00+01:00` } },
    ];
    for (const [p, who] of [
      [A, 'alex'],
      [B, 'sam'],
    ]) {
      await go(p, '/einstellungen/kalender');
      await p.getByRole('button', { name: 'Mit Google verbinden' }).click();
      await p.getByText(`${who}@zweisam.example`).click();
      await p.waitForURL(/\/einstellungen\/kalender/, { timeout: 10000 });
      await p.getByText(`${who}@zweisam.example`).first().waitFor({ timeout: 10000 });
    }
    await shot(A, 'handy-kalender-verbunden');
    await go(W, '/kalender');
    await calView(W, 'Liste');
    await W.getByText('Kicker-Abend').first().waitFor({ timeout: 10000 });
    await W.getByText('Zahnarzt').first().waitFor();
    const n = await W.getByText('Hochzeit Lisa').count();
    assert(n === 1, `Hochzeit ${n}× angezeigt`);
    assert((await W.getByText('Hautarzt').count()) === 0, 'privater Termin mit Titel sichtbar');
    await W.getByText('Beschäftigt').first().waitFor();
    await shot(W, 'wand-kalender-agenda');
  });

  await check('Termin in der App anlegen, ändern, löschen → in Google übernommen; externe Änderung übernommen', async () => {
    await go(A, '/kalender');
    await A.getByRole('button', { name: 'Neuer Termin' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('textbox', { name: 'Titel' }).fill('Elternabend');
    const calChip = sh.locator('.field', { hasText: 'Kalender' }).getByRole('button', { name: 'Alex' });
    if (await calChip.count()) await calChip.click();
    await wizNext(sh);
    await sh.locator('.field', { hasText: 'Beginn' }).locator('input[type=date]').fill(isoToday(4));
    await sh.locator('.field', { hasText: 'Beginn' }).locator('input[type=time]').fill('19:00');
    await shot(A, 'handy-assistent-termin');
    await wizNext(sh);
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Termin anlegen' }).click();
    await waitFor(() => mock.state.writes.some((w) => w.startsWith('POST alex@zweisam.example Elternabend')), { msg: 'nicht in Google angelegt' });
    // ändern
    await go(A, '/kalender');
    await calView(A, 'Liste');
    await A.getByText('Elternabend').first().click();
    await A.locator('.sheet').last().getByRole('button', { name: 'Bearbeiten' }).click();
    const ed = A.locator('.sheet').last();
    await ed.getByRole('textbox', { name: 'Titel' }).fill('Elternabend Klasse 3');
    await ed.getByRole('button', { name: 'Speichern' }).click();
    await waitFor(() => mock.state.writes.some((w) => w.startsWith('PATCH alex@zweisam.example') && w.endsWith('Elternabend Klasse 3')), { msg: 'Änderung nicht in Google' });
    // extern geändert (z. B. am Rechner in Google Kalender)
    const ext = mock.state.events['sam@zweisam.example'].find((e) => e.id === 's2');
    ext.summary = 'Kicker-Abend (verschoben)';
    ext.etag = '"2"';
    ext.start = { dateTime: `${isoToday(5)}T19:00:00+01:00` };
    ext.end = { dateTime: `${isoToday(5)}T21:00:00+01:00` };
    await api(B, 'POST', '/api/google/sync', {});
    await go(W, '/kalender');
    await calView(W, 'Liste');
    await W.getByText('Kicker-Abend (verschoben)').first().waitFor({ timeout: 8000 });
    // löschen
    await go(A, '/kalender');
    await calView(A, 'Liste');
    await A.getByText('Elternabend Klasse 3').first().click();
    await A.locator('.sheet').last().getByRole('button', { name: 'Löschen' }).click();
    await A.locator('.sheet', { hasText: 'Termin löschen?' }).getByRole('button', { name: 'Löschen' }).click();
    await waitFor(() => mock.state.writes.some((w) => w.startsWith('DELETE alex@zweisam.example')), { msg: 'Löschung nicht in Google' });
    await W.getByText('Elternabend Klasse 3').first().waitFor({ state: 'detached', timeout: 8000 }).catch(() => undefined);
    assert((await W.getByText('Elternabend Klasse 3').count()) === 0, 'gelöschter Termin noch am Tablet');
  });

  console.log('\nMüll');
  await check('Müllintervall + Sondertermin → richtige nächste Abholungen', async () => {
    const types = (await api(A, 'GET', '/api/waste')).json;
    let type = types.types?.find((t) => /Rest/.test(t.name));
    if (!type) {
      const r = await api(A, 'POST', '/api/waste/types', { name: 'Restmüll', color: '#5b6770', icon: 'trash-2' });
      type = r.json;
    }
    const start = isoToday(1);
    const sch = await api(A, 'POST', '/api/waste/schedules', { typeId: type.id, rule: { freq: 'week', interval: 2, start }, start, holidayShift: false });
    assert(sch.status === 200, `Intervall ${sch.status} ${JSON.stringify(sch.json)}`);
    // Sondertermin: zweite Abholung um einen Tag verschoben
    const moved = await api(A, 'POST', '/api/waste/exceptions', { typeId: type.id, date: isoToday(15), kind: 'move', to: isoToday(16) });
    assert(moved.status === 200, `Sondertermin ${moved.status} ${JSON.stringify(moved.json)}`);
    await go(A, '/muell');
    await shot(A, 'handy-muell');
    const w = (await api(A, 'GET', '/api/waste')).json;
    const dates = (w.pickups ?? w.upcoming ?? []).filter((p) => p.typeId === type.id).map((p) => p.date);
    assert(dates.includes(start), `erste Abholung fehlt: ${dates.slice(0, 4)}`);
    assert(!dates.includes(isoToday(15)) && dates.includes(isoToday(16)), `Sondertermin falsch: ${dates.slice(0, 4)}`);
    assert(dates.includes(isoToday(29)), `Intervall falsch: ${dates.slice(0, 4)}`);
  });

  console.log('\nBenachrichtigungen');
  await check('WhatsApp: Testnachricht ehrlich, fehlende Berechtigung korrekt angezeigt', async () => {
    await go(B, '/einstellungen/benachrichtigungen');
    await B.locator('.card', { hasText: 'Handynummer' }).getByText('aus', { exact: true }).waitFor({ timeout: 6000 });
    assert((await B.getByRole('button', { name: 'WhatsApp', exact: true }).count()) === 0, 'WhatsApp-Kanal wählbar ohne Einwilligung');
    await shot(B, 'handy-benachrichtigungen-ohne-whatsapp');
    const r = await api(A, 'PUT', '/api/me/whatsapp', { phone: '+49 151 00000000', consent: true });
    assert(r.status === 200, `Nummer ${r.status} ${JSON.stringify(r.json)}`);
    await go(A, '/einstellungen/benachrichtigungen');
    const before = mock.state.whatsapp.length;
    await A.locator('.card', { hasText: 'Testen' }).getByRole('button', { name: 'WhatsApp' }).click();
    await waitFor(() => mock.state.whatsapp.length > before, { msg: 'keine WhatsApp-Nachricht an die API' });
    await A.getByText(/gesendet|zugestellt/i).first().waitFor({ timeout: 8000 });
    await shot(A, 'handy-benachrichtigungen');
    const ch = (await api(B, 'GET', '/api/notify/channels')).json;
    assert(ch.whatsapp.consent === false || !ch.whatsapp.phone, 'B hat ungefragt WhatsApp');
  });

  console.log('\nStandort');
  await check('Standort teilen, beide auf der Karte, „Wo bist du?“ kommt beim anderen an', async () => {
    const { ctxA, ctxB } = c;
    await ctxA.grantPermissions(['geolocation']);
    await ctxA.setGeolocation({ latitude: 52.52, longitude: 13.405, accuracy: 20 });
    await ctxB.grantPermissions(['geolocation']);
    await ctxB.setGeolocation({ latitude: 52.5163, longitude: 13.3777, accuracy: 15 });
    await go(A, '/standort');
    await A.getByRole('switch', { name: /Meinen Standort teilen/ }).click();
    await waitFor(async () => (await api(B, 'GET', '/api/location')).json.people.find((p) => p.userId === ids.a)?.position, { msg: 'Position von Alex fehlt' });
    await go(B, '/standort');
    await B.getByRole('switch', { name: /Meinen Standort teilen/ }).click();
    await waitFor(async () => (await B.locator('.loc-pin').count()) === 2, { timeout: 8000, msg: 'nicht beide auf der Karte' });
    await B.locator('.loc-card', { hasText: 'Alex' }).getByText('1,9 km').waitFor({ timeout: 6000 });
    await shot(B, 'handy-standort');
    await B.getByRole('button', { name: 'Wo bist du?' }).click();
    await waitFor(async () => (await api(A, 'GET', '/api/notifications')).json.items.some((n) => n.type === 'location'), { msg: 'Frage nicht angekommen' });
    assert((await api(W, 'GET', '/api/location')).status === 403, 'Wand sieht Standorte');
    // Ausschalten löscht die Position
    await go(A, '/standort');
    await A.getByRole('switch', { name: /Meinen Standort teilen/ }).click();
    await waitFor(async () => !(await api(B, 'GET', '/api/location')).json.people.find((p) => p.userId === ids.a)?.position, { msg: 'Position bleibt nach Ausschalten' });
  });

  console.log('\nRunde 8');
  await check('Tastatur per Zurück zu (Fokus bleibt): Plus und Leiste sofort wieder da', async () => {
    const vp = A.viewportSize();
    await go(A, '/einkauf');
    await A.getByLabel('Produkt hinzufügen').focus();
    await A.setViewportSize({ width: vp.width, height: vp.height - 300 });
    await waitFor(() => A.evaluate(() => document.body.classList.contains('kb-open')), { timeout: 3000, msg: 'Tastatur nicht erkannt' });
    assert(!(await A.locator('.fab').isVisible()), 'Plus sichtbar trotz Tastatur');
    await A.setViewportSize(vp);
    await waitFor(() => A.evaluate(() => !document.body.classList.contains('kb-open')), { timeout: 3000, msg: 'bleibt im Tastatur-Zustand' });
    assert(await A.locator('.fab').isVisible(), 'Plus weg nach Schließen der Tastatur');
    assert(await A.locator('.bottom-nav').isVisible(), 'Leiste weg nach Schließen der Tastatur');
    assert(await A.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Produkt hinzufügen'), 'Fokus verloren');
  });

  await check('Chat: Sam sieht sofort, dass Alex schreibt – auch außerhalb des Chats', async () => {
    await go(B, '/aufgaben');
    await go(A, '/chat');
    await A.getByLabel('Nachricht', { exact: true }).fill('Hallo, ich schreib gerade');
    await B.locator('.bottom-nav .nav-typing').waitFor({ timeout: 6000 });
    await shot(B, 'handy-schreibt-leiste');
    // in der App zum Chat wechseln: die Punkte sind sofort da (kein Warten auf das nächste Zeichen)
    await B.locator('.bottom-nav a[href="/chat"]').click();
    await B.locator('.typing-msg').waitFor({ timeout: 3000 });
    await A.getByLabel('Nachricht', { exact: true }).fill('');
    await B.locator('.typing-msg').waitFor({ state: 'detached', timeout: 6000 });
  });

  await check('Hinweise: keine Zahl, beim Öffnen gleich gelesen, Chat stapelt sich nicht', async () => {
    await api(B, 'POST', '/api/notifications/read-all', {});
    await api(B, 'POST', '/api/notify/test', { channel: 'app' });
    const chatBefore = (await api(B, 'GET', '/api/notifications')).json.items.filter((n) => n.type === 'chat').length;
    await api(A, 'POST', '/api/chat', { id: 'r8-e2e-chat', kind: 'text', text: 'Nur Push, nicht in die Liste' });
    assert((await api(B, 'GET', '/api/notifications/unread')).json.unread > 0, 'nichts ungelesen');
    await go(B, '/');
    await waitFor(async () => (await B.locator('.bottom-nav button', { hasText: 'Mehr' }).locator('.count-dot').count()) === 0, { timeout: 6000 }).catch(async () => {
      const open = (await api(B, 'GET', '/api/notifications')).json.items.filter((n) => !n.readAt).map((n) => n.type);
      throw new Error(`Zahl an „Mehr“: ${JSON.stringify(open)} · Chat ${(await api(B, 'GET', '/api/chat/unread')).json?.unread}`);
    });
    await go(B, '/benachrichtigungen');
    await waitFor(async () => (await api(B, 'GET', '/api/notifications/unread')).json.unread === 0, { timeout: 6000, msg: 'beim Öffnen nicht gelesen' });
    const chatAfter = (await api(B, 'GET', '/api/notifications')).json.items.filter((n) => n.type === 'chat').length;
    assert(chatAfter === chatBefore, 'Chat-Nachricht in der Hinweis-Liste');
  });

  await check('Ausblenden: Essen weg aus Leiste/Menü, per Link erreichbar, Zeichnen weg, alles zurück', async () => {
    const barLabels = async () => (await A.locator('.bottom-nav > a, .bottom-nav > button').allInnerTexts()).map((t) => t.replace(/\d+/g, '').trim());
    await go(A, '/einstellungen/ausblenden');
    await A.getByRole('switch', { name: 'Essensplanung' }).click();
    await A.locator('.hide-area', { hasText: 'Chat' }).getByRole('button', { name: 'Zeichnen' }).click();
    await waitFor(async () => (await api(A, 'GET', '/api/me')).json.hidden?.includes('chat.draw'), { timeout: 5000, msg: 'nicht gespeichert' });
    await waitFor(async () => !(await barLabels()).includes('Essen'), { timeout: 5000, msg: `Essen noch in der Leiste: ${await barLabels()}` });
    await shot(A, 'handy-ausblenden');
    assert(((await api(B, 'GET', '/api/me')).json.hidden ?? []).length === 0, 'gilt auch für Sam');
    await go(A, '/essen');
    await A.locator('.page-head', { hasText: 'Essen' }).waitFor({ timeout: 5000 });
    await go(A, '/chat');
    await A.getByRole('button', { name: 'Anhängen' }).click();
    await A.getByRole('menuitem', { name: 'Kamera' }).waitFor({ timeout: 5000 });
    assert((await A.getByRole('menuitem', { name: 'Zeichnen' }).count()) === 0, 'Zeichnen noch im Plus-Menü');
    assert((await A.getByRole('menuitem', { name: 'Rezept' }).count()) === 0, 'Rezept noch im Plus-Menü');
    await A.keyboard.press('Escape');
    await go(A, '/einstellungen/ausblenden');
    await A.getByRole('button', { name: 'Alles wieder einblenden' }).click();
    await waitFor(async () => (await barLabels()).includes('Essen'), { timeout: 5000, msg: 'Essen nicht zurück' });
  });

  await check('Abhaken mit Foto: verlangt → erst mit Foto erledigt, Notiz + Foto im Verlauf', async () => {
    const t = await api(A, 'POST', '/api/tasks', { title: 'Küche wischen', needPhoto: true });
    assert(t.status === 200, `Aufgabe ${t.status}`);
    await go(A, '/aufgaben');
    await A.locator('.list-item', { hasText: 'Küche wischen' }).getByRole('checkbox').click();
    const sh = A.locator('.sheet', { hasText: 'Erledigt?' });
    await sh.waitFor({ timeout: 5000 });
    assert(await sh.getByRole('button', { name: 'Abhaken', exact: true }).isDisabled(), 'ohne Foto abhakbar');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGO8E2XDQA3ARBVTRg0aNWjUoFGDRg0aNYgiAACNmgGilHWW1QAAAABJRU5ErkJggg==', 'base64');
    await sh.locator('.photo-field input[type=file]:not([capture])').setInputFiles({ name: 'kueche.png', mimeType: 'image/png', buffer: png });
    await waitFor(() => sh.getByRole('button', { name: 'Abhaken', exact: true }).isEnabled(), { timeout: 8000, msg: 'Foto nicht übernommen' });
    await sh.locator('textarea').fill('Boden glänzt');
    await shot(A, 'handy-abhaken-foto');
    await sh.getByRole('button', { name: 'Abhaken', exact: true }).click();
    await waitFor(async () => (await api(A, 'GET', `/api/tasks/${t.json.id}`)).json.task.status === 'done', { timeout: 6000, msg: 'nicht erledigt' });
    const d = (await api(A, 'GET', `/api/tasks/${t.json.id}`)).json;
    assert(d.task.donePhoto && d.task.doneNote === 'Boden glänzt', `Nachweis fehlt: ${JSON.stringify(d.task)}`);
    assert(d.history.some((e) => e.action === 'complete' && e.proof?.photo === d.task.donePhoto), 'nicht im Verlauf');
    await go(A, `/aufgaben?t=${t.json.id}`);
    await A.locator('.proof-card').waitFor({ timeout: 5000 });
    assert(await A.locator('.proof-card img').evaluate((img) => img.complete && img.naturalWidth > 0), 'Foto lädt nicht');
    await shot(A, 'handy-abhaken-nachweis');
    await A.keyboard.press('Escape');
  });

  console.log('\nAnpassung');
  await check('Farbe/Symbol ändern; Widget entfernen löscht keine Daten', async () => {
    const before = (await shoppingItems(A)).length;
    await go(A, '/einstellungen/profil');
    await A.locator('.swatch').nth(5).click();
    await A.getByRole('button', { name: 'Speichern' }).first().click().catch(() => undefined);
    await go(A, '/');
    await A.getByRole('button', { name: 'Übersicht anpassen' }).click();
    const widget = A.locator('[aria-label="Einkauf"], [aria-label="Einkaufsliste"]').first();
    await widget.waitFor();
    await shot(A, 'handy-dashboard-bearbeiten');
    // Antippen öffnet die Einstellungen mit Position/Größe
    await A.locator('.w-tap').nth(1).click();
    await A.locator('.sheet').last().getByRole('button', { name: 'Nach vorne' }).click();
    await shot(A, 'handy-widget-einstellungen');
    await A.locator('.sheet').last().getByRole('button', { name: 'Schließen' }).click();
    await A.locator('.sheet').waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined);
    await widget.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await widget.getByRole('button', { name: 'Entfernen' }).click();
    await A.getByRole('button', { name: 'Speichern' }).click();
    await A.waitForTimeout(600);
    const lay = (await api(A, 'GET', '/api/layouts')).json;
    const types = [...lay.phone.layout.widgets, ...(lay.personal?.layout.widgets ?? [])].map((w) => w.type);
    assert(!types.includes('shopping') || lay.personal, `Widget noch im Layout: ${types}`);
    const after = (await shoppingItems(A)).length;
    assert(after === before, `Einkaufsliste ${before} → ${after}`);
    await shot(A, 'handy-dashboard-ohne-einkauf');
  });

  await check('Symbole je Person: Icons / Gemischt / Emojis', async () => {
    await go(A, '/einstellungen/design');
    await A.getByRole('button', { name: 'Icons', exact: true }).click();
    await waitFor(async () => (await A.evaluate(() => document.documentElement.dataset.glyphs)) === 'icons', { timeout: 5000, msg: 'Icons nicht übernommen' });
    await go(A, '/');
    assert((await A.locator('.bottom-nav .glyph-emoji, .ph-bubble .glyph-emoji').count()) === 0, 'Emojis trotz Icon-Ansicht');
    await shot(A, 'handy-dashboard-icons');
    await go(B, '/');
    assert((await B.evaluate(() => document.documentElement.dataset.glyphs)) !== 'icons', 'Einstellung gilt fälschlich auch für die andere Person');
    await go(A, '/einstellungen/design');
    await A.getByRole('button', { name: 'Emojis', exact: true }).click();
    await waitFor(async () => (await A.evaluate(() => document.documentElement.dataset.glyphs)) === 'emoji', { timeout: 5000, msg: 'Emojis nicht übernommen' });
    await A.getByRole('button', { name: 'Rosé' }).click();
    await A.waitForTimeout(500);
    await shot(A, 'handy-aussehen-pastell');
    await A.getByRole('button', { name: 'Salbei' }).click();
    await A.getByRole('button', { name: 'Gemischt', exact: true }).click();
  });

  await check('Untere Leiste je Person: Essen standardmäßig da, selbst wählen und sortieren', async () => {
    const barLabels = async (pg) => (await pg.locator('.bottom-nav > a, .bottom-nav > button').allInnerTexts()).map((t) => t.replace(/\d+/g, '').trim());
    await go(A, '/einstellungen/design');
    let l = await barLabels(A);
    assert(l.includes('Essen'), `Essen fehlt in der Leiste: ${l}`);
    await A.getByRole('button', { name: 'Kalender aus der Leiste' }).click();
    await waitFor(async () => !(await barLabels(A)).includes('Kalender'), { timeout: 5000, msg: 'Kalender noch in der Leiste' });
    await A.getByRole('button', { name: 'Müll in die Leiste' }).click();
    await waitFor(async () => (await barLabels(A)).includes('Müll'), { timeout: 5000, msg: 'Müll nicht in der Leiste' });
    await A.getByRole('button', { name: 'Essen nach vorne' }).click();
    await A.getByRole('button', { name: 'Essen nach vorne' }).click();
    await waitFor(async () => (await barLabels(A)).indexOf('Essen') === 1, { timeout: 5000, msg: `Essen nicht an Stelle 2: ${await barLabels(A)}` });
    await shot(A, 'handy-leiste-eigene');
    await go(B, '/');
    l = await barLabels(B);
    assert(l.includes('Kalender') && !l.includes('Müll'), `Leiste von B verändert: ${l}`);
    await go(A, '/einstellungen/design');
    await A.getByRole('button', { name: 'Standard wiederherstellen' }).click();
    await waitFor(async () => (await barLabels(A)).includes('Kalender'), { timeout: 5000, msg: 'Standard nicht wiederhergestellt' });
  });

  await check('Startseite wählen, Plus unten rechts: Schnell hinzufügen → Einkauf', async () => {
    await go(A, '/einstellungen/profil');
    await A.getByRole('combobox', { name: /Startseite/ }).selectOption({ label: 'Kalender' });
    await waitFor(async () => (await api(A, 'GET', '/api/me')).json?.startPage === 'calendar', { timeout: 5000, msg: 'Startseite nicht gespeichert' });
    await A.evaluate(() => sessionStorage.clear());
    await go(A, '/');
    await A.waitForURL(/\/kalender$/, { timeout: 6000 });
    await A.locator('.bottom-nav').getByRole('link', { name: /Übersicht/ }).click();
    await A.locator('.dash').waitFor();
    assert(new URL(A.url()).pathname === '/', `Übersicht nicht erreichbar: ${A.url()}`);
    await A.getByRole('button', { name: 'Schnell hinzufügen' }).click();
    await A.getByRole('menuitem', { name: 'Einkauf' }).click();
    await A.waitForURL(/\/einkauf/, { timeout: 6000 });
    await waitFor(async () => A.evaluate(() => document.activeElement?.id === 'shop-quick'), { timeout: 4000, msg: 'Eingabe nicht bereit' });
    await go(A, '/einstellungen/profil');
    await A.getByRole('combobox', { name: /Startseite/ }).selectOption({ label: 'Übersicht' });
    await waitFor(async () => (await api(A, 'GET', '/api/me')).json?.startPage === null, { timeout: 5000, msg: 'Startseite nicht zurückgesetzt' });
  });

  await check('KI-Assistent verbinden: Zugang anlegen, KI legt Aufgabe an, trennen sperrt', async () => {
    await go(A, '/einstellungen/ki');
    await A.getByRole('button', { name: 'Assistent verbinden' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('button', { name: 'Zugang erstellen' }).click();
    const made = A.locator('.sheet', { hasText: 'Zugang erstellt' });
    const url = (await made.locator('.ai-url code').innerText()).trim();
    assert(/\/mcp\/zwk_[A-Za-z0-9_-]{20,}$/.test(url), `Adresse ${url}`);
    await shot(A, 'handy-ki-zugang');
    await made.getByRole('button', { name: 'Fertig' }).click();
    const rpc = (method, params) =>
      A.request.fetch(url, { method: 'POST', data: { jsonrpc: '2.0', id: 1, method, params }, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, failOnStatusCode: false });
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
    assert(init.status() === 200, `initialize ${init.status()}`);
    const call = await (await rpc('tools/call', { name: 'aufgabe_anlegen', arguments: { titel: 'Von der KI angelegt', fuer: 'Sam' } })).json();
    assert(!call.result?.isError, `Werkzeug: ${JSON.stringify(call).slice(0, 300)}`);
    await go(B, '/aufgaben');
    await B.locator('.list-item', { hasText: 'Von der KI angelegt' }).waitFor({ timeout: 6000 });
    const chat0 = await (await rpc('tools/call', { name: 'chat_lesen', arguments: {} })).json();
    assert(chat0.result?.isError, 'Chat ohne Freigabe lesbar');
    await go(A, '/einstellungen/ki');
    await A.locator('.ai-token').first().click();
    const ed = A.locator('.sheet').last();
    await ed.getByRole('switch', { name: 'Chat' }).click();
    await waitFor(async () => (await ed.getByRole('switch', { name: 'Chat' }).getAttribute('aria-checked')) === 'true', { timeout: 5000, msg: 'Chat-Freigabe nicht gesetzt' });
    const chat1 = await (await rpc('tools/call', { name: 'chat_lesen', arguments: {} })).json();
    assert(!chat1.result?.isError, `Chat nach Freigabe: ${JSON.stringify(chat1).slice(0, 200)}`);
    await shot(A, 'handy-ki-rechte');
    await ed.getByRole('button', { name: 'Trennen' }).click();
    await A.locator('.sheet', { hasText: 'trennen?' }).getByRole('button', { name: 'Trennen' }).click();
    await waitFor(async () => (await rpc('ping', {})).status() === 401, { timeout: 5000, msg: 'Zugang nach Trennen noch aktiv' });
  });

  await check('Rezept anlegen: Titel tippen ohne Fokusverlust, Zutaten eintippen und einfügen, Schritte', async () => {
    await go(A, '/essen');
    await A.getByRole('button', { name: 'Rezepte', exact: true }).click();
    await A.getByRole('button', { name: 'Neues Rezept' }).click();
    const title = A.getByLabel('Name des Rezepts');
    await title.click();
    await title.pressSequentially('Ofengemüse mit Feta', { delay: 15 });
    assert(await title.evaluate((el) => document.activeElement === el), 'Titelfeld hat beim Tippen den Fokus verloren');
    assert((await title.inputValue()) === 'Ofengemüse mit Feta', `Titel: ${await title.inputValue()}`);
    await A.getByRole('button', { name: 'Portionen mehr' }).click(); // 3
    await A.getByRole('button', { name: 'Portionen weniger' }).click(); // 2
    await A.getByRole('button', { name: '45', exact: true }).click();
    await wizNext(A.locator('.sheet').last());
    const ing = A.getByLabel('Zutat hinzufügen');
    await ing.fill('500 g Kartoffeln');
    await A.getByText('Wird zu:').waitFor({ timeout: 3000 });
    await ing.press('Enter');
    await ing.fill('1 Pck. Feta, gewürfelt');
    await ing.press('Enter');
    assert(await ing.evaluate((el) => document.activeElement === el), 'Zutatenfeld verliert nach Enter den Fokus');
    // mehrere Zeilen einfügen
    await ing.evaluate((el) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', '2 Paprika\n½ Bund Thymian\n3 EL Olivenöl');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await waitFor(async () => (await A.locator('.ing-row').count()) === 5, { timeout: 3000, msg: `Zutaten: ${await A.locator('.ing-row').count()}` });
    await A.locator('.ing-rows').scrollIntoViewIfNeeded();
    await shot(A, 'handy-rezept-zutaten');
    await wizNext(A.locator('.sheet').last());
    await A.getByLabel('Neuer Schritt').fill('Gemüse schneiden, mit Öl und Thymian mischen.');
    await A.getByRole('button', { name: 'Schritt hinzufügen' }).click();
    await A.getByLabel('Neuer Schritt').fill('40 Minuten bei 200 °C backen, Feta zerbröseln und 10 Minuten mitbacken.');
    await A.getByRole('button', { name: 'Schritt hinzufügen' }).click();
    await shot(A, 'handy-rezept-editor');
    await wizNext(A.locator('.sheet').last());
    await A.getByRole('button', { name: 'vegetarisch', exact: true }).click();
    await A.getByRole('button', { name: 'Rezept anlegen' }).click();
    // nach dem Speichern öffnet sich die Ansicht
    await A.locator('.ing-list li').first().waitFor({ timeout: 5000 });
    const d = (await api(A, 'GET', '/api/dishes')).json.find((x) => x.name === 'Ofengemüse mit Feta');
    assert(d && d.servings === 2 && d.prepMinutes === 45 && d.steps.length === 2 && d.tags.includes('vegetarisch'), `Rezept: ${JSON.stringify(d)}`);
    const k = d.ingredients.find((i) => i.name === 'Kartoffeln');
    const f = d.ingredients.find((i) => i.name === 'Feta');
    assert(k?.qty === 500 && k.unit === 'g', `Kartoffeln: ${JSON.stringify(k)}`);
    assert(f?.unit === 'Pck' && f.note === 'gewürfelt', `Feta: ${JSON.stringify(f)}`);
    assert(d.ingredients.find((i) => i.name === 'Thymian')?.qty === 0.5, 'halber Bund nicht erkannt');
    // Portionen verdoppeln rechnet Mengen um
    await A.getByRole('button', { name: 'Portionen mehr' }).click();
    await A.getByRole('button', { name: 'Portionen mehr' }).click();
    await waitFor(async () => (await A.locator('.ing-list li', { hasText: 'Kartoffeln' }).innerText()).includes('1 kg'), { timeout: 3000, msg: 'Menge nicht umgerechnet' });
    await shot(A, 'handy-rezept-ansicht');
    await A.getByRole('button', { name: 'Schließen' }).last().click();
    await A.locator('.recipe-card', { hasText: 'Ofengemüse mit Feta' }).waitFor({ timeout: 5000 });
    await shot(A, 'handy-rezepte');
  });

  await check('Rezept von Webseite übernehmen', async () => {
    await go(A, '/essen');
    await A.getByRole('button', { name: 'Rezepte', exact: true }).click();
    await A.getByRole('button', { name: 'Neues Rezept' }).click();
    await A.getByRole('button', { name: /Rezept von Webseite übernehmen/ }).click();
    await A.getByLabel('Link zum Rezept').fill(`${mock.base}/rezept/linsensuppe`);
    await A.getByRole('button', { name: 'Übernehmen' }).click();
    await waitFor(async () => (await A.getByLabel('Name des Rezepts').inputValue()) === 'Rote Linsensuppe', { timeout: 8000, msg: 'Titel nicht übernommen' });
    const rs = A.locator('.sheet').last();
    await wizNext(rs);
    assert((await A.locator('.ing-row').count()) === 6, `Zutaten ${await A.locator('.ing-row').count()}`);
    await wizNext(rs);
    assert((await A.locator('.step-edit:not(.step-new)').count()) === 3, 'Schritte fehlen');
    await wizNext(rs);
    await A.getByRole('button', { name: 'Rezept anlegen' }).click();
    await A.locator('.ing-list li').first().waitFor({ timeout: 5000 });
    const d = (await api(A, 'GET', '/api/dishes')).json.find((x) => x.name === 'Rote Linsensuppe');
    assert(d?.servings === 4 && d.prepMinutes === 35, `Import: ${JSON.stringify(d)}`);
    await A.getByRole('button', { name: 'Schließen' }).last().click();
  });

  await check('Rezepte für die Woche planen und Zutaten zusammengefasst auf die Einkaufsliste', async () => {
    const dishes = (await api(A, 'GET', '/api/dishes')).json;
    const soup = dishes.find((x) => x.name === 'Rote Linsensuppe');
    // Suppe per API für 2 statt 4 Portionen, Ofengemüse über die Oberfläche
    const r = await api(A, 'POST', '/api/meals', { id: crypto.randomUUID(), date: isoToday(), slot: 'any', dishId: soup.id, servings: 2 });
    assert(r.status === 200 || r.status === 201, `Suppe planen ${r.status}`);
    await go(A, '/essen');
    await A.getByRole('button', { name: 'Rezepte', exact: true }).click();
    await A.locator('.recipe-card', { hasText: 'Ofengemüse mit Feta' }).click();
    await A.getByRole('button', { name: 'Planen' }).click();
    await A.locator('.day-pick button').first().click();
    await A.getByRole('button', { name: 'Woche', exact: true }).click();
    await A.locator('.shop-banner').waitFor({ timeout: 8000 });
    assert((await A.locator('.shop-banner').innerText()).includes('2 Essen'), `Banner: ${await A.locator('.shop-banner').innerText()}`);
    await A.waitForTimeout(600);
    await shot(A, 'handy-essen-woche');
    await A.locator('.shop-banner').click();
    const sheet = A.locator('.sheet').last();
    await sheet.getByText('Kartoffeln').waitFor({ timeout: 5000 });
    const olive = sheet.locator('.shop-pick', { hasText: 'Olivenöl' });
    // Olivenöl kommt in beiden Rezepten vor (EL) → zusammengefasst, als Vorrat nicht vorausgewählt
    assert((await olive.count()) === 1, `Olivenöl ${await olive.count()}×`);
    assert((await olive.locator('.check').getAttribute('aria-checked')) === 'false', 'Vorrat ist vorausgewählt');
    assert((await olive.innerText()).includes('Ofengemüse') && (await olive.innerText()).includes('Linsensuppe'), 'Herkunft fehlt');
    const lentils = await sheet.locator('.shop-pick').filter({ has: A.getByText('Rote Linsen', { exact: true }) }).innerText();
    assert(lentils.includes('125 g'), `Linsen nicht halbiert: ${lentils}`);
    await A.waitForTimeout(600);
    await shot(A, 'handy-essen-einkauf');
    await sheet.getByRole('button', { name: /auf die Liste/ }).click();
    await waitFor(async () => (await shoppingItems(A)).some((i) => i.name === 'Kartoffeln' && i.status === 'open'), { timeout: 8000, msg: 'Kartoffeln nicht auf der Liste' });
    const items = await shoppingItems(A);
    assert(!items.some((i) => i.name === 'Olivenöl' && i.status === 'open'), 'Vorrat trotzdem auf der Liste');
    await A.locator('.shop-banner.done').waitFor({ timeout: 8000 });
    assert((await A.locator('.meal-shopped').count()) >= 2, 'Essen nicht als eingekauft markiert');
  });

  console.log('\nRunde 9');
  await check('Schließen-Schutz: X beim neuen Rezept fragt erst (Abbrechen bleibt, Speichern legt an)', async () => {
    await go(A, '/essen');
    await A.getByRole('button', { name: 'Rezepte', exact: true }).click();
    await A.getByRole('button', { name: 'Neues Rezept' }).click();
    await A.getByLabel('Name des Rezepts').fill('Schutz-Suppe');
    const sh = A.locator('.sheet', { has: A.getByLabel('Name des Rezepts') });
    await sh.getByRole('button', { name: 'Schließen' }).first().click();
    const ask = A.locator('.sheet', { hasText: 'Noch nicht gespeichert' });
    await ask.waitFor({ timeout: 4000 });
    for (const b of ['Verwerfen', 'Abbrechen', 'Speichern']) assert((await ask.getByRole('button', { name: b, exact: true }).count()) === 1, `Knopf ${b} fehlt`);
    await A.waitForTimeout(450);
    await shot(A, 'handy-schliessen-schutz');
    await ask.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await ask.waitFor({ state: 'detached', timeout: 4000 });
    assert((await A.getByLabel('Name des Rezepts').inputValue()) === 'Schutz-Suppe', 'Eingabe weg nach Abbrechen');
    // daneben tippen / wischen fragt ebenso
    await A.keyboard.press('Escape');
    await ask.waitFor({ timeout: 4000 });
    await ask.getByRole('button', { name: 'Speichern', exact: true }).click();
    await waitFor(async () => (await api(A, 'GET', '/api/dishes')).json.some((d) => d.name === 'Schutz-Suppe'), { timeout: 6000, msg: 'nicht gespeichert' });
    await A.keyboard.press('Escape');
  });

  await check('Zutaten: „Dazu“ lässt das Feld fokussiert und sichtbar', async () => {
    await go(A, '/essen');
    await A.getByRole('button', { name: 'Rezepte', exact: true }).click();
    await A.getByRole('button', { name: 'Neues Rezept' }).click();
    await A.getByLabel('Name des Rezepts').fill('Tastatur-Test');
    await wizNext(A.locator('.sheet').last());
    const ing = A.getByLabel('Zutat hinzufügen');
    for (const z of ['200 g Mehl', '2 Eier', '1 Prise Salz', '300 ml Milch', '1 EL Zucker', '50 g Butter']) {
      await ing.fill(z);
      await A.getByRole('button', { name: 'Dazu', exact: true }).click();
      assert(await ing.evaluate((el) => document.activeElement === el), `Fokus weg nach „${z}“`);
    }
    await A.waitForTimeout(150);
    const box = await ing.boundingBox();
    const vh = A.viewportSize().height;
    assert(box && box.y > 0 && box.y + box.height < vh, `Feld außerhalb: ${JSON.stringify(box)}`);
    assert((await A.locator('.ing-row').count()) === 6, 'Zutaten fehlen');
    await A.locator('.sheet').last().getByRole('button', { name: 'Schließen' }).first().click();
    await A.locator('.sheet', { hasText: 'Noch nicht gespeichert' }).getByRole('button', { name: 'Verwerfen' }).click();
    await A.locator('.sheet').first().waitFor({ state: 'detached', timeout: 4000 });
  });

  await check('Aufgabe aufschieben: Morgen-Knopf, Zähler in der Liste', async () => {
    const t = await api(A, 'POST', '/api/tasks', { title: 'Steuerkram', dueDate: isoToday() });
    await go(A, `/aufgaben?t=${t.json.id}`);
    const pp = A.locator('.sheet').last().getByRole('group', { name: 'Aufschieben' });
    await pp.waitFor({ timeout: 6000 });
    await shot(A, 'handy-aufschieben');
    await pp.getByRole('button', { name: 'Morgen' }).click();
    await waitFor(async () => (await api(A, 'GET', `/api/tasks/${t.json.id}`)).json.task.postponed === 1, { timeout: 5000, msg: 'nicht aufgeschoben' });
    const d = (await api(A, 'GET', `/api/tasks/${t.json.id}`)).json.task;
    assert(d.dueDate > isoToday(), `Fällig ${d.dueDate}`);
    assert((await A.locator('.toast').count()) <= 1, 'mehrere Meldungen gleichzeitig');
    await shot(A, 'handy-aufgeschoben');
  });

  await check('Erst nach …: wartende Aufgabe zeigt die Vorgängerin', async () => {
    const a1 = await api(A, 'POST', '/api/tasks', { title: 'Dübel kaufen' });
    const a2 = await api(A, 'POST', '/api/tasks', { title: 'Regal aufhängen', afterTask: a1.json.id });
    assert(a2.status === 200, `Status ${a2.status}`);
    await go(A, '/aufgaben');
    await A.locator('.list-item', { hasText: 'Regal aufhängen' }).locator('.wait-mark').waitFor({ timeout: 5000 });
  });

  await check('Pinnwand-Notiz mit Termin verknüpft: an der Karte und in der Notiz sichtbar', async () => {
    const ev = await api(A, 'POST', '/api/calendar/events', { title: 'Elternabend', startDate: isoToday(), startTime: '19:00', endTime: '20:30' });
    const pin = await api(A, 'POST', '/api/pins', { text: 'Fragen zum Ausflug' });
    const l = await api(A, 'POST', '/api/links', { from: { type: 'pin', id: pin.json.id }, to: { type: 'event', id: ev.json.key } });
    assert(l.status === 200, `Verknüpfen ${l.status}`);
    await go(B, '/pinnwand');
    const card = B.locator('.pin', { hasText: 'Fragen zum Ausflug' }).first();
    await card.locator('.pin-link', { hasText: 'Elternabend' }).waitFor({ timeout: 6000 });
    await shot(B, 'handy-pin-verknuepft');
  });

  await check('Papierkorb: gelöschte Aufgabe wiederherstellen', async () => {
    const t = await api(A, 'POST', '/api/tasks', { title: 'Versehentlich gelöscht' });
    assert((await api(A, 'DELETE', `/api/tasks/${t.json.id}`, {})).status === 200, 'Löschen');
    await go(A, '/einstellungen/papierkorb');
    const row = A.locator('.trash-row', { hasText: 'Versehentlich gelöscht' });
    await row.waitFor({ timeout: 5000 });
    await shot(A, 'handy-papierkorb');
    await row.getByRole('button', { name: 'Wiederherstellen' }).click();
    await row.waitFor({ state: 'detached', timeout: 5000 });
    const d = (await api(A, 'GET', `/api/tasks/${t.json.id}`));
    assert(d.status === 200 && d.json.task.status === 'open', `nicht wieder da: ${d.status}`);
  });

  console.log('\nRunde 10');
  await check('Abhaken: Blatt bestätigen, gemeinsam „Nur ich“ → halb, Dokument, Feier', async () => {
    const t = (await api(A, 'POST', '/api/tasks', { title: 'Dachboden ausmisten', assignee: 'both' })).json;
    await go(A, '/aufgaben');
    await A.locator('.list-item', { hasText: 'Dachboden ausmisten' }).getByRole('checkbox').click();
    const sh = A.locator('.sheet', { hasText: 'Erledigt?' });
    await sh.waitFor({ timeout: 5000 });
    const seg = sh.getByRole('group', { name: 'Erledigt von' });
    assert((await seg.getByRole('button', { name: 'Nur ich' }).getAttribute('aria-pressed')) === 'true', 'nicht „Nur ich“ vorgewählt');
    const docIn = sh.locator('.doc-pick input[type=file]');
    const acc = (await docIn.getAttribute('accept')) ?? '';
    assert(acc.includes('.docx') && !acc.includes('image/'), `Dokumentauswahl öffnet Fotos: ${acc}`);
    await docIn.setInputFiles({ name: 'quittung.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
    await sh.locator('.doc-chip', { hasText: 'quittung.pdf' }).waitFor({ timeout: 6000 });
    await shot(A, 'handy-abhaken-gemeinsam');
    await sh.getByRole('button', { name: 'Meinen Teil abhaken' }).click();
    await A.locator('.celebrate.partial').waitFor({ timeout: 3000 });
    await shot(A, 'handy-abhaken-feier-teil');
    await A.locator('.celebrate').waitFor({ state: 'detached', timeout: 5000 });
    const half = A.locator('.list-item', { hasText: 'Dachboden ausmisten' }).locator('.check.half');
    await half.waitFor({ timeout: 5000 });
    let d = (await api(A, 'GET', `/api/tasks/${t.id}`)).json.task;
    assert(d.status === 'open' && d.doneParts.length === 1 && d.doneFile?.name === 'quittung.pdf', `Teil: ${JSON.stringify(d)}`);
    // Sam sieht den halben Haken und hakt den Rest ab (keine Auswahl mehr nötig)
    await go(B, '/aufgaben');
    await B.locator('.list-item', { hasText: 'Dachboden ausmisten' }).locator('.check.half').click();
    const sb = B.locator('.sheet', { hasText: 'Erledigt?' });
    await sb.locator('.part-done').waitFor({ timeout: 5000 });
    assert((await sb.getByRole('group', { name: 'Erledigt von' }).count()) === 0, 'Auswahl trotz fertigem Teil');
    await sb.getByRole('button', { name: 'Abhaken', exact: true }).click();
    await B.locator('.celebrate:not(.partial)').waitFor({ timeout: 3000 });
    await shot(B, 'handy-abhaken-feier');
    await waitFor(async () => (await api(A, 'GET', `/api/tasks/${t.id}`)).json.task.status === 'done', { timeout: 6000, msg: 'nicht erledigt' });
    d = (await api(A, 'GET', `/api/tasks/${t.id}`)).json;
    assert(d.history.some((e) => e.action === 'part') && d.history.some((e) => e.action === 'complete'), 'Verlauf unvollständig');
    await B.locator('.celebrate').waitFor({ state: 'detached', timeout: 5000 });
  });

  await check('Büro → Dokumente: Assistent fragt Datei, Art, Details ab', async () => {
    await go(A, '/buero');
    await A.getByRole('navigation', { name: 'Büro' }).getByRole('link', { name: 'Dokumente' }).click();
    await A.waitForURL(/\/buero\/dokumente/);
    await A.getByRole('button', { name: 'Dokument hochladen' }).click();
    const w = A.locator('.sheet', { hasText: 'Dokument ablegen' });
    await w.waitFor({ timeout: 5000 });
    assert(await w.getByRole('button', { name: 'Weiter' }).isDisabled(), 'ohne Datei weiter');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGO8E2XDQA3ARBVTRg0aNWjUoFGDRg0aNYgiAACNmgGilHWW1QAAAABJRU5ErkJggg==', 'base64');
    await w.locator('input[type=file][accept="image/*"]:not([capture])').setInputFiles({ name: 'IMG_4711.png', mimeType: 'image/png', buffer: png });
    await w.locator('.doc-preview').waitFor({ timeout: 6000 });
    await w.getByRole('button', { name: 'Weiter' }).click();
    await w.getByRole('radio', { name: 'Ausweise' }).click();
    await w.getByLabel('Name').fill('Reisepass Alex');
    await w.getByRole('button', { name: 'Weiter' }).click();
    await w.getByLabel(/Gültig bis/).fill('2031-05-20');
    await w.getByLabel(/Notiz/).fill('Nr. C01X00T47');
    await shot(A, 'handy-dokument-assistent');
    await w.getByRole('button', { name: 'Ablegen' }).click();
    await A.locator('.list-item', { hasText: 'Reisepass Alex' }).waitFor({ timeout: 6000 });
    const docs = (await api(B, 'GET', '/api/documents')).json;
    const d = docs.find((x) => x.title === 'Reisepass Alex');
    assert(d && d.category === 'Ausweise' && d.validUntil === '2031-05-20' && d.note === 'Nr. C01X00T47', `Dokument: ${JSON.stringify(d)}`);
    await shot(A, 'handy-buero-dokumente');
  });

  console.log('\nRunde 11');
  await check('Übersicht: Aufgabe antippen → Details, Kreis → Abhak-Fenster', async () => {
    const t = (await api(A, 'POST', '/api/tasks', { title: 'Widget-Detail-Test', dueDate: isoToday() })).json;
    await go(A, '/');
    const row = A.locator('.mini-row', { hasText: 'Widget-Detail-Test' });
    await row.waitFor({ timeout: 6000 });
    await row.getByRole('checkbox').click();
    const sh = A.locator('.sheet', { hasText: 'Erledigt?' });
    await sh.waitFor({ timeout: 5000 });
    await sh.getByRole('button', { name: 'Schließen' }).first().click();
    await sh.waitFor({ state: 'detached', timeout: 5000 });
    await row.locator('.grow').click();
    await A.waitForURL(/\/aufgaben/, { timeout: 5000 });
    await A.locator('.sheet').last().getByRole('group', { name: 'Aufschieben' }).waitFor({ timeout: 6000 });
    await waitFor(async () => (await A.locator('.sheet').last().locator('input').evaluateAll((els) => els.map((e) => e.value))).includes('Widget-Detail-Test'), { timeout: 4000, msg: 'falsche Aufgabe offen' });
    assert((await api(A, 'GET', `/api/tasks/${t.id}`)).json.task.status === 'open', 'Aufgabe wurde erledigt');
    await A.keyboard.press('Escape');
  });

  await check('Aussehen: Hintergrund „Sterne“ und Schrift „Rund“ wählbar', async () => {
    await go(A, '/einstellungen/design');
    await A.locator('.bg-pick', { hasText: 'Sterne' }).click();
    await A.locator('.font-pick', { hasText: 'Rund' }).click();
    await waitFor(async () => (await A.evaluate(() => document.documentElement.dataset.font + '|' + document.documentElement.dataset.bg)) === 'rund|stars', { timeout: 5000, msg: 'nicht übernommen' });
    await waitFor(() => A.evaluate(() => document.fonts.check('16px "Nunito Variable"')), { timeout: 6000, msg: 'Schrift lädt nicht' });
    await shot(A, 'handy-aussehen-hintergrund-schrift');
    await go(A, '/');
    await shot(A, 'handy-dashboard-sterne-rund');
    await go(A, '/einstellungen/design');
    await A.locator('.bg-pick', { hasText: 'Weich' }).click();
    await A.locator('.font-pick', { hasText: 'Standard' }).click();
    await waitFor(async () => (await A.evaluate(() => document.documentElement.dataset.font)) === 'standard', { timeout: 5000, msg: 'nicht zurück' });
  });

  await check('Hinweise in Ordnern je Bereich, aufklappbar', async () => {
    await api(B, 'POST', '/api/tasks', { title: 'Ordner-Test', assignee: ids.a });
    await waitFor(async () => (await api(A, 'GET', '/api/notifications')).json.items.some((n) => n.type === 'assigned'), { timeout: 6000, msg: 'kein Hinweis' });
    await go(A, '/benachrichtigungen');
    const f = A.locator('.notif-folder-card', { hasText: 'Aufgaben' });
    await f.waitFor({ timeout: 5000 });
    assert((await f.locator('.notif-row').count()) === 0, 'Ordner schon offen');
    await f.locator('.notif-folder').click();
    await f.locator('.notif-row', { hasText: 'Ordner-Test' }).waitFor({ timeout: 5000 });
    await shot(A, 'handy-hinweise-ordner');
  });

  await check('Anstupsen & Anfrage: Begründung wählen, poppt beim anderen auf, Antwort kommt zurück', async () => {
    await go(A, '/');
    await A.locator('.dash').waitFor();
    await A.getByRole('button', { name: 'Schnell hinzufügen' }).click();
    await A.getByRole('menuitem', { name: 'Anstupsen' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('button', { name: /Komm mal kurz her/ }).click();
    await shot(A, 'handy-anstupsen');
    await sh.getByRole('button', { name: 'Anstupsen', exact: true }).last().click();
    await go(B, '/aufgaben');
    const pop = B.locator('.nudge-pop');
    await pop.waitFor({ timeout: 8000 });
    assert((await pop.innerText()).includes('Komm mal kurz her'), 'Grund fehlt im Popup');
    await shot(B, 'handy-angestupst');
    await pop.getByRole('button', { name: /Okay/ }).click();
    await pop.waitFor({ state: 'detached', timeout: 5000 });
    // Anfrage über das Plus auf der Übersicht
    await go(A, '/');
    await A.getByRole('button', { name: 'Schnell hinzufügen' }).click();
    await A.getByRole('menuitem', { name: 'Anfrage' }).click();
    const rq = A.locator('.sheet').last();
    await rq.getByRole('button', { name: /Eine rauchen gehen/ }).click();
    await rq.getByRole('button', { name: 'Anfrage senden' }).click();
    await pop.waitFor({ timeout: 8000 });
    assert((await pop.innerText()).includes('Eine rauchen gehen?'), 'Anfrage fehlt im Popup');
    await pop.getByRole('button', { name: /Ja/ }).click();
    const back = A.locator('.nudge-pop');
    await back.waitFor({ timeout: 8000 });
    assert((await back.innerText()).includes('Ja'), 'Antwort fehlt');
    await shot(A, 'handy-anfrage-antwort');
    await back.getByRole('button', { name: 'Okay' }).click();
    await back.waitFor({ state: 'detached', timeout: 5000 });
  });

  console.log('\nKalender neu');
  await check('Monat: mehrtägiger Termin als durchgehender Balken, Tag antippen → Liste darunter, Termin → Details', async () => {
    const t = isoToday();
    const dow = (new Date(`${t}T12:00:00Z`).getUTCDay() + 6) % 7; // 0 = Montag
    const mon = isoToday(-dow);
    const wed = isoToday(2 - dow);
    await api(A, 'POST', '/api/calendar/events', { title: 'Seminar Ostsee', allDay: true, startDate: mon, endDate: wed });
    await go(A, '/kalender');
    await calView(A, 'Monat');
    const bar = A.locator('.cm-bar', { hasText: 'Seminar Ostsee' });
    await bar.first().waitFor({ timeout: 6000 });
    assert((await bar.count()) === 1, `Balken ${await bar.count()}× statt 1×`);
    const cell = await A.locator(`.cm-cell[data-date="${mon}"]`).boundingBox();
    const bb = await bar.first().boundingBox();
    assert(cell && bb && bb.width > cell.width * 2.5, `Balken zu kurz: ${bb?.width} bei Zelle ${cell?.width}`);
    await A.locator(`.cm-cell[data-date="${wed}"]`).click();
    assert((await A.locator('.sheet').count()) === 0, 'Tippen öffnet direkt ein Blatt');
    const card = A.locator('.cm-daylist').getByText('Seminar Ostsee');
    await card.waitFor({ timeout: 4000 });
    await shot(A, 'handy-kalender-monat');
    await card.click();
    await A.locator('.sheet').last().getByRole('button', { name: 'Bearbeiten' }).waitFor({ timeout: 4000 });
    await A.keyboard.press('Escape');
    await A.locator('.sheet').first().waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
    // Woche: Balken oben, Tippen zeigt den Tag
    await calView(A, 'Woche');
    await A.locator('.tl-topbars .cm-bar', { hasText: 'Seminar Ostsee' }).click();
    const ds = A.locator('.sheet').last();
    await ds.getByText('Seminar Ostsee').waitFor({ timeout: 4000 });
    await ds.getByRole('button', { name: 'Termin an diesem Tag' }).waitFor();
    await A.keyboard.press('Escape');
    await calView(A, 'Liste');
  });

  await check('Bereichs-Punkte: neue Aufgabe zeigt Punkt an Aufgaben, Öffnen setzt ihn zurück', async () => {
    await go(A, '/');
    await api(B, 'POST', '/api/tasks', { title: 'Punkt-Probe', assignee: 'both' });
    await waitFor(async () => ((await api(A, 'GET', '/api/notifications/unread')).json?.byModule?.tasks ?? 0) > 0, { timeout: 8000, msg: 'kein Hinweis für Aufgaben' });
    await go(A, '/aufgaben');
    await waitFor(async () => ((await api(A, 'GET', '/api/notifications/unread')).json?.byModule?.tasks ?? 0) === 0, { timeout: 8000, msg: 'Aufgaben-Hinweis nicht gelesen' });
  });

  console.log('\nEinkaufsmodus');
  await check('Einkauf aufteilen: Kategorien verteilen, jede Person sieht ihren Teil, beenden', async () => {
    for (const [name, category] of [['Bananen', 'Obst & Gemüse'], ['Mineralwasser', 'Getränke']]) await api(A, 'POST', '/api/shopping', { name, category });
    await go(A, '/einkauf');
    await A.getByRole('button', { name: 'Einkaufen', exact: true }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('button', { name: /Aufteilen/ }).click();
    await sh.getByRole('button', { name: /^Getränke: Sam/ }).click();
    await sh.getByRole('button', { name: /^Obst & Gemüse: Alex/ }).click();
    await shot(A, 'handy-einkauf-aufteilen');
    await sh.getByRole('button', { name: 'Los geht’s' }).click();
    await A.locator('.trip-bar').waitFor({ timeout: 5000 });
    await go(B, '/einkauf');
    await B.locator('.trip-bar').waitFor({ timeout: 6000 });
    await B.locator('.shop-cat', { hasText: 'Getränke' }).waitFor({ timeout: 4000 });
    assert((await B.locator('.shop-cat', { hasText: 'Obst & Gemüse' }).count()) === 0, 'Sam sieht Alex’ Kategorie');
    assert((await A.locator('.shop-cat', { hasText: 'Getränke' }).count()) === 0, 'Alex sieht Sams Kategorie');
    await shot(B, 'handy-einkauf-meins');
    await B.locator('.list-item', { hasText: 'Mineralwasser' }).getByRole('checkbox').click();
    await calmTrip(B);
    await A.getByRole('button', { name: 'Alles', exact: true }).click();
    await A.locator('.shop-cat', { hasText: 'Getränke' }).waitFor({ timeout: 4000 }).catch(() => undefined);
    await A.locator('.trip-bar').getByRole('button', { name: 'Beenden' }).click();
    await A.locator('.sheet').last().getByRole('button', { name: 'Nur beenden' }).click();
    await A.locator('.trip-bar').waitFor({ state: 'detached', timeout: 5000 });
    await B.locator('.trip-bar').waitFor({ state: 'detached', timeout: 6000 });
  });

  console.log('\nRobustheit');
  await check('Regeln: Assistent (für beide, Strafe), Verstoß eintragen, andere Person hakt die Strafe ab', async () => {
    await go(A, '/regeln');
    await A.getByRole('button', { name: 'Neue Regel' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByLabel('Regel', { exact: true }).fill('Kein Handy am Esstisch');
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Beide' }).click();
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Abwasch machen' }).click();
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Regel anlegen' }).click();
    const card = A.locator('.rule-card', { hasText: 'Kein Handy am Esstisch' });
    const keep = card.getByRole('button', { name: 'Eingehalten', exact: true });
    const [no, yes] = [await card.getByRole('button', { name: 'Nicht eingehalten' }).boundingBox(), await keep.boundingBox()];
    assert(no.x + no.width <= yes.x, '„Nicht eingehalten“ steht nicht links');
    await keep.click();
    await card.getByText('1× eingehalten').waitFor({ timeout: 5000 });
    assert((await keep.getAttribute('aria-pressed')) === 'true', 'Eingehalten nicht markiert');
    await card.getByRole('button', { name: 'Nicht eingehalten' }).click();
    const br = A.locator('.sheet').last();
    await br.getByRole('button', { name: 'Sam' }).click();
    await br.getByRole('button', { name: 'Eintragen' }).click();
    await A.locator('.rule-due', { hasText: 'Abwasch machen' }).waitFor({ timeout: 5000 });
    await shot(A, 'handy-regeln');
    await go(B, '/regeln');
    await B.locator('.rule-due').getByRole('button', { name: 'Erledigt' }).click();
    await waitFor(async () => (await A.locator('.rule-due').count()) === 0, { msg: 'Strafe bei A noch offen' });
  });

  await check('Ziele: anlegen, zählen, beim Öffnen aufpoppen – einmal am Tag, abschaltbar', async () => {
    await go(A, '/ziele');
    await A.getByRole('button', { name: 'Neues Ziel' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByLabel('Ziel', { exact: true }).fill('Bücher lesen');
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Beide' }).click();
    await wizNext(sh);
    await sh.getByRole('switch', { name: 'Fortschritt zählen' }).click();
    await sh.locator('.two-cols input').first().fill('12');
    await sh.locator('.two-cols input').nth(1).fill('Bücher');
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Täglich' }).click();
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Ziel anlegen' }).click();
    await A.getByRole('button', { name: 'Bücher lesen mehr' }).click();
    await A.getByText('1 von 12 Bücher').first().waitFor({ timeout: 5000 });
    // andere Person öffnet die App → Ziel poppt auf, am selben Tag nicht noch einmal
    await go(B, '/');
    const pop = B.locator('.goal-pop');
    await pop.waitFor({ timeout: 8000 });
    assert((await pop.innerText()).includes('Bücher lesen'), 'Ziel fehlt im Popup');
    await shot(B, 'handy-ziel-popup');
    // drei Sekunden lang nicht wegklickbar
    await B.keyboard.press('Escape');
    await B.mouse.click(8, 120);
    assert((await pop.count()) === 1, 'Popup sofort wegklickbar');
    await pop.getByRole('button', { name: 'Ich bleib dran' }).click();
    await go(B, '/');
    await B.waitForTimeout(1800);
    assert((await pop.count()) === 0, 'poppt am selben Tag erneut auf');
    // bei jedem Öffnen → wieder da; aus → weg
    await api(B, 'PUT', '/api/goals/popup', { mode: 'always' });
    await go(B, '/');
    await pop.waitFor({ timeout: 8000 });
    await pop.getByRole('button', { name: 'Ich bleib dran' }).click();
    await go(B, '/ziele');
    await B.locator('.goal-pop').waitFor({ timeout: 8000 });
    await B.locator('.goal-pop').getByRole('button', { name: 'Ich bleib dran' }).click();
    await B.getByRole('button', { name: 'Aufpoppen einstellen' }).click();
    await B.getByRole('radio', { name: 'Aus' }).click();
    await waitFor(async () => (await api(B, 'GET', '/api/goals')).json.popup === 'off', { msg: 'Aus nicht gespeichert' });
    await go(B, '/');
    await B.waitForTimeout(1800);
    assert((await pop.count()) === 0, 'poppt trotz „Aus“ auf');
    await api(A, 'PUT', '/api/goals/popup', { mode: 'off' });
  });

  await check('Rauchen: zwei Tipps zählen, Ziel mit Strafe, Strafe erscheint beim Verfehlen', async () => {
    await go(A, '/rauchen');
    await A.getByRole('button', { name: 'Ziel setzen' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('textbox', { name: 'Höchstens' }).fill('1');
    await wizNext(sh);
    await sh.getByRole('button', { name: 'Küche putzen' }).click();
    await sh.getByRole('button', { name: 'Speichern' }).click();
    await A.getByText('Höchstens 1× am Tag').waitFor({ timeout: 5000 });
    for (const [kind, sum] of [['Zigarette', '1'], ['Joint', '2']]) {
      await A.getByRole('button', { name: 'Geraucht', exact: true }).click();
      await A.locator('.smoke-big', { hasText: kind }).click();
      await A.locator('.smoke-num', { hasText: new RegExp(`^${sum}$`) }).waitFor({ timeout: 5000 });
    }
    await A.getByText('Offene Strafen').waitFor({ timeout: 5000 });
    await shot(A, 'handy-rauchen');
    await A.getByRole('button', { name: 'Erledigt', exact: true }).click();
    await A.getByText('Offene Strafen').waitFor({ state: 'detached', timeout: 5000 });
  });

  await check('Eigenes zuerst: Termine und Aufgaben sind je Person sortiert, Widget zeigt nur Gewähltes', async () => {
    const day = isoToday(1);
    const ev = (title, responsible, startTime) =>
      api(A, 'POST', '/api/calendar/events', { calendarId: 'local', title, responsible, startDate: day, startTime, endTime: startTime.slice(0, 3) + '30' });
    await ev('Sortier Sam', ids.b, '08:00');
    await ev('Sortier Alex', ids.a, '20:00');
    const order = async (p) => {
      await go(p, `/kalender`);
      await calView(p, 'Liste');
      await p.getByText('Sortier Sam').first().waitFor({ timeout: 8000 });
      const txt = await p.locator('#main').innerText();
      return txt.indexOf('Sortier Alex') < txt.indexOf('Sortier Sam') ? 'Alex' : 'Sam';
    };
    const first = [await order(A), await order(B)];
    assert(first.join() === 'Alex,Sam', `Reihenfolge ${first}`);
    for (const [t, who] of [['Reihe Sam', ids.b], ['Reihe Alex', ids.a]]) await api(A, 'POST', '/api/tasks', { title: t, assignee: who, dueDate: day });
    for (const [p, me] of [[A, 'Alex'], [B, 'Sam']]) {
      await go(p, '/aufgaben');
      await p.locator('.list-item', { hasText: 'Reihe Alex' }).waitFor();
      const rows = (await p.locator('.list-item').allInnerTexts()).filter((x) => x.includes('Reihe'));
      assert(rows[0].includes(`Reihe ${me}`), `${me} sieht zuerst ${rows[0]}`);
      await p.locator('.segmented').getByText('Ich', { exact: true }).click();
      await p.waitForTimeout(200);
      const mine = (await p.locator('.list-item').allInnerTexts()).filter((x) => x.includes('Reihe'));
      assert(mine.length === 1 && mine[0].includes(`Reihe ${me}`), `Filter Ich: ${mine}`);
    }
    assert((await A.getByRole('textbox', { name: 'Neue Aufgabe' }).count()) === 0, 'Eingabeleiste noch da');
    // Widget „Aufgaben“ auf „Ich“ stellen
    await go(A, '/');
    await A.getByRole('button', { name: 'Übersicht anpassen' }).click();
    await A.getByRole('button', { name: 'Aufgaben anpassen' }).click();
    const sh = A.locator('.sheet').last();
    await sh.getByRole('button', { name: 'Ich', exact: true }).click();
    await sh.getByRole('button', { name: 'Übernehmen' }).click();
    await A.getByRole('button', { name: 'Speichern', exact: true }).click();
    await waitFor(async () => JSON.stringify((await api(A, 'GET', '/api/layouts')).json).includes('"who":"mine"'), { msg: 'Auswahl nicht gespeichert' });
  });

  await check('Kalender: „+n“ sitzt unten mittig im Tag; erledigte Aufgabe steht im verknüpften Termin', async () => {
    const day = isoToday();
    let key;
    for (let i = 0; i < 7; i++) key = (await api(A, 'POST', '/api/calendar/events', { calendarId: 'local', title: `Voll ${i}`, startDate: day, startTime: '12:00', endTime: '12:30' })).json.key;
    await go(A, '/kalender');
    await calView(A, 'Monat');
    const more = A.locator('.cm-more').first();
    await more.waitFor({ timeout: 8000 });
    const pos = await more.evaluate((el) => {
      const m = el.getBoundingClientRect();
      const c = el.parentElement.getBoundingClientRect();
      const r = document.createRange();
      r.selectNodeContents(el);
      const t = r.getBoundingClientRect();
      return { off: Math.abs((t.left + t.right) / 2 - (c.left + c.right) / 2), below: (m.top - c.top) / c.height };
    });
    assert(pos.off < 4 && pos.below > 0.6, `Lage ${JSON.stringify(pos)}`);
    await shot(A, 'handy-monat-mehr');
    const t = (await api(A, 'POST', '/api/tasks', { title: 'Unterlagen mitnehmen', assignee: ids.b })).json;
    const l = await api(A, 'POST', '/api/links', { from: { type: 'event', id: key }, to: { type: 'task', id: t.id } });
    assert(l.status === 200, `Verknüpfen ${l.status}`);
    await go(A, '/kalender?e=' + encodeURIComponent(key));
    const sh = A.locator('.sheet').last();
    await sh.getByText('Unterlagen mitnehmen').waitFor({ timeout: 8000 });
    await api(B, 'POST', `/api/tasks/${t.id}/complete`, {});
    await sh.getByText(/Erledigt von Sam/).waitFor({ timeout: 6000 }); // live, ohne Neuladen
    await shot(A, 'handy-termin-erledigt');
  });

  await check('Schnellaktionen anpassen: hinzufügen, entfernen, umsortieren – nur für mich, Ziele öffnen sich', async () => {
    const items = async () => (await A.locator('.fab-item-label').allInnerTexts()).join('|');
    await go(A, '/');
    await A.locator('.fab').click();
    await A.locator('.fab-item').first().waitFor();
    const before = await items();
    await A.getByRole('menuitem', { name: 'Anpassen' }).click();
    const sheet = A.locator('.sheet');
    await sheet.getByRole('button', { name: 'Anstupsen entfernen' }).click();
    await sheet.getByRole('button', { name: 'Stern geben hinzufügen' }).click();
    // schnell hintereinander tippen: nichts geht verloren
    for (let i = 0; i < 3; i++) await sheet.getByRole('button', { name: 'Stern geben nach oben' }).click();
    const quick = async (p) => (await api(p, 'GET', '/api/me')).json.user.quick;
    const want = before.split('|').filter((x) => x !== 'Anstupsen');
    want.splice(want.length - 3, 0, 'Stern geben');
    await A.waitForTimeout(700);
    await shot(A, 'handy-schnellaktionen');
    await go(A, '/');
    await A.locator('.fab').click();
    await A.locator('.fab-item').first().waitFor();
    assert((await items()) === want.join('|'), `${await items()} statt ${want.join('|')}`);
    assert((await quick(B)) === null, 'andere Person mit geändert');
    await A.getByRole('menuitem', { name: 'Stern geben' }).click();
    await A.locator('.sheet').waitFor();
    for (const [path, wait] of [['/finanzen?neu=income', '.sheet'], ['/essen?neu=1', '.sheet'], ['/buero?neu=1', '.sheet'], ['/ziele?neu=1', '.sheet'], ['/regeln?neu=1', '.sheet']]) {
      await go(A, path);
      await A.locator(wait).first().waitFor({ timeout: 6000 }).catch(() => assert(false, `${path} öffnet nichts`));
    }
    await go(A, '/einstellungen/design');
    await A.getByRole('button', { name: 'Standard wiederherstellen' }).last().click();
    await waitFor(async () => (await quick(A)) === null, { msg: 'nicht zurückgesetzt' });
  });

  await check('Beleg einscannen: Start-Plus statt Notiz, Fenster sofort, Schließen fragt (Hintergrund / Abbrechen)', async () => {
    // Beleg malen, den die lokale Erkennung lesen kann
    const paint = (store, sum) =>
      A.evaluate(
        ([store, sum, d]) => {
          const cv = document.createElement('canvas');
          cv.width = 900;
          cv.height = 1100;
          const x = cv.getContext('2d');
          x.fillStyle = '#fff';
          x.fillRect(0, 0, 900, 1100);
          x.fillStyle = '#000';
          x.font = '42px monospace';
          [store, 'Musterstr. 1', '', `Datum: ${d}`, '', 'Brot        2,49 A', `Waren      ${sum} A`, '', `SUMME EUR  ${sum}`].forEach((t, i) => x.fillText(t, 70, 110 + i * 90));
          return cv.toDataURL('image/png').split(',')[1];
        },
        [store, sum, isoToday().split('-').reverse().join('.')],
      );
    const photo = async (b64) => ({ name: 'beleg.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') });
    const pickFrom = async (path, label) => {
      await go(A, path);
      await A.locator('.fab').click();
      if (path === '/') {
        await A.locator('.fab-menu').waitFor();
        assert((await A.getByRole('menuitem', { name: 'Notiz', exact: true }).count()) === 0, 'Notiz noch im Start-Plus');
        await A.waitForTimeout(400);
        await shot(A, 'handy-start-plus');
      }
      const [ch] = await Promise.all([A.waitForEvent('filechooser', { timeout: 5000 }), A.getByRole('menuitem', { name: label }).click()]);
      return ch;
    };
    const receipts = async () => (await api(A, 'GET', '/api/finance/receipts')).json;
    const n0 = (await receipts()).length;
    const sheet = A.locator('.sheet', { hasText: 'Beleg prüfen' });
    const close = async (choice) => {
      await sheet.getByRole('button', { name: 'Schließen' }).click();
      await A.getByText('Beleg noch nicht gebucht').waitFor({ timeout: 3000 });
      await A.waitForTimeout(300);
      await shot(A, 'handy-beleg-schliessen');
      await A.getByRole('button', { name: choice }).click();
      await sheet.waitFor({ state: 'detached', timeout: 5000 });
    };

    // vom Start: Fenster sofort da, noch während des Hochladens zu → im Hintergrund gebucht
    const one = await photo(await paint('REWE Markt', '43,21'));
    await A.route('**/api/files', async (r) => (await new Promise((f) => setTimeout(f, 4000)), r.continue()));
    let ch = await pickFrom('/', 'Beleg einscannen');
    await ch.setFiles(one);
    await sheet.getByText('Wird hochgeladen').waitFor({ timeout: 1400 });
    await close('Im Hintergrund hinzufügen');
    await waitFor(async () => (await api(A, 'GET', '/api/finance/tx')).json.some((t) => t.amount === 4321 && t.receiptId), { timeout: 60000, msg: 'nicht im Hintergrund gebucht' });
    await A.unroute('**/api/files');

    // vom Einkauf: abbrechen → Beleg weg
    ch = await pickFrom('/einkauf', 'Beleg fotografieren');
    await ch.setFiles(await photo(await paint('EDEKA', '55,66')));
    await sheet.getByRole('button', { name: 'Löschen' }).waitFor({ timeout: 10000 });
    await shot(A, 'handy-einkauf-beleg');
    await close('Abbrechen');
    await waitFor(async () => (await receipts()).length === n0 + 1, { msg: 'abgebrochener Beleg noch da' });

    // Server-Update, während die Kamera offen ist → Seite lädt nicht neu, Fenster kommt trotzdem
    ch = await pickFrom('/finanzen', 'Beleg fotografieren');
    await A.evaluate(() => (window.__vorher = true));
    await c.stopServer();
    await c.startServer({ APP_VERSION: '9.9.9' });
    await A.waitForTimeout(6000);
    assert(await A.evaluate(() => window.__vorher === true), 'Seite beim Fotografieren neu geladen');
    await ch.setFiles(await photo(await paint('ALDI', '77,88')));
    await sheet.getByRole('button', { name: 'Löschen' }).waitFor({ timeout: 10000 });
    await close('Abbrechen');
    // danach wird das Neuladen nachgeholt
    await waitFor(async () => !(await A.evaluate(() => window.__vorher === true).catch(() => true)), { timeout: 15000, msg: 'Neuladen nach dem Beleg nicht nachgeholt' });
  });

  await check('Finanzen: Monatsbudget festlegen, Karte zeigt, was übrig ist', async () => {
    await go(A, '/finanzen');
    await A.getByRole('button', { name: 'Budget festlegen' }).click();
    const sh = A.locator('.sheet').last();
    await sh.locator('input').first().fill('5000');
    await sh.getByRole('button', { name: 'Speichern' }).click();
    await A.locator('.budget-left').first().waitFor({ timeout: 5000 });
    assert((await api(A, 'GET', '/api/finance/summary')).json.total === 500000, 'Budget nicht gespeichert');
    await shot(A, 'handy-budget');
  });

  await check('Finanzen: eine Ansicht, Bereiche und Filter im Drei-Punkte-Menü', async () => {
    await go(A, '/finanzen');
    assert((await A.locator('.fin-nav').count()) === 0, 'Bereichsleiste noch da');
    await A.getByText('Letzte Buchungen').waitFor({ timeout: 5000 });
    await calView(A, 'Jahr');
    await A.locator('.fin-period-label, .fin-period').getByText(isoToday().slice(0, 4), { exact: true }).first().waitFor({ timeout: 5000 });
    await calView(A, 'Monat');
    await calView(A, 'Buchungen');
    await calView(A, 'Filtern');
    await A.locator('.sheet').last().getByRole('button', { name: 'Einnahmen' }).first().click();
    await A.locator('.sheet').last().getByRole('button', { name: 'Anzeigen' }).click();
    await A.locator('.chip.on', { hasText: 'Einnahmen' }).click();
    await A.locator('.page-head').getByRole('button', { name: 'Zurück' }).or(A.locator('.page-head').getByRole('link', { name: 'Zurück' })).first().click();
    await A.waitForURL(/\/finanzen$/);
  });

  await check('Mehr: Hinweise vorletzter, Einstellungen letzter Eintrag', async () => {
    await go(A, '/finanzen');
    await A.locator('.bottom-nav button', { hasText: 'Mehr' }).click();
    const names = (await A.locator('.more-grid a').allInnerTexts()).map((t) => t.replace(/\d+/g, '').trim());
    assert(names.at(-1) === 'Einstellungen', `letzter: ${names.at(-1)}`);
    assert(/^Hinweise/.test(names.at(-2)), `vorletzter: ${names.at(-2)}`);
    await A.keyboard.press('Escape');
  });

  await check('Woche: Uhrzeit-Strich über alle Tage, mehrtägige Termine färben den Tag, mehrere schraffieren', async () => {
    const add = (title, from, to, category) => api(A, 'POST', '/api/calendar/events', { calendarId: 'local', title, allDay: true, startDate: isoToday(from), endDate: isoToday(to), category });
    await add('Messe', -1, 1, 'arbeit');
    await add('Besuch', 0, 1);
    await go(A, '/kalender');
    await calView(A, 'Woche');
    await A.locator('.tl-now').first().waitFor({ state: 'attached', timeout: 6000 });
    assert((await A.locator('.tl-now').count()) === 7 && (await A.locator('.tl-now.today').count()) === 1, 'Strich nicht durchgehend');
    await waitFor(async () => (await A.locator('.tl-col').evaluateAll((l) => l.filter((e) => e.style.backgroundImage.includes('repeating-linear-gradient')).length)) >= 1, { msg: 'keine Schraffur' });
    await shot(A, 'handy-woche-mehrtaegig');
    await calView(A, 'Monat');
  });

  await check('Kalender: Monat, Woche und Tag wischen, Woche und Tag mit zwei Fingern zoomen', async () => {
    const cdp = await A.context().newCDPSession(A);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const drag = async (from, to) => {
      await touch('touchStart', from);
      for (let i = 1; i <= 8; i++) {
        await touch('touchMove', from.map(([x, y], k) => [x + ((to[k][0] - x) * i) / 8, y + ((to[k][1] - y) * i) / 8]));
        await A.waitForTimeout(16);
      }
      await touch('touchEnd', []);
      await A.waitForTimeout(350);
    };
    const title = () => A.locator('.cal-nav .strong').innerText();
    await go(A, '/kalender');
    for (const v of ['Monat', 'Woche', 'Tag']) {
      await calView(A, v);
      const before = await title();
      await drag([[330, 450]], [[130, 450]]);
      assert((await title()) !== before, `${v}: Wischen blättert nicht`);
      await drag([[60, 450]], [[260, 450]]);
      assert((await title()) === before, `${v}: zurück ${await title()} statt ${before}`);
      await drag([[60, 450]], [[100, 450]]);
      assert((await title()) === before, `${v}: kurzes Ziehen blättert`);
      assert((await A.locator('.cal-pane').count()) === 1, 'Nachbarn hängen noch');
      if (v === 'Monat') continue;
      const hour = () => A.locator('.tl-hour').nth(3).evaluate((e) => e.getBoundingClientRect().height);
      const h0 = await hour();
      await drag([[200, 330], [200, 570]], [[200, 390], [200, 510]]);
      const h1 = await hour();
      assert(h1 < h0 * 0.7, `${v}: rauszoomen ${h0} → ${h1}`);
      await drag([[200, 390], [200, 510]], [[200, 330], [200, 570]]);
      assert((await hour()) > h1 * 1.5, `${v}: reinzoomen ${h1} → ${await hour()}`);
      assert((await title()) === before, `${v}: Zoomen hat geblättert`);
    }
    await shot(A, 'handy-kalender-tag');
    await calView(A, 'Monat');
  });

  await check('Termin-Assistent: Kategorien umsortieren und anlegen – Schnellauswahl folgt', async () => {
    await go(A, '/kalender?neu=1');
    const chips = A.locator('.sheet .cat-pick .chips button');
    await chips.first().waitFor({ timeout: 6000 });
    const before = (await chips.allInnerTexts()).map((t) => t.trim());
    await A.getByRole('button', { name: 'Kategorien bearbeiten' }).click();
    const ed = A.locator('.sheet').last();
    await ed.getByRole('button', { name: `${before[1]} nach oben` }).click();
    await waitFor(async () => (await chips.first().innerText()).trim() === before[1], { msg: 'Reihenfolge nicht übernommen' });
    await shot(A, 'handy-kategorien');
    await ed.getByRole('button', { name: 'Kategorie', exact: true }).click();
    const one = A.locator('.sheet').last();
    await one.locator('input').first().fill('Verein');
    await one.getByRole('button', { name: 'Speichern' }).click();
    await waitFor(async () => (await chips.allInnerTexts()).some((t) => t.trim() === 'Verein'), { msg: 'neue Kategorie fehlt' });
  });

  await check('Chat: Plus links, Emoji-Auswahl im Feld, meistbenutzte vorne', async () => {
    await go(A, '/chat');
    const box = A.locator('.compose-input');
    const [plus, field, smile] = [await A.locator('.compose-plus').boundingBox(), await box.boundingBox(), await A.locator('.compose-emoji').boundingBox()];
    assert(plus.x + plus.width <= field.x, 'Plus nicht links');
    assert(smile.x > field.x && smile.x + smile.width <= field.x + field.width + 1, 'Emoji-Knopf nicht im Feld');
    await box.fill('Heute Pizza ');
    await A.getByRole('button', { name: 'Emojis', exact: true }).click();
    const panel = A.locator('.emoji-panel');
    await panel.getByRole('button', { name: 'Essen & Trinken' }).click();
    await panel.locator('[data-g="food"]').getByRole('button', { name: '🍕' }).click();
    await panel.locator('[data-g="food"]').getByRole('button', { name: '🥗' }).click();
    await panel.getByRole('button', { name: 'Zeichen löschen' }).click();
    assert((await box.inputValue()) === 'Heute Pizza 🍕', `Feld: ${await box.inputValue()}`);
    await shot(A, 'handy-chat-emoji');
    await A.getByRole('button', { name: 'Senden' }).click();
    await B.waitForTimeout(300);
    await go(A, '/chat');
    await A.getByRole('button', { name: 'Emojis', exact: true }).click();
    assert((await A.locator('.emoji-panel [data-g="top"] button').allInnerTexts()).includes('🍕'), 'nicht gemerkt');
  });

  await check('Belegerkennung mit ChatGPT: Schlüssel speichern → zustimmen → aktiv, Schlüssel entfernen → wieder lokal', async () => {
    await go(A, '/einstellungen/verbindungen');
    const card = A.locator('.card', { hasText: 'Belegerkennung mit ChatGPT' });
    await card.locator('input').first().fill('sk-e2e-nur-fuer-tests');
    await card.getByRole('button', { name: 'Speichern' }).click();
    await A.getByRole('button', { name: 'Einverstanden' }).click();
    await card.getByText('wird für Belege genutzt').waitFor({ timeout: 5000 });
    await card.scrollIntoViewIfNeeded();
    await shot(A, 'handy-chatgpt');
    const engine = async () => (await api(A, 'GET', '/api/me')).json.household.receipts.engine;
    assert((await engine()) === 'openai', 'nicht aktiv');
    await go(A, '/einstellungen/module');
    await shot(A, 'handy-module-ki');
    await go(A, '/einstellungen/verbindungen');
    await card.getByRole('button', { name: 'Schlüssel entfernen' }).click();
    await waitFor(async () => (await engine()) === 'local', { msg: 'nicht zurück auf lokal' });
  });

  await check('Stern, während die App zu war: beim Öffnen sichtbar (von wem, wofür), nur einmal', async () => {
    await go(B, '/');
    await B.waitForTimeout(1500);
    const url = B.url();
    await B.goto('about:blank');
    const bid = (await api(A, 'GET', '/api/me')).json.members.find((m) => m.name === 'Sam').id;
    const r = await api(A, 'POST', '/api/stars', { to: bid, reason: 'Hat den Keller aufgeräumt' });
    assert(r.status === 200, `Stern ${r.status}`);
    await B.goto(url);
    await B.locator('.celebrate-from', { hasText: 'Hat den Keller aufgeräumt' }).waitFor({ timeout: 8000 });
    await B.waitForTimeout(4500);
    await B.reload();
    await B.waitForTimeout(2000);
    assert((await B.locator('.celebrate-pop').count()) === 0, 'Stern erscheint erneut');
  });

  await check('Handy: nur der Inhalt scrollt – Leiste und Kopfzeile bleiben fest, Zurück an alter Stelle', async () => {
    await go(A, '/einstellungen');
    const st = () =>
      A.evaluate(() => ({ win: window.scrollY, main: document.getElementById('main').scrollTop, over: document.documentElement.scrollHeight - innerHeight, head: Math.round(document.querySelector('.page-head').getBoundingClientRect().top), nav: Math.round(innerHeight - document.querySelector('.bottom-nav').getBoundingClientRect().bottom) }));
    await A.evaluate(() => document.getElementById('main').scrollTo(0, 300));
    await A.waitForTimeout(200);
    const a = await st();
    assert(a.win === 0 && a.over <= 0 && a.main === 300 && a.head === 0 && a.nav === 0, JSON.stringify(a));
    await A.evaluate(() => [...document.querySelectorAll('.main a[href="/einstellungen/module"]')][0].click());
    await A.waitForURL(/module/);
    await A.waitForTimeout(300);
    assert((await st()).main === 0, 'neue Seite beginnt nicht oben');
    await A.goBack();
    await A.waitForTimeout(700);
    assert(Math.abs((await st()).main - 300) < 3, `Zurück bei ${(await st()).main}`);
  });

  await check('Offline am Handy: nichts als gespeichert vorgetäuscht, danach genau einmal übertragen', async () => {
    await go(A, '/einkauf');
    await c.ctxA.setOffline(true);
    await A.getByLabel('Produkt hinzufügen').fill('Brot');
    await A.getByLabel('Produkt hinzufügen').press('Enter');
    await A.getByText(/Offline|wartet|nicht gespeichert|Warteschlange/i).first().waitFor({ timeout: 5000 });
    await shot(A, 'handy-offline');
    const viaB = (await shoppingItems(B)).filter((i) => i.name === 'Brot');
    assert(viaB.length === 0, 'Server hat Brot schon, obwohl offline');
    // Neuladen, während offline (Warteschlange bleibt erhalten)
    await A.reload().catch(() => undefined);
    await A.waitForTimeout(800);
    await c.ctxA.setOffline(false);
    await waitFor(async () => (await shoppingItems(B)).filter((i) => i.name === 'Brot').length === 1, { timeout: 15000, msg: 'Brot nicht übertragen' });
    await A.waitForTimeout(1500);
    const n = (await shoppingItems(B)).filter((i) => i.name === 'Brot').length;
    assert(n === 1, `Brot ${n}×`);
  });

  await check('Gleichzeitige Bearbeitung: keine stillen Überschreibungen', async () => {
    const list = (await api(A, 'GET', '/api/tasks')).json;
    const t = (Array.isArray(list) ? list : list.items).find((x) => x.title === 'Fenster putzen');
    const r1 = await api(A, 'PATCH', `/api/tasks/${t.id}`, { title: 'Fenster putzen (innen)', baseVersion: t.version });
    const r2 = await api(B, 'PATCH', `/api/tasks/${t.id}`, { title: 'Fenster putzen (außen)', baseVersion: t.version });
    assert(r1.status === 200 && r2.status === 409, `Status ${r1.status}/${r2.status}`);
  });

  await check('Videoanruf: klingelt, Bild und Ton in beide Richtungen, gleicher Sicherheitscode, Auflegen beendet beide', async () => {
    await c.ctxA.grantPermissions(['camera', 'microphone', 'geolocation']);
    await c.ctxB.grantPermissions(['camera', 'microphone', 'geolocation']);
    await go(B, '/kalender');
    await go(A, '/chat');
    await A.getByRole('button', { name: 'Anrufen' }).click();
    await A.getByRole('menuitem', { name: 'Videoanruf' }).click();
    await B.locator('.call.incoming').waitFor({ timeout: 8000 });
    assert((await W.locator('.call').count()) === 0, 'Wandtablet klingelt mit');
    await B.getByRole('button', { name: 'Annehmen' }).click();
    for (const p of [A, B]) {
      await p.locator('.call.has-video .call-lock .help-btn').waitFor({ timeout: 20000 });
      await waitFor(() => p.locator('.call-remote').evaluate((v) => v.videoWidth > 0 && !v.paused && !v.muted && v.srcObject.getAudioTracks().length === 1), { msg: 'kein Bild/Ton' });
    }
    await shot(A, 'handy-videoanruf');
    const codes = [];
    for (const p of [A, B]) {
      await p.locator('.call-lock .help-btn').click();
      codes.push(await p.locator('.help-pop b').innerText());
      await p.keyboard.press('Escape');
      await p.mouse.click(190, 320);
    }
    assert(/^\d{4} \d{4} \d{4}$/.test(codes[0]) && codes[0] === codes[1], `Codes ${codes}`);
    await A.getByRole('button', { name: 'Auflegen' }).click();
    await B.locator('.call').waitFor({ state: 'detached', timeout: 5000 });
  });

  await check('Sprachnachricht: aufnehmen, beim anderen abspielen – mit Ton, richtiger Länge und Ende', async () => {
    await go(A, '/chat');
    await A.getByRole('button', { name: 'Sprachnachricht aufnehmen' }).click();
    await A.waitForTimeout(2500);
    await A.getByRole('button', { name: /senden|fertig/i }).first().click();
    const last = async () => (await api(B, 'GET', '/api/chat')).json.messages.at(-1);
    await waitFor(async () => (await last()).kind === 'audio', { timeout: 8000, msg: 'nicht gesendet' });
    const m = await last();
    assert(m.file?.mime === 'audio/wav', `Format ${m.file?.mime}`);
    await go(B, '/chat');
    const v = B.locator('.voice').last();
    const level = await B.evaluate(async (u) => {
      const d = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await (await fetch(u)).arrayBuffer());
      return Math.max(...d.getChannelData(0).map(Math.abs));
    }, m.file.url ?? `/api/files/${m.fileId ?? m.file.id}`);
    assert(level > 0.01, `stumm (${level})`);
    await v.getByRole('button', { name: 'Abspielen' }).click();
    await v.getByRole('button', { name: 'Pause' }).waitFor({ timeout: 5000 });
    await v.getByRole('button', { name: 'Abspielen' }).waitFor({ timeout: 8000 });
  });

  await check('Standort: Bewegung kommt ohne Tippen an, Route zeigt Weg und Halte', async () => {
    await api(A, 'PUT', '/api/location/sharing', { on: true });
    await api(A, 'PUT', '/api/location/history', { on: true });
    await c.ctxA.setGeolocation({ latitude: 52.52, longitude: 13.405, accuracy: 10 });
    await go(A, '/einkauf');
    const aId = (await api(A, 'GET', '/api/me')).json.user.id;
    const lat = async () => (await api(B, 'GET', '/api/location')).json.people.find((p) => p.userId === aId)?.position?.lat;
    await waitFor(async () => (await lat()) === 52.52, { timeout: 12000, msg: 'erste Position fehlt' });
    await A.waitForTimeout(5200);
    await c.ctxA.setGeolocation({ latitude: 52.5235, longitude: 13.41, accuracy: 10 });
    await waitFor(async () => (await lat()) === 52.5235, { timeout: 12000, msg: 'Bewegung kommt nicht an' });
    const s = (await api(A, 'POST', '/api/location/sender', {})).json;
    const now = Math.floor(Date.now() / 1000);
    for (const [la, m] of [[52.51, 300], [52.51, 270], [52.515, 260], [52.518, 250]]) {
      const r = await A.request.post(`${new URL(A.url()).origin}/api/location/track`, { headers: { authorization: `Basic ${Buffer.from(`x:${s.password}`).toString('base64')}` }, data: { _type: 'location', lat: la, lon: 13.39, acc: 8, tst: now - m * 60 } });
      assert(r.status() === 200, `Sender ${r.status()}`);
    }
    await go(B, '/standort');
    await B.getByRole('button', { name: 'Route' }).click();
    await B.locator('.route-sum').first().waitFor();
    await waitFor(async () => (await B.locator('.loc-map path.leaflet-interactive').count()) >= 3, { msg: 'keine Route' });
    await B.waitForTimeout(600);
    await shot(B, 'handy-route');
    await api(A, 'PUT', '/api/location/sharing', { on: false });
  });

  await check('Zwei-Faktor-Anmeldung: einrichten, ohne Code kein Einlass, Notfallcode geht, ausschalten', async () => {
    await go(B, '/einstellungen/profil');
    const row = B.locator('.settings-item', { hasText: 'Zwei-Faktor-Anmeldung' });
    await row.click();
    await B.locator('.sheet input').fill(PW_B);
    const [r] = await Promise.all([B.waitForResponse('**/api/me/2fa/start'), B.getByRole('button', { name: 'Weiter' }).click()]);
    const { secret } = await r.json();
    await B.locator('.tfa-qr').waitFor();
    await B.locator('.sheet .code-input').fill(totp(secret));
    await B.getByRole('button', { name: 'Einschalten' }).click();
    const rescue = await B.locator('.tfa-codes code').first().innerText();
    await B.getByRole('button', { name: 'Gespeichert' }).click();
    const tmp = await c.browser.newContext();
    const p = await tmp.newPage();
    await p.goto(new URL(B.url()).origin);
    await p.getByLabel('Anmeldename').fill('sam');
    await p.locator('input[type=password]').fill(PW_B);
    await p.getByRole('button', { name: 'Anmelden' }).click();
    await p.locator('.code-input').fill('ABCDE-FGHJK');
    await p.getByRole('button', { name: 'Anmelden' }).click();
    await p.getByText('Code stimmt nicht').waitFor();
    assert((await api(p, 'GET', '/api/tasks')).status === 401, 'ohne Code drin');
    await p.locator('.code-input').fill(rescue);
    await p.getByRole('button', { name: 'Anmelden' }).click();
    await waitFor(async () => (await api(p, 'GET', '/api/tasks')).status === 200, { msg: 'Notfallcode geht nicht' });
    await tmp.close();
    await row.click();
    await B.locator('.sheet input').fill(PW_B);
    await B.getByRole('button', { name: 'Ausschalten' }).click();
    await waitFor(async () => (await api(B, 'GET', '/api/me')).json.twoFactor === false, { msg: 'nicht ausgeschaltet' });
  });

  await check('Spicy: PIN-Tresor, Aufnahme in der App, im Chat gesperrt, Server sieht nichts', async () => {
    // „ok“ nur beim ersten Festlegen – sonst springt es mit der letzten Ziffer weiter
    const pin = async (p, code, ok = false) => {
      const pad = p.locator('.pinpad');
      await pad.waitFor();
      for (const d of code) await pad.getByRole('button', { name: d, exact: true }).click();
      if (ok) await pad.getByRole('button', { name: 'Bestätigen' }).click();
    };
    await go(A, '/spicy');
    await pin(A, '481516', true);
    await A.getByText('PIN wiederholen').waitFor();
    await pin(A, '481516');
    const code = await A.locator('.spicy-code').innerText();
    await A.getByRole('button', { name: 'Gespeichert' }).click();
    await pin(A, '481516');
    await A.getByText('Noch leer').waitFor();
    await A.getByRole('button', { name: 'Hinzufügen' }).click();
    await A.getByText('Aufnehmen', { exact: true }).click();
    // App-Umschalter: Abdeckung ist im selben Moment da und stört sonst keinen Knopf
    const cover = await A.evaluate(() => {
      const op = () => getComputedStyle(document.querySelector('.spicy-cover')).opacity;
      const before = op();
      window.dispatchEvent(new Event('pagehide'));
      const on = op();
      window.dispatchEvent(new Event('focus'));
      return [before, on, op()];
    });
    assert(cover.join() === '0,1,0', `Abdeckung ${cover}`);
    await pin(A, '481516');
    await A.getByRole('button', { name: 'Hinzufügen' }).click();
    await A.getByText('Aufnehmen', { exact: true }).click();
    await A.getByRole('button', { name: 'Foto aufnehmen' }).click();
    await A.getByRole('button', { name: 'Titel und Details' }).click();
    await A.locator('.sheet input').fill('Geheimtitel');
    await A.getByRole('button', { name: 'Fertig' }).click();
    await A.locator('.spicy-full').getByRole('button', { name: 'Schicken' }).click();
    await A.locator('.spicy-tile img').waitFor();
    await A.locator('.spicy-title', { hasText: 'Geheimtitel' }).waitFor();
    await A.getByText('Ausprobieren', { exact: true }).click();
    await A.getByRole('button', { name: 'Neuer Wunsch' }).click();
    await A.locator('.sheet input').fill('Geheimwunsch');
    await A.getByRole('button', { name: 'Fragen' }).click();
    await A.locator('.spicy-wish', { hasText: 'Geheimwunsch' }).waitFor();
    const raw = JSON.stringify([(await api(A, 'GET', '/api/spicy/items')).json, (await api(A, 'GET', '/api/spicy/wishes')).json, (await api(A, 'GET', '/api/spicy')).json]);
    assert(!raw.includes('Geheimwunsch') && !raw.includes('Geheimtitel') && !raw.includes('image/jpeg'), 'Klartext auf dem Server');
    assert((await api(W, 'GET', '/api/spicy/items')).status === 403, 'am Wandtablet erreichbar');
    // zweites Handy: mit Code verbinden, aus dem Chat ansehen
    await go(B, '/spicy');
    await B.locator('.spicy-field input').fill(code);
    await B.getByRole('button', { name: 'Verbinden', exact: true }).click();
    await pin(B, '270492', true);
    await B.getByText('PIN wiederholen').waitFor();
    await pin(B, '270492');
    await B.locator('.spicy-lock').waitFor();
    await go(B, '/chat');
    await B.locator('.spicy-card').click();
    await B.getByRole('button', { name: 'Ansehen', exact: true }).click();
    await pin(B, '270492');
    await waitFor(() => B.evaluate(() => document.querySelector('.spicy-full img')?.naturalWidth > 0), { msg: 'Bild nicht entschlüsselt' });
    await B.locator('.spicy-info', { hasText: 'Geheimtitel' }).waitFor();
    await shot(B, 'spicy-chat');
    await B.locator('.spicy-full').getByRole('button', { name: 'Schließen' }).click();
    // wieder zu: erneut Warnung und PIN
    await B.locator('.spicy-card').click();
    await B.getByRole('button', { name: 'Ansehen', exact: true }).click();
    await B.locator('.pinpad').waitFor();
    assert((await B.locator('.spicy-full').count()) === 0, 'noch offen');
  });

  await check('Server-Neustart: Wandtablet verbindet sich wieder, Daten vollständig, keine Duplikate', async () => {
    await go(W, '/einkauf');
    await c.stopServer();
    const t0 = Date.now();
    try {
      await W.getByText(/Offline/).first().waitFor({ timeout: 40000 });
    } finally {
      console.log(`    (Offline-Anzeige nach ${Math.round((Date.now() - t0) / 1000)} s)`);
      await c.startServer();
    }
    const t1 = Date.now();
    await waitFor(async () => (await W.locator('.live-dot.off').count()) === 0 && (await W.getByText(/Offline/).count()) === 0, { timeout: 40000, msg: 'keine Wiederverbindung' });
    console.log(`    (wieder verbunden nach ${Math.round((Date.now() - t1) / 1000)} s)`);
    await go(A, '/einkauf');
    await A.getByLabel('Produkt hinzufügen').fill('Butter');
    await A.getByLabel('Produkt hinzufügen').press('Enter');
    await W.locator('.list-item', { hasText: 'Butter' }).waitFor({ timeout: 8000 });
    const names = (await shoppingItems(A)).filter((i) => i.status === 'open').map((i) => i.name);
    assert(new Set(names).size === names.length, `Duplikate: ${names}`);
  });

  await check('Abmelden sperrt Zugriff; falsches Passwort wird abgewiesen', async () => {
    const tmp = await c.browser.newContext();
    const p = await tmp.newPage();
    const bad = await api(p, 'POST', '/api/auth/login', { username: 'alex', password: 'falsch-falsch' });
    assert(bad.status === 401, `falsches Passwort ${bad.status}`);
    const ok = await api(p, 'POST', '/api/auth/login', { username: 'alex', password: PW_A });
    assert(ok.status === 200, `Anmeldung ${ok.status}`);
    await api(p, 'POST', '/api/auth/logout', {});
    const after = await api(p, 'GET', '/api/tasks');
    assert(after.status === 401, `nach Abmelden ${after.status}`);
    await tmp.close();
  });
}

/** Code wie aus einer Authenticator-App (RFC 6238) */
function totp(secret) {
  const bits = [...secret].map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)));
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(m).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}
