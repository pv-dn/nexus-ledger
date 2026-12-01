/** OpenCVなしで実紙フィクスチャを native-localcontrast 込み検証 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8774;
const FIXTURE = path.join(ROOT, "local-fixtures", "paper-warp", "fail-case-desk-lowcontrast.jpg");

function safeFile(urlPath) {
  const fp = path.resolve(ROOT, decodeURIComponent(urlPath).replace(/^\//, ""));
  const root = path.resolve(ROOT);
  if (!fp.startsWith(root + path.sep) && fp !== root) return null;
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return null;
  return fp;
}
const server = http.createServer((req, res) => {
  const fp = safeFile(new URL(req.url, "http://x").pathname);
  if (!fp) { res.writeHead(404); return res.end("no"); }
  res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
  res.end(fs.readFileSync(fp));
});
await new Promise(r => server.listen(PORT, "127.0.0.1", r));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.setContent(`<!doctype html><script src="http://127.0.0.1:${PORT}/paper-warp.js"></script>`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.PaperWarp);
const dataUrl = "data:image/jpeg;base64," + fs.readFileSync(FIXTURE).toString("base64");
const result = await page.evaluate(async (url) => window.PaperWarp.detectAndWarp(url, {
  aspect: 0.8129,
  form: {
    aspect: 0.8129,
    bodyTop: 0.102,
    tensuX: 0.296,
    group: { x: 0.00, y: 0.00, w: 0.296, h: 0.060 },
    customer: { x: 0.296, y: 0.00, w: 0.705, h: 0.060 },
    itemNameX: 0.00,
    itemNameW: 0.296,
    itemRowH: 0.0449
  },
  useOpenCv: false,
  outMaxEdge: 2800
}), dataUrl);
console.log(JSON.stringify({
  ok: result.ok,
  method: result.method,
  engine: result.engine,
  reason: result.reason,
  elapsedMs: result.elapsedMs,
  meta: result.meta
}, null, 2));
await browser.close();
server.close();
if (!result.ok) process.exitCode = 2;
else console.log("NATIVE_FIXTURE_OK");
