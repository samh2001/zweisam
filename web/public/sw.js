/* Zweisam Service Worker: App-Hülle offline verfügbar, Push-Benachrichtigungen. Daten (API) werden nie hier zwischengespeichert. */
const SHELL = 'zweisam-shell-v3';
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
          if (res.ok && /\.(png|svg|webmanifest|woff2?)$/.test(url.pathname)) caches.open(SHELL).then((c) => c.put(req, res.clone()));
          return res;
        }),
    ),
  );
});

self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {
    d = { title: 'Zweisam', body: e.data ? e.data.text() : '' };
  }
  e.waitUntil(
    self.registration.showNotification(d.title || 'Zweisam', {
      body: d.body || '',
      tag: d.tag || undefined,
      // mit gleichem Tag trotzdem erneut Ton/Vibration
      renotify: !!d.tag,
      silent: false,
      vibrate: [180, 80, 180],
      timestamp: Date.now(),
      data: { link: d.link || '/' },
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      lang: 'de',
    }).then(() => {
      // App-Symbol mit Zähler (iPhone/Android, wo unterstützt)
      if (self.navigator && 'setAppBadge' in self.navigator) {
        return self.registration.getNotifications().then((n) => self.navigator.setAppBadge(n.length).catch(() => {}));
      }
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  if (self.navigator && 'clearAppBadge' in self.navigator) self.navigator.clearAppBadge().catch(() => {});
  const link = (e.notification.data && e.notification.data.link) || '/';
  e.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of all) {
        if ('focus' in c) {
          await c.focus();
          c.postMessage({ type: 'navigate', link });
          return;
        }
      }
      await self.clients.openWindow(link);
    })(),
  );
});
