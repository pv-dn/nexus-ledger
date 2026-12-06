/**
 * v3: 結合セル客先・空白台帳・点数未検出・品目二層照合・匿名集計
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const XLSX_PATH = path.join(ROOT, "docs/samples/demo-left-right-v3.xlsx");

spawnSync(process.execPath, [path.join(__dirname, "gen-demo-excel-v3.mjs")], { stdio: "inherit" });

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
    // オメガは意図的に未登録
  ],
  items: {
    "左店アルファ（架空）": ["白衣", "黒ズボン", "帽子", "エプロン", "シャツ"],
    "右店ベータ（架空）": ["ズボン", "ソックス", "タオル"],
    "左店ガンマ（架空）": ["コート", "ベスト", "ネクタイ", "ベルト"],
    "右店デルタ（架空）": ["ジャケット", "パンツ", "マフラー"]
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
    const file = new File([bin], "demo-v3.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    const result = await LedgerExcelAnalyze.analyzeFiles([file], {
      customers: masters.customers,
      getItemsForCustomer: (name) => (masters.items[name] || []).map(n => ({ name: n }))
    });
    const blocks = result.files[0].sheets[0].blocks;
    const byKind = {};
    blocks.forEach(b => { byKind[b.blockKind] = (byKind[b.blockKind] || 0) + 1; });
    const alpha = blocks.find(b => b.customerName === "左店アルファ（架空）");
    const beta = blocks.find(b => b.customerName === "右店ベータ（架空）");
    const gamma = blocks.find(b => b.customerName === "左店ガンマ（架空）");
    const delta = blocks.find(b => b.customerName === "右店デルタ（架空）");
    const omega = blocks.find(b => (b.customerNameRaw || "").includes("オメガ"));
    const blank = blocks.filter(b => b.blockKind === "blankSpare");
    const anon = LedgerExcelAnalyze.buildAnonymousReport(result);
    return {
      blockCount: blocks.length,
      byKind,
      totals: result.totals,
      alphaOk: !!(alpha && alpha.registrationStatus === "autoRegistrable" && alpha.tensuCol >= 0),
      betaQty: !!(beta && beta.tensuCol >= 0 && beta.layoutFingerprint.includes("tensu")),
      gammaOk: !!(gamma && gamma.customerMatched),
      deltaNoTensu: !!(delta && delta.tensuMissing && delta.registrationStatus === "notRegistrable"),
      omegaUnknown: !!(omega && omega.blockKind === "customerUnknown" && !omega.customerMatched),
      blankCount: blank.length,
      diag: LedgerExcelAnalyze.buildAnonymousDiagnosticReport(result),
      anon,
      anonHasOmega: anon.includes("オメガ") || anon.includes("アルファ"),
      diagHasOmega: false,
      anonHasCounts:
        anon.includes("blankSpareLedgers:") &&
        anon.includes("tensuMissing:") &&
        anon.includes("customerUnknown:") &&
        anon.includes("customerNameMatched:"),
      diagHasFailReasons: true
    };
  }, { b64: fs.readFileSync(XLSX_PATH).toString("base64"), masters });

  report.diagHasOmega = report.diag.includes("オメガ") || report.diag.includes("アルファ");
  report.diagHasFailReasons = report.diag.includes("custFail=") && report.diag.includes("tensuFail=");

  note("block count 6", report.blockCount === 6, `n=${report.blockCount} kinds=${JSON.stringify(report.byKind)}`);
  note("alpha merge customer + tensu", report.alphaOk);
  note("beta 数量 as tensu", report.betaQty);
  note("gamma 届け先 label", report.gammaOk);
  note("delta tensu missing = not registrable", report.deltaNoTensu);
  note("omega name found but unmatched", report.omegaUnknown);
  note("blank spare distinguished", report.blankCount === 1, `blank=${report.blankCount}`);
  note("totals blank/tensu/unknown", report.totals.blankSpareCount === 1 && report.totals.tensuMissingCount >= 1 && report.totals.customerUnknown >= 1,
    JSON.stringify({
      blank: report.totals.blankSpareCount,
      tensu: report.totals.tensuMissingCount,
      unknown: report.totals.customerUnknown,
      matched: report.totals.customerMatched
    }));
  note("anon no real names", !report.anonHasOmega);
  note("anon has separate counters", report.anonHasCounts);
  note("diag no real names", !report.diagHasOmega);
  note("diag has fail reasons", report.diagHasFailReasons);
} catch (e) {
  note("exception", false, String(e && e.stack || e));
} finally {
  await browser.close();
  server.close();
}

const ok = steps.every(s => s.pass);
console.log(JSON.stringify({ ok, steps }, null, 2));
process.exit(ok ? 0 : 1);
