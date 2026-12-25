// Network-First Service Worker so GitHub/Vercel updates reflect immediately on every device
const CACHE_NAME = 'pebbl-pwa-v28';
const SHELL_ASSETS = ['./', './index.html', './styles.css', './character.js', './parser.js', './api.js', './firebase-sync.js', './firebase-applet-config.json', './app.js', './manifest.json', './icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png', './assets/examples/pebble-ceramic.webp', './assets/examples/pebble-plush.webp', './assets/examples/pebble-voxel.webp'];

self.addEventListener('install', function (event) {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(SHELL_ASSETS).catch(function () {});
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE_NAME; }).map(function (k) { return caches.delete(k); }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first: always pull latest GitHub/Vercel build when online, fallback to cache offline
  event.respondWith(
    fetch(req).then(function (res) {
      if (res && res.status === 200) {
        const clone = res.clone();
        caches.open(CACHE_NAME).then(function (cache) { cache.put(req, clone); });
      }
      return res;
    }).catch(function () {
      return caches.match(req);
    })
  );
});
