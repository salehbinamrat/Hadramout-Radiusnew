const CACHE_NAME = 'hadramout-pwa-v32';
const OFFLINE_URL = '/offline';
const STATIC_ASSETS = [
  OFFLINE_URL,
  '/manifest.json',
  '/pwa/icon-192.png',
  '/pwa/icon-512.png',
];

function escapeHtmlAttr(value) {
  return String(value || '/')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeSameOriginUrl(rawPath) {
  try {
    const candidate = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : '/';
    if (candidate.startsWith('//') || /^(?:javascript|data|vbscript):/i.test(candidate)) {
      return new URL('/', self.location.origin);
    }
    const parsed = new URL(candidate, self.location.origin);
    if (parsed.origin !== self.location.origin) {
      return new URL('/', self.location.origin);
    }
    return parsed;
  } catch {
    return new URL('/', self.location.origin);
  }
}

function offlineFallbackResponse(returnUrl) {
  const safePath = sanitizeSameOriginUrl(returnUrl).pathname;
  const retUrl = escapeHtmlAttr(safePath);
  return new Response(
    `<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>حضرموت راديوس — غير متصل</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: radial-gradient(circle at top, #0b2942, #020912 70%); color: #e6faff; font-family: Arial, sans-serif; }
      main { width: min(92vw, 440px); padding: 32px; border: 1px solid rgba(34, 211, 238, 0.28); border-radius: 24px; background: rgba(2, 13, 22, 0.92); box-shadow: 0 20px 60px rgba(6, 182, 212, 0.18); }
      h1 { margin: 0 0 12px; font-size: 26px; }
      p { margin: 0 0 10px; color: rgba(230, 250, 255, 0.78); line-height: 1.6; }
      a { display: inline-block; margin-top: 16px; padding: 12px 18px; border-radius: 999px; color: #041018; background: linear-gradient(135deg, #67e8f9, #06b6d4); text-decoration: none; font-weight: 700; }
    </style>
  </head>
  <body>
    <main>
      <h1>⚡ لا يوجد اتصال بالإنترنت</h1>
      <p>تعذر الاتصال بخادم حضرموت راديوس. يرجى التحقق من اتصال الإنترنت ثم المحاولة مرة أخرى.</p>
      <a href="${retUrl}">إعادة المحاولة</a>
    </main>
  </body>
</html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

const isApiRequest = (url) =>
  url.pathname === '/api' ||
  url.pathname.startsWith('/api/') ||
  url.pathname === '/uploads' ||
  url.pathname.startsWith('/uploads/');

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys
        .filter((key) => key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    )).then(async () => {
      const cache = await caches.open(CACHE_NAME);
      const entries = await cache.keys();
      await Promise.all(entries.filter((req) => isApiRequest(new URL(req.url))).map((req) => cache.delete(req)));
      await self.clients.claim();
    })
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  if (url.origin !== self.location.origin || isApiRequest(url)) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const networkResponse = await fetch(request);
        const cache = await caches.open(CACHE_NAME);
        if (networkResponse.ok && !/no-store|private/i.test(networkResponse.headers.get('cache-control') || '')) {
          await Promise.resolve(cache.put(request, networkResponse.clone())).catch(() => {});
        }
        return networkResponse;
      } catch {
        const cachedPage = await caches.match(request);
        if (cachedPage) {
          return cachedPage;
        }

        const offlinePage = await caches.match(OFFLINE_URL);
        return offlinePage || offlineFallbackResponse(new URL(request.url).pathname);
      }
    })());
    return;
  }

  if (url.pathname.startsWith('/_next/static/') || STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);

      if (cached) {
        fetch(request).then((response) => cache.put(request, response.clone())).catch(() => undefined);
        return cached;
      }

      const networkResponse = await fetch(request);
      cache.put(request, networkResponse.clone());
      return networkResponse;
    })());
  }
});

self.addEventListener('push', (event) => {
  if (!event.data) {
    return;
  }

  let payload = {};

  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'حضرموت راديوس', body: event.data.text() };
  }

  const title = payload.title || 'حضرموت راديوس';
  const safeTarget = sanitizeSameOriginUrl(payload.url || (payload.data && payload.data.url) || '/');
  const options = {
    body: payload.body || '',
    icon: payload.icon || '/pwa/icon-192.svg',
    badge: payload.badge || '/pwa/badge.svg',
    image: payload.image,
    tag: payload.tag || 'hadramout-notification',
    requireInteraction: Boolean(payload.requireInteraction),
    silent: false,
    vibrate: [200, 100, 200],
    data: { ...(payload.data || {}), url: safeTarget.pathname + safeTarget.search + safeTarget.hash },
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => {
          client.postMessage({
            type: 'PUSH_RECEIVED',
            title,
            body: options.body,
            url: options.data.url,
            tag: options.tag,
          });
        });
      }),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const parsedTarget = sanitizeSameOriginUrl(data.url || data.link || '/');
  const targetUrl = parsedTarget.href;
  const targetPathname = parsedTarget.pathname;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((c) => {
        try {
          const cu = new URL(c.url);
          return cu.origin === self.location.origin && cu.pathname.startsWith(targetPathname);
        } catch {
          return false;
        }
      });

      if (existing && 'focus' in existing) {
        existing.postMessage({ type: 'NOTIFICATION_CLICK', url: targetUrl, data });
        return existing.focus();
      }

      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }

      return undefined;
    })
  );
});

// Notify open windows when the browser rotates push keys so the app re-subscribes cleanly
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      clients.forEach((client) => {
        client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' });
      });
    })
  );
});