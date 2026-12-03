const CACHE_NAME = "nexus-ledger-v103";
const SHARED_SCAN_CACHE = "nexus-ledger-shared-scan";
const SHARED_SCAN_URL = "./__shared_scan__";
const SHELL = [
  "./index.html",
  "./guide.html",
  "./manifest.webmanifest",
  "./paper-template.svg",
  "./paper-warp.js",
  "./paper-warp-cv.worker.js",
  "./paper-scanner.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];
/* OpenCV本体(~10MB)はSHELLに入れず、初回利用時にネットワーク取得→runtime cache */

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME && key !== SHARED_SCAN_CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

function isNavigation(request) {
  return request.mode === "navigate" ||
    (request.method === "GET" && request.headers.get("accept")?.includes("text/html"));
}

function isHtml(url) {
  return url.pathname.endsWith(".html") || url.pathname.endsWith("/");
}

function isShareTargetPost(request, url) {
  if (request.method !== "POST") return false;
  // /ledger/share-target や ./share-target どちらでも拾う
  return /\/share-target\/?$/.test(url.pathname);
}

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);

  // Web Share Target: ScanSnap Home などから JPEG/PDF を受け取り、台帳へ渡す
  if (isShareTargetPost(event.request, url)) {
    event.respondWith((async () => {
      try {
        const form = await event.request.formData();
        const entry = form.get("file") || form.get("files") || form.get("media");
        if (entry && typeof entry === "object" && typeof entry.arrayBuffer === "function") {
          const cache = await caches.open(SHARED_SCAN_CACHE);
          const headers = new Headers({
            "Content-Type": entry.type || "application/octet-stream",
            "X-File-Name": entry.name || "scan.bin"
          });
          await cache.put(SHARED_SCAN_URL, new Response(entry, { headers }));
        }
      } catch (err) {
        console.warn("[SW] share-target failed", err);
      }
      return Response.redirect(new URL("./index.html?share-target=1", url).href, 303);
    })());
    return;
  }

  if (event.request.method !== "GET") return;
  const isFirebaseCdn = url.hostname === "www.gstatic.com";
  if (url.origin !== self.location.origin && !isFirebaseCdn) return;

  // HTMLは常にネットワーク優先（古い台帳レイアウトが残らないように）
  if (isNavigation(event.request) || isHtml(url)) {
    event.respondWith(
      fetch(event.request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put("./index.html", copy));
          }
          return response;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  // Firebase の部品（gstatic）はオフラインでも読めるようキャッシュ優先で保存
  // （無いとネットが切れた状態で開き直すと、画面の読み込みが止まるため）
  if (isFirebaseCdn) {
    event.respondWith(
      caches.match(event.request).then(hit => hit || fetch(event.request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      }))
    );
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
