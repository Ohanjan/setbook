// Setbook service worker: lets the installed app open with no signal.
// Same-origin files are fetched from the network first so updates show up at once, and fall back to the
// cached copy when the network is down or too slow. Supabase calls are never cached: sync has its own offline outbox.
const CACHE = 'setbook-v5';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'data/curated.js',
  'data/library.js',
  'data/anatomy.js',
  'manifest.webmanifest',
  'icons/mark.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
];
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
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

  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req, req.mode === 'navigate'));
  } else if (FONT_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(req));
  }
});

async function networkFirst(req, isPage) {
  const cache = await caches.open(CACHE);
  // One copy per file: app.js?v=a and app.js?v=b share the key app.js
  const url = new URL(req.url);
  const key = isPage ? 'index.html' : url.origin + url.pathname;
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

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
  return res;
}
