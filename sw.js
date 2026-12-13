/* Cache only the static application shell. Never cache API or user records. */
const CACHE = 'golden-box-shell-v5';
const SHELL = ['./index.html', './offline.html', './manifest.webmanifest', './icon.svg', './assets/frankit-consult-flyer.png', './assets/frankit-consult-landmark.png', './assets/golden-box-login-banner.png'];
const APP_PATH = new URL('./index.html', self.location.href).pathname;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('golden-box-') && key !== CACHE).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/api') || url.pathname.includes('/api/')) return;

  if (request.mode === 'navigate' && url.pathname === APP_PATH) {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE).then(cache => cache.put('./index.html', copy)));
      }
      return response;
    }).catch(async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(request)) || (await cache.match('./index.html')) || cache.match('./offline.html');
    }));
    return;
  }

  event.respondWith(caches.open(CACHE).then(cache => cache.match(request)).then(cached => cached || fetch(request)));
});
