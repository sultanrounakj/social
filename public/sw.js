const CACHE_PREFIX = "tejoc-pwa-";
const LEGACY_CACHE_PREFIX = "iconi-pwa-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-v20`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-v20`;
const PRECACHE_URLS = [
  "/",
  "/social/",
  "/offline/",
  "/manifest.webmanifest",
  "/social.css",
  "/account.css",
  "/icon.svg",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-512-maskable.png",
];

const isShellAsset = (url) => {
  if (url.origin === self.location.origin) {
    return url.pathname.startsWith("/_astro/")
      || url.pathname === "/social.css"
      || url.pathname === "/account.css";
  }
  return false;
};

const linkedShellAssets = (html, baseUrl) => {
  const assets = [];
  for (const match of html.matchAll(/<(?:script|link)\b[^>]+(?:src|href)=["']([^"']+)["'][^>]*>/gi)) {
    try {
      const url = new URL(match[1], baseUrl);
      if (isShellAsset(url)) assets.push(url);
    } catch (error) {
      console.warn("Could not resolve a shell asset URL:", error);
    }
  }
  return assets;
};

const importedAssets = (source, baseUrl, contentType) => {
  const references = contentType.includes("javascript")
    ? [...source.matchAll(/\bfrom\s*["']([^"']+)["']/g), ...source.matchAll(/\bimport\s*["']([^"']+)["']/g)]
    : [...source.matchAll(/url\(\s*["']?([^)"']+)["']?\s*\)/g)];
  const assets = [];
  for (const match of references) {
    try {
      const reference = match[1].trim();
      if (contentType.includes("javascript") && !/^(?:\/|\.\/|\.\.\/)/.test(reference)) continue;
      const url = new URL(reference, baseUrl);
      if (isShellAsset(url)) assets.push(url);
    } catch (error) {
      console.warn("Could not resolve an imported shell asset URL:", error);
    }
  }
  return assets;
};

const precacheShellAssets = async (shellCache) => {
  const assetCache = await caches.open(ASSET_CACHE);
  const documents = await Promise.all(["/", "/social/"].map((url) => shellCache.match(url)));
  const queue = [];
  for (const [index, response] of documents.entries()) {
    if (!response) continue;
    const url = new URL(["/", "/social/"][index], self.location.origin);
    queue.push(...linkedShellAssets(await response.text(), url));
  }

  const seen = new Set();
  while (queue.length) {
    const url = queue.shift();
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    try {
      const response = await fetch(url.href);
      if (!response.ok) {
        console.warn("Could not precache a shell asset:", url.href, response.status);
        continue;
      }
      const contentType = response.headers.get("content-type") ?? "";
      const source = contentType.includes("javascript") || contentType.includes("text/css")
        ? await response.clone().text()
        : "";
      await assetCache.put(url.href, response);
      if (source) queue.push(...importedAssets(source, url, contentType));
    } catch (error) {
      console.warn("Could not precache a shell asset:", url.href, error);
    }
  }
};

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(PRECACHE_URLS);
    await precacheShellAssets(cache);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames
      .filter((name) =>
        (name.startsWith(CACHE_PREFIX) && name !== SHELL_CACHE && name !== ASSET_CACHE)
        || name.startsWith(LEGACY_CACHE_PREFIX)
      )
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

const navigationCacheKey = (url) => {
  let pathname = url.pathname;
  if (!pathname.endsWith("/") && !pathname.split("/").pop()?.includes(".")) {
    pathname += "/";
  }
  return new Request(new URL(pathname, url.origin).toString());
};

const fetchNavigation = async (request) => {
  const url = new URL(request.url);
  try {
    const response = await fetch(request);
    const contentType = response.headers.get("content-type") ?? "";
    if (
      response.ok
      && response.type === "basic"
      && contentType.includes("text/html")
      && new URL(response.url).origin === self.location.origin
    ) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(navigationCacheKey(url), response.clone());
    }
    return response;
  } catch (error) {
    const cachedPage = await caches.match(navigationCacheKey(url));
    if (cachedPage) return cachedPage;
    const offlinePage = await caches.match("/offline/");
    if (offlinePage) return offlinePage;
    console.error("Navigation failed and the offline page is unavailable:", error);
    return new Response("You are offline. Please reconnect and try again.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
};

const cacheFirstAsset = async (request) => {
  const cachedAsset = await caches.match(request);
  if (cachedAsset) return cachedAsset;

  const response = await fetch(request);
  if (response.ok || response.type === "opaque") {
    const cache = await caches.open(ASSET_CACHE);
    await cache.put(request, response.clone()).catch((error) => {
      console.warn("Could not cache a static asset:", error);
    });
  }
  return response;
};

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (request.mode === "navigate" && url.origin === self.location.origin) {
    event.respondWith(fetchNavigation(request));
    return;
  }

  const localAsset = url.origin === self.location.origin;
  const googleFontAsset = (
    request.destination === "font" && url.origin === "https://fonts.gstatic.com"
  ) || (
    request.destination === "style" && url.origin === "https://fonts.googleapis.com"
  );
  if (
    (localAsset || googleFontAsset)
    && ["font", "image", "script", "style"].includes(request.destination)
  ) {
    event.respondWith(cacheFirstAsset(request));
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data?.text() ?? "" };
  }
  const payload = data && typeof data === "object" ? data : {};

  const title = typeof payload.title === "string" && payload.title ? payload.title : "Tejoc";
  const body = typeof payload.body === "string" ? payload.body : "You have a new notification.";
  const url = typeof payload.url === "string" ? payload.url : "/notifications";
  const notificationId = typeof payload.notificationId === "string" ? payload.notificationId : undefined;

  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: notificationId,
    data: { url },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const requestedUrl = event.notification.data?.url;
  let destination = new URL("/notifications", self.location.origin);
  if (typeof requestedUrl === "string") {
    try {
      const parsed = new URL(requestedUrl, self.location.origin);
      if (parsed.origin === self.location.origin) destination = parsed;
    } catch {
      destination = new URL("/notifications", self.location.origin);
    }
  }

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.startsWith(self.location.origin) && "focus" in client) {
        await client.navigate(destination.toString());
        return client.focus();
      }
    }
    return self.clients.openWindow(destination.toString());
  })());
});
