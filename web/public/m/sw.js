// Service worker mínimo de la versión móvil: guarda solo la pantalla (no datos) para abrir sin señal.
const C = 'erp-m-v4', P = 'erp-m-fotos', F = ['/m/', '/m/app.js', '/m/manifest.webmanifest', '/icon.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(C).then((c) => c.addAll(F))); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C && k !== P).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method === 'GET' && u.origin === location.origin && u.pathname.startsWith('/m/fotos/')) { // fotos de productos: se muestran al instante y se actualizan en segundo plano
    e.respondWith(caches.open(P).then((c) => c.match(e.request).then((hit) => { const net = fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; }); net.catch(() => {}); return hit || net.catch(() => Response.error()); })));
    return;
  }
  if (e.request.method !== 'GET' || u.origin !== location.origin || !F.includes(u.pathname)) return;
  // La pantalla se abre al instante desde lo guardado y se actualiza en segundo plano (así no aparece la página de "despertando" del servidor).
  e.respondWith(caches.match(e.request).then((hit) => {
    const net = fetch(e.request).then((r) => { const ct = r.headers.get('content-type') || ''; if (r.ok) r.clone().text().then((x) => { if (!ct.includes('html') || x.includes('id="app"')) caches.open(C).then((c) => c.put(e.request, new Response(x, { headers: { 'Content-Type': ct } }))); }); return r; });
    net.catch(() => {});
    return hit || net.catch(() => caches.match(e.request));
  }));
});
