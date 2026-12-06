// Service worker de Padre Rico v2 (scope /v2/, separado del de la app vieja).
// Red primero: así nunca corre un core.js viejo con un index.html nuevo. Sin internet, usa el cache.
// Con internet LENTO o atorado no se queda esperando: a los 4 s abre la copia guardada completa
// (página y archivos de la misma copia, para no mezclar versiones) y la próxima vez con buena señal se actualiza.
const C = 'pr2-v74';
const FILES = ['./', './index.html', './core.js', './manifest.json', './icon.svg'];
const ESPERA = 4000;
const deCache = new Set(); // pestañas cuya página salió del cache
// `cache: 'reload'` salta la caché HTTP del navegador para que la versión nueva no quede con archivos viejos.
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))); });
self.addEventListener('activate', e => e.waitUntil(Promise.all([
  self.clients.claim(),
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pr2-') && k !== C).map(k => caches.delete(k)))),
])));
const guardar = (req, r) => {
  if (r.ok) { const copia = r.clone(); caches.open(C).then(c => c.put(req, copia)); }
  return r;
};
const delCache = req => caches.match(req, { ignoreSearch: true });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // La app pregunta por sw.js para saber si hay versión nueva: siempre directo a internet, sin guardarlo.
  if (new URL(e.request.url).pathname.endsWith('/sw.js')) return;
  if (e.request.mode === 'navigate') {
    const id = e.resultingClientId;
    // La descarga sigue aunque se use la copia guardada: cuando termina se guarda, y la siguiente vez abre lo nuevo.
    const red = fetch(e.request).then(r => guardar(e.request, r));
    e.waitUntil(red.catch(() => {}));
    e.respondWith(Promise.race([red, new Promise((_, no) => setTimeout(() => no(new Error('red lenta')), ESPERA))])
      .then(r => { deCache.delete(id); return r; })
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
