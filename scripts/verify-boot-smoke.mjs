import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]);
  if (p === "/") p = "/index.html";
  const file = path.join(ROOT, p.replace(/^\//, ""));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end("nf");
    return;
  }
  const ext = path.extname(file);
  const types = { ".html": "text/html", ".js": "text/javascript", ".webmanifest": "application/manifest+json" };
  res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(5000);
const text = await page.locator("#root").innerText();
const leftLoading = !(text.trim() === "入出荷台帳\n読込中…" || text.trim() === "入出荷台帳読込中…");
const hasLoginOrApp = /ログイン|メール|パスワード|台帳|客先/.test(text);
console.log("ROOT_SNIP", JSON.stringify(text.slice(0, 160)));
console.log("pageerrors", errors);
const ok = leftLoading && hasLoginOrApp && errors.length === 0;
console.log(ok ? "OK boot smoke" : "NG boot smoke");
await browser.close();
server.close();
process.exit(ok ? 0 : 1);
