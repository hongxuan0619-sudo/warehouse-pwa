/* 移动仓储台账 · Service Worker
   策略（v31）：页面与脚本/样式一律「网络优先、离线回退缓存」，避免新页面配旧脚本；云端 API 不缓存。 */
const CACHE = "warehouse-pwa-v1";
const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./assets/js/app.js",
  "./assets/vendor/supabase.js",
  "./assets/js/config.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/maskable-512.png",
  "./3d/",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isDoc(req) {
  return req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html");
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  /* 云端 API 同域代理：绝不缓存，不接管 */
  if (url.pathname === "/sb" || url.pathname.indexOf("/sb/") === 0) return;

  if (isDoc(req)) {
    event.respondWith((async () => {
      /* 每个页面按自己的地址缓存（3D iframe 不会覆盖主页面缓存） */
      const isRoot = url.pathname === "/" || url.pathname.endsWith("/index.html");
      const key = isRoot ? "./index.html" : req;
      const cached = await caches.match(key, { ignoreSearch: isRoot });
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const cache = await caches.open(CACHE);
          cache.put(key, fresh.clone());
        }
        return fresh;
      } catch (err) {
        if (cached) return cached;
        throw err;
      }
    })());
    return;
  }

  /* 3D 大包与图标：缓存优先（带指纹/很少变）；其余（app.js、vendor 等）网络优先 */
  const cacheFirst = /\/3d\/assets\/|\/icons\//.test(url.pathname);
  event.respondWith((async () => {
    const cached = await caches.match(req);
    if (cacheFirst && cached) return cached;
    try {
      const fresh = await fetch(req, { cache: "no-cache" });
      if (fresh && fresh.ok) {
        const copy = fresh.clone();
        caches.open(CACHE).then((cache) => cache.put(req, copy));
      }
      return fresh;
    } catch (err) {
      if (cached) return cached;
      throw err;
    }
  })());
});
