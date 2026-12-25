/* ShelterLink service worker — root scope, versioned static cache. */
const CACHE_VERSION = 'shelterlink-__SW_VERSION__';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
// The document is shipped with the worker, not stored as a Cache Storage entry.
const OFFLINE_HTML = __OFFLINE_HTML__;
const PRECACHE_URLS = [
  '/public/css/custom.css',
  '/public/icons/icon-192.png',
  '/public/icons/icon-512.png',
  '/public/manifest.webmanifest',
  '/js/pwa.js',
  '/js/offlinePage.js',
  '/public/icons/apple-touch-icon.png',
  '/public/icons/badge-96.png',
  '/public/icons/maskable-192.png',
  '/public/css/vendor/pico-2.1.1.min.css',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    for (const url of PRECACHE_URLS) {
      const response = await fetch(url, { redirect: 'error' });
      const type = response.headers.get('content-type') || '';
      if (!response.ok || /(?:text\/html|application\/json)/i.test(type)) {
        throw new Error(`Invalid static asset: ${url}`);
      }
      await cache.put(url, response);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== STATIC_CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'CLEAR_USER_CACHE') return;
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
      if (event.ports && event.ports[0]) event.ports[0].postMessage({ ok: true });
    } catch (_) {
      if (event.ports && event.ports[0]) event.ports[0].postMessage({ ok: false });
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => new Response(OFFLINE_HTML, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })));
    return;
  }
  // Only the fixed public asset list is eligible for offline fallback. No runtime writes.
  if (PRECACHE_URLS.includes(url.pathname) && !url.search) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(request)) || Response.error()));
  }
});

// Push handlers
function sanitiseNotificationUrl(url) {
  const raw = String(url || '');
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  return '/launch';
}

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    try {
      payload = { body: event.data ? event.data.text() : '' };
    } catch {
      payload = {};
    }
  }
  const title = payload.title || 'ShelterLink';
  const url = sanitiseNotificationUrl(payload.url);
  const tag =
    payload.tag ||
    `${payload.type || 'general'}-${payload.opportunityId || payload.threadId || ''}`;
  const options = {
    body: payload.body || '',
    icon: '/public/icons/icon-192.png',
    badge: '/public/icons/badge-96.png',
    tag,
    renotify: payload.type === 'urgent_cover',
    data: { url },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = sanitiseNotificationUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find((client) => {
        try {
          return new URL(client.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      if (existing && 'focus' in existing) {
        await existing.focus();
        if ('navigate' in existing) await existing.navigate(url);
        return;
      }
      await self.clients.openWindow(url);
    })()
  );
});

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        let key = event.oldSubscription && event.oldSubscription.options
          ? event.oldSubscription.options.applicationServerKey
          : null;
        if (!key) {
          const res = await fetch('/api/push/vapid-public-key', { credentials: 'same-origin' });
          const body = await res.json();
          if (!body.publicKey) return;
          key = urlBase64ToUint8Array(body.publicKey);
        }
        const subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        });
        await fetch('/api/push/subscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription }),
        });
      } catch (error) {
        console.warn('[SW] pushsubscriptionchange failed:', error);
      }
    })()
  );
});
