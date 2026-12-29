/* Telnexa service worker.
   App shell cached; same-origin static GETs stale-while-revalidate;
   /api and socket.io are always network-only (live playback state). */
const CACHE = 'telnexa-shell-v27';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/telnexa-icon.png', '/telnexa-logo.png', '/favicon.ico'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('message', (e) => {
  if (e.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Live data: never cache API or socket traffic.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) return;
  if (url.origin !== self.location.origin) return; // fonts, YouTube, weather…

  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  // Stale-while-revalidate for static assets.
  e.respondWith(
    caches.match(e.request).then((cached) => {
      const network = fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});

/* ---- Web Push (v6): new uploads, reminders, announcements ---- */
self.addEventListener('push', (e) => {
  let payload = {};
  try { payload = e.data ? e.data.json() : {}; } catch {
    payload = { title: 'Telnexa', body: e.data ? e.data.text() : '' };
  }
  const title = payload.title || 'Telnexa';
  const url = payload.url || payload.data?.url || '/';
  const options = {
    body: payload.body || payload.message || '',
    icon: payload.icon || '/icon-192.png',
    badge: payload.badge || '/icon-192.png',
    tag: payload.tag || undefined,
    renotify: !!payload.tag,
    timestamp: payload.timestamp || Date.now(),
    data: { ...(payload.data || {}), url },
    actions: Array.isArray(payload.actions) ? payload.actions : undefined,
  };
  e.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const rawUrl = e.notification.data?.url || '/';
  const target = new URL(rawUrl, self.location.origin).href;
  e.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Focus an existing Telnexa tab and navigate it to the target.
    if (new URL(target).origin === self.location.origin) {
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
          try { await client.navigate(target); } catch { /* focus anyway */ }
          return client.focus();
        }
      }
    }
    return self.clients.openWindow(target);
  })());
});

/* Browsers may rotate a push subscription; re-subscribe with the same
   options and tell the server about the new endpoint. The page also
   re-checks subscription state on Profile visits. */
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    try {
      const options = e.oldSubscription?.options;
      if (!options) return;
      const sub = await self.registration.pushManager.subscribe(options);
      // Auth lives in localStorage (unreachable here); the page syncs the
      // endpoint on next visit, so just make sure a subscription exists.
      return sub;
    } catch { /* page-side Enable flow will repair it */ }
  })());
});
