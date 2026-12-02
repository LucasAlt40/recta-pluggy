/*
 * Recta service worker: makes the app installable and opens it instantly.
 * - Never touches /api: financial data is always live and never stored by the browser.
 * - Built assets (/assets/*, hashed names) are cached once (cache first).
 * - Pages: network first; offline, the last app shell is shown (it then says it is offline).
 */
// v2: drops the v1 cache, which could hold a page in place of a script (blank screen).
const VERSION = 'recta-v2';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
/** Built files of old versions pile up after each update: keep only the most recent ones. */
const MAX_ASSETS = 120;

async function trimAssets(cache) {
  const assets = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith('/assets/'));
  for (const old of assets.slice(0, Math.max(0, assets.length - MAX_ASSETS))) await cache.delete(old);
}

const isHtml = (res) => (res.headers.get('content-type') || '').includes('text/html');

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          // Only the real page: an error (e.g. 502 while the server restarts) never replaces it.
          if (res.ok && isHtml(res)) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((res) => {
            if (res.ok && !isHtml(res)) {
              const copy = res.clone();
              caches.open(VERSION).then((c) => c.put(request, copy).then(() => trimAssets(c)));
            }
            return res;
          }),
      ),
    );
  }
});
