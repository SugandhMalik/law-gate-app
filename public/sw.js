'use strict';
/* Khavora app shell service worker.
 * Caches the shell pages, styles, scripts and images so the app opens like
 * an installed app. API calls are never cached: live data always comes from
 * the network. */
const CACHE = 'khavora-shell-v2';
const SHELL = [
  '/',
  '/index.html',
  '/rider',
  '/rider.html',
  '/admin',
  '/admin.html',
  '/join',
  '/join.html',
  '/style.css',
  '/app.js',
  '/rider.js',
  '/admin.js',
  '/manifest.webmanifest',
  '/images/icon-192.png',
  '/images/icon-512.png',
  '/images/apple-touch-icon.png'
];
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/')) return; // live data: network only
  event.respondWith(
    caches.match(event.request).then(hit => {
      const network = fetch(event.request).then(res => {
        if (res && res.status === 200 && url.origin === self.location.origin) {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(event.request, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || network;
    })
  );
});
