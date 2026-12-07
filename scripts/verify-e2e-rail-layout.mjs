/**
 * 右レール実可視レイアウト試験
 * - TE10 800/720/640
 * - 表示倍率 100% / 130%
 * - 蓄積 0/2/20/50 件でもテンキー全キーが枠内・フッター非重なり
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
// 130% zoom × TE10 800 でも枠全体がビューポート内に入るサイズ
const page = await browser.newPage({ viewport: { width: 1800, height: 1400 } });
const base = `http://127.0.0.1:${server.address().port}`;

try {
  await page.goto(base + "/index.html?demo=1", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => window.LedgerE2E && window.__ledgerUiTest, null, { timeout: 60000 });

  await page.evaluate(() => {
    const E2E = window.LedgerE2E;
    E2E.ensureDemoMasterSeed();
    E2E.setLotNo("2");
    E2E.selectCustomer("サンプル商店（架空）");
    // 入力タブに数量を用意
    const items = E2E.getInputSnapshot().items;
    if (!items.length) {
      // seed via ensure already; force some qty through focus
    }
  });

  // ensure items exist for focus
  await page.evaluate(() => {
    const E2E = window.LedgerE2E;
    E2E.selectCustomer("サンプル商店（架空）");
    const snap = E2E.getInputSnapshot();
    if (!(snap.items || []).length) {
      // prices should exist from seed
      E2E.selectCustomer("客先A");
    }
    E2E.setFocus(0, "out");
  });

  const cases = [];
  for (const profile of [
    { id: "ideal", h: 800 },
    { id: "typical", h: 720 },
    { id: "strict", h: 640 }
  ]) {
    for (const zoom of [1, 1.3]) {
      for (const basketN of [0, 2, 20, 50]) {
        cases.push({ profile, zoom, basketN });
      }
    }
  }

  for (const c of cases) {
    const m = await page.evaluate(({ profile, zoom, basketN }) => {
      document.documentElement.style.zoom = String(zoom);
      window.__ledgerUiTest.setPreviewProfile(profile.id);
      const E2E = window.LedgerE2E;
      // 手入力モードでテンキー領域を確保
      const snap0 = E2E.getInputSnapshot();
      if (snap0.rightPaneMode !== "manual") {
        const btn = document.getElementById("btn-right-mode-manual");
        if (btn) btn.click();
      }
      E2E.setLotNo("2");
      E2E.seedLotBasketEntries("2", basketN);
      E2E.setLotBasketDetailOpen(false);
      E2E.selectCustomer("サンプル商店（架空）");
      const items = E2E.getInputSnapshot().items || [];
      if (items.length) E2E.setFocus(0, "out");
      else E2E.setNumpadOpen(true);
      const layout = E2E.measureRailLayout();
      const listInRail = document.querySelector(".right-pane-persistent .lot-basket-list");
      const compactOk = !listInRail; // 詳細リストは右ペインに常時出さない
      const hitTest = (el) => {
        if (!el) return { ok: false, why: "missing" };
        el.scrollIntoView({ block: "center", inline: "nearest" });
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) {
          return { ok: false, why: "outOfViewport", cx, cy, iw: window.innerWidth, ih: window.innerHeight };
        }
        const topEl = document.elementFromPoint(cx, cy);
        const ok = !!(topEl && (topEl === el || el.contains(topEl)));
        return {
          ok,
          why: ok ? "ok" : ("hit:" + (topEl ? (topEl.id || topEl.className || topEl.tagName) : "null")),
          cx: Math.round(cx),
          cy: Math.round(cy)
        };
      };
      const enter = document.querySelector('.numpad .nk[data-k="enter"]');
      const enterHit = hitTest(enter);
      const itemAdd = document.getElementById("btn-item-add");
      const addHit = hitTest(itemAdd);
      const clickable = enterHit.ok;
      const addClickable = addHit.ok;
      // zoom 時 getBoundingClientRect は拡大後になるので CSS 変数で基準高さを確認
      const cssH = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--te10-preview-h"), 10) || 0;
      return {
        ...layout,
        compactOk,
        clickable,
        addClickable,
        enterHit,
        addHit,
        cssH,
        itemCount: items.length,
        railH: layout.railH,
        zoom
      };
    }, c);

    const label = `TE10 ${c.profile.id}@${c.profile.h} zoom${Math.round(c.zoom * 100)} basket${c.basketN}`;
    const pass = m.allKeysInRail
      && !m.anyKeyOverlapsFooter
      && !m.panelOverlapsItemAdd
      && m.enterVisible
      && m.keyCount === 12
      && m.clickable
      && m.addClickable
      && m.compactOk
      && m.cssH === c.profile.h
      && m.itemCount > 0;
    step(label, pass, JSON.stringify({
      keysInRail: m.allKeysInRail,
      keyFooterOverlap: m.anyKeyOverlapsFooter,
      panelAddOverlap: m.panelOverlapsItemAdd,
      enter: m.enterVisible,
      clickable: m.clickable,
      addClickable: m.addClickable,
      enterHit: m.enterHit,
      addHit: m.addHit,
      compact: m.compactOk,
      cssH: m.cssH,
      items: m.itemCount,
      railH: m.railH
    }));
  }

  // 詳細パネルは件数があっても開ける
  const detail = await page.evaluate(() => {
    const E2E = window.LedgerE2E;
    E2E.seedLotBasketEntries("2", 20);
    E2E.setLotBasketDetailOpen(true);
    const list = document.querySelector("#lot-basket-detail-overlay .lot-basket-list");
    const n = list ? list.querySelectorAll(".lot-basket-row").length : 0;
    E2E.setLotBasketDetailOpen(false);
    return { n };
  });
  step("basket detail panel lists entries", detail.n === 20, `n=${detail.n}`);

  // 回帰: ロット送信ロジック非破壊（モック）
  const regress = await page.evaluate(async () => {
    const E2E = window.LedgerE2E;
    E2E.seedLotBasketEntries("2", 2);
    // force confirmed
    const storeKey = E2E.flags().LOT_BASKET_KEY;
    const raw = JSON.parse(localStorage.getItem(storeKey) || "{}");
    (raw.lots?.["2"]?.entries || []).forEach(e => { e.status = "confirmed"; });
    localStorage.setItem(storeKey, JSON.stringify(raw));
    let n = 0;
    E2E.setIssueTransport(async () => ({ ok: true, id: "lay-" + (++n) }));
    const res = await E2E.batchSendLotBasket("2");
    return { ok: !!(res && res.ok), okN: res && res.okN };
  });
  step("lot batch logic regression", regress.ok && regress.okN >= 1, JSON.stringify(regress));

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
