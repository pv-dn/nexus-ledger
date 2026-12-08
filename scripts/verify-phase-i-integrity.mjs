/**
 * 紙台帳・マスタ照合 — 起動スモーク（架空・マスタ非書込）
 * 未調査だけでは確認事項を作らないこと、利用者向け文言、調査連動を確認。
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

  const api = await page.evaluate(() => {
    const LI = window.LedgerIntegrity;
    if (!LI) return { ok: false };
    // 未調査: テンプレなし・調査未完了 → 確認事項ゼロ
    const customers = [
      { id: "001", name: "架空病院A", groups: ["デモ"] },
      { id: "002", name: "架空病院B", groups: ["デモ"] }
    ];
    LI.saveStore(true, {
      version: 2,
      survey: { targets: [], allTargetsReviewed: false },
      issues: {},
      customers: {},
      ticketSeq: 0
    });
    const snap = LI.computeSnapshot({
      isDemo: true,
      customers,
      templates: [],
      customerAliases: {},
      itemAliases: {},
      getItemsForCustomer: () => [{ code: "P001", name: "白衣" }]
    });
    const tickets = LI.buildTicketRows(snap, { openOnly: true });
    const uns = (snap.customers || []).filter(c => c.status === "unsurveyed").length;
    // 調査完了後のみ no_template が出る
    const store = LI.loadStore(true);
    store.survey.targets = [{
      id: "svy_x", label: "fiction.xlsx", fileName: "fiction.xlsx",
      status: "reviewed", fingerprint: "fiction.xlsx|1|1"
    }];
    store.survey.allTargetsReviewed = true;
    LI.saveStore(true, store);
    const snap2 = LI.computeSnapshot({
      isDemo: true,
      customers,
      templates: [],
      customerAliases: {},
      itemAliases: {},
      getItemsForCustomer: () => []
    });
    const tickets2 = LI.buildTicketRows(snap2, { openOnly: true });
    return {
      ok: true,
      uns,
      openBefore: snap.openIssueCount,
      ticketsBefore: tickets.length,
      openAfter: snap2.openIssueCount,
      ticketsAfter: tickets2.length,
      hasPublicNo: tickets2.every(t => t.publicNo),
      statusLabels: Object.values(LI.STATUS).map(s => s.label)
    };
  });
  assert(api.ok, "LedgerIntegrity API");
  assert(api.uns === 2, "unsurveyed when no templates / survey incomplete");
  assert(api.openBefore === 0 && api.ticketsBefore === 0, "no tickets for unsurveyed-only");
  assert(api.openAfter >= 1 && api.ticketsAfter >= 1, "tickets only after survey complete without paper");
  assert(api.hasPublicNo, "public confirmation numbers assigned");
  assert(api.statusLabels.includes("未調査") && api.statusLabels.includes("不一致・要確認"), "user-facing status labels");

  await page.getByText("マスタ", { exact: true }).first().click();
  const integTab = page.locator('button.master-subtab[data-master-section="integrity"]');
  try {
    await integTab.first().waitFor({ state: "visible", timeout: 15000 });
    assert(true, "integrity subtab");
    await integTab.first().click();
    await page.waitForTimeout(700);
  } catch (e) {
    assert(false, "integrity subtab");
    throw e;
  }
  let body = await page.locator("#root").innerText();
  assert(body.includes("紙台帳・マスタ照合") || body.includes("いまの状況"), "user-facing heading");
  assert(body.includes("未解決の確認事項") || body.includes("次にやること"), "user wording");
  assert(!body.includes("Phase I") || body.includes("紙台帳"), "phase jargon not primary");
  assert(body.includes("照合状況を更新") || body.includes("登録作業台"), "next actions");

  await page.locator('button.master-subtab[data-master-section="customers"]').click();
  await page.waitForTimeout(500);
  assert(await page.locator("#integ-list-query").count() > 0, "customer search");
  assert(await page.locator("#integ-list-status").count() > 0, "status filter");
  assert(await page.locator(".integ-badge, [data-integ-open]").count() > 0, "badges visible");

  // Excel sync API smoke
  const syncOk = await page.evaluate(() => {
    const r = window.LedgerIntegrity.syncSurveyFromExcel(true, {
      files: [{ fileName: "demo-group.xlsx", groupName: "デモ", size: 10, lastModified: 99 }],
      blocks: [{ customerName: "架空病院A", matchedCustomer: "架空病院A", customerId: "001", groupName: "デモ" }]
    }, []);
    const again = window.LedgerIntegrity.syncSurveyFromExcel(true, {
      files: [{ fileName: "demo-group.xlsx", groupName: "デモ", size: 10, lastModified: 99 }],
      blocks: []
    }, []);
    return {
      added: r.added >= 1,
      noDup: again.added === 0,
      targets: (window.LedgerIntegrity.loadStore(true).survey.targets || []).length
    };
  });
  assert(syncOk.added, "excel sync adds survey target");
  assert(syncOk.noDup, "same fingerprint does not duplicate");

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
