/**
 * 実機RAWを 0/90/180/270 に回して detectAndWarp。
 * 各向きで正立・縦横比・PAPER_FORM領域（客先/グループ/品名/点数）が一致するか検証。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8777;
const FIXTURE = path.join(ROOT, "local-fixtures", "paper-warp", "v90-field-raw.jpg");
const OUT_DIR = path.join(ROOT, "local-fixtures", "paper-warp", "orient-4way");

const PAPER_FORM = {
  aspect: 0.8129,
  group: { x: 0.00, y: 0.00, w: 0.296, h: 0.060 },
  customer: { x: 0.296, y: 0.00, w: 0.705, h: 0.060 },
  bodyTop: 0.102,
  itemRows: 20,
  itemRowH: 0.0449,
  itemNameX: 0.00,
  itemNameW: 0.296,
  tensuX: 0.296,
  tensuW: 0.181
};

function safeFile(urlPath) {
  const fp = path.resolve(ROOT, decodeURIComponent(urlPath).replace(/^\//, ""));
  const root = path.resolve(ROOT);
  if (!fp.startsWith(root + path.sep) && fp !== root) return null;
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return null;
  return fp;
}

if (!fs.existsSync(FIXTURE)) {
  console.error("MISSING_FIXTURE", FIXTURE);
  process.exit(2);
}

const server = http.createServer((req, res) => {
  const fp = safeFile(new URL(req.url, "http://x").pathname);
  if (!fp) {
    res.writeHead(404);
    return res.end("no");
  }
  const ct = fp.endsWith(".js") ? "text/javascript" : "image/jpeg";
  res.writeHead(200, { "Content-Type": ct, "Cache-Control": "no-store" });
  res.end(fs.readFileSync(fp));
});

await new Promise(r => server.listen(PORT, "127.0.0.1", r));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const page = await browser.newPage();
await page.setContent(
  `<!doctype html><script src="http://127.0.0.1:${PORT}/paper-warp.js"></script>`,
  { waitUntil: "domcontentloaded" }
);
await page.waitForFunction(() => window.PaperWarp);

const rawB64 = fs.readFileSync(FIXTURE).toString("base64");
const rawDataUrl = "data:image/jpeg;base64," + rawB64;

const report = await page.evaluate(async ({ url, form }) => {
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = src;
    });
  }

  function rotateDataUrl(srcUrl, rot) {
    return loadImage(srcUrl).then(img => {
      const r = ((rot % 360) + 360) % 360;
      const swap = r === 90 || r === 270;
      const c = document.createElement("canvas");
      c.width = swap ? img.height : img.width;
      c.height = swap ? img.width : img.height;
      const ctx = c.getContext("2d");
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate((r * Math.PI) / 180);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      return c.toDataURL("image/jpeg", 0.95);
    });
  }

  function inkRatio(id, w, h, rx, ry, rw, rh) {
    const x0 = Math.max(0, Math.floor(rx));
    const y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(w, Math.ceil(rx + rw));
    const y1 = Math.min(h, Math.ceil(ry + rh));
    let dark = 0;
    let total = 0;
    let sum = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        const g = id.data[i] * 0.299 + id.data[i + 1] * 0.587 + id.data[i + 2] * 0.114;
        sum += g;
        total += 1;
        if (g < 140) dark += 1;
      }
    }
    return {
      darkRatio: total ? dark / total : 0,
      mean: total ? sum / total : 255
    };
  }

  function regionOk(m) {
    return m.darkRatio >= 0.008 && m.darkRatio <= 0.85 && m.mean < 230;
  }

  const rots = [0, 90, 180, 270];
  const cases = [];

  for (const inputRot of rots) {
    const t0 = performance.now();
    const rotatedUrl = await rotateDataUrl(url, inputRot);
    const result = await window.PaperWarp.detectAndWarp(rotatedUrl, {
      aspect: form.aspect,
      form,
      useOpenCv: false,
      detectMaxEdge: 720,
      outMaxEdge: 1600
    });
    const elapsedMs = Math.round(performance.now() - t0);

    if (!result.ok || !result.dataUrl) {
      cases.push({
        inputRot,
        ok: false,
        reason: result.reason || "warp_failed",
        hint: result.hint || null,
        elapsedMs,
        orient: result.meta && result.meta.orientation,
        method: result.method || null
      });
      continue;
    }

    const img = await loadImage(result.dataUrl);
    const w = img.width;
    const h = img.height;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const id = ctx.getImageData(0, 0, w, h);

    const checks = {
      group: inkRatio(id, w, h, form.group.x * w, form.group.y * h, form.group.w * w, form.group.h * h),
      customer: inkRatio(id, w, h, form.customer.x * w, form.customer.y * h, form.customer.w * w, form.customer.h * h),
      itemName: inkRatio(id, w, h, form.itemNameX * w, form.bodyTop * h, form.itemNameW * w, form.itemRowH * h),
      tensu: inkRatio(id, w, h, form.tensuX * w, form.bodyTop * h, form.tensuW * w, form.itemRowH * h),
      midName: inkRatio(
        id, w, h,
        form.itemNameX * w,
        (form.bodyTop + form.itemRowH * 10) * h,
        form.itemNameW * w,
        form.itemRowH * h
      )
    };
    for (const k of Object.keys(checks)) {
      checks[k].hasContent = regionOk(checks[k]);
    }

    const pixelAspect = w / Math.max(h, 1);
    const aspectErr = Math.abs(pixelAspect - form.aspect) / form.aspect;
    const midOk = checks.midName.hasContent
      || (checks.midName.darkRatio >= 0.02 && checks.midName.mean < 220);
    const regionsOk = checks.group.hasContent
      && checks.customer.hasContent
      && checks.itemName.hasContent
      && checks.tensu.hasContent
      && midOk;
    const aspectOk = aspectErr <= 0.04;

    ctx.strokeStyle = "#00C853";
    ctx.lineWidth = Math.max(2, Math.round(w * 0.003));
    const draw = (r, color, label) => {
      ctx.strokeStyle = color;
      ctx.strokeRect(r.x * w, r.y * h, r.w * w, r.h * h);
      ctx.fillStyle = color;
      ctx.font = `bold ${Math.max(14, Math.round(w * 0.02))}px sans-serif`;
      ctx.fillText(label, r.x * w + 4, r.y * h + Math.max(16, h * 0.025));
    };
    draw(form.group, "#2979FF", "group");
    draw(form.customer, "#FF6D00", "customer");
    draw({ x: form.itemNameX, y: form.bodyTop, w: form.itemNameW, h: form.itemRowH }, "#00C853", "name");
    draw({ x: form.tensuX, y: form.bodyTop, w: form.tensuW, h: form.itemRowH }, "#D50000", "tensu");

    cases.push({
      inputRot,
      ok: regionsOk && aspectOk,
      regionsOk,
      aspectOk,
      reason: null,
      elapsedMs,
      warpElapsedMs: result.elapsedMs,
      method: result.method,
      bestRot: result.meta && result.meta.orientation && result.meta.orientation.bestRot,
      bestScore: result.meta && result.meta.orientation && result.meta.orientation.bestScore,
      margin: result.meta && result.meta.orientation && result.meta.orientation.margin,
      size: { w, h },
      pixelAspect: Math.round(pixelAspect * 10000) / 10000,
      aspectErr: Math.round(aspectErr * 1000) / 1000,
      checks,
      overlayUrl: canvas.toDataURL("image/jpeg", 0.9),
      warpedUrl: result.dataUrl
    });
  }

  return {
    ok: cases.every(c => c.ok),
    cases
  };
}, { url: rawDataUrl, form: PAPER_FORM });

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const c of report.cases) {
  if (c.warpedUrl) {
    fs.writeFileSync(
      path.join(OUT_DIR, `warped-rot${c.inputRot}.jpg`),
      Buffer.from(c.warpedUrl.split(",")[1], "base64")
    );
  }
  if (c.overlayUrl) {
    fs.writeFileSync(
      path.join(OUT_DIR, `overlay-rot${c.inputRot}.jpg`),
      Buffer.from(c.overlayUrl.split(",")[1], "base64")
    );
  }
}

const summary = {
  ok: report.ok,
  cases: report.cases.map(c => ({
    inputRot: c.inputRot,
    ok: c.ok,
    regionsOk: c.regionsOk,
    aspectOk: c.aspectOk,
    reason: c.reason,
    elapsedMs: c.elapsedMs,
    warpElapsedMs: c.warpElapsedMs,
    method: c.method,
    bestRot: c.bestRot,
    bestScore: c.bestScore,
    margin: c.margin,
    size: c.size,
    pixelAspect: c.pixelAspect,
    aspectErr: c.aspectErr,
    checks: c.checks
      ? {
          group: c.checks.group,
          customer: c.checks.customer,
          itemName: c.checks.itemName,
          tensu: c.checks.tensu,
          midName: c.checks.midName
        }
      : null
  }))
};

console.log(JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(summary, null, 2));

await browser.close();
server.close();

if (!report.ok) {
  console.error("ORIENT_4WAY_FAIL");
  process.exitCode = 2;
} else {
  console.log("ORIENT_4WAY_OK");
}
