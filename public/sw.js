const CACHE_PREFIX = "smotu-v";
const CACHE = `${CACHE_PREFIX}3`;
const SHELL = "/";
const PUBLIC_ASSETS = new Set([
  "/favicon.svg",
  "/manifest.webmanifest",
  "/pwa-icon.svg",
  "/smotucoin.svg",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      const shell = await fetch(SHELL, { cache: "reload", credentials: "omit" });
      if (!shell.ok || shell.redirected || !shell.headers.get("Content-Type")?.startsWith("text/html")) {
        throw new Error("Impossible de mettre en cache la page d'accueil.");
      }

      // Vite écrit les chemins de ses scripts et feuilles de style dans le HTML.
      const html = await shell.clone().text();
      const assets = new Set(
        Array.from(html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="(\/assets\/[\w.-]+)"/g), ([, path]) => path),
      );
      await cache.addAll(Array.from(assets, (path) => new Request(path, { credentials: "omit" })));
      await cache.put(SHELL, shell);
      await self.skipWaiting();
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then(async (keys) => {
      const oldCaches = keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE);
      await Promise.all(oldCaches.map((key) => caches.delete(key)));
      await self.clients.claim();
    }),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/")
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE);
        return (await cache.match(SHELL)) ?? Response.error();
      }),
    );
    return;
  }

  if (url.search || (!url.pathname.startsWith("/assets/") && !PUBLIC_ASSETS.has(url.pathname))) {
    return;
  }

  const cache = caches.open(CACHE);
  const network = fetch(request);
  const update = network.then((response) => {
    const cacheControl = response.headers.get("Cache-Control") ?? "";
    const contentType = response.headers.get("Content-Type") ?? "";

    if (
      response.ok &&
      !response.redirected &&
      !/\b(?:no-store|private)\b/i.test(cacheControl) &&
      !contentType.startsWith("text/html")
    ) {
      const copy = response.clone();
      return cache.then((openedCache) => openedCache.put(request, copy));
    }
  });

  event.waitUntil(update.catch(() => undefined));
  event.respondWith(
    cache.then((openedCache) => openedCache.match(request))
      .catch(() => undefined)
      .then((cached) => cached ?? network.catch(() => Response.error())),
  );
});
