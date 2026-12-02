const CACHE = 'srca-shell-v2.0.2';
const FILES = ['index.html', 'assets/app.css', 'assets/logo.svg', 'assets/icon-192.png', 'assets/icon-512.png', 'icon.svg', 'manifest.json', 'privacy.html', 'client/app.js', 'client/storage.js', 'client/sync.js', 'client/photos.js', 'shared/validation.js'];
const urls = FILES.map(file => new URL(file, self.registration.scope).href);
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(urls))));
// Keep an in-progress form on its matching code until the worker accepts an update.
self.addEventListener('message', event => { if (event.data === 'ACTIVATE_UPDATE') self.skipWaiting(); });
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key !== CACHE && (key.startsWith('srca-shell-') || key === 'srca-v1')) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  if (event.request.mode === 'navigate') {
    const scope = new URL(self.registration.scope).pathname;
    if (![scope, `${scope}index.html`].includes(url.pathname)) return;
    event.respondWith(caches.open(CACHE).then(cache => cache.match(urls[0])).then(cached => cached || fetch(event.request)));
  } else if (urls.includes(url.href)) event.respondWith(caches.open(CACHE).then(cache => cache.match(event.request)).then(cached => cached || fetch(event.request)));
});
// Vault keys exist only in unlocked pages. Closed-app upload is intentionally
// unavailable rather than persisting a decryption key beside encrypted data.
self.addEventListener('sync', event => {
  if (event.tag === 'srca-sync') event.waitUntil(self.clients.matchAll({ type: 'window' }).then(clients => clients.forEach(client => client.postMessage('SYNC_REQUEST'))));
});
