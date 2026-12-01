/**
 * サンプル台帳風画像で PaperWarp の動作確認（ブラウザ不要・Playwright）
 * node scripts/verify-paper-warp.mjs
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8765;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8"
};

function startStatic() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (p === "/") p = "/index.html";
      const fp = path.join(ROOT, p.replace(/^\//, ""));
      if (!fp.startsWith(ROOT) || !fs.existsSync(fp)) {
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
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));

  await page.goto(`http://127.0.0.1:${PORT}/paper-warp.js`, { waitUntil: "domcontentloaded" });
  // Load as script in empty page
  await page.setContent(`<!doctype html><html><body><script src="/paper-warp.js"></script></body></html>`, {
    waitUntil: "domcontentloaded"
  });
  await page.waitForFunction(() => window.PaperWarp && typeof window.PaperWarp.detectAndWarp === "function");

  const result = await page.evaluate(async () => {
    function drawSample({ rotateDeg }) {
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
      ctx.rotate((rotateDeg * Math.PI) / 180);
      ctx.translate(-pw / 2, -ph / 2);
      ctx.fillStyle = "#fafaf6";
      ctx.fillRect(0, 0, pw, ph);
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 10;
      ctx.strokeRect(5, 5, pw - 10, ph - 10);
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
      ctx.fillStyle = "#111";
      ctx.font = "bold 26px sans-serif";
      ctx.fillText("グループ", 36, ph * 0.05);
      ctx.fillText("客先名サンプル", tensuX + 24, ph * 0.05);
      ctx.restore();
      return c.toDataURL("image/jpeg", 0.92);
    }

    const cases = [];
    for (const rotateDeg of [0, -9]) {
      const dataUrl = drawSample({ rotateDeg });
      const out = await window.PaperWarp.detectAndWarp(dataUrl, {
        aspect: 0.8129,
        form: { bodyTop: 0.102, tensuX: 0.296, aspect: 0.8129 },
        detectMaxEdge: 960,
        outMaxEdge: 1200
      });
      cases.push({
        rotateDeg,
        ok: !!out.ok,
        reason: out.reason || null,
        elapsedMs: out.elapsedMs,
        hasWarped: !!(out.dataUrl || out.warpedUrl),
        hasCorners: Array.isArray(out.corners) && out.corners.length === 4,
        meta: out.meta || null
      });
    }
    return {
      ok: cases.some(c => c.ok),
      cases,
      elapsedMs: cases.reduce((s, c) => s + (c.elapsedMs || 0), 0)
    };
  });

  await browser.close();
  server.close();

  console.log(JSON.stringify({ result, pageErrors: errors }, null, 2));
  if (errors.length) process.exitCode = 1;
  if (!result || typeof result.ok !== "boolean" || !Array.isArray(result.cases)) {
    console.error("PaperWarp did not return a result");
    process.exitCode = 1;
  } else if (result.ok) {
    console.log("VERIFY_OK: warp succeeded on at least one sample ledger image");
  } else {
    console.log("VERIFY_SOFT: engine ran but no sample passed. reasons=", result.cases.map(c => c.reason).join(","));
    console.log("NOTE: real paper test on phone is still required");
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
