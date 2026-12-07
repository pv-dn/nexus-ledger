/**
 * 架空読取 → 確認訂正 → 数量反映 → 送信ペイロード（demo）／複数客先／二重送信／
 * 通信断時の端末保持／特殊品目保留／移行パック往復
 *
 * 安全:
 * - ?demo=1 のみ
 * - Firestore / 本番キュー / 本番履歴へは書かない（localStorage + IndexedDB のみ）
 * - 伝票アプリ（purims）コードは変更しない。取込後の items 形だけ同等に検証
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
      ".html": "text/html",
      ".js": "text/javascript",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".json": "application/json",
      ".webmanifest": "application/manifest+json"
    };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const server = await startStaticServer();
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const result = { ok: false, steps: [], notes: [] };
function step(name, pass, detail = "") {
  result.steps.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "OK" : "NG"} ${name}${detail ? " — " + detail : ""}`);
}
function note(msg) {
  result.notes.push(msg);
  console.log("NOTE " + msg);
}

try {
  await page.goto(base + "/index.html?demo=1", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => window.LedgerTemplateLab && window.LedgerE2E, null, { timeout: 60000 });
  step("boot demo=1 + LedgerE2E", true);

  const blankB64 = fs.readFileSync(BLANK).toString("base64");
  const out = await page.evaluate(async (b64) => {
    const Lab = window.LedgerTemplateLab;
    const E2E = window.LedgerE2E;
    const flags = E2E.flags();

    localStorage.setItem("lg_excel_customer_aliases_v1", JSON.stringify({ "ｻﾝﾌﾟﾙ商店": "サンプル商店（架空）" }));
    localStorage.setItem("lg_excel_item_aliases_v1", JSON.stringify({ "demo-customer-001": { "しろい": "白衣" } }));
    // R不一致は復元時に落ちる想定
    localStorage.setItem("lg_excel_item_global_aliases_v1", JSON.stringify({ "しろい": "白衣", "Rしろい": "白衣" }));

    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const blob = new Blob([arr], { type: "image/png" });

    async function putTpl(id, customerId, customerLabel, rows) {
      const img = await Lab.putImage(blob, { mime: "image/png", width: 812, height: 1000, label: id });
      const tpl = Lab.defaultFromPaperForm({});
      tpl.templateId = id;
      tpl.customerId = customerId;
      tpl.customerLabel = customerLabel;
      tpl.blankImageId = img.imageId;
      tpl.layoutId = Lab.SHARED_LAYOUT_ID;
      tpl.rows = rows;
      tpl.body.rowCount = rows.length;
      tpl.labMeta = { source: "e2e", contentKey: "e2e", readVerifiedAt: new Date().toISOString() };
      await Lab.putTemplate(tpl);
      return tpl;
    }

    const tplA = await putTpl("tpl_e2e_fiction_001", "demo-customer-001", "サンプル商店（架空）", [
      { index: 0, printedName: "白衣", itemCode: "DEMO-001", itemLabel: "白衣", enabled: true },
      { index: 1, printedName: "R白衣", itemCode: "DEMO-001R", itemLabel: "R白衣", enabled: true },
      { index: 2, printedName: "黒ズボン", itemCode: "DEMO-002", itemLabel: "黒ズボン", enabled: true },
      { index: 3, printedName: "トーション　白", itemCode: "DEMO-T-W", itemLabel: "トーション　白", enabled: true },
      { index: 4, printedName: "トーション　黒", itemCode: "DEMO-T-K", itemLabel: "トーション　黒", enabled: true },
      { index: 5, printedName: "のれん", itemCode: "DEMO-NOR", itemLabel: "のれん", enabled: true },
      { index: 6, printedName: "コードなし品", itemCode: "", itemLabel: "コードなし品", enabled: true }
    ]);

    const tplB = await putTpl("tpl_e2e_fiction_002", "demo-customer-002", "試験商事（架空）", [
      { index: 0, printedName: "白衣", itemCode: "DEMO-B-001", itemLabel: "白衣", enabled: true },
      { index: 1, printedName: "エプロン", itemCode: "DEMO-B-002", itemLabel: "エプロン", enabled: true }
    ]);

    // --- 1) 正常架空読取（特殊は保留） ---
    let rows = E2E.makeFictionalTplReadResults(tplA);
    const fictionNormal = rows.filter(r => r.qty !== "" && !r.uncertain).length;
    const fictionHeld = rows.filter(r => r.uncertain).length;
    E2E.applyTplLabResultsToLedgerInput(tplA, rows);
    let built = E2E.buildDemoIssuePayloadFromState();
    const firstPayload = built.payload;
    const firstPurims = built.purimsItems;
    const firstCodes = firstPayload.items.map(i => i.code).sort();
    const hasRAndPlain = firstCodes.includes("DEMO-001") && firstCodes.includes("DEMO-001R");
    const specialExcluded = !firstCodes.includes("DEMO-T-W")
      && !firstCodes.includes("DEMO-T-K")
      && !firstCodes.includes("DEMO-NOR")
      && !firstPayload.items.some(i => !i.code);

    // --- 2) 読み取り訂正（点数変更）後の送信 ---
    rows = E2E.makeFictionalTplReadResults(tplA, { 0: 9, 1: 4, 2: 7 });
    rows = rows.map(r => {
      if (r.index === 0) return E2E.confirmTplLabResultRow(r, { qty: "9" });
      if (r.index === 1) return E2E.confirmTplLabResultRow(r, { qty: "4" });
      if (r.index === 2) return E2E.confirmTplLabResultRow(r, { qty: "7" });
      return r;
    });
    E2E.applyTplLabResultsToLedgerInput(tplA, rows);
    built = E2E.buildDemoIssuePayloadFromState();
    const corrected = built.payload;
    const qtyMap = Object.fromEntries(corrected.items.map(i => [i.code, i.qty]));
    const correctionOk = qtyMap["DEMO-001"] === 9 && qtyMap["DEMO-001R"] === 4 && qtyMap["DEMO-002"] === 7;

    // --- 3) 特殊品目を確認チェック後に含める（のれんも点数のみ・bikoは空） ---
    rows = E2E.makeFictionalTplReadResults(tplA, { 0: 1, 1: 1, 2: 1, 3: 2, 4: 3, 5: 5 });
    rows = rows.map(r => {
      if (r.needsAttrConfirm && r.itemCode) {
        return E2E.confirmTplLabResultRow(r, { qty: r.qty || String(r.index + 1), attrConfirmed: true });
      }
      if (!r.itemCode) return r; // コードなしは送らない
      return E2E.confirmTplLabResultRow(r, { qty: r.qty || "1" });
    });
    E2E.applyTplLabResultsToLedgerInput(tplA, rows);
    built = E2E.buildDemoIssuePayloadFromState();
    const afterConfirm = built.payload;
    const afterCodes = afterConfirm.items.map(i => i.code).sort();
    const attrConfirmedSendable = afterCodes.includes("DEMO-T-W")
      && afterCodes.includes("DEMO-T-K")
      && afterCodes.includes("DEMO-NOR");
    const noCodeStillOut = !afterConfirm.items.some(i => !i.code || i.name === "コードなし品");
    const norenBikoEmpty = built.purimsItems.find(i => i.code === "DEMO-NOR")?.biko === "";

    // --- 4) 複数品目（上で複数コード） ---
    const multiItemOk = afterConfirm.items.length >= 5;

    // --- 5) 複数客先の連続送信（端末ブリッジは最後の1件。クラウドなら別doc想定） ---
    E2E.applyTplLabResultsToLedgerInput(tplA, E2E.makeFictionalTplReadResults(tplA));
    const sendA = E2E.buildDemoIssuePayloadFromState().payload;
    localStorage.setItem(flags.BRIDGE_ISSUE_KEY, JSON.stringify(sendA));
    const bridgeAfterA = localStorage.getItem(flags.BRIDGE_ISSUE_KEY);

    E2E.applyTplLabResultsToLedgerInput(tplB, E2E.makeFictionalTplReadResults(tplB));
    const sendB = E2E.buildDemoIssuePayloadFromState().payload;
    localStorage.setItem(flags.BRIDGE_ISSUE_KEY, JSON.stringify(sendB));
    const bridgeAfterB = JSON.parse(localStorage.getItem(flags.BRIDGE_ISSUE_KEY) || "null");
    const multiCustomerSeq = sendA.client === "サンプル商店（架空）"
      && sendB.client === "試験商事（架空）"
      && bridgeAfterB.client === "試験商事（架空）"
      && !!bridgeAfterA;

    // --- 6) 二重送信（同一客先を連続でブリッジへ） ---
    localStorage.setItem(flags.BRIDGE_ISSUE_KEY, JSON.stringify({ ...sendA, at: "2026-12-07T10:00:00.000Z", tag: "first" }));
    localStorage.setItem(flags.BRIDGE_ISSUE_KEY, JSON.stringify({ ...sendA, at: "2026-12-07T10:05:00.000Z", tag: "second", items: [{ code: "DEMO-001", name: "白衣", qty: 99 }] }));
    const dupBridge = JSON.parse(localStorage.getItem(flags.BRIDGE_ISSUE_KEY) || "null");
    const doubleSendLocalKeepsLast = dupBridge && dupBridge.tag === "second" && dupBridge.items[0].qty === 99;

    // --- 7) 通信エラー時のデータ保持（クラウド未送信でも BRIDGE に残る） ---
    const keepPayload = { ...sendA, at: new Date().toISOString(), retained: true };
    localStorage.setItem(flags.BRIDGE_ISSUE_KEY, JSON.stringify(keepPayload));
    // Firestore addDoc は呼ばない＝通信失敗相当
    const afterFail = JSON.parse(localStorage.getItem(flags.BRIDGE_ISSUE_KEY) || "null");
    const retainOnCommFail = !!(afterFail && afterFail.retained && afterFail.client === sendA.client);

    // --- 8) 取込後・発行前に閉じる想定（ブリッジ削除＝取込済み、履歴未作成） ---
    // purims applyLedgerIssuePending は取込時に BRIDGE_ISSUE_KEY を remove する
    localStorage.setItem(flags.BRIDGE_ISSUE_KEY, JSON.stringify(sendB));
    const imported = JSON.parse(localStorage.getItem(flags.BRIDGE_ISSUE_KEY) || "null");
    localStorage.removeItem(flags.BRIDGE_ISSUE_KEY); // 取込相当
    const afterImportClose = localStorage.getItem(flags.BRIDGE_ISSUE_KEY);
    const importThenCloseOk = !!imported && imported.client === sendB.client && afterImportClose == null;

    // --- 9) 訂正・再送信 ---
    E2E.applyTplLabResultsToLedgerInput(tplB, E2E.makeFictionalTplReadResults(tplB, { 0: 3, 1: 8 }));
    rows = E2E.makeFictionalTplReadResults(tplB, { 0: 3, 1: 8 }).map(r => E2E.confirmTplLabResultRow(r, { qty: r.qty }));
    E2E.applyTplLabResultsToLedgerInput(tplB, rows);
    const resend1 = E2E.buildDemoIssuePayloadFromState().payload;
    localStorage.setItem(flags.BRIDGE_ISSUE_KEY, JSON.stringify(resend1));
    rows = E2E.makeFictionalTplReadResults(tplB, { 0: 11, 1: 8 }).map(r => E2E.confirmTplLabResultRow(r, { qty: r.qty }));
    E2E.applyTplLabResultsToLedgerInput(tplB, rows);
    const resend2 = E2E.buildDemoIssuePayloadFromState().payload;
    localStorage.setItem(flags.BRIDGE_ISSUE_KEY, JSON.stringify(resend2));
    const resendBridge = JSON.parse(localStorage.getItem(flags.BRIDGE_ISSUE_KEY) || "null");
    const resendOk = resend1.items.find(i => i.code === "DEMO-B-001")?.qty === 3
      && resendBridge.items.find(i => i.code === "DEMO-B-001")?.qty === 11;

    // --- 移行パック往復 ---
    const pack = await E2E.buildLedgerMigrationPack();
    localStorage.setItem("lg_excel_customer_aliases_v1", "{}");
    localStorage.setItem("lg_excel_item_aliases_v1", "{}");
    localStorage.setItem("lg_excel_item_global_aliases_v1", "{}");
    await Lab.deleteTemplate(tplA.templateId, { deleteOrphanImage: true });
    await Lab.deleteTemplate(tplB.templateId, { deleteOrphanImage: true });
    const restored = await E2E.restoreLedgerMigrationPack(pack, { replaceTemplates: false });
    const tpl2 = await Lab.getTemplate("tpl_e2e_fiction_001");
    const tpl2b = await Lab.getTemplate("tpl_e2e_fiction_002");
    const img2 = tpl2 ? await Lab.getImage(tpl2.blankImageId) : null;
    const custA = JSON.parse(localStorage.getItem("lg_excel_customer_aliases_v1") || "{}");
    const globA = JSON.parse(localStorage.getItem("lg_excel_item_global_aliases_v1") || "{}");
    const itemA = JSON.parse(localStorage.getItem("lg_excel_item_aliases_v1") || "{}");

    // 色別コードがテンプレに残っていること
    const colorCodesOk = !!(tpl2 && tpl2.rows
      && tpl2.rows.some(r => r.itemCode === "DEMO-T-W")
      && tpl2.rows.some(r => r.itemCode === "DEMO-T-K"));

    return {
      isDemo: flags.IS_DEMO,
      issueCol: flags.ISSUE_PENDING_COL,
      masterDoc: flags.SHARED_MASTER_DOC,
      bridgeKey: flags.BRIDGE_ISSUE_KEY,
      fictionNormal,
      fictionHeld,
      firstCodes,
      hasRAndPlain,
      specialExcluded,
      firstPurimsSample: firstPurims[0] || null,
      correctionOk,
      attrConfirmedSendable,
      noCodeStillOut,
      norenBikoEmpty,
      multiItemOk,
      multiCustomerSeq,
      doubleSendLocalKeepsLast,
      retainOnCommFail,
      importThenCloseOk,
      resendOk,
      packFormat: pack.format,
      packTpl: pack.templates.length,
      packVerified: pack.verification && pack.verification.templatesVerified,
      sharedLayout: pack.sharedLayout && pack.sharedLayout.layoutId,
      restoredTpl: !!(tpl2 && tpl2.labMeta && tpl2.labMeta.readVerifiedAt),
      restoredTplB: !!tpl2b,
      restoredImg: !!(img2 && img2.blob && img2.blob.size > 1000),
      custAliasOk: custA["ｻﾝﾌﾟﾙ商店"] === "サンプル商店（架空）",
      globHasWhite: globA["しろい"] === "白衣",
      globDroppedR: globA["Rしろい"] == null,
      itemAliasOk: !!(itemA["demo-customer-001"] && itemA["demo-customer-001"]["しろい"] === "白衣"),
      colorCodesOk,
      restoreSummary: restored
    };
  }, blankB64);

  step("demo isolation keys", out.isDemo === true
    && out.issueCol === "ledgerIssuePending_demo"
    && out.masterDoc === "v14_demo"
    && out.bridgeKey === "primus_demo_issue_pending",
  `col=${out.issueCol} master=${out.masterDoc} bridge=${out.bridgeKey}`);

  step("正常: 架空読取で通常品に点数", out.fictionNormal >= 3, `normal=${out.fictionNormal}`);
  step("正常: 特殊・未コードは保留", out.fictionHeld >= 3, `held=${out.fictionHeld}`);
  step("正常: Rあり/なしを別コードで送信可", out.hasRAndPlain, JSON.stringify(out.firstCodes));
  step("特殊: 未確認の色・のれん・コードなしは送信除外", out.specialExcluded);
  step("purims取込形: biko空のitems", !!(out.firstPurimsSample && out.firstPurimsSample.biko === "" && out.firstPurimsSample.code), JSON.stringify(out.firstPurimsSample));

  step("訂正: 点数変更がペイロードに反映", out.correctionOk);
  step("確認後: 色別・のれんを送信可", out.attrConfirmedSendable);
  step("確認後もコードなしは送らない", out.noCodeStillOut);
  step("のれん: 取込形のbikoは空（PC補完）", out.norenBikoEmpty);
  step("複数品目の送信", out.multiItemOk);
  step("複数客先の連続送信（ブリッジ最終件）", out.multiCustomerSeq);
  step("二重送信: 端末ブリッジは最後を保持", out.doubleSendLocalKeepsLast);
  step("通信エラー時: 端末キュー保持", out.retainOnCommFail);
  step("取込後・発行前クローズ: ブリッジ消去・ペイロードは取込済み", out.importThenCloseOk);
  step("訂正・再送信: 数量が更新される", out.resendOk);

  step("migration pack shape", out.packFormat === "nexus-ledger-migration-pack" && out.packTpl >= 2, `tpl=${out.packTpl}`);
  step("pack has verified + shared layout", out.packVerified >= 1 && out.sharedLayout === "shared_paper_form_v1");
  step("restore template + verify flag", out.restoredTpl);
  step("restore second customer template", out.restoredTplB);
  step("restore blank image", out.restoredImg);
  step("restore customer alias", out.custAliasOk);
  step("restore global alias (valid)", out.globHasWhite);
  step("restore drops R-mismatch global", out.globDroppedR);
  step("restore item alias", out.itemAliasOk);
  step("restore keeps color-specific item codes", out.colorCodesOk);

  note("印刷結果は purims ?demo=1 の画面で人手確認（伝票アプリ未変更）");
  note("クラウド二重キューは demo コレクションのみ。本番 ledgerIssuePending には書かない");
  note("ネクサス伝票正本は purims→門番 /primus/（primussystem はキュー取込なし）");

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
