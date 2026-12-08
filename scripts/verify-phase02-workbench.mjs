/**
 * Phase2 作業台の起動スモーク（架空・実名なし）
 * 作業台の案内文と入口ボタンが見えることだけ確認。
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function startStaticServer() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent((req.url || "/").split("?")[0]);
    if (p === "/") p = "/index.html";
    const file = path.join(ROOT, p.replace(/^\//, ""));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end("nf"); return;
    }
    const ext = path.extname(file);
    const types = {
      ".html": "text/html", ".js": "text/javascript", ".png": "image/png",
      ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json"
    };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const server = await startStaticServer();
const port = server.address().port;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error("FAIL:", msg); }
  else console.log("OK:", msg);
}

try {
  await page.goto(`http://127.0.0.1:${port}/index.html?demo=1`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => document.body && document.body.innerText.includes("入出荷台帳"), null, { timeout: 45000 });
  assert(true, "app booted");

  // マスタ → テンプレ → Excel作業台
  await page.getByText("マスタ", { exact: true }).first().click();
  const tplTab = page.locator('button.master-subtab[data-master-section="templates"]');
  try {
    await tplTab.waitFor({ state: "visible", timeout: 15000 });
  } catch (_) { /* assert below */ }
  assert(await tplTab.count() > 0, "templates subtab visible");
  await tplTab.click();
  await page.locator("#tpl-excel-open").waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);

  const openBtn = page.locator("#tpl-excel-open");
  assert(await openBtn.count() > 0, "excel workbench entry exists");
  await openBtn.click();
  await page.waitForTimeout(600);
  const body = await page.locator("#root").innerText();
  assert(body.includes("登録作業台"), "workbench heading");
  assert(body.includes("Excelファイルを読み込む") || body.includes("Excelを読み込んで"), "load excel CTA");
  assert(body.includes("テンプレート"), "template wording");
  assert(body.includes("マスタ"), "master distinction");
} catch (e) {
  failed += 1;
  console.error("FAIL: exception", e.message || e);
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.error(`verify-phase02-workbench: ${failed} failed`);
  process.exit(1);
}
console.log("verify-phase02-workbench: all passed");
