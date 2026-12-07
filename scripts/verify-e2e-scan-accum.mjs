/**
 * スキャン確認 →「確定してロットに蓄積」→ 次スキャン待機
 * 架空（OCRなし）で連続客先・訂正・失敗保持・二重タップ・一括送信を検証
 */
import { chromium } from "playwright";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import fs from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "./..");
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
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const base = `http://127.0.0.1:${server.address().port}`;

try {
  await page.goto(base + "/index.html?demo=1", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => window.LedgerE2E && window.LedgerTemplateLab, null, { timeout: 60000 });
  step("boot", true);

  const blankB64 = fs.readFileSync(BLANK).toString("base64");

  const report = await page.evaluate(async (b64) => {
    const E2E = window.LedgerE2E;
    const Lab = window.LedgerTemplateLab;
    E2E.ensureDemoMasterSeed();
    E2E.clearDemoIssueQueue();
    localStorage.setItem(E2E.flags().LOT_BASKET_KEY, JSON.stringify({ version: 1, lots: {} }));
    E2E.setLotNo("7");
    E2E.setDeliveryDate("2026-12-07");

    const out = {
      recovery: E2E.flags().RECOVERY_BASELINE,
      build: E2E.flags().APP_BUILD
    };

    // --- 客先A: 訂正数量で蓄積 → 次スキャン待機 ---
    E2E.seedPaperScanReview("サンプル商店（架空）", { "白衣": "9", "黒ズボン": "4", "帽子": "2" });
    const seededA = E2E.getPaperScanSnapshot();
    const beforeLot = E2E.getInputSnapshot().lotNo;
    const beforeDate = E2E.getInputSnapshot().deliveryDate;
    const r1 = E2E.confirmPaperScanAndAccumulateToLot();
    const snap1 = E2E.getInputSnapshot();
    out.a = {
      seedRows: seededA && seededA.rowCount,
      confirmBtnOnSeed: !!(seededA && seededA.hasConfirmBtn),
      ok: !!r1.ok,
      client: r1.client,
      count: r1.confirmedCount,
      pts: r1.confirmedPts,
      nextScan: snap1.rightPaneMode === "scan",
      customerCleared: !snap1.customer,
      qtyCleared: !(snap1.items || []).some(it => Number(it.outQty) > 0),
      paperGone: !E2E.getPaperScanSnapshot(),
      numpadClosed: snap1.numpadOpen === false,
      lotKept: snap1.lotNo === beforeLot,
      dateKept: snap1.deliveryDate === beforeDate
    };

    // --- 客先B 連続 ---
    E2E.seedPaperScanReview("試験商事（架空）", { "白衣": "5", "エプロン": "3" });
    const r2 = E2E.confirmPaperScanAndAccumulateToLot();
    const basket2 = E2E.summarizeLotBasket("7");
    out.b = {
      ok: !!r2.ok,
      confirmedCount: basket2.confirmedCount,
      confirmedPts: basket2.confirmedPts,
      clients: (basket2.entries || []).map(e => e.client).sort()
    };

    // --- 二重タップ ---
    E2E.seedPaperScanReview("サンプル商店（架空）", { "白衣": "1" });
    E2E.setScanAccumBusyForTest(true);
    const busyRes = E2E.confirmPaperScanAndAccumulateToLot();
    const busyKept = E2E.getPaperScanSnapshot();
    E2E.setScanAccumBusyForTest(false);
    out.doubleTap = {
      busy: !!busyRes.busy,
      kept: !!(busyKept && busyKept.hasConfirmBtn)
    };
    // 片付け: キャンセル相当で閉じる
    E2E.resetWorkspaceForNextLotScan();

    // --- 未確定のみ → 失敗・確認画面保持 ---
    E2E.seedPaperScanReview("サンプル商店（架空）", { "白衣": "3" });
    E2E.setItemsForTest(
      (E2E.getInputSnapshot().items || []).map(it => ({
        ...it,
        code: "",
        sendHold: true,
        outQty: ""
      }))
    );
    const failUnc = E2E.confirmPaperScanAndAccumulateToLot();
    const keptUnc = E2E.getPaperScanSnapshot();
    out.uncertain = {
      ok: failUnc.ok,
      reason: failUnc.reason || "",
      kept: !!(keptUnc && keptUnc.hasConfirmBtn),
      // apply で点数は載るが蓄積失敗なので items はバックアップ復帰 → outQty 空のまま
      itemsRestoredEmpty: !(E2E.getInputSnapshot().items || []).some(it => Number(it.outQty) > 0)
    };
    E2E.resetWorkspaceForNextLotScan();

    // --- ロット未設定失敗 ---
    E2E.setLotNo("7");
    E2E.seedPaperScanReview("サンプル商店（架空）", { "白衣": "2" });
    // 一時的にロットを外す
    const lotBak = E2E.getInputSnapshot().lotNo;
    E2E.setLotNo("");
    const failLot = E2E.confirmPaperScanAndAccumulateToLot();
    const keptLot = E2E.getPaperScanSnapshot();
    E2E.setLotNo(lotBak);
    out.noLot = {
      ok: failLot.ok,
      reason: failLot.reason || "",
      kept: !!(keptLot && keptLot.hasConfirmBtn)
    };
    E2E.resetWorkspaceForNextLotScan();

    // --- 重複客先 → needChoice。キャンセルで確認画面保持 ---
    E2E.setLotNo("7");
    E2E.setDeliveryDate("2026-12-07");
    E2E.seedPaperScanReview("サンプル商店（架空）", { "白衣": "2" });
    // すでに客先Aが basket にある
    const dup = E2E.confirmPaperScanAndAccumulateToLot();
    const keptDup = E2E.getPaperScanSnapshot();
    out.dup = {
      needChoice: !!dup.needChoice,
      kept: !!(keptDup && keptDup.hasConfirmBtn)
    };
    // 訂正置換で通す
    const replaced = E2E.confirmPaperScanAndAccumulateToLot({ mode: "replace" });
    const basketDup = E2E.summarizeLotBasket("7");
    out.dupReplace = {
      ok: !!replaced.ok,
      confirmedCount: basketDup.confirmedCount
    };

    // --- 一括送信（モック）→ デモキュー ---
    let n = 0;
    E2E.setIssueTransport(async () => ({ ok: true, id: "scan-acc-" + (++n) }));
    const send = await E2E.batchSendLotBasket("7");
    const demoQ = E2E.readDemoIssueQueue();
    out.send = {
      ok: !!send.ok,
      okN: send.okN,
      demoClients: (demoQ || []).map(x => x.client || x.customer || "").filter(Boolean).sort(),
      allBatch: (demoQ || []).every(x => x.ledgerBatch || x.lotNo === "7")
    };

    // --- テンプレ試験経路（架空）でも蓄積→待機 ---
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const blob = new Blob([arr], { type: "image/png" });
    const img = await Lab.putImage(blob, { mime: "image/png", width: 812, height: 1000, label: "scan-accum" });
    const tpl = Lab.defaultFromPaperForm({});
    tpl.templateId = "tpl_scan_accum_b";
    tpl.customerId = "demo-customer-002";
    tpl.customerLabel = "試験商事（架空）";
    tpl.blankImageId = img.imageId;
    tpl.rows = [
      { index: 0, printedName: "白衣", itemCode: "DEMO-B-001", itemLabel: "白衣", enabled: true },
      { index: 1, printedName: "エプロン", itemCode: "DEMO-B-002", itemLabel: "エプロン", enabled: true }
    ];
    tpl.body.rowCount = 2;
    await Lab.putTemplate(tpl);
    E2E.ensureTplCustomerInDemoMaster(tpl);
    E2E.setLotNo("8");
    E2E.setDeliveryDate("2026-12-08");
    localStorage.setItem(E2E.flags().LOT_BASKET_KEY, JSON.stringify({ version: 1, lots: {} }));
    const fiction = E2E.confirmTplLab
      ? null
      : null;
    const results = (typeof makeFictionalTplReadResults === "function")
      ? null
      : [
          { index: 0, printedName: "白衣", itemLabel: "白衣", itemCode: "DEMO-B-001", qty: "6", uncertain: false, needsAttrConfirm: false },
          { index: 1, printedName: "エプロン", itemLabel: "エプロン", itemCode: "DEMO-B-002", qty: "1", uncertain: false, needsAttrConfirm: false }
        ];
    const rTpl = E2E.confirmTplLabAndAccumulateToLot({ tpl, results });
    const snapTpl = E2E.getInputSnapshot();
    out.tpl = {
      ok: !!rTpl.ok,
      client: rTpl.client,
      nextScan: snapTpl.rightPaneMode === "scan",
      customerCleared: !snapTpl.customer,
      lotKept: snapTpl.lotNo === "8",
      dateKept: snapTpl.deliveryDate === "2026-12-08",
      basket: E2E.summarizeLotBasket("8").confirmedCount
    };

    // 個別「数量に反映」は残存
    E2E.seedPaperScanReview("サンプル商店（架空）", { "白衣": "1" });
    out.applyOnlyBtn = !!document.getElementById("paper-scan-apply");
    out.accumBtn = !!document.getElementById("paper-scan-confirm-accum");

    return out;
  }, blankB64);

  step("recovery baseline v132", report.recovery && report.recovery.commit === "eb64fc9" && /v132/.test(report.recovery.build || ""), JSON.stringify(report.recovery));
  step("build v133", /v133-scan-accum/.test(report.build || ""), report.build);

  step("A: confirm accum + next scan wait",
    report.a && report.a.ok && report.a.nextScan && report.a.customerCleared && report.a.qtyCleared
      && report.a.paperGone && report.a.numpadClosed && report.a.lotKept && report.a.dateKept
      && report.a.confirmBtnOnSeed && report.a.pts >= 15,
    JSON.stringify(report.a));

  step("B: second customer continuous",
    report.b && report.b.ok && report.b.confirmedCount === 2
      && report.b.clients.includes("サンプル商店（架空）")
      && report.b.clients.includes("試験商事（架空）"),
    JSON.stringify(report.b));

  step("double-tap blocked", report.doubleTap && report.doubleTap.busy && report.doubleTap.kept, JSON.stringify(report.doubleTap));

  step("uncertain kept on fail",
    report.uncertain && report.uncertain.ok === false && /確定品目/.test(report.uncertain.reason || "")
      && report.uncertain.kept && report.uncertain.itemsRestoredEmpty,
    JSON.stringify(report.uncertain));

  step("no-lot kept on fail",
    report.noLot && report.noLot.ok === false && /ロット/.test(report.noLot.reason || "") && report.noLot.kept,
    JSON.stringify(report.noLot));

  step("duplicate needChoice keeps review",
    report.dup && report.dup.needChoice && report.dup.kept, JSON.stringify(report.dup));

  step("duplicate replace ok",
    report.dupReplace && report.dupReplace.ok && report.dupReplace.confirmedCount === 2,
    JSON.stringify(report.dupReplace));

  step("batch send to demo queue",
    report.send && report.send.ok && report.send.okN >= 2 && report.send.demoClients.length >= 2,
    JSON.stringify(report.send));

  step("tpl fiction confirm accum",
    report.tpl && report.tpl.ok && report.tpl.nextScan && report.tpl.customerCleared
      && report.tpl.lotKept && report.tpl.dateKept && report.tpl.basket === 1,
    JSON.stringify(report.tpl));

  step("legacy apply button remains", report.applyOnlyBtn && report.accumBtn, JSON.stringify({
    apply: report.applyOnlyBtn, accum: report.accumBtn
  }));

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
