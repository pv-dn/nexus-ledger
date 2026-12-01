/**
 * OpenCV込みの補正検証（合成サンプル + ローカル実紙があれば）
 * node scripts/verify-paper-warp-opencv.mjs
 * 実紙は local-fixtures/paper-warp/ のみ参照（git外）
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8770;
const FIXTURE_DIR = path.join(ROOT, "local-fixtures", "paper-warp");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".wasm": "application/wasm"
};

function startStatic() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (p === "/") p = "/index.html";
      const fp = path.join(ROOT, p.replace(/^\//, ""));
      if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
        res.writeHead(404);
        return res.end("missing");
      }
      const ext = path.extname(fp).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(fs.readFileSync(fp));
    });
    server.listen(PORT, "127.0.0.1", () => resolve(server));
  });
}

async function main() {
  const server = await startStatic();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));

  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: "domcontentloaded" });
  // OpenCV + PaperWarp を明示ロード
  await page.addScriptTag({ url: `http://127.0.0.1:${PORT}/paper-warp.js` });
  await page.waitForFunction(() => window.PaperWarp && window.PaperWarp.ensureOpenCv);
  console.log("loading OpenCV…");
  const cvOk = await page.evaluate(async () => {
    try {
      await window.PaperWarp.ensureOpenCv();
      return !!(window.cv && window.cv.Mat);
    } catch (e) {
      return String(e && e.message || e);
    }
  });
  console.log("opencv:", cvOk);

  const synthetic = await page.evaluate(async () => {
    const aspect = 0.8129;
    const pw = 820;
    const ph = Math.round(pw / aspect);
    const c = document.createElement("canvas");
    c.width = 1100;
    c.height = 1500;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#3a2f28";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.save();
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate((-8 * Math.PI) / 180);
    ctx.translate(-pw / 2, -ph / 2);
    ctx.fillStyle = "#fafaf6";
    ctx.fillRect(0, 0, pw, ph);
    ctx.strokeStyle = "#111";
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, pw - 8, ph - 8);
    const bodyTop = ph * 0.102;
    const tensuX = pw * 0.296;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, bodyTop);
    ctx.lineTo(pw, bodyTop);
    ctx.moveTo(tensuX, 0);
    ctx.lineTo(tensuX, ph);
    for (let i = 0; i < 14; i++) {
      const yy = bodyTop + ph * 0.0449 * (i + 1);
      ctx.moveTo(0, yy);
      ctx.lineTo(pw, yy);
    }
    ctx.stroke();
    ctx.restore();
    const dataUrl = c.toDataURL("image/jpeg", 0.92);
    const out = await window.PaperWarp.detectAndWarp(dataUrl, {
      aspect,
      form: { bodyTop: 0.102, tensuX: 0.296, aspect },
      detectMaxEdge: 960,
      outMaxEdge: 1200,
      useOpenCv: true
    });
    return {
      ok: !!out.ok,
      method: out.method || (out.meta && out.meta.method),
      engine: out.engine,
      reason: out.reason || null,
      elapsedMs: out.elapsedMs,
      candidateCount: out.meta && out.meta.candidateCount
    };
  });
  console.log("synthetic:", JSON.stringify(synthetic));

  const fixtureResults = [];
  if (fs.existsSync(FIXTURE_DIR)) {
    const files = fs.readdirSync(FIXTURE_DIR).filter(f => /\.(jpe?g|png)$/i.test(f) && !/screenshot-only/i.test(f));
    for (const name of files) {
      const buf = fs.readFileSync(path.join(FIXTURE_DIR, name));
      const b64 = buf.toString("base64");
      const mime = /\.png$/i.test(name) ? "image/png" : "image/jpeg";
      const dataUrl = `data:${mime};base64,${b64}`;
      const r = await page.evaluate(async (url) => {
        const out = await window.PaperWarp.detectAndWarp(url, {
          aspect: 0.8129,
          form: { bodyTop: 0.102, tensuX: 0.296, aspect: 0.8129 },
          detectMaxEdge: 960,
          outMaxEdge: 1600,
          useOpenCv: true
        });
        return {
          ok: !!out.ok,
          method: out.method || (out.meta && out.meta.method),
          engine: out.engine,
          reason: out.reason || null,
          elapsedMs: out.elapsedMs,
          candidateCount: out.meta && out.meta.candidateCount,
          structure: out.meta && out.meta.structure
        };
      }, dataUrl);
      fixtureResults.push({ name, ...r });
      console.log("fixture", name, JSON.stringify(r));
    }
  } else {
    console.log("no local-fixtures/paper-warp (ok)");
  }

  await browser.close();
  server.close();

  const summary = { cvOk, synthetic, fixtureResults, pageErrors: errors };
  console.log("SUMMARY", JSON.stringify(summary, null, 2));
  if (cvOk !== true) process.exitCode = 1;
  else if (!synthetic.ok) process.exitCode = 1;
  else console.log("VERIFY_OPENCV_OK");
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
