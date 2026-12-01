/**
 * 実機RAW → 補正後に PAPER_FORM の各OCR領域へインクが載っているか検証。
 * 客先画像は local-fixtures/ のみ（git外）。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8776;
const FIXTURE = path.join(ROOT, "local-fixtures", "paper-warp", "v90-field-raw.jpg");
const OUT_DIR = path.join(ROOT, "local-fixtures", "paper-warp");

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
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.setContent(
  `<!doctype html><script src="http://127.0.0.1:${PORT}/paper-warp.js"></script>`,
  { waitUntil: "domcontentloaded" }
);
await page.waitForFunction(() => window.PaperWarp);

const dataUrl = "data:image/jpeg;base64," + fs.readFileSync(FIXTURE).toString("base64");
const report = await page.evaluate(async ({ url, form }) => {
  const result = await window.PaperWarp.detectAndWarp(url, {
    aspect: form.aspect,
    form: { bodyTop: form.bodyTop, tensuX: form.tensuX, aspect: form.aspect },
    useOpenCv: false,
    detectMaxEdge: 720,
    outMaxEdge: 1600
  });
  if (!result.ok || !result.dataUrl) {
    return { ok: false, reason: result.reason || "warp_failed", result };
  }

  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = result.dataUrl;
  });
  const w = img.width;
  const h = img.height;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, w, h);

  function inkRatio(rx, ry, rw, rh) {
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
      mean: total ? sum / total : 255,
      pixels: total
    };
  }

  const regions = {
    group: form.group,
    customer: form.customer,
    row0Name: {
      x: form.itemNameX,
      y: form.bodyTop,
      w: form.itemNameW,
      h: form.itemRowH
    },
    row0Tensu: {
      x: form.tensuX,
      y: form.bodyTop,
      w: form.tensuW,
      h: form.itemRowH
    },
    // 最終行は空欄＋罫線で暗く見えやすいので、実在しやすい中下段も見る
    midLowName: {
      x: form.itemNameX,
      y: form.bodyTop + form.itemRowH * 10,
      w: form.itemNameW,
      h: form.itemRowH
    },
    lastRowName: {
      x: form.itemNameX,
      y: form.bodyTop + form.itemRowH * (form.itemRows - 1),
      w: form.itemNameW,
      h: form.itemRowH
    },
    headerBand: { x: 0, y: 0, w: 1, h: form.bodyTop }
  };

  const checks = {};
  for (const [name, r] of Object.entries(regions)) {
    const m = inkRatio(r.x * w, r.y * h, r.w * w, r.h * h);
    checks[name] = {
      ...m,
      // ヘッダ／客先は文字＋罫線があるはず。真っ白／真っ黒は位置ずれ疑い
      hasContent: m.darkRatio >= 0.008 && m.darkRatio <= 0.85 && m.mean < 230
    };
  }

  // 領域枠を描画して保存用 dataURL を返す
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
  draw(regions.row0Name, "#00C853", "row0");
  draw(regions.midLowName, "#AA00FF", "mid");
  draw(regions.lastRowName, "#D50000", "last");

  // 中下段に帳票マスがあること（最終行は空欄＋罫線で暗くなりやすいので参考値）
  const midOk = checks.midLowName.hasContent
    || (checks.midLowName.darkRatio >= 0.02 && checks.midLowName.mean < 220);
  const fill = result.meta && result.meta.fill;
  const topOk = !fill || (fill.margins && fill.margins.t <= 0.04);
  const requiredOk = checks.group.hasContent
    && checks.customer.hasContent
    && checks.headerBand.hasContent
    && checks.row0Name.hasContent
    && midOk
    && topOk;

  return {
    ok: requiredOk,
    warpOk: true,
    method: result.method,
    elapsedMs: result.elapsedMs,
    size: { w, h },
    fill,
    structure: result.meta && result.meta.structure,
    trim: result.meta && result.meta.trim,
    checks,
    overlayUrl: canvas.toDataURL("image/jpeg", 0.92),
    warpedUrl: result.dataUrl,
    annotatedUrl: result.annotatedUrl || ""
  };
}, { url: dataUrl, form: PAPER_FORM });

fs.mkdirSync(OUT_DIR, { recursive: true });
if (report.warpedUrl) {
  fs.writeFileSync(path.join(OUT_DIR, "v91-form-regions-warped.jpg"), Buffer.from(report.warpedUrl.split(",")[1], "base64"));
}
if (report.overlayUrl) {
  fs.writeFileSync(path.join(OUT_DIR, "v91-form-regions-overlay.jpg"), Buffer.from(report.overlayUrl.split(",")[1], "base64"));
}
if (report.annotatedUrl) {
  fs.writeFileSync(path.join(OUT_DIR, "v91-form-regions-annotated.jpg"), Buffer.from(report.annotatedUrl.split(",")[1], "base64"));
}

const summary = {
  ok: report.ok,
  method: report.method,
  elapsedMs: report.elapsedMs,
  size: report.size,
  fill: report.fill,
  structure: report.structure,
  checks: report.checks
};
console.log(JSON.stringify(summary, null, 2));

await browser.close();
server.close();

if (!report.ok) {
  console.error("PAPER_FORM_REGIONS_FAIL");
  process.exitCode = 2;
} else {
  console.log("PAPER_FORM_REGIONS_OK");
}
