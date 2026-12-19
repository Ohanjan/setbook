// Setbook service worker: lets the installed app open with no signal.
// Same-origin files are fetched from the network first so updates show up at once, and fall back to the
// cached copy when the network is down or too slow. Supabase calls are never cached: sync has its own offline outbox.
const CACHE = 'setbook-v17';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'food.js', 'barcode.js',
  'data/foods.js',
  'i18n/cs.js',
  'i18n/i18n.js',
  'data/curated.js',
  'data/library.js',
  'data/anatomy.js',
  'fonts/archivo-latin.woff2',
  'fonts/archivo-latin-ext.woff2',
  'privacy.html',
  'terms.html',
  'manifest.webmanifest',
  'icons/mark.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
];
const SLOW_MS = 3000;

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new worker never stores the previous version's files
  event.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('setbook-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) event.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  // One copy per file: app.js?v=a and app.js?v=b share the key app.js
  const url = new URL(req.url);
  // The app page is cached as index.html whatever its address; other pages (privacy, terms) under their own name
  const isApp = req.mode === 'navigate' && /\/(index\.html)?$/.test(url.pathname);
  const key = isApp ? 'index.html' : url.origin + url.pathname;
  // no-cache: always ask the server whether the file changed (a cheap 304 when it didn't)
  const fromNet = fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res.ok) cache.put(key, res.clone());
    return res;
  });
  fromNet.catch(() => {});
  const slow = new Promise((resolve) => setTimeout(resolve, SLOW_MS, null));
  try {
    const first = await Promise.race([fromNet, slow]);
    if (first) return first;
  } catch (e) { /* offline: use the cache */ }
  const cached = await cache.match(key);
  if (cached) return cached;
  return fromNet; // nothing cached yet: wait for the network after all
}
