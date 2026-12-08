/**
 * 登録作業台 UX（v139/v140）— 表記差誤爆の抑制 + タブレット向けUIスモーク
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// —— 表記差ロジック（analyze と同じ規則を軽量再現）——
function normItemKey(s) {
  return String(s || "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF\u2060\u00A0]/g, "")
    .replace(/[\r\n\t]+/g, "")
    .replace(/[‐‑‒–—―−ｰ]/g, "-")
    .replace(/[･・∙⋅･]/g, "・")
    .replace(/[〜～]/g, "〜")
    .replace(/[“”＂"＇']/g, "")
    .replace(/[\s　]+/g, "")
    .toLowerCase();
}
function itemRentalFlag(s) {
  const t = String(s || "").normalize("NFKC").replace(/[\s　]+/g, "");
  const c = t.charAt(0);
  return c === "R" || c === "r" || c === "Ｒ" || c === "ｒ";
}
function itemsRentalCompatible(a, b) {
  return itemRentalFlag(a) === itemRentalFlag(b);
}

function classifyMismatch(name, customerItemNames, allItemKeys) {
  const rawKey = normItemKey(name);
  if (customerItemNames.some(mn => normItemKey(mn) === rawKey && itemsRentalCompatible(name, mn))) {
    return null; // matched
  }
  const similar = customerItemNames
    .filter(mn => itemsRentalCompatible(name, mn))
    .map(mn => {
      const mk = normItemKey(mn);
      let score = 0;
      if (mk === rawKey) score = 100;
      else if (rawKey.length >= 4 && mk.length >= 4 && (mk.includes(rawKey) || rawKey.includes(mk))) {
        const shorter = rawKey.length <= mk.length ? rawKey : mk;
        const longer = rawKey.length <= mk.length ? mk : rawKey;
        score = Math.round((shorter.length / longer.length) * 90);
      }
      return { name: mn, score };
    })
    .filter(x => x.score >= 70)
    .sort((a, b) => b.score - a.score);
  const best = similar[0];
  if (best) return "name_diff";
  if (allItemKeys.has(rawKey)) return "not_in_customer_prices";
  return "not_in_global";
}

let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error("FAIL:", msg); }
  else console.log("OK:", msg);
}

// 空白・全半角は同一
assert(normItemKey("白 衣") === normItemKey("白衣"), "space normalize");
assert(normItemKey("Ｒ白衣") === normItemKey("R白衣"), "fullwidth R");
assert(normItemKey("タオル・大") === normItemKey("タオル･大"), "middle-dot unify");
assert(itemRentalFlag("R白衣") !== itemRentalFlag("白衣"), "rental distinct");

// 「他品目があるだけ」で name_diff にしない
{
  const cust = ["白衣", "ズボン", "シーツ", "枕カバー", "バスマット"];
  const kind = classifyMismatch("未知の品XYZ", cust, new Set());
  assert(kind === "not_in_global", "unrelated item is not_in_global not name_diff");
}
{
  const cust = ["シーツカバー", "ズボン"];
  const kind = classifyMismatch("シーツカバー大", cust, new Set());
  assert(kind === "name_diff", "similar name can be name_diff");
}
{
  const cust = ["白衣", "R白衣"];
  const kind = classifyMismatch("白衣", cust, new Set(["白衣"]));
  assert(kind === null, "exact match after norm");
}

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
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

try {
  await page.goto(`http://127.0.0.1:${port}/index.html?demo=1&tabletPreview=typical`, {
    waitUntil: "domcontentloaded", timeout: 60000
  });
  await page.waitForFunction(() => document.body && document.body.innerText.includes("入出荷台帳"), null, { timeout: 45000 });
  assert(true, "boot with TE10 typical");

  await page.getByText("マスタ", { exact: true }).first().click();
  await page.waitForTimeout(400);
  await page.locator('button.master-subtab[data-master-section="templates"]').click();
  await page.waitForTimeout(500);
  await page.locator("#tpl-excel-open").click();
  await page.waitForTimeout(600);

  const body = await page.locator("#root").innerText();
  assert(body.includes("登録作業台"), "workbench title");
  assert(body.includes("テンプレート") && body.includes("マスタ"), "template vs master distinction");
  assert(await page.locator(".wb-shell").count() > 0, "wb-shell layout");
  assert(await page.locator("#tpl-excel-files").count() > 0, "excel file input");
  const src = await page.content();
  assert(src.includes("読み込んだデータで新規登録を準備する"), "prepare-new label");
  assert(src.includes("紙台帳の修正が必要"), "paper-fix label");
  assert(src.includes("今回の登録対象から外す"), "exclude label");
  assert(src.includes("data-wb-open-confirm"), "confirm-before-save flow");
  assert(src.includes("確認待ち（客先）") || body.includes("確認待ち"), "queue counts wording");
  assert(src.includes("wb-steps") || src.includes("試験読取で検証"), "4-step register path");
  assert(src.includes("data-wb-goto-test") || src.includes("data-wb-open-master-draft"), "next-step bridges");

  // API: itemsVisuallySameSafe
  const api = await page.evaluate(() => {
    const A = window.LedgerExcelAnalyze;
    return {
      same: A.itemsVisuallySameSafe("白　衣", "白衣"),
      rentalDiff: A.itemsVisuallySameSafe("R白衣", "白衣") === false
        || A.normItemKey("R白衣") !== A.normItemKey("白衣")
    };
  });
  assert(api.same, "itemsVisuallySameSafe whitespace");
  assert(api.rentalDiff, "rental keys differ");

} catch (e) {
  failed += 1;
  console.error("FAIL: exception", e.message || e);
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.error(`verify-workbench-ux: ${failed} failed`);
  process.exit(1);
}
console.log("verify-workbench-ux: all passed");
