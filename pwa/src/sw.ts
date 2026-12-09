/// <reference lib="webworker" />
/**
 * Service worker (spec §11.5): the app shell works offline, and updates arrive
 * with the next online launch.
 *
 * - Navigations are network-first, falling back to the cached shell.
 * - `/assets/*` are content-hashed, so they're cache-first and never go stale.
 * - `/api/*` is never cached here (2.5 adds an offline review queue in the app).
 * - `/engine/<version>/*` (Stockfish, plan 2.7) is cache-first in its own cache,
 *   which survives shell updates: it's ~1.9 MB and changes only with the engine
 *   version. Other versions' files are dropped on activate.
 *
 * The hashed assets aren't known to this file, so on install it reads them from
 * the current index.html; after each fresh index it drops assets no longer used.
 */
export {};
declare const self: ServiceWorkerGlobalScope;

declare const __ENGINE_DIR__: string;

const CACHE = 'rematch-shell-v1';
const ENGINE_CACHE = 'rematch-engine-v1';
const ENGINE_DIR: string = __ENGINE_DIR__;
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
      for (const key of await caches.keys()) if (key !== CACHE && key !== ENGINE_CACHE) await caches.delete(key);
      const engine = await caches.open(ENGINE_CACHE);
      for (const req of await engine.keys()) if (!new URL(req.url).pathname.startsWith(ENGINE_DIR)) await engine.delete(req);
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

  if (url.pathname.startsWith('/engine/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ENGINE_CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok && url.pathname.startsWith(ENGINE_DIR)) event.waitUntil(cache.put(req, res.clone()));
        return res;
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
