// Offline shell: the page is fetched fresh when online, built assets (hashed names) come from cache.
const CACHE = 'air-purifier-v1';

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './manifest.webmanifest'])));
});

self.addEventListener('activate', (e) => {
  // Only older app shells are dropped; the avatar cache of the page (air-purifier-avatars) stays.
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('air-purifier-v') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // Statistics page and API answers are always live: never cached, never replace the app shell.
  if (url.pathname.startsWith('/api/') || url.pathname === '/stats' || url.pathname.startsWith('/stats/') || url.pathname === '/stats-login' || url.pathname === '/stats-login.js' || url.pathname === '/admin' || url.pathname === '/admin.html' || url.pathname === '/gate.js') return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      // Only the app itself is kept for offline use: not the sign-in page or an error, which share the same address.
      if (res.ok && url.pathname === new URL('./', location).pathname) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('./', copy));
      }
      return res;
    }).catch(() => caches.match('./')));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then(async (c) => {
        await c.put(req, copy);
        // A built file has a hashed name (assets/index-abc123.js): the copies of its older builds are dropped, so the cache does not grow with every update.
        const m = new URL(req.url).pathname.match(/^(.*\/)([^/]*?)-[\w-]{6,}(\.[a-z0-9]+)$/);
        if (!m) return;
        for (const k of await c.keys()) {
          const u = new URL(k.url);
          if (u.href !== req.url && u.pathname.startsWith(m[1] + m[2] + '-') && u.pathname.endsWith(m[3]) && /^[\w-]{6,}$/.test(u.pathname.slice((m[1] + m[2] + '-').length, -m[3].length))) await c.delete(k);
        }
      });
    }
    return res;
  })));
});
