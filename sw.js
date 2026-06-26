// PNL Fleet Fuel service worker. App shell cached for offline + instant repeat loads.
// Live data (Supabase) is NEVER cached — always hits network so fuel figures stay current.
// ponytail: bump CACHE on any shell change to invalidate; cache-first shell, network-only API.
const CACHE = 'pnl-v1';
const SHELL = [
  './', 'index.html', 'css/styles.css', 'js/app.js', 'asset/pnl-logo.png',
  'https://cdn.jsdelivr.net/npm/chart.js@4.5.0/dist/chart.umd.js',
  'https://cdn.jsdelivr.net/npm/hammerjs@2.0.8/hammer.min.js',
  'https://cdn.jsdelivr.net/npm/chartjs-plugin-zoom@2.0.1/dist/chartjs-plugin-zoom.min.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                       // POST/PATCH/DELETE: untouched
  const u = new URL(req.url);
  if (u.hostname.endsWith('supabase.co')) return;          // live data: always network
  e.respondWith(
    caches.match(req).then(cached => {
      if (cached) return cached;                           // shell: cache-first
      return fetch(req).then(res => {
        if (res.ok && u.origin === location.origin) {      // runtime-cache same-origin only
          const cp = res.clone();
          caches.open(CACHE).then(c => c.put(req, cp));
        }
        return res;
      }).catch(() => req.mode === 'navigate' ? caches.match('index.html') : undefined);
    })
  );
});
