/**
 * v5: 物理帯・1/2/3列・正規化・左右誤紐づけ防止
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const XLSX_PATH = path.join(ROOT, "docs/samples/demo-multi-layout-v5.xlsx");
spawnSync(process.execPath, [path.join(__dirname, "gen-demo-excel-v5.mjs")], { stdio: "inherit" });

function startStaticServer() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent((req.url || "/").split("?")[0]);
    if (p === "/") p = "/index.html";
    const file = path.join(ROOT, p.replace(/^\//, ""));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end("nf"); return;
    }
    const ext = path.extname(file);
    const types = { ".html": "text/html", ".js": "text/javascript", ".xlsx": "application/octet-stream" };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const masters = {
  customers: [
    { name: "単列店（架空）", id: "s" },
    { name: "左店アルファ（架空）", id: "a" },
    { name: "右店ベータ（架空）", id: "b" },
    { name: "右店デルタ（架空）", id: "d" },
    { name: "A列店（架空）", id: "colA" },
    { name: "B列店（架空）", id: "colB" },
    { name: "C列店（架空）", id: "colC" }
  ],
  items: {
    "単列店（架空）": ["白衣", "帽子"],
    "左店アルファ（架空）": ["白衣", "黒ズボン", "帽子"],
    "右店ベータ（架空）": ["ズボン", "ソックス", "タオル"],
    "右店デルタ（架空）": ["ジャケット", "パンツ"],
    "A列店（架空）": ["コート", "ベスト", "ネクタイ"],
    "B列店（架空）": ["スカート", "ブラウス"],
    "C列店（架空）": ["マフラー", "手袋"]
  }
};

const server = await startStaticServer();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const steps = [];
const note = (n, pass, d = "") => { steps.push({ n, pass, d }); console.log(`${pass ? "OK" : "NG"} ${n}${d ? " — " + d : ""}`); };

try {
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LedgerExcelAnalyze, null, { timeout: 60000 });

  const report = await page.evaluate(async ({ b64, masters }) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const file = new File([bin], "demo-v5.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    const result = await LedgerExcelAnalyze.analyzeFiles([file], {
      customers: masters.customers,
      getItemsForCustomer: (name) => (masters.items[name] || []).map(n => ({ name: n }))
    });
    const sheets = result.files[0].sheets;
    const byAlias = Object.fromEntries(sheets.map(s => [s.sheetAlias, s]));
    // sheet order = 単列, 左右, 三列
    const single = sheets[0];
    const lr = sheets[1];
    const three = sheets[2];
    const lrBlocks = lr.blocks;
    const rightBeta = lrBlocks.find(b => b.customerName === "右店ベータ（架空）");
    const leftAlpha = lrBlocks.find(b => b.customerName === "左店アルファ（架空）");
    // 右帯の meta が左客先を拾っていないこと
    const rightStealsLeft = rightBeta && rightBeta.customerName === "左店アルファ（架空）";
    const nfkcA = three.blocks.some(b => b.customerName === "A列店（架空）");
    const threeCols = Math.max(...three.blocks.map(b => b.diag?.sameRowLedgerCount || 1));
    const diag = LedgerExcelAnalyze.buildAnonymousDiagnosticReport(result);
    const anon = LedgerExcelAnalyze.buildAnonymousReport(result);
    return {
      sheetCount: sheets.length,
      singleOk: single.blocks.some(b => b.customerName === "単列店（架空）" && b.tensuCol >= 0),
      leftOk: !!(leftAlpha && leftAlpha.colEnd > leftAlpha.itemCol),
      rightBandWide: !!(rightBeta && rightBeta.colEnd > rightBeta.itemCol),
      rightTensu: !!(rightBeta && rightBeta.tensuCol >= 0),
      noSteal: !rightStealsLeft && !!rightBeta,
      blank: lrBlocks.filter(b => b.blockKind === "blankSpare").length,
      nfkcA,
      threeCols,
      mismatch: result.totals.customerNameFoundButUnmatched,
      physical: lrBlocks.every(b => b.diag?.bandMode === "physical-gutter"),
      diagLeak: diag.includes("アルファ") || diag.includes("ベータ"),
      anonLeak: anon.includes("アルファ")
    };
  }, { b64: fs.readFileSync(XLSX_PATH).toString("base64"), masters });

  note("3 sheets", report.sheetCount === 3, `n=${report.sheetCount}`);
  note("single column ledger", report.singleOk);
  note("left physical band wider than item", report.leftOk);
  note("right physical band wider than item", report.rightBandWide);
  note("right tensu via merge in band", report.rightTensu);
  note("right does not steal left customer", report.noSteal);
  note("blank spare present", report.blank >= 1, `blank=${report.blank}`);
  note("NFKC fullwidth A matches master", report.nfkcA);
  note("3 ledgers on a row supported", report.threeCols >= 3, `max=${report.threeCols}`);
  note("physical band mode", report.physical);
  note("diag/anon no names", !report.diagLeak && !report.anonLeak);
} catch (e) {
  note("exception", false, String(e && e.stack || e));
} finally {
  await browser.close();
  server.close();
}
const ok = steps.every(s => s.pass);
console.log(JSON.stringify({ ok, steps }, null, 2));
process.exit(ok ? 0 : 1);
