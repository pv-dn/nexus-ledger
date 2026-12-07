/**
 * 段階A: ロット蓄積 → 一括送信（モックtransport・本番/Firestore非接触）
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const BLANK = path.join(ROOT, "docs/samples/demo-blank.png");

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
      ".svg": "image/svg+xml", ".json": "application/json",
      ".webmanifest": "application/manifest+json"
    };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const result = { ok: false, steps: [] };
function step(name, pass, detail = "") {
  result.steps.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "OK" : "NG"} ${name}${detail ? " — " + detail : ""}`);
}

const server = await startStaticServer();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const base = `http://127.0.0.1:${server.address().port}`;

try {
  await page.goto(base + "/index.html?demo=1", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => window.LedgerTemplateLab && window.LedgerE2E, null, { timeout: 60000 });
  step("boot", true);

  const blankB64 = fs.readFileSync(BLANK).toString("base64");
  const detail = await page.evaluate(async (b64) => {
    const Lab = window.LedgerTemplateLab;
    const E2E = window.LedgerE2E;
    E2E.ensureDemoMasterSeed();
    E2E.clearDemoIssueQueue();
    localStorage.setItem(E2E.flags().LOT_BASKET_KEY, JSON.stringify({ version: 1, lots: {} }));
    E2E.setLotNo("3");

    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const blob = new Blob([arr], { type: "image/png" });

    async function makeTpl(id, customerId, label, rows) {
      const img = await Lab.putImage(blob, { mime: "image/png", width: 812, height: 1000, label: id });
      const tpl = Lab.defaultFromPaperForm({});
      tpl.templateId = id;
      tpl.customerId = customerId;
      tpl.customerLabel = label;
      tpl.blankImageId = img.imageId;
      tpl.rows = rows;
      tpl.body.rowCount = rows.length;
      await Lab.putTemplate(tpl);
      E2E.ensureTplCustomerInDemoMaster(tpl);
      return tpl;
    }

    const tplA = await makeTpl("tpl_lot_a2", "demo-customer-001", "サンプル商店（架空）", [
      { index: 0, printedName: "白衣", itemCode: "DEMO-001", itemLabel: "白衣", enabled: true },
      { index: 1, printedName: "黒ズボン", itemCode: "DEMO-002", itemLabel: "黒ズボン", enabled: true }
    ]);
    const tplB = await makeTpl("tpl_lot_b2", "demo-customer-002", "試験商事（架空）", [
      { index: 0, printedName: "白衣", itemCode: "DEMO-B-001", itemLabel: "白衣", enabled: true },
      { index: 1, printedName: "エプロン", itemCode: "DEMO-B-002", itemLabel: "エプロン", enabled: true }
    ]);

    let rows = E2E.makeFictionalTplReadResults(tplA, { 0: 5, 1: 2 }).map(r =>
      E2E.confirmTplLabResultRow(r, { qty: r.qty })
    );
    E2E.applyTplLabResultsToLedgerInput(tplA, rows);
    E2E.setLotNo("3");
    const lotDuringAccum = E2E.getInputSnapshot().lotNo;
    let r1 = E2E.accumulateCurrentToLotBasket();
    if (r1.needChoice) r1 = E2E.accumulateCurrentToLotBasket({ mode: "replace" });

    const conflict = E2E.accumulateCurrentToLotBasket();

    rows = E2E.makeFictionalTplReadResults(tplB, { 0: 3, 1: 4 }).map(r =>
      E2E.confirmTplLabResultRow(r, { qty: r.qty })
    );
    E2E.applyTplLabResultsToLedgerInput(tplB, rows);
    E2E.setLotNo("3");
    let r2 = E2E.accumulateCurrentToLotBasket();
    if (r2.needChoice) r2 = E2E.accumulateCurrentToLotBasket({ mode: "replace" });

    const before = E2E.summarizeLotBasket("3");

    let calls = 0;
    const sentPayloads = [];
    E2E.setIssueTransport(async (payload) => {
      calls += 1;
      sentPayloads.push(payload);
      if (calls === 2) return { ok: false, reason: "mock network fail" };
      return { ok: true, id: "mock-doc-" + calls };
    });

    const send1 = await E2E.batchSendLotBasket("3");
    const mid = E2E.summarizeLotBasket("3");

    E2E.setIssueTransport(async (payload) => {
      calls += 1;
      sentPayloads.push(payload);
      return { ok: true, id: "mock-doc-" + calls };
    });
    const send2 = await E2E.batchSendLotBasket("3");
    const after = E2E.summarizeLotBasket("3");
    const demoQ2 = E2E.readDemoIssueQueue();

    localStorage.setItem(E2E.flags().LOT_BASKET_KEY, JSON.stringify({
      version: 1,
      lots: {
        "9": {
          lotNo: "9",
          entries: [{
            entryId: "x1", client: "サンプル商店（架空）", deliveryDate: "2026-12-07", lotNo: "9",
            items: [{ code: "DEMO-001", name: "白衣", qty: 1 }], status: "sending",
            fingerprint: "a", sheetSeq: 1, createdAt: "", updatedAt: "", idempotencyKey: "k1"
          }]
        }
      }
    }));
    E2E.recoverLotBasketUncertainStates();
    const unc = E2E.getLotBasketEntries("9");

    // 未確定のみ → 蓄積不可
    rows = E2E.makeFictionalTplReadResults(tplA).map(r => ({
      ...r,
      uncertain: true,
      needsAttrConfirm: true,
      attrConfirmed: false,
      qty: "",
      itemCode: ""
    }));
    E2E.applyTplLabResultsToLedgerInput(tplA, rows);
    E2E.setLotNo("3");
    const blocked = E2E.accumulateCurrentToLotBasket();

    // 連打防止: busy 中の二重呼び出し
    E2E.setIssueTransport(async (payload) => {
      await new Promise(r => setTimeout(r, 80));
      sentPayloads.push(payload);
      return { ok: true, id: "busy-" + Date.now() };
    });
    // 新しい確認済を1件
    rows = E2E.makeFictionalTplReadResults(tplA, { 0: 1, 1: 1 }).map(r =>
      E2E.confirmTplLabResultRow(r, { qty: r.qty })
    );
    E2E.applyTplLabResultsToLedgerInput(tplA, rows);
    E2E.setLotNo("4");
    localStorage.setItem(E2E.flags().LOT_BASKET_KEY, JSON.stringify({ version: 1, lots: {
      "4": { lotNo: "4", entries: [] }
    }}));
    E2E.accumulateCurrentToLotBasket({ mode: "replace" });
    const p1 = E2E.batchSendLotBasket("4");
    const p2 = E2E.batchSendLotBasket("4");
    const busyPair = await Promise.all([p1, p2]);

    return {
      lot: lotDuringAccum,
      r1, conflictNeed: !!(conflict && conflict.needChoice), r2,
      beforeConfirmed: before.confirmedCount,
      beforePts: before.confirmedPts,
      send1, midSent: mid.sentCount, midFailed: mid.failedCount,
      send2Ok: !!(send2 && send2.ok), afterSent: after.sentCount, afterConfirmed: after.confirmedCount,
      demoQ: demoQ2.length,
      payloads: sentPayloads.filter(p => p.lotNo === "3").map(p => ({
        client: p.client, lotNo: p.lotNo, n: (p.items || []).length, batch: !!p.ledgerBatch
      })),
      uncStatus: unc[0] && unc[0].status,
      blockedOk: blocked.ok,
      busySecondBlocked: busyPair[1] && busyPair[1].ok === false && /送信処理中/.test(busyPair[1].reason || ""),
      issueCol: E2E.flags().ISSUE_PENDING_COL,
      demo: E2E.flags().IS_DEMO
    };
  }, blankB64);

  step("demo isolation", detail.demo && detail.issueCol === "ledgerIssuePending_demo");
  step("lot set to 3", detail.lot === "3", `lot=${detail.lot}`);
  step("accumulate customer A", !!(detail.r1 && detail.r1.ok), JSON.stringify(detail.r1));
  step("rescan conflict requires choice", detail.conflictNeed);
  step("accumulate customer B", !!(detail.r2 && detail.r2.ok), JSON.stringify(detail.r2));
  step("basket has 2 confirmed", detail.beforeConfirmed === 2, `n=${detail.beforeConfirmed} pts=${detail.beforePts}`);
  step("partial failure keeps failed", detail.midSent === 1 && detail.midFailed === 1, JSON.stringify({ sent: detail.midSent, failed: detail.midFailed }));
  step("retry clears remaining", detail.send2Ok && detail.afterSent === 2 && detail.afterConfirmed === 0, JSON.stringify({ sent: detail.afterSent }));
  step("demo multi-queue multiple clients", detail.demoQ >= 2, `demoQ=${detail.demoQ}`);
  step("payloads lot 3 + ledgerBatch", detail.payloads.length >= 2 && detail.payloads.every(p => p.lotNo === "3" && p.batch), JSON.stringify(detail.payloads));
  step("sending→uncertain on recover", detail.uncStatus === "uncertain");
  step("unconfirmed not accumulated", detail.blockedOk === false);
  step("double-send busy guard", detail.busySecondBlocked);

  result.ok = result.steps.every(s => s.pass);
} catch (e) {
  step("exception", false, String(e && e.message || e));
  result.ok = false;
  console.error(e);
} finally {
  await browser.close();
  server.close();
}

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
