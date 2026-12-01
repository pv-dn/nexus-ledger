import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8771;

function safeFile(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\//, "");
  const fp = path.resolve(ROOT, rel || "index.html");
  const root = path.resolve(ROOT);
  if (!fp.startsWith(root + path.sep) && fp !== root) return null;
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return null;
  return fp;
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://x");
  const fp = safeFile(u.pathname === "/" ? "/scripts/opencv-smoke.html" : u.pathname);
  if (!fp) {
    res.writeHead(404);
    return res.end("missing " + u.pathname);
  }
  const ext = path.extname(fp).toLowerCase();
  const type = ext === ".js" ? "text/javascript; charset=utf-8"
    : ext === ".html" ? "text/html; charset=utf-8"
    : "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(fs.readFileSync(fp));
});

await new Promise(r => server.listen(PORT, "127.0.0.1", r));
console.log("serving", ROOT, "on", PORT);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on("console", msg => console.log("BROWSER:", msg.type(), msg.text()));
page.on("pageerror", e => console.log("PAGEERROR:", e.message));
page.on("response", res => {
  if (res.status() >= 400) console.log("HTTP", res.status(), res.url());
});

await page.goto(`http://127.0.0.1:${PORT}/scripts/opencv-smoke.html`, {
  waitUntil: "domcontentloaded",
  timeout: 60000
});
await page.waitForFunction(
  () => document.title === "opencv-ok" || document.title === "opencv-fail",
  null,
  { timeout: 200000 }
);
console.log("title", await page.title());
console.log("body", await page.textContent("body"));
await browser.close();
server.close();
