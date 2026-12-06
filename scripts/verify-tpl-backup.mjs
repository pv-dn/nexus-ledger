/**
 * IndexedDB テンプレ＋ブランク画像のバックアップ往復を検証（Playwright）
 * 実客先データは使わない。docs/samples の架空PNGのみ。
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
    const types = { ".html": "text/html", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json" };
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

const result = { ok: false, steps: [] };
function step(name, pass, detail = "") {
  result.steps.push({ name, pass, detail });
  console.log(`${pass ? "OK" : "NG"} ${name}${detail ? " — " + detail : ""}`);
}

try {
  await page.goto(base + "/index.html", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => window.LedgerTemplateLab, null, { timeout: 30000 });
  step("LedgerTemplateLab loaded", true);

  const roundtrip = await page.evaluate(async (blankB64) => {
    const Lab = window.LedgerTemplateLab;
    const bin = atob(blankB64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const blob = new Blob([arr], { type: "image/png" });
    const img = await Lab.putImage(blob, { mime: "image/png", width: 812, height: 1000, label: "verify-blank" });
    const tpl = Lab.defaultFromPaperForm({
      aspect: 0.812, bodyTop: 0.1, itemRowH: 0.045, itemRows: 5,
      itemNameX: 0.02, itemNameW: 0.3, tensuX: 0.32, tensuW: 0.18,
      group: { x: 0, y: 0, w: 0.3, h: 0.06 },
      customer: { x: 0.3, y: 0, w: 0.7, h: 0.06 }
    });
    tpl.templateId = "tpl_verify_backup_001";
    tpl.customerId = "demo-customer-001";
    tpl.customerLabel = "サンプル商店（架空）";
    tpl.blankImageId = img.imageId;
    tpl.rows = [
      { index: 0, printedName: "白衣", itemCode: "DEMO-001", itemLabel: "白衣", enabled: true }
    ];
    await Lab.putTemplate(tpl);
    const bundle = await Lab.exportBundle(tpl.templateId);
    const hasImage = !!(bundle.image && bundle.image.base64 && bundle.image.base64.length > 100);
    await Lab.deleteTemplate(tpl.templateId, { deleteOrphanImage: true });
    const afterDel = await Lab.getTemplate(tpl.templateId);
    const afterDelImg = await Lab.getImage(img.imageId);
    await Lab.importBundle(bundle);
    const restored = await Lab.getTemplate(tpl.templateId);
    const restoredImg = await Lab.getImage(bundle.image.imageId);
    let restoredBytes = 0;
    if (restoredImg && restoredImg.blob) restoredBytes = restoredImg.blob.size;
    return {
      hasImage,
      base64Len: bundle.image?.base64?.length || 0,
      afterDelNull: !afterDel,
      afterDelImgNull: !afterDelImg,
      restoredOk: !!(restored && restored.customerId === "demo-customer-001"),
      restoredImageOk: restoredBytes > 1000,
      restoredBytes,
      blankImageIdMatch: restored?.blankImageId === bundle.image.imageId
    };
  }, fs.readFileSync(BLANK).toString("base64"));

  step("export includes blank image base64", roundtrip.hasImage, `len=${roundtrip.base64Len}`);
  step("delete removes template", roundtrip.afterDelNull);
  step("delete removes orphan image", roundtrip.afterDelImgNull);
  step("import restores template", roundtrip.restoredOk);
  step("import restores blank image blob", roundtrip.restoredImageOk, `bytes=${roundtrip.restoredBytes}`);
  step("blankImageId linked", roundtrip.blankImageIdMatch);

  result.ok = result.steps.every(s => s.pass);
} catch (e) {
  step("exception", false, String(e && e.message || e));
  result.ok = false;
} finally {
  await browser.close();
  server.close();
}

console.log(JSON.stringify({ ok: result.ok, steps: result.steps }, null, 2));
process.exit(result.ok ? 0 : 1);
