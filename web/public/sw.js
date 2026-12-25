/* Zweisam Service Worker: App-Hülle offline verfügbar, Push-Benachrichtigungen. Daten (API) werden nie hier zwischengespeichert. */
const SHELL = 'zweisam-shell-v9';
const ASSETS = 'zweisam-assets-v1';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icon.svg', '/icon-192.png'])).catch(() => undefined));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const keep = [SHELL, ASSETS];
      for (const k of await caches.keys()) if (!keep.includes(k)) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  // Unveränderliche Bausteine: zuerst Zwischenspeicher
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.open(ASSETS).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) c.put(req, res.clone());
        return res;
      }),
    );
    return;
  }
  // Manifest immer frisch (sonst behält das installierte Android-App-Symbol alte Farben, z. B. die Leiste unten)
  if (url.pathname === '/manifest.webmanifest') {
    e.respondWith(fetch(req).catch(() => caches.match(req).then((r) => r || new Response('{}', { status: 503 }))));
    return;
  }
  // Seitenaufrufe: zuerst Netz (neueste Version), offline die gespeicherte Hülle
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(SHELL).then((c) => c.put('/', res.clone()));
          return res;
        })
        .catch(() => caches.match('/').then((r) => r || new Response('Offline', { status: 503 }))),
    );
    return;
  }
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok && /\.(png|svg|woff2?)$/.test(url.pathname)) caches.open(SHELL).then((c) => c.put(req, res.clone()));
          return res;
        }),
    ),
  );
});

/**
 * Push je Bereich (Aufgaben, Einkauf, Chat …): eine Mitteilung pro Bereich, die sich aktualisiert statt sich zu stapeln.
 * Kommt kurz hintereinander mehr aus demselben Bereich, wird still ergänzt (kein erneutes Brummen).
 */
const QUIET_MS = 20 * 1000;
self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {
    d = { title: 'Zweisam', body: e.data ? e.data.text() : '' };
  }
  e.waitUntil(Promise.all([d.call ? ringCall(d) : d.strong ? showStrong(d) : showGrouped(d), tellApp()]));
});

/** Offene App sofort nachladen lassen */
async function tellApp() {
  for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ type: 'push' });
}

/** Browser erneuert die Push-Adresse von sich aus → gleich wieder anmelden, sonst käme bis zum nächsten Einrichten nichts mehr an */
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil(
    (async () => {
      const key = e.oldSubscription && e.oldSubscription.options.applicationServerKey;
      const sub = e.newSubscription || (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
      if (!sub) return;
      const j = sub.toJSON();
      await fetch('/api/push/subscribe', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys }),
      });
    })().catch(() => {}),
  );
});

/** Anstupsen/Anfrage: bleibt stehen und brummt mehrmals kräftig (Mitteilung wird dreimal neu gemeldet) */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function showStrong(d) {
  const title = `${d.title || 'Zweisam'}`;
  const opts = {
    body: d.body || '',
    tag: d.group || 'nudge',
    renotify: true,
    requireInteraction: true,
    vibrate: [500, 150, 500, 150, 800],
    data: { link: d.link || '/', lines: [], count: 1, at: Date.now() },
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    lang: 'de',
  };
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(1800);
    // schon weggetippt → nicht erneut melden
    if (i && !(await self.registration.getNotifications({ tag: opts.tag })).length) return;
    await self.registration.showNotification(title, { ...opts, timestamp: Date.now() });
  }
}

/**
 * Eingehender Anruf: Mitteilung mit Annehmen/Ablehnen, die immer wieder brummt und läutet, bis abgenommen, abgelehnt oder vorbei.
 * Der Server schickt denselben Anruf alle paar Sekunden nochmal (falls das Handy diese Schleife schlafen legt) – läuft sie noch, reicht das.
 */
const RING_MS = 45 * 1000;
let ringingCall = null;
/** hier weggewischte bzw. beantwortete Anrufe: nicht nochmal läuten */
const doneCalls = new Set();
async function ringCall(d) {
  if (ringingCall === d.call) return;
  const tag = d.group;
  const close = async () => {
    for (const n of await self.registration.getNotifications({ tag })) n.close();
  };
  const show = (silent) =>
    self.registration.showNotification(d.title, {
      body: d.body || '',
      tag,
      renotify: !silent,
      silent,
      requireInteraction: true,
      vibrate: silent ? undefined : [900, 400, 900],
      timestamp: Date.now(),
      data: { link: d.link || '/chat', call: d.call },
      actions: [
        { action: 'accept', title: 'Annehmen' },
        { action: 'decline', title: 'Ablehnen' },
      ],
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      lang: 'de',
    });
  ringingCall = d.call;
  try {
    const until = Date.now() + RING_MS;
    for (let first = true; first || Date.now() < until; first = false) {
      if (!first) await sleep(2600);
      if (doneCalls.has(d.call) || !(await stillRinging(d.call))) {
        // iPhone verlangt zu jedem Push eine Mitteilung – die erste kurz zeigen, auch wenn der Anruf schon vorbei ist
        if (first) await show(true);
        return await close();
      }
      // App ist offen: dort klingelt es schon
      const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).some((c) => c.visibilityState === 'visible');
      if (first || !open) await show(open);
    }
    await close();
  } finally {
    ringingCall = null;
  }
}
self.addEventListener('notificationclose', (e) => {
  const id = e.notification.data && e.notification.data.call;
  if (id) doneCalls.add(id);
});

