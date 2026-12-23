/*
 * Orbit service worker: makes the app open fast and work offline.
 * - Pages: network first, so a new version shows up as soon as you are online;
 *   the cached copy is used when offline, or when the network hasn't answered within
 *   a few seconds (a stalled Wi-Fi looks "online" but never answers).
 * - Built files (hashed names), icons and fonts: cache first, since they never change.
 * Only GET requests to this site and Google Fonts are handled. Firebase, Google
 * sign-in and the Orbit API always go straight to the network.
 */
// v2: v1 kept serving a stale saved page for in-app addresses (see isAppPage); a new name drops those copies.
const VERSION = 'v2';
const PAGES = `orbit-pages-${VERSION}`;
const ASSETS = `orbit-assets-${VERSION}`;
const MAX_ASSETS = 150;
const scope = new URL(self.registration.scope);
const shell = new URL('./', scope).href;
const files = ["assets/ConnectPage-Bp0Yutlr.js","assets/DesktopAuthPage-CHGF9qS6.js","assets/GraphView-Cqh2vqwv.js","assets/Settings-DK0mNkaw.js","assets/aiService-BLoeTq9B.js","assets/core-BrXq0wPV.js","assets/dist-CUhgVqMK.js","assets/dist-js-BGg3dhNc.js","assets/dist-js-TABhVe5Q.js","assets/engine-CWQNGHOO.js","assets/esm-D2fAIBoD.js","assets/esm-DJ6uYQ47.js","assets/esm-h9RBMFrg.js","assets/event-S6jrA9g6.js","assets/firebase-Bl8hIkDV.js","assets/index-CMunEEvY.css","assets/index-D9S5R41M.js","assets/jszip.min-DHI56sS5.js","assets/react-CGN178Rk.js","assets/rolldown-runtime-COiEfhsA.js","assets/uiStore-D8__uOUK.js","assets/web-BWgsFPy7.js","assets/web-CvT2b4oD.js","assets/web-eaag0tLK.js","assets/window-cyLVRQzR.js"];
const required = new Set(files.map((path) => new URL(path, scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    // Install all hashed assets before replacing the last working shell. On a partial download
    // the existing worker remains active and the browser can retry on its next update check.
    const assets = await caches.open(ASSETS);
    const existing = new Set((await assets.keys()).map((request) => request.url));
    await assets.addAll([...required].filter((url) => !existing.has(url)));
    const page = await fetch(shell, { cache: 'reload' });
    if (!page.ok) throw new Error('Orbit: offline page unavailable');
    const html = await page.clone().text();
    const entry = html.match(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/)?.[1];
    if (!entry || !required.has(new URL(entry, scope).href)) throw new Error('Orbit: page and offline build differ');
    await (await caches.open(PAGES)).put(shell, page);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([PAGES, ASSETS]);
    for (const key of await caches.keys()) {
      if (/^orbit-(pages|assets)-v\d+$/.test(key) && !keep.has(key)) await caches.delete(key);
    }
    // Never navigate an open editor: the update notice lets the user save and reload.
    await self.clients.claim();
  })());
});

async function trim(cache) {
  const keys = await cache.keys();
  const stale = keys.filter((request) => !required.has(request.url));
  const count = Math.max(0, keys.length - MAX_ASSETS);
  for (const request of stale.slice(0, count)) await cache.delete(request);
}

const PAGE_TIMEOUT = 3000;

// GitHub Pages serves in-app addresses (/o/…, /settings, /desktop-auth) through 404.html, which is the
// same app shell but arrives with status 404. That is a good page, not an error.
const isAppPage = (response) =>
  response.ok || (response.status === 404 && (response.headers.get('content-type') || '').includes('text/html'));

async function networkFirstPage(event) {
  const cache = await caches.open(PAGES);
  // The install step owns the offline shell. A newer online page may reference files
  // the next worker has not finished fetching yet; never evict the known-good copy here.
  const fromNetwork = fetch(event.request);
  const cached = await cache.match(shell);
  if (!cached) return fromNetwork.catch(() => Response.error());
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), PAGE_TIMEOUT));
  // A server error (GitHub Pages sometimes answers 500) also falls back to the saved copy.
  const winner = await Promise.race([fromNetwork.then((r) => (isAppPage(r) ? r : null)).catch(() => null), slow]);
  return winner ?? cached;
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok || response.type === 'opaque') {
    // A full cache should not make an otherwise successful request fail.
    await cache.put(request, response.clone()).then(() => trim(cache)).catch(() => undefined);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const sameScope = url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
  if (request.mode === 'navigate' && sameScope) {
    event.respondWith(networkFirstPage(event));
    return;
  }
  const fonts = url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com';
  const staticFile = sameScope && /\/(assets|icons)\/|\.(?:js|css|png|svg|woff2?|webmanifest)$/.test(url.pathname);
  if (fonts || staticFile) event.respondWith(cacheFirst(request));
});
