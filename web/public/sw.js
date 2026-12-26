/* Keeps the app itself available offline. The last scorecard is kept by the page in localStorage. */
const CACHE = 'krikbuzz-shell-v1';

async function cacheShell() {
  const cache = await caches.open(CACHE);
  const page = await fetch('/', { cache: 'reload' });
  const html = await page.clone().text();
  await cache.put('/', page);
  const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]);
  await cache.addAll(assets);
  for (const css of assets.filter((a) => a.endsWith('.css'))) {
    const text = await (await cache.match(css)).text();
    const fonts = [...text.matchAll(/url\(["']?(\/[^"')]*anek-latin-latin-[^e"')][^"')]*\.woff2)/g)].map((m) => m[1]);
    await cache.addAll([...new Set(fonts)]);
  }
  // Drop files from older builds.
  const keep = new Set(['/', ...assets]);
  for (const req of await cache.keys()) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith('/assets/') && !keep.has(pathname) && !pathname.endsWith('.woff2')) await cache.delete(req);
  }
}

self.addEventListener('install', (e) => e.waitUntil(cacheShell().then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          // A new deploy has new asset names, so refresh the cached shell with it.
          if (res.ok) e.waitUntil(cacheShell().catch(() => {}));
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }
  e.respondWith(caches.match(e.request).then((hit) => hit ?? fetch(e.request)));
});

self.addEventListener('push', (e) => {
  const n = e.data.json();
  // One tag per match: a new wicket replaces the old alert instead of stacking up.
  e.waitUntil(self.registration.showNotification(n.title, { body: n.body, tag: n.tag, icon: '/icon-192.png', data: { url: n.url } }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((open) => (open[0] ? open[0].focus() : self.clients.openWindow(e.notification.data.url))),
  );
});
