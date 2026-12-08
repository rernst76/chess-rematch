/// <reference lib="webworker" />
/**
 * Service worker (spec §11.5): the app shell works offline, and updates arrive
 * with the next online launch.
 *
 * - Navigations are network-first, falling back to the cached shell.
 * - `/assets/*` are content-hashed, so they're cache-first and never go stale.
 * - `/api/*` is never cached here (2.5 adds an offline review queue in the app).
 *
 * The hashed assets aren't known to this file, so on install it reads them from
 * the current index.html; after each fresh index it drops assets no longer used.
 */
export {};
declare const self: ServiceWorkerGlobalScope;

const CACHE = 'rematch-shell-v1';
const SHELL = '/';

function assetsIn(html: string): string[] {
  return [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]!).filter((u) => !u.startsWith('/api/'));
}

async function cacheShell(): Promise<void> {
  const cache = await caches.open(CACHE);
  const res = await fetch(SHELL, { cache: 'no-store' });
  if (!res.ok) return;
  const html = await res.clone().text();
  const assets = assetsIn(html);
  await cache.put(SHELL, res);
  await Promise.all(assets.map(async (url) => (await cache.match(url)) ?? cache.add(url).catch(() => undefined)));
  // Drop hashed assets the current shell no longer uses.
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path.startsWith('/assets/') && !assets.includes(path)) await cache.delete(req);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(cacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok) event.waitUntil(cacheShell());
          return res;
        } catch {
          return (await caches.match(SHELL)) ?? Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && url.pathname.startsWith('/assets/')) {
        const copy = res.clone();
        event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
      }
      return res;
    })(),
  );
});
