/**
 * スキャン待機ボード（客先未選択・スキャンモード）
 * TE10 800/720/640 × zoom 100/130、ロット分離・表示切替を検証
 */
import { chromium } from "playwright";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import fs from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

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
const page = await browser.newPage({ viewport: { width: 1800, height: 1400 } });
const base = `http://127.0.0.1:${server.address().port}`;

try {
  await page.goto(base + "/index.html?demo=1", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => window.LedgerE2E && window.__ledgerUiTest, null, { timeout: 60000 });
  // bootApp の loadMasters 完了待ち（読込中…のあいだは中央が空）
  await page.waitForSelector("#cust-select", { timeout: 60000 });

  const core = await page.evaluate(() => {
    const E2E = window.LedgerE2E;
    E2E.ensureDemoMasterSeed();
    localStorage.setItem(E2E.flags().LOT_BASKET_KEY, JSON.stringify({ version: 1, lots: {} }));
    E2E.setLotNo("3");
    E2E.setDeliveryDate("2026-12-07");
    E2E.setRightPaneModeForTest("scan");
    E2E.selectCustomer("");
    E2E.renderApp();
    const first = E2E.getScanWaitSnapshot();

    // 蓄積して待機に戻る
    E2E.seedPaperScanReview("サンプル商店（架空）", { "白衣": "4", "黒ズボン": "3" });
    const acc = E2E.confirmPaperScanAndAccumulateToLot();
    E2E.renderApp();
    const after = E2E.getScanWaitSnapshot();

    // 手入力モードではボード非表示
    E2E.setRightPaneModeForTest("manual");
    const manual = E2E.getScanWaitSnapshot();

    // スキャン＋客先選択では品目一覧（ボード無し）
    E2E.setRightPaneModeForTest("scan");
    E2E.selectCustomer("試験商事（架空）");
    const withCust = E2E.getScanWaitSnapshot();

    // 客先クリアで復帰
    E2E.selectCustomer("");
    E2E.setRightPaneModeForTest("scan");
    E2E.renderApp();
    const back = E2E.getScanWaitSnapshot();

    // 別ロットでは直前情報が混入しない
    E2E.setLotNo("9");
    E2E.renderApp();
    const otherLot = E2E.getScanWaitSnapshot();
    E2E.setLotNo("3");
    E2E.renderApp();
    const backLot = E2E.getScanWaitSnapshot();

    // 要確認を見せる
    const storeKey = E2E.flags().LOT_BASKET_KEY;
    const raw = JSON.parse(localStorage.getItem(storeKey) || "{}");
    const entries = raw.lots?.["3"]?.entries || [];
    if (entries[0]) {
      entries.push({
        ...entries[0],
        entryId: "unc-1",
        client: "試験商事（架空）",
        status: "uncertain",
        items: [{ code: "DEMO-B-001", name: "白衣", qty: 2 }],
        idempotencyKey: "unc-k"
      });
      entries.push({
        ...entries[0],
        entryId: "fail-1",
        client: "試験商事（架空）",
        status: "failed",
        items: [{ code: "DEMO-B-001", name: "白衣", qty: 1 }],
        idempotencyKey: "fail-k"
      });
      raw.lots["3"].entries = entries;
      localStorage.setItem(storeKey, JSON.stringify(raw));
    }
    E2E.setRightPaneModeForTest("scan");
    E2E.selectCustomer("");
    E2E.renderApp();
    const alerts = E2E.getScanWaitSnapshot();
    const alertDom = {
      warn: !!(document.querySelector(".scan-wait-alert.warn")),
      danger: !!(document.querySelector(".scan-wait-alert.danger")),
      sentLabel: !!(document.querySelector(".scan-wait-stat.sent"))
    };

    return {
      recovery: E2E.flags().RECOVERY_BASELINE,
      build: E2E.flags().APP_BUILD,
      first: {
        visible: first.visible,
        guideFirst: /紙台帳を読み取ってください/.test(first.guide) && !/次の紙/.test(first.guide),
        noLast: first.lastClient == null,
        mainBtn: first.mainBtn
      },
      after: {
        ok: !!acc.ok,
        visible: after.visible,
        guideNext: /次の紙台帳を読み取ってください/.test(after.guide),
        lastClient: after.lastClient,
        lastPts: after.lastPts,
        clients: after.confirmedClients,
        unsent: after.unsentPts,
        active: after.active
      },
      manualHidden: !manual.visible && manual.rightPaneMode === "manual",
      withCustHidden: !withCust.visible && !!withCust.customer,
      backVisible: back.visible && !back.customer,
      otherLotNoLast: otherLot.lastClient == null && otherLot.lotNo === "9",
      backLotLast: backLot.lastClient === "サンプル商店（架空）",
      alerts: { ...alerts, ...alertDom }
    };
  });

  step("recovery baseline v133", core.recovery && core.recovery.commit === "f637ef8" && /v133/.test(core.recovery.build || ""), JSON.stringify(core.recovery));
  step("build v134", /v134-scan-wait/.test(core.build || ""), core.build);
  step("first wait: guide + no last", core.first.visible && core.first.guideFirst && core.first.noLast && core.first.mainBtn, JSON.stringify(core.first));
  step("after accum: next guide + last + counts",
    core.after.ok && core.after.visible && core.after.guideNext
      && core.after.lastClient === "サンプル商店（架空）"
      && core.after.lastPts >= 7
      && core.after.clients >= 1
      && core.after.unsent >= 7,
    JSON.stringify(core.after));
  step("manual mode hides board", core.manualHidden);
  step("customer selected hides board", core.withCustHidden);
  step("clear customer shows board again", core.backVisible);
  step("other lot does not inherit last", core.otherLotNoLast);
  step("return to lot restores last", core.backLotLast);
  step("uncertain/failed alerts + sent distinct",
    core.alerts.uncertain >= 1 && core.alerts.failed >= 1 && core.alerts.warn && core.alerts.danger && core.alerts.sentLabel,
    JSON.stringify(core.alerts));

  // TE10 × zoom: ボードと主ボタンが実クリック可能
  for (const profile of [
    { id: "ideal", h: 800 },
    { id: "typical", h: 720 },
    { id: "strict", h: 640 }
  ]) {
    for (const zoom of [1, 1.3]) {
      const m = await page.evaluate(({ profile, zoom }) => {
        document.documentElement.style.zoom = String(zoom);
        window.__ledgerUiTest.setPreviewProfile(profile.id);
        const E2E = window.LedgerE2E;
        E2E.setRightPaneModeForTest("scan");
        E2E.selectCustomer("");
        E2E.setLotNo("3");
        E2E.renderApp();
        const snap = E2E.getScanWaitSnapshot();
        const btn = document.getElementById("btn-open-scansnap-main");
        let clickable = false;
        if (btn) {
          btn.scrollIntoView({ block: "center" });
          const r = btn.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          if (cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight) {
            const top = document.elementFromPoint(cx, cy);
            clickable = !!(top && (top === btn || btn.contains(top)));
          }
        }
        const board = document.getElementById("scan-wait-board");
        const br = board ? board.getBoundingClientRect() : null;
        const cssH = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--te10-preview-h"), 10) || 0;
        return {
          visible: snap.visible,
          clickable,
          cssH,
          boardH: br ? Math.round(br.height) : 0,
          inRoot: !!(br && br.height > 80)
        };
      }, { profile, zoom });
      const label = `TE10 ${profile.id}@${profile.h} zoom${Math.round(zoom * 100)}`;
      step(label, m.visible && m.clickable && m.cssH === profile.h && m.inRoot, JSON.stringify(m));
    }
  }

  // 回帰: 蓄積・一括は壊れていない
  const regress = await page.evaluate(async () => {
    const E2E = window.LedgerE2E;
    document.documentElement.style.zoom = "1";
    window.__ledgerUiTest.setPreviewProfile(null);
    E2E.setLotNo("3");
    let n = 0;
    E2E.setIssueTransport(async () => ({ ok: true, id: "wait-" + (++n) }));
    // confirmed/failed only
    const storeKey = E2E.flags().LOT_BASKET_KEY;
    const raw = JSON.parse(localStorage.getItem(storeKey) || "{}");
    (raw.lots?.["3"]?.entries || []).forEach(e => {
      if (e.status === "uncertain") e.status = "confirmed";
    });
    localStorage.setItem(storeKey, JSON.stringify(raw));
    const send = await E2E.batchSendLotBasket("3");
    return { ok: !!(send && send.ok), okN: send && send.okN };
  });
  step("lot batch still works", regress.ok && regress.okN >= 1, JSON.stringify(regress));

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
