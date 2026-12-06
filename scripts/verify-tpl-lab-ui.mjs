/**
 * 架空サンプル: 登録UI → 保存 → 再読込 → 試験読取 → バックアップUIまで（Playwright）
 * OCRはネットワークで Tesseract を取得するため timeout 長め。
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const FILLED = path.join(ROOT, "docs/samples/demo-filled.png");

function startStaticServer() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent((req.url || "/").split("?")[0]);
    if (p === "/") p = "/index.html";
    const file = path.join(ROOT, p.replace(/^\//, ""));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end("nf"); return;
    }
    const ext = path.extname(file);
    const types = { ".html": "text/html", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".css": "text/css", ".webmanifest": "application/manifest+json" };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream", "Service-Worker-Allowed": "/" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const server = await startStaticServer();
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.setDefaultTimeout(120000);

const steps = [];
const note = (name, pass, detail = "") => {
  steps.push({ name, pass, detail });
  console.log(`${pass ? "OK" : "NG"} ${name}${detail ? " — " + detail : ""}`);
};

try {
  await page.goto(base + "/index.html", { waitUntil: "domcontentloaded" });
  // ログイン省略後の本体待ち
  await page.waitForSelector(".header-tab", { timeout: 60000 });

  // 既存機能マーカー
  const markers = await page.evaluate(() => {
    const html = document.documentElement.innerHTML;
    return {
      scansnap: /ScanSnap/.test(html) || !!document.getElementById("btn-open-scansnap") || !!document.querySelector(".btn-scan-main"),
      rightPane: !!document.getElementById("btn-right-mode-scan") && !!document.getElementById("btn-right-mode-manual"),
      te10: !!document.getElementById("btn-tablet-preview"),
      swBuildHint: document.querySelector("script[src*='ledger-template-lab']") ? true : false
    };
  });
  // 入力タブにいるはず。スキャン切替が見えるか
  note("ScanSnap UI present", markers.scansnap || await page.locator("text=ScanSnap").count() > 0);
  note("scan/manual toggle present", markers.rightPane);
  note("TE10 button present", markers.te10);
  note("ledger-template-lab.js referenced", markers.swBuildHint);

  await page.click('.header-tab[data-tab="2"]');
  await page.click('[data-master-section="templates"]');
  await page.waitForSelector("#tpl-load-sample", { timeout: 15000 });

  await page.click("#tpl-load-sample");
  await page.waitForSelector("#tpl-save", { timeout: 30000 });
  note("sample loaded into edit view", true);

  await page.click("#tpl-save");
  await page.waitForTimeout(500);

  // 一覧へ戻って再読込
  await page.click("#tpl-back-list");
  await page.waitForSelector("[data-tpl-edit]", { timeout: 15000 });
  const count = await page.locator("[data-tpl-edit]").count();
  note("template appears in list after save", count >= 1, `count=${count}`);

  await page.locator("[data-tpl-edit]").first().click();
  await page.waitForSelector("#tpl-blank-img", { timeout: 15000 });
  const imgOk = await page.locator("#tpl-blank-img").evaluate(img => img.naturalWidth > 0);
  note("blank image reloads from IndexedDB", imgOk);

  // バックアップ
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.click("#tpl-back-list").then(async () => {
      await page.waitForSelector("[data-tpl-export]");
      await page.locator("[data-tpl-export]").first().click();
    })
  ]);
  const dlPath = path.join(ROOT, "local-fixtures", "_tpl-backup-test.json");
  fs.mkdirSync(path.dirname(dlPath), { recursive: true });
  await download.saveAs(dlPath);
  const bundle = JSON.parse(fs.readFileSync(dlPath, "utf8"));
  note("backup json has image.base64", !!(bundle.image && bundle.image.base64 && bundle.image.base64.length > 100));

  // 試験読取
  await page.locator("[data-tpl-test]").first().click();
  await page.waitForSelector("#tpl-test-run");
  await page.check("#tpl-test-confirm");
  await page.setInputFiles("#tpl-test-file", FILLED);
  await page.click("#tpl-test-run");
  await page.waitForSelector(".tpl-lab-result", { timeout: 180000 });
  const resCount = await page.locator(".tpl-lab-result").count();
  note("test OCR produced result rows", resCount >= 1, `rows=${resCount}`);
  const hasThumb = await page.locator(".tpl-lab-result img").count();
  note("result thumbnails present", hasThumb >= 1, `thumbs=${hasThumb}`);

  // 復元: 削除→インポート
  await page.click("#tpl-back-list");
  page.once("dialog", d => d.accept());
  await page.locator("[data-tpl-del]").first().click();
  await page.waitForTimeout(400);
  await page.setInputFiles("#tpl-import-file", dlPath);
  await page.waitForTimeout(800);
  const afterImp = await page.locator("[data-tpl-edit]").count();
  note("restore after delete", afterImp >= 1, `count=${afterImp}`);

} catch (e) {
  note("exception", false, String(e && e.stack || e));
} finally {
  await browser.close();
  server.close();
}

const ok = steps.every(s => s.pass);
console.log(JSON.stringify({ ok, steps }, null, 2));
process.exit(ok ? 0 : 1);
