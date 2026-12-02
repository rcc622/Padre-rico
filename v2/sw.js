// Service worker de Padre Rico v2 (scope /v2/, separado del de la app vieja).
// Red primero: así nunca corre un core.js viejo con un index.html nuevo. Sin internet, usa el cache.
// Con internet LENTO o atorado no se queda esperando: a los 4 s abre la copia guardada completa
// (página y archivos de la misma copia, para no mezclar versiones) y la próxima vez con buena señal se actualiza.
const C = 'pr2-v21';
const FILES = ['./', './index.html', './core.js', './manifest.json', './icon.svg'];
const ESPERA = 4000;
const deCache = new Set(); // pestañas cuya página salió del cache
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(FILES))); });
self.addEventListener('activate', e => e.waitUntil(Promise.all([
  self.clients.claim(),
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pr2-') && k !== C).map(k => caches.delete(k)))),
])));
const conTiempo = (req, ms) => new Promise((ok, no) => {
  const t = setTimeout(() => no(new Error('red lenta')), ms);
  fetch(req).then(r => { clearTimeout(t); ok(r); }, err => { clearTimeout(t); no(err); });
});
const guardar = (req, r) => {
  if (r.ok) { const copia = r.clone(); caches.open(C).then(c => c.put(req, copia)); }
  return r;
};
const delCache = req => caches.match(req, { ignoreSearch: true });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    const id = e.resultingClientId;
    e.respondWith(conTiempo(e.request, ESPERA).then(r => { deCache.delete(id); return guardar(e.request, r); })
      .catch(async () => {
        const r = (await delCache(e.request)) || (await caches.match('./index.html'));
        if (!r) return fetch(e.request); // primera vez, sin copia: no queda más que esperar a la red
        deCache.add(id);
        return r;
      }));
    return;
  }
  if (deCache.has(e.clientId)) {
    e.respondWith(delCache(e.request).then(r => r || fetch(e.request)));
    return;
  }
  e.respondWith(fetch(e.request).then(r => guardar(e.request, r)).catch(() => delCache(e.request).then(r => r || Response.error())));
});
