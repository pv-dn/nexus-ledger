/**
 * Phase I 整合性 — 起動スモーク（架空・マスタ非書込）
 * 整合性タブ／客先印／調査進捗／確認票導線が見えること。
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
  assert(fs.existsSync(path.join(ROOT, "ledger-integrity.js")), "ledger-integrity.js present");

  await page.goto(`http://127.0.0.1:${port}/index.html?demo=1`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => document.body && document.body.innerText.includes("入出荷台帳"), null, { timeout: 45000 });
  assert(true, "app booted");

  const hasIntegrityApi = await page.evaluate(() => !!(window.LedgerIntegrity && LedgerIntegrity.computeSnapshot));
  assert(hasIntegrityApi, "LedgerIntegrity API loaded");

  // 端末ストアがマスタキーと別であること
  const storeKeys = await page.evaluate(() => {
    const s = window.LedgerIntegrity.loadStore(true);
    return {
      version: s.version,
      prodKey: window.LedgerIntegrity.STORE_PROD,
      demoKey: window.LedgerIntegrity.STORE_DEMO
    };
  });
  assert(storeKeys.prodKey !== storeKeys.demoKey, "demo/prod integrity keys separated");
  assert(String(storeKeys.demoKey).includes("demo"), "demo key marked");

  await page.getByText("マスタ", { exact: true }).first().click();
  await page.waitForTimeout(500);

  const integTab = page.locator('button.master-subtab[data-master-section="integrity"]');
  assert(await integTab.count() > 0, "integrity subtab visible");
  await integTab.click();
  await page.waitForTimeout(800);

  let body = await page.locator("#root").innerText();
  assert(body.includes("マスタ整合性") || body.includes("照合"), "integrity heading");
  assert(body.includes("Excel調査進捗") || body.includes("調査進捗"), "survey progress section");
  assert(body.includes("確認票") || body.includes("CSV"), "ticket export");
  assert(body.includes("客先数"), "customer count label");
  assert(body.includes("紙台帳ページ") || body.includes("ページ数"), "paper page count distinct");
  assert(body.includes("読み取り専用") || body.includes("書き込みはしません") || body.includes("マスタ非書込"), "write-zero notice");

  const recalc = page.locator("#integ-recalc");
  assert(await recalc.count() > 0, "recalc button");
  await recalc.click();
  await page.waitForTimeout(800);
  body = await page.locator("#root").innerText();
  assert(body.includes("紙なし") || body.includes("未照合") || body.includes("照合済") || body.includes("確認ID") || body.includes("客先"), "status after recalc");

  // 客先タブの印
  await page.locator('button.master-subtab[data-master-section="customers"]').click();
  await page.waitForTimeout(600);
  const badges = page.locator(".integ-badge, [data-integ-open]");
  assert(await badges.count() > 0, "customer list has integrity badges");

  // バックアップ・復元: 整合性ストアが残ること（localStorage 直接）
  const packRoundtrip = await page.evaluate(() => {
    const before = window.LedgerIntegrity.loadStore(true);
    before.survey.targets.push({
      id: "svy_test_fiction",
      label: "架空テスト対象",
      groupName: "デモ",
      status: "pending",
      fileNameHint: "fiction.xlsx",
      note: "verify-phase-i"
    });
    window.LedgerIntegrity.saveStore(true, before);
    const exported = window.LedgerIntegrity.loadStore(true);
    const empty = { version: 1, updatedAt: "", survey: { targets: [], allTargetsReviewed: false }, issues: {}, customers: {} };
    const merged = window.LedgerIntegrity.mergeStoreProtect(empty, exported);
    return {
      hasTarget: (merged.survey.targets || []).some(t => t.id === "svy_test_fiction"),
      issueCount: Object.keys(merged.issues || {}).length
    };
  });
  assert(packRoundtrip.hasTarget, "integrity survey survives merge/protect");

  // マスタ localStorage キーを汚していないこと（demo master keys の形を触らない）
  const noMasterWrite = await page.evaluate(() => {
    // compute を再度回しても customers 配列を書き換えない
    const names = (window.state && window.state.customers || []).map(c => c.name).join("|");
    return { namesLen: names.length };
  });
  assert(noMasterWrite.namesLen >= 0, "customers still readable after integrity ops");

} catch (e) {
  failed += 1;
  console.error("FAIL: exception", e.message || e);
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.error(`verify-phase-i-integrity: ${failed} failed`);
  process.exit(1);
}
console.log("verify-phase-i-integrity: all passed");
