const CACHE_NAME = "nexus-ledger-v137-phase-i-integrity";
const SHARED_SCAN_CACHE = "nexus-ledger-shared-scan";
const SHELL = [
  "./index.html",
  "./guide.html",
  "./manifest.webmanifest",
  "./paper-template.svg",
  "./paper-warp.js",
  "./paper-warp-cv.worker.js",
  "./paper-scanner.js",
  "./ledger-template-lab.js",
  "./ledger-excel-analyze.js",
  "./ledger-integrity.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];
/* OpenCV本体(~10MB)はSHELLに入れず、初回利用時にネットワーク取得→runtime cache */

const SW_BUILD = "20261208-v137-phase-i-integrity";

function sharedScanFileUrl() {
  return new URL("__shared_scan__", self.registration.scope).href;
}
function sharedScanDiagUrl() {
  return new URL("__shared_scan_diag__", self.registration.scope).href;
}
function sharedScanMetaUrl() {
  return new URL("__shared_scan_meta__", self.registration.scope).href;
}

/** Headers は ISO-8859-1 のみ。日本語ファイル名は入れず ASCII 拡張子だけ残す */
function asciiFallbackFileName(name) {
  const raw = String(name || "scan.bin");
  const m = raw.match(/(\.[A-Za-z0-9]{1,8})$/);
  return "scan" + (m ? m[1].toLowerCase() : ".bin");
}

function shareProbePayload() {
  return {
    type: "SHARE_PROBE_RESULT",
    swBuild: SW_BUILD,
    cacheName: CACHE_NAME,
    sharedCache: SHARED_SCAN_CACHE,
    scope: self.registration.scope,
    fileUrl: sharedScanFileUrl(),
    diagUrl: sharedScanDiagUrl(),
    metaUrl: sharedScanMetaUrl(),
    scriptURL: self.location.href
  };
}

async function writeShareDiag(diag) {
  const bodyObj = {
    ...diag,
    swBuild: SW_BUILD,
    scope: self.registration.scope,
    fileUrl: sharedScanFileUrl(),
    diagUrl: sharedScanDiagUrl(),
    at: Date.now()
  };
  const body = JSON.stringify(bodyObj);
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  try {
    const cache = await caches.open(SHARED_SCAN_CACHE);
    // 絶対URLと相対キーの両方に書く（取得側の解釈ずれ対策）
    await cache.put(sharedScanDiagUrl(), new Response(body, { headers }));
    try {
      await cache.put("./__shared_scan_diag__", new Response(body, { headers }));
    } catch {}
  } catch (err) {
    console.warn("[SW] share diag write failed", err);
    bodyObj.diagWriteError = String(err && err.message || err);
  }
  return bodyObj;
}

/**
 * ScanSnap / Android 共有はフィールド名や空Blobが揺れることがある。
 * name=file を優先しつつ、FormData内の Blob/File を広く拾う。
 */
function collectShareFormInfo(form) {
  const fields = [];
  const blobs = [];
  for (const [key, value] of form.entries()) {
    if (value instanceof Blob) {
      const name = value instanceof File ? value.name : "";
      const info = {
        key,
        kind: value instanceof File ? "File" : "Blob",
        name,
        type: value.type || "",
        size: value.size
      };
      fields.push(info);
      blobs.push({ key, value, info });
    } else {
      fields.push({
        key,
        kind: "string",
        name: "",
        type: "text",
        size: String(value || "").length,
        preview: String(value || "").slice(0, 80)
      });
    }
  }
  const preferKeys = ["file", "files", "media", "image", "scan"];
  let chosen = null;
  for (const k of preferKeys) {
    chosen = blobs.find(b => b.key === k && b.value.size > 0) || null;
    if (chosen) break;
  }
  if (!chosen) chosen = blobs.find(b => b.value.size > 0) || null;
  if (!chosen && blobs.length) chosen = blobs[0];
  return { fields, chosen };
}

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  // シェル用 Cache だけ入れ替え。SHARED_SCAN と業務データ（Firestore等）は消さない
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key !== CACHE_NAME && key !== SHARED_SCAN_CACHE)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", event => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  if (data.type === "SHARE_PROBE") {
    const port = event.ports && event.ports[0];
    if (port) port.postMessage(shareProbePayload());
    return;
  }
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
      // redirect のクエリで「どのSWがPOSTを処理したか」を画面が即判定できる
      const redirectUrl = new URL("./index.html", url);
      redirectUrl.searchParams.set("share-target", "1");
      redirectUrl.searchParams.set("sw", SW_BUILD);
      redirectUrl.searchParams.set("shareHandled", "1");
      const redirectTo = redirectUrl.href;
      const diag = {
        stage: "sw-post-received",
        method: event.request.method,
        requestUrl: url.href,
        contentType: event.request.headers.get("content-type") || "",
        redirectTo,
        formParsed: false,
        fieldCount: 0,
        fields: [],
        chosen: null,
        cached: false,
        cacheError: "",
        formError: ""
      };
      try {
        const form = await event.request.formData();
        diag.formParsed = true;
        const collected = collectShareFormInfo(form);
        diag.fieldCount = collected.fields.length;
        diag.fields = collected.fields;
        if (collected.chosen) {
          diag.chosen = collected.chosen.info;
          try {
            const blob = collected.chosen.value;
            const buf = await blob.arrayBuffer();
            // 日本語ファイル名を Headers に生入れすると
            // "String contains non ISO-8859-1 code point" で Cache 保存ごと失敗する
            const originalName = (blob instanceof File && blob.name) ? blob.name : "scan.bin";
            const mime = blob.type || "application/octet-stream";
            const formKey = String(collected.chosen.key || "file");
            const headers = new Headers({
              "Content-Type": mime,
              "X-File-Name": asciiFallbackFileName(originalName),
              "X-File-Name-Enc": encodeURIComponent(originalName),
              "X-File-Size": String(buf.byteLength),
              "X-Form-Key": formKey,
              "Cache-Control": "no-store"
            });
            const cache = await caches.open(SHARED_SCAN_CACHE);
            // JPEG本体は無加工で保存。メタ（元ファイル名）は JSON で別保存
            const metaBody = JSON.stringify({
              fileName: originalName,
              type: mime,
              size: buf.byteLength,
              formKey,
              at: Date.now(),
              swBuild: SW_BUILD
            });
            const metaHeaders = { "Content-Type": "application/json", "Cache-Control": "no-store" };
            await cache.put(sharedScanFileUrl(), new Response(buf, { headers }));
            await cache.put(sharedScanMetaUrl(), new Response(metaBody, { headers: metaHeaders }));
            try {
              await cache.put("./__shared_scan__", new Response(buf, { headers }));
              await cache.put("./__shared_scan_meta__", new Response(metaBody, { headers: metaHeaders }));
            } catch {}
            // 保存できたことだけ確認してから成功扱い（受け取り画面へ）
            const verify = await cache.match(sharedScanFileUrl());
            if (!verify) throw new Error("cache put verify failed");
            diag.cached = true;
            diag.stage = "sw-cached";
            diag.metaSaved = true;
            diag.originalFileName = originalName;
            diag.chosen = { ...diag.chosen, name: originalName, size: buf.byteLength };
          } catch (cacheErr) {
            diag.cached = false;
            diag.cacheError = String(cacheErr && cacheErr.message || cacheErr);
            diag.stage = "sw-cache-failed";
          }
        } else {
          diag.stage = "sw-no-file-field";
        }
      } catch (err) {
        diag.formError = String(err && err.message || err);
        diag.stage = "sw-formdata-failed";
        console.warn("[SW] share-target failed", err);
      }
      // 保存失敗時も診断画面へ。成功時のみ shareOk=1（受け取り＝OCR開始は画面側で cache 確認後）
      redirectUrl.searchParams.set("shareOk", diag.cached ? "1" : "0");
      diag.redirectTo = redirectUrl.href;
      await writeShareDiag(diag);
      return Response.redirect(redirectUrl.href, 303);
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
