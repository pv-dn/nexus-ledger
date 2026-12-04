import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = __dirname;
const port = 8765;
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".mjs": "text/javascript",
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]);
  if (p === "/") p = "/index.html";
  const fp = path.normalize(path.join(root, p.replace(/^\//, "")));
  if (!fp.startsWith(root) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    res.writeHead(404);
    res.end("missing");
    return;
  }
  res.writeHead(200, { "Content-Type": mime[path.extname(fp)] || "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});

await new Promise((r) => server.listen(port, "127.0.0.1", r));

const browser = await chromium.launch({
  headless: true,
  channel: process.env.PW_CHANNEL || "msedge",
});
const results = [];

async function runCase(name, { preview, mode, width, height }) {
  const context = await browser.newContext({
    viewport: { width, height },
  });
  const page = await context.newPage();
  await page.addInitScript(({ preview, mode }) => {
    localStorage.setItem("lg_tablet_preview_v1", preview ? "typical" : "0");
    localStorage.setItem("lg_right_pane_mode_v1", mode);
  }, { preview, mode });
  const url = `http://127.0.0.1:${port}/index.html${preview ? "?tabletPreview=typical" : ""}`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(1200);
  // localhost は demoMode が必要
  for (let i = 0; i < 10; i++) {
    const hasApp = await page.locator(".numpad-wrap, #btn-issue, #demo-btn").count();
    if (hasApp) break;
    await page.waitForTimeout(300);
  }
  if (await page.locator("#demo-btn").count()) {
    await page.locator("#demo-btn").click();
    await page.waitForTimeout(800);
  }
  // デモ開始後もセッションが立たない場合は直接起こす（UI検証専用）
  await page.evaluate(() => {
    try {
      if (typeof state !== "undefined" && state && !document.querySelector(".numpad-wrap")) {
        state.demoMode = true;
        state.loading = false;
        state.tab = 0;
        if (typeof render === "function") render();
      }
    } catch {}
  });
  await page.waitForTimeout(400);
  const tab0 = page.locator("[data-tab='0']");
  if (await tab0.count()) {
    await tab0.click();
    await page.waitForTimeout(300);
  }
  const rootText = await page.locator("#root").innerText().catch(() => "");
  if (!rootText || rootText.length < 5) {
    results.push({ name, error: "empty-root", html: (await page.content()).slice(0, 500) });
    await context.close();
    return;
  }
  // ensure mode
  if (mode === "manual") {
    const b = page.locator("#btn-right-mode-manual");
    if (await b.count()) await b.click();
  } else {
    const b = page.locator("#btn-right-mode-scan");
    if (await b.count()) await b.click();
  }
  await page.waitForTimeout(200);

  const measured = await page.evaluate(() => {
    const root = document.getElementById("root");
    const box = root ? root.getBoundingClientRect() : null;
    const vh = box ? box.bottom : window.innerHeight;
    const vw = box ? box.right : window.innerWidth;
    const top0 = box ? box.top : 0;
    const left0 = box ? box.left : 0;
    const inView = (el) => {
      if (!el) return { ok: false, reason: "missing" };
      const r = el.getBoundingClientRect();
      const ok = r.width > 0 && r.height > 0 && r.top >= top0 - 2 && r.left >= left0 - 2 && r.bottom <= vh + 2 && r.right <= vw + 2;
      return { ok, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) };
    };
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      root: box ? { w: Math.round(box.width), h: Math.round(box.height) } : null,
      previewClass: document.documentElement.classList.contains("tablet-preview-mode"),
      toggle: inView(document.querySelector(".right-pane-mode-toggle")),
      issue: inView(document.getElementById("btn-issue")),
      numpad: inView(document.querySelector(".numpad")),
      scan: inView(document.getElementById("btn-paper-scan")),
      itemAdd: inView(document.getElementById("btn-item-add")),
      mode: localStorage.getItem("lg_right_pane_mode_v1"),
      profile: localStorage.getItem("lg_tablet_preview_v1"),
    };
  });
  results.push({ name, ...measured });
  await context.close();
}

try {
  await runCase("pc-normal-manual", { preview: false, mode: "manual", width: 1440, height: 900 });
  await runCase("pc-normal-scan", { preview: false, mode: "scan", width: 1440, height: 900 });
  await runCase("te10-preview-manual", { preview: true, mode: "manual", width: 1400, height: 920 });
  await runCase("te10-preview-scan", { preview: true, mode: "scan", width: 1400, height: 920 });
} finally {
  await browser.close();
  server.close();
}

console.log(JSON.stringify(results, null, 2));
const bad = results.filter((r) => {
  if (!r.toggle.ok || !r.issue.ok || !r.itemAdd.ok) return true;
  if (r.name.includes("manual") && !r.numpad.ok) return true;
  if (r.name.includes("scan") && !r.scan.ok) return true;
  return false;
});
if (bad.length) {
  console.error("FAIL_CASES", bad.map((b) => b.name));
  process.exit(1);
}
console.log("BROWSER_PROBE_PASS");
