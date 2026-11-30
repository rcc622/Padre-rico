// Service worker de Padre Rico v2 (scope /v2/, separado del de la app vieja).
// Red primero para todo: así nunca corre un core.js viejo con un index.html nuevo. Sin internet, usa el cache.
const C = 'pr2-v11';
const FILES = ['./', './index.html', './core.js', './manifest.json', './icon.svg'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(FILES))); });
self.addEventListener('activate', e => e.waitUntil(Promise.all([
  self.clients.claim(),
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pr2-') && k !== C).map(k => caches.delete(k)))),
])));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    const copia = r.clone();
    caches.open(C).then(c => c.put(e.request, copia));
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./index.html'))));
});
