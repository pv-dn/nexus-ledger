import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8773;
const FIXTURE = path.join(ROOT, "local-fixtures", "paper-warp", "fail-case-desk-lowcontrast.jpg");

function safeFile(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\//, "");
  const fp = path.resolve(ROOT, rel);
  const root = path.resolve(ROOT);
  if (!fp.startsWith(root + path.sep) && fp !== root) return null;
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return null;
  return fp;
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://x");
  const fp = safeFile(u.pathname);
  if (!fp) {
    res.writeHead(404);
    return res.end("missing");
  }
  const ext = path.extname(fp).toLowerCase();
  const type = ext === ".js" ? "text/javascript; charset=utf-8"
    : ext === ".html" ? "text/html; charset=utf-8"
    : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg"
    : "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(fs.readFileSync(fp));
});
await new Promise(r => server.listen(PORT, "127.0.0.1", r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on("console", msg => console.log("BROWSER:", msg.type(), msg.text()));
page.on("pageerror", e => console.log("PAGEERROR:", e.message));

await page.goto(`http://127.0.0.1:${PORT}/paper-warp.js`, { waitUntil: "domcontentloaded" });
await page.setContent(`<!doctype html><html><head><base href="http://127.0.0.1:${PORT}/"></head><body>
<script src="http://127.0.0.1:${PORT}/paper-warp.js"></script>
<script>
window.__log = [];
const _log = (...a) => { window.__log.push(a.join(' ')); console.log(...a); };
(async function(){
  try {
    _log('ensure start');
    const info = await window.PaperWarp.ensureOpenCv();
    _log('ensure done', JSON.stringify(info));
    document.title = 'worker-ready';
  } catch (e) {
    _log('ensure fail', String(e && e.message || e));
    document.title = 'worker-fail';
  }
})();
</script></body></html>`, { waitUntil: "domcontentloaded" });

await page.waitForFunction(() => document.title === "worker-ready" || document.title === "worker-fail", null, { timeout: 240000 });
console.log("worker title", await page.title());
console.log("logs", await page.evaluate(() => window.__log));

if ((await page.title()) === "worker-ready" && fs.existsSync(FIXTURE)) {
  const buf = fs.readFileSync(FIXTURE);
  const dataUrl = "data:image/jpeg;base64," + buf.toString("base64");
  const result = await page.evaluate(async (url) => {
    return window.PaperWarp.detectAndWarp(url, {
      aspect: 0.8129,
      form: { bodyTop: 0.102, tensuX: 0.296, aspect: 0.8129 },
      useOpenCv: true
    });
  }, dataUrl);
  console.log("FIXTURE", JSON.stringify({
    ok: result.ok,
    method: result.method,
    engine: result.engine,
    reason: result.reason,
    elapsedMs: result.elapsedMs,
    meta: result.meta
  }, null, 2));
}

await browser.close();
server.close();
