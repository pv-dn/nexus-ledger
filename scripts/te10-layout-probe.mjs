/**
 * TE10 確認モード — 実ブラウザで CSS 表示領域と必須UIの可視を検査する。
 * 使い方: npm run probe:te10
 * 任意: PW_CHANNEL=chrome  /  PW_HEADLESS=0
 */
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const port = Number(process.env.TE10_PROBE_PORT || 8766);
const headless = process.env.PW_HEADLESS !== "0";
const channel = process.env.PW_CHANNEL || "msedge";

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
};

const PROFILES = [
  { key: "ideal", w: 1280, h: 800 },
  { key: "typical", w: 1280, h: 720 },
  { key: "strict", w: 1280, h: 640 },
];

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]);
  if (p === "/") p = "/index.html";
  const fp = path.normalize(path.join(root, p.replace(/^\//, "")));
  if (!fp.startsWith(root) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    res.writeHead(404);
    res.end("missing");
    return;
  }
  res.writeHead(200, { "Content-Type": mime[path.extname(fp)] || "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});

await new Promise((r) => server.listen(port, "127.0.0.1", r));

const browser = await chromium.launch({ headless, channel });
const results = [];
const shotDir = path.join(root, "_probe_shots");
fs.mkdirSync(shotDir, { recursive: true });

async function bootApp(page, { profile, mode }) {
  page.on("pageerror", (e) => console.error("PAGEERROR", e.message));
  await page.addInitScript(({ profile, mode }) => {
    localStorage.setItem("lg_tablet_preview_v1", profile || "0");
    localStorage.setItem("lg_right_pane_mode_v1", mode);
  }, { profile, mode });
  const q = profile ? `?tabletPreview=${profile}` : "";
  await page.goto(`http://127.0.0.1:${port}/index.html${q}`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  await page.waitForTimeout(900);
  for (let i = 0; i < 20; i++) {
    if (await page.locator("#demo-btn").count()) {
      await page.locator("#demo-btn").click();
      await page.waitForTimeout(800);
      break;
    }
    if (await page.locator(".numpad-wrap, #btn-issue").count()) break;
    await page.waitForTimeout(300);
  }
  await page.waitForSelector(".numpad-wrap, #btn-issue", { timeout: 15000 });
  const tab0 = page.locator("[data-tab='0']");
  if (await tab0.count()) {
    await tab0.click();
    await page.waitForTimeout(250);
  }
  if (mode === "manual") {
    const b = page.locator("#btn-right-mode-manual");
    if (await b.count()) await b.click();
  } else {
    const b = page.locator("#btn-right-mode-scan");
    if (await b.count()) await b.click();
  }
  await page.waitForTimeout(300);
}

function inViewFn() {
  return (el, box) => {
    if (!el) return { ok: false, reason: "missing" };
    const r = el.getBoundingClientRect();
    const top = box ? box.top : 0;
    const left = box ? box.left : 0;
    const bottom = box ? box.bottom : window.innerHeight;
    const right = box ? box.right : window.innerWidth;
    const ok =
      r.width > 0 &&
      r.height > 0 &&
      r.top >= top - 2 &&
      r.left >= left - 2 &&
      r.bottom <= bottom + 2 &&
      r.right <= right + 2;
    return {
      ok,
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      h: Math.round(r.height),
      w: Math.round(r.width),
    };
  };
}

async function measure(page, { name, expectRoot }) {
  const measured = await page.evaluate(({ expectRoot }) => {
    const root = document.getElementById("root");
    const app = document.querySelector(".app");
    const rootR = root?.getBoundingClientRect();
    const appR = app?.getBoundingClientRect();
    const box = rootR
      ? { top: rootR.top, left: rootR.left, bottom: rootR.bottom, right: rootR.right }
      : null;
    const inView = (el) => {
      if (!el) return { ok: false, reason: "missing" };
      const r = el.getBoundingClientRect();
      if (!box) {
        const vh = window.innerHeight;
        const vw = window.innerWidth;
        const ok = r.width > 0 && r.height > 0 && r.top >= -2 && r.left >= -2 && r.bottom <= vh + 2 && r.right <= vw + 2;
        return { ok, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), w: Math.round(r.width) };
      }
      const ok =
        r.width > 0 &&
        r.height > 0 &&
        r.top >= box.top - 2 &&
        r.left >= box.left - 2 &&
        r.bottom <= box.bottom + 2 &&
        r.right <= box.right + 2;
      return { ok, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), w: Math.round(r.width) };
    };
    const rootSize = rootR ? { w: Math.round(rootR.width), h: Math.round(rootR.height) } : null;
    const appSize = appR ? { w: Math.round(appR.width), h: Math.round(appR.height) } : null;
    const sizeOk =
      !!expectRoot &&
      !!rootSize &&
      Math.abs(rootSize.w - expectRoot.w) <= 2 &&
      Math.abs(rootSize.h - expectRoot.h) <= 2;
    return {
      previewClass: document.documentElement.classList.contains("tablet-preview-mode"),
      profileStored: localStorage.getItem("lg_tablet_preview_v1"),
      cssVars: {
        w: getComputedStyle(document.documentElement).getPropertyValue("--te10-preview-w").trim(),
        h: getComputedStyle(document.documentElement).getPropertyValue("--te10-preview-h").trim(),
      },
      rootSize,
      appSize,
      sizeOk,
      toggle: inView(document.querySelector(".right-pane-mode-toggle")),
      issue: inView(document.getElementById("btn-issue")),
      numpad: inView(document.querySelector(".numpad")),
      scan: inView(document.getElementById("btn-paper-scan")),
      itemAdd: inView(document.getElementById("btn-item-add")),
      chrome: !!document.querySelector("#te10-chrome .te10-chrome-inner"),
      dpr: window.devicePixelRatio || 1,
    };
  }, { expectRoot });

  results.push({ name, ...measured });
  return measured;
}

try {
  // 通常表示（プレビューなし）— 必須UIが見えること
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await bootApp(page, { profile: null, mode: "manual" });
    await measure(page, { name: "pc-normal-manual", expectRoot: null });
    await page.screenshot({ path: path.join(shotDir, "pc-normal-manual.png"), fullPage: false });
    await context.close();
  }

  for (const profile of PROFILES) {
    for (const mode of ["manual", "scan"]) {
      const context = await browser.newContext({
        // ホスト窓はプレビュー枠より少し広く（枠が載る余白）
        viewport: { width: 1400, height: Math.max(920, profile.h + 120) },
      });
      const page = await context.newPage();
      await bootApp(page, { profile: profile.key, mode });
      const m = await measure(page, {
        name: `te10-${profile.key}-${mode}`,
        expectRoot: { w: profile.w, h: profile.h },
      });
      await page.screenshot({
        path: path.join(shotDir, `te10-${profile.key}-${mode}.png`),
        fullPage: false,
      });
      // アプリ内切替も一度叩く（ideal 以外）
      if (profile.key === "typical" && mode === "manual") {
        const btn800 = page.locator('[data-te10-profile="ideal"]');
        if (await btn800.count()) {
          await btn800.click();
          await page.waitForTimeout(300);
          await measure(page, {
            name: "te10-switch-to-ideal",
            expectRoot: { w: 1280, h: 800 },
          });
        }
        const exit = page.locator("#btn-te10-exit");
        if (await exit.count()) {
          await exit.click();
          await page.waitForTimeout(300);
          const off = await page.evaluate(() => ({
            previewClass: document.documentElement.classList.contains("tablet-preview-mode"),
            stored: localStorage.getItem("lg_tablet_preview_v1"),
          }));
          results.push({
            name: "te10-exit-to-normal",
            previewClass: off.previewClass,
            profileStored: off.stored,
            sizeOk: !off.previewClass && (off.stored === "0" || !off.stored),
            toggle: { ok: true },
            issue: { ok: true },
            itemAdd: { ok: true },
            numpad: { ok: true },
            scan: { ok: true },
          });
        }
      }
      void m;
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}

console.log(JSON.stringify(results, null, 2));

const bad = results.filter((r) => {
  if (r.name === "te10-exit-to-normal") return !r.sizeOk;
  if (r.name.startsWith("te10-") && r.expectRoot !== undefined) {
    // expectRoot only in measure call; sizeOk is the gate
  }
  if (r.name.startsWith("te10-") && r.sizeOk === false) return true;
  if (r.name.startsWith("te10-") && r.previewClass === false && r.name !== "te10-exit-to-normal") return true;
  if (!r.toggle?.ok || !r.issue?.ok || !r.itemAdd?.ok) return true;
  if (r.name.includes("manual") && r.numpad && !r.numpad.ok) return true;
  if (r.name.includes("scan") && r.scan && !r.scan.ok) return true;
  return false;
});

if (bad.length) {
  console.error("FAIL_CASES", bad.map((b) => b.name));
  process.exit(1);
}
console.log("TE10_LAYOUT_PROBE_PASS");
console.log("SHOTS", shotDir);
