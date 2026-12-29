// Service worker: makes the site installable as an app and lets it open on a weak connection.
// Bump CACHE when files change so old copies are cleared.
const CACHE = 'vh-consult-v7';
const CORE = [
  './', './index.html', './policy.html', './manifest.webmanifest',
  './logo.png', './favicon-32.png', './favicon-192.png', './icon-512.png',
  './doctor.jpg', './doctor-640.jpg'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first (always the latest page and prices), falling back to the saved copy when offline.
self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  // Payment checks and video links must always reach the server, never a saved copy
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/join') return;
  event.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true })
        .then(hit => hit || (req.mode === 'navigate' ? caches.match('./index.html') : undefined)))
  );
});
