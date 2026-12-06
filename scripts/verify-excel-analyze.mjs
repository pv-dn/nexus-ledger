/**
 * 架空 xlsx の端末内解析＋匿名レポートに実名が混入しないことを検証
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const XLSX_PATH = path.join(ROOT, "docs/samples/demo-multi-customer.xlsx");

function startStaticServer() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent((req.url || "/").split("?")[0]);
    if (p === "/") p = "/index.html";
    const file = path.join(ROOT, p.replace(/^\//, ""));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end("nf"); return;
    }
    const ext = path.extname(file);
    const types = { ".html": "text/html", ".js": "text/javascript", ".png": "image/png", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const server = await startStaticServer();
const port = server.address().port;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.setDefaultTimeout(120000);
const steps = [];
const note = (n, pass, d = "") => { steps.push({ n, pass, d }); console.log(`${pass ? "OK" : "NG"} ${n}${d ? " — " + d : ""}`); };

try {
  await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".header-tab");
  await page.click('.header-tab[data-tab="2"]');
  await page.click('[data-master-section="templates"]');
  await page.click("#tpl-excel-open");
  await page.setInputFiles("#tpl-excel-files", XLSX_PATH);
  await page.waitForFunction(() => window.state?.tplLab?.excel?.result, null, { timeout: 120000 }).catch(() => {});
  // state may not be on window — wait for UI
  await page.waitForSelector("text=客先ブロック", { timeout: 120000 });
  note("analysis UI rendered", true);

  const anon = await page.evaluate(async () => {
    const r = window.__tplExcelResult;
    // pull from button handler path: re-read via analyze
    return document.body.innerText;
  });
  // Click copy and read lastAnon via evaluate after analyze stored in closure — expose via result on Lab
  const report = await page.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const file = new File([bin], "SECRET_REAL_NAME_GROUP.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const result = await LedgerExcelAnalyze.analyzeFiles([file], {
      customers: [
        { name: "サンプル商店（架空）", id: "demo-1" },
        { name: "テスト食堂（架空）", id: "demo-2" }
      ],
      getItemsForCustomer: (name) => {
        if (name.includes("サンプル")) return [{ name: "白衣" }, { name: "黒ズボン" }, { name: "帽子" }];
        if (name.includes("テスト")) return [{ name: "エプロン" }, { name: "シャツ" }];
        return [];
      }
    });
    const anon = LedgerExcelAnalyze.buildAnonymousReport(result);
    return {
      blocks: result.totals.blockCount,
      layouts: result.totals.layoutTypeCount,
      matched: result.totals.customerMatched,
      anon,
      leakFile: anon.includes("SECRET_REAL_NAME_GROUP"),
      leakCust: anon.includes("サンプル商店") || anon.includes("テスト食堂"),
      leakItem: anon.includes("白衣") || anon.includes("エプロン")
    };
  }, fs.readFileSync(XLSX_PATH).toString("base64"));

  note("detected blocks", report.blocks >= 2, `blocks=${report.blocks}`);
  note("layout types detected", report.layouts >= 1, `layouts=${report.layouts}`);
  note("customers matched", report.matched >= 1, `matched=${report.matched}`);
  note("anon has no filename", !report.leakFile);
  note("anon has no customer names", !report.leakCust);
  note("anon has no item names", !report.leakItem);
} catch (e) {
  note("exception", false, String(e && e.stack || e));
} finally {
  await browser.close();
  server.close();
}
const ok = steps.every(s => s.pass);
console.log(JSON.stringify({ ok, steps }, null, 2));
process.exit(ok ? 0 : 1);