async function stillRinging(id) {
  try {
    const r = await fetch('/api/calls/current', { credentials: 'same-origin', headers: { accept: 'application/json' } });
    const j = await r.json();
    return !!j.call && j.call.id === id;
  } catch {
    // kein Netz in diesem Moment: lieber weiter läuten (Ende spätestens nach RING_MS)
    return true;
  }
}

async function showGrouped(d) {
  const tag = d.group || d.tag || undefined;
  const line = d.line || d.body || d.title || '';
  let lines = [line];
  let count = 1;
  let buzz = true;
  if (tag) {
    const old = (await self.registration.getNotifications({ tag }))[0];
    const od = old && old.data;
    if (od && Array.isArray(od.lines)) {
      lines = [line, ...od.lines].slice(0, 5);
      count = (od.count || od.lines.length) + 1;
      // Chat und Sterne melden sich immer, alles andere ergänzt kurz hintereinander still
      if (tag !== 'chat' && !d.alert && Date.now() - (od.at || 0) < QUIET_MS) buzz = false;
    }
  }
  const many = count > 1;
  // oben nur die Kategorie, darunter, was passiert ist
  const title = many ? `${d.area || 'Zweisam'} · ${count} neu` : d.title || 'Zweisam';
  const body = many ? lines.join('\n') : d.body || '';
  const link = many ? d.areaLink || d.link || '/' : d.link || '/';
  const actions = !many && d.taskId ? [{ action: 'done', title: 'Erledigt' }, { action: 'later', title: 'Morgen' }] : [];
  await self.registration.showNotification(title, {
    body,
    tag,
    // neuer Bereich oder länger her: Ton/Vibration; sonst still ergänzen
    renotify: !!tag && buzz,
    silent: !buzz,
    vibrate: buzz ? [180, 80, 180] : undefined,
    timestamp: Date.now(),
    data: { link, lines, count, at: buzz ? Date.now() : Date.now() - QUIET_MS / 2, taskId: many ? null : d.taskId || null },
    actions,
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    lang: 'de',
  });
  // App-Symbol mit Zähler (iPhone/Android, wo unterstützt): Anzahl der Bereiche mit Neuem
  if (self.navigator && 'setAppBadge' in self.navigator) {
    const n = await self.registration.getNotifications();
    await self.navigator.setAppBadge(n.length).catch(() => {});
  }
}

/** Aufgabe direkt aus der Mitteilung erledigen / auf morgen schieben */
async function taskAction(id, action) {
  const url = action === 'done' ? `/api/tasks/${id}/complete` : `/api/tasks/${id}/postpone`;
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'idempotency-key': `${action}-${id}-${Date.now()}` },
    body: JSON.stringify(action === 'done' ? {} : { days: 1 }),
  });
  return res.ok;
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  if (self.navigator && 'clearAppBadge' in self.navigator) self.navigator.clearAppBadge().catch(() => {});
  const data = e.notification.data || {};
  const link = data.link || '/';
  const accept = !!data.call && e.action === 'accept';
  e.waitUntil(
    (async () => {
      if (data.call) {
        doneCalls.add(data.call);
        if (e.action === 'decline') {
          await fetch(`/api/calls/${data.call}/end`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: '{}' }).catch(() => {});
          return;
        }
      }
      // Knopf „Erledigt“/„Morgen“: im Hintergrund, App nur öffnen, wenn es nicht klappt (z. B. Foto verlangt)
      if ((e.action === 'done' || e.action === 'later') && data.taskId) {
        const ok = await taskAction(data.taskId, e.action).catch(() => false);
        if (ok) return;
      }
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of all) {
        if ('focus' in c) {
          await c.focus();
          c.postMessage(accept ? { type: 'accept', call: data.call } : { type: 'navigate', link });
          return;
        }
      }
      await self.clients.openWindow(accept ? `${link}?annehmen=${data.call}` : link);
    })(),
  );
});
