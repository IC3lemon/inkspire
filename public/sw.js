// Offline: the page itself is fetched fresh when there's a network, everything else has a
// content hash in its name and can be kept forever.
const CACHE = 'inkspire-1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/api/')) return;
  const keep = async (r) => {
    if (r.ok) (await caches.open(CACHE)).put(e.request, r.clone());
    return r;
  };
  if (u.pathname.includes('/assets/')) e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request).then(keep)));
  else e.respondWith(fetch(e.request).then(keep).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
