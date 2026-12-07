/**
 * テンキー収納式 + TE10 ideal/typical/strict(800/720/640) + 連続入力・収納保持・客先切替
 * ロット蓄積／個別送信の軽い回帰（モック・本番非接触）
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
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(base + "/index.html?demo=1", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => window.LedgerE2E && window.LedgerTemplateLab && window.__ledgerUiTest, null, { timeout: 60000 });
  step("boot", true);

  const blankB64 = fs.readFileSync(BLANK).toString("base64");
  const core = await page.evaluate(async (b64) => {
    const E2E = window.LedgerE2E;
    const Lab = window.LedgerTemplateLab;
    E2E.ensureDemoMasterSeed();
    E2E.setLotNo("2");

    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const blob = new Blob([arr], { type: "image/png" });
    const img = await Lab.putImage(blob, { mime: "image/png", width: 812, height: 1000, label: "np" });
    const tpl = Lab.defaultFromPaperForm({});
    tpl.templateId = "tpl_numpad_1";
    tpl.customerId = "demo-customer-001";
    tpl.customerLabel = "サンプル商店（架空）";
    tpl.blankImageId = img.imageId;
    tpl.rows = [
      { index: 0, printedName: "白衣", itemCode: "DEMO-001", itemLabel: "白衣", enabled: true },
      { index: 1, printedName: "黒ズボン", itemCode: "DEMO-002", itemLabel: "黒ズボン", enabled: true },
      { index: 2, printedName: "帽子", itemCode: "DEMO-003", itemLabel: "帽子", enabled: true }
    ];
    tpl.body.rowCount = 3;
    await Lab.putTemplate(tpl);
    E2E.ensureTplCustomerInDemoMaster(tpl);

    const rows = E2E.makeFictionalTplReadResults(tpl, { 0: 1, 1: 2, 2: 3 }).map(r =>
      E2E.confirmTplLabResultRow(r, { qty: r.qty })
    );
    E2E.applyTplLabResultsToLedgerInput(tpl, rows);
    E2E.setLotNo("2");
    E2E.setNumpadOpen(false);

    const snap0 = E2E.getInputSnapshot();
    const collapsedDom = !document.getElementById("numpad-panel");
    const railCollapsed = !!document.querySelector(".numpad-wrap.numpad-collapsed");
    const persistentIssue = !!document.getElementById("btn-issue");
    const persistentAccum = !!document.getElementById("btn-lot-accum");
    const persistentBatch = !!document.querySelector(".lot-basket-panel");

    function clearBuf() {
      for (let i = 0; i < 6; i++) E2E.numpadPress("del");
    }

    E2E.setFocus(0, "out");
    const afterFocus = E2E.getInputSnapshot();
    const openDom = !!document.getElementById("numpad-panel");
    const keys = [...document.querySelectorAll(".numpad .nk")].map(b => b.getAttribute("data-k"));
    const targetText = document.getElementById("numpad-target")?.innerText || "";

    clearBuf();
    E2E.numpadPress("5");
    E2E.numpadPress("enter");
    const mid = E2E.getInputSnapshot();

    clearBuf();
    E2E.numpadPress("9");
    E2E.setNumpadOpen(false);
    const closed = E2E.getInputSnapshot();
    const stillBuffer = closed.buffer === "9" && closed.focus && closed.focus.index === 1;
    const qty0 = closed.items.find(i => i.name === "白衣")?.outQty;

    E2E.setNumpadOpen(true);
    const reopened = E2E.getInputSnapshot();

    const lastIdx = Math.max(0, (E2E.getInputSnapshot().items || []).length - 1);
    E2E.setFocus(lastIdx, "out");
    clearBuf();
    E2E.numpadPress("4");
    E2E.numpadPress("enter");
    const afterLast = E2E.getInputSnapshot();

    E2E.setFocus(0, "out");
    clearBuf();
    E2E.numpadPress("7");
    E2E.selectCustomer("試験商事（架空）");
    const afterCust = E2E.getInputSnapshot();

    E2E.selectCustomer("サンプル商店（架空）");
    E2E.applyTplLabResultsToLedgerInput(tpl, rows);
    E2E.setLotNo("2");
    const acc = E2E.accumulateCurrentToLotBasket({ mode: "replace" });
    let sent = 0;
    E2E.setIssueTransport(async () => ({ ok: true, id: "np-" + (++sent) }));
    const batch = await E2E.batchSendLotBasket("2");
    const built = E2E.buildDemoIssuePayloadFromState();

    // qty cells are not inputs (soft-keyboard guard)
    const qtyInputs = document.querySelectorAll(".qty-cell input, .item-row input[type=number], .item-row input[type=text]").length;

    return {
      recovery: E2E.flags().RECOVERY_BASELINE,
      initialOpen: snap0.numpadOpen,
      collapsedDom,
      railCollapsed,
      persistentIssue,
      persistentAccum,
      persistentBatch,
      afterFocusOpen: afterFocus.numpadOpen,
      openDom,
      keys,
      targetHasName: targetText.includes("白衣"),
      afterEnterFocus1: mid.focus && mid.focus.index === 1,
      qty0afterEnter: mid.items.find(i => i.name === "白衣")?.outQty,
      stillBuffer,
      qty0,
      reopenedOpen: reopened.numpadOpen,
      reopenedBuf: reopened.buffer,
      afterLastOpen: afterLast.numpadOpen,
      afterLastFocusNull: afterLast.focus == null,
      afterCustFocusNull: afterCust.focus == null,
      afterCustBufEmpty: afterCust.buffer === "",
      afterCustNumpadClosed: afterCust.numpadOpen === false,
      accOk: !!(acc && acc.ok),
      batchOk: !!(batch && batch.ok),
      individualSendable: !!(built.customerKnown && built.payload.items.length),
      noNativeQtyInputs: qtyInputs === 0
    };
  }, blankB64);

  step("recovery baseline recorded", core.recovery && core.recovery.commit === "fdedce8" && /v130/.test(core.recovery.build || ""), JSON.stringify(core.recovery));
  step("initial numpad collapsed", core.initialOpen === false && core.collapsedDom && core.railCollapsed);
  step("persistent zone visible when collapsed", core.persistentIssue && core.persistentAccum && core.persistentBatch);
  step("qty tap opens numpad", core.afterFocusOpen && core.openDom);
  step("all numpad keys present", ["7","8","9","4","5","6","1","2","3","0","del","enter"].every(k => core.keys.includes(k)), JSON.stringify(core.keys));
  step("target shows item name", core.targetHasName);
  step("ENTER advances focus", core.afterEnterFocus1 && String(core.qty0afterEnter) === "5");
  step("collapse keeps in-progress buffer", core.stillBuffer && String(core.qty0) === "5");
  step("reopen keeps buffer", core.reopenedOpen && core.reopenedBuf === "9");
  step("last ENTER does not auto-collapse", core.afterLastOpen === true && core.afterLastFocusNull);
  step("customer switch clears focus/buffer", core.afterCustFocusNull && core.afterCustBufEmpty && core.afterCustNumpadClosed);
  step("qty cells stay non-input (no soft keyboard)", core.noNativeQtyInputs);
  step("lot accumulate regression", core.accOk);
  step("lot batch send regression", core.batchOk);
  step("individual send payload still works", core.individualSendable);

  const teProfiles = [
    { id: "ideal", h: 800 },
    { id: "typical", h: 720 },
    { id: "strict", h: 640 }
  ];
  for (const p of teProfiles) {
    const te = await page.evaluate((profile) => {
      window.__ledgerUiTest.setPreviewProfile(profile.id);
      window.LedgerE2E.setNumpadOpen(true);
      window.LedgerE2E.setFocus(0, "out");
      const keys = document.querySelectorAll(".numpad .nk").length;
      const rail = document.querySelector(".numpad-wrap");
      const main = document.querySelector(".main");
      const issue = document.getElementById("btn-issue");
      const target = document.getElementById("numpad-target");
      const m = window.__ledgerUiTest.measurePreview();
      const railW = rail ? rail.getBoundingClientRect().width : 0;
      const mainW = main ? main.getBoundingClientRect().width : 0;
      return {
        keys,
        railW: Math.round(railW),
        mainW: Math.round(mainW),
        rootH: m.root && m.root.h,
        issueVisible: !!(issue && issue.getBoundingClientRect().height > 0),
        targetVisible: !!(target && target.getBoundingClientRect().height > 0),
        profile: window.__ledgerUiTest.getPreviewProfile()
      };
    }, p);
    step(
      `TE10 ${p.id} (${p.h}) keys+layout`,
      te.keys === 12 && te.railW > 120 && te.mainW > 200 && te.issueVisible && te.targetVisible && te.rootH === p.h,
      JSON.stringify(te)
    );
  }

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
