// PNL Fleet Fuel service worker. App shell cached for offline + instant repeat loads.
// Live data (Supabase) is NEVER cached — always hits network so fuel figures stay current.
// ponytail: network-first for own shell (no more stale code), cache-first for versioned CDN libs, network-only API.
const CACHE = 'pnl-v8'; // ponytail: bump only to purge old offline cache — shell no longer needs a bump per edit
const SHELL = [
  './', 'index.html', 'css/styles.css', 'js/app.js', 'asset/pnl-logo.png',
  'https://cdn.jsdelivr.net/npm/chart.js@4.5.0/dist/chart.umd.js',
  'https://cdn.jsdelivr.net/npm/hammerjs@2.0.8/hammer.min.js',
  'https://cdn.jsdelivr.net/npm/chartjs-plugin-zoom@2.0.1/dist/chartjs-plugin-zoom.min.js',
  'https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://cdn.jsdelivr.net/npm/flatpickr@4.6.13/dist/flatpickr.min.css',
  'https://cdn.jsdelivr.net/npm/flatpickr@4.6.13/dist/flatpickr.min.js'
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
  if (u.origin === location.origin) {                      // own shell: network-first so code edits land immediately
    e.respondWith(
      fetch(req).then(res => {
        const cp = res.clone();
        caches.open(CACHE).then(c => c.put(req, cp));       // refresh offline copy
        return res;
      }).catch(() => caches.match(req).then(c =>            // offline: fall back to cache
        c || (req.mode === 'navigate' ? caches.match('index.html') : undefined)))
    );
    return;
  }
  e.respondWith(caches.match(req).then(c => c || fetch(req))); // versioned CDN libs: cache-first (immutable)
});
