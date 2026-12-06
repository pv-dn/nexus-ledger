/**
 * 左右並び架空Excel: 4客先分離・品目混入なし・注意書き除外・書式指紋が品目数に依存しない
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const XLSX_PATH = path.join(ROOT, "docs/samples/demo-left-right-customers.xlsx");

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
    { name: "左店アルファ（架空）", id: "a" },
    { name: "右店ベータ（架空）", id: "b" },
    { name: "左店ガンマ（架空）", id: "c" },
    { name: "右店デルタ（架空）", id: "d" }
  ],
  items: {
    "左店アルファ（架空）": ["白衣", "黒ズボン", "帽子", "エプロン", "シャツ"],
    "右店ベータ（架空）": ["ズボン", "ソックス", "タオル"],
    "左店ガンマ（架空）": ["コート", "ベスト", "ネクタイ", "ベルト"],
    "右店デルタ（架空）": ["スカート", "ブラウス", "カーディガン", "ジャケット", "パンツ", "マフラー"]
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
    const file = new File([bin], "demo-left-right.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    const result = await LedgerExcelAnalyze.analyzeFiles([file], {
      customers: masters.customers,
      getItemsForCustomer: (name) => (masters.items[name] || []).map(n => ({ name: n }))
    });
    const blocks = result.files[0].sheets[0].blocks;
    const byName = Object.fromEntries(blocks.map(b => [b.customerName, b]));
    const betaItems = (byName["右店ベータ（架空）"]?.itemDetails || []).map(x => x.name);
    const alphaItems = (byName["左店アルファ（架空）"]?.itemDetails || []).map(x => x.name);
    const fps = [...new Set(blocks.map(b => b.layoutFingerprint))];
    const anon = LedgerExcelAnalyze.buildAnonymousReport(result);
    return {
      blockCount: blocks.length,
      names: blocks.map(b => b.customerName),
      matched: result.totals.customerMatched,
      betaItems,
      alphaItems,
      noteInBeta: betaItems.some(n => String(n).includes("注意")),
      alphaHasBetaItem: alphaItems.includes("タオル") || alphaItems.includes("ソックス"),
      layoutTypes: result.totals.layoutTypeCount,
      sameLayout: fps.length === 1,
      fps,
      cols: blocks.map(b => ({ name: b.customerName, colStart: b.colStart, headerRow: b.headerRow })),
      anonLeak: anon.includes("左店") || anon.includes("右店")
    };
  }, { b64: fs.readFileSync(XLSX_PATH).toString("base64"), masters });

  note("detect 4 customer blocks", report.blockCount === 4, `blocks=${report.blockCount} names=${report.names.join(",")}`);
  note("all 4 matched", report.matched === 4, `matched=${report.matched}`);
  note("left/right different col bands", (() => {
    const a = report.cols.find(c => c.name.includes("アルファ"));
    const b = report.cols.find(c => c.name.includes("ベータ"));
    return a && b && a.colStart !== b.colStart;
  })(), JSON.stringify(report.cols));
  note("uneven header rows ok", (() => {
    const g = report.cols.find(c => c.name.includes("ガンマ"));
    const d = report.cols.find(c => c.name.includes("デルタ"));
    return g && d && g.headerRow !== d.headerRow;
  })());
  note("note text not an item", !report.noteInBeta, `betaItems=${report.betaItems.join("|")}`);
  note("no cross-customer items", !report.alphaHasBetaItem);
  note("layout fingerprint ignores item count", report.sameLayout, `fps=${report.fps.join(" ; ")}`);
  note("anon has no shop names", !report.anonLeak);
} catch (e) {
  note("exception", false, String(e && e.stack || e));
} finally {
  await browser.close();
  server.close();
}

const ok = steps.every(s => s.pass);
console.log(JSON.stringify({ ok, steps }, null, 2));
process.exit(ok ? 0 : 1);
