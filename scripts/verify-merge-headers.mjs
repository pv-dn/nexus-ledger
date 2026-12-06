import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const XLSX_PATH = path.join(ROOT, "docs/samples/demo-merge-headers.xlsx");
spawnSync(process.execPath, [path.join(__dirname, "gen-demo-merge-headers.mjs")], { stdio: "inherit" });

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
    { name: "通常店（架空）", id: "1" },
    { name: "結合点数店（架空）", id: "2" },
    { name: "品名結合店（架空）", id: "3" },
    { name: "空結合店（架空）", id: "4" },
    { name: "行結合店（架空）", id: "5" }
  ],
  items: {
    "通常店（架空）": ["白衣", "帽子"],
    "結合点数店（架空）": ["白衣", "帽子"],
    "品名結合店（架空）": ["白衣", "帽子"],
    "空結合店（架空）": ["白衣", "帽子"],
    "行結合店（架空）": ["白衣", "帽子"]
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
    const file = new File([bin], "demo-merge.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const result = await LedgerExcelAnalyze.analyzeFiles([file], {
      customers: masters.customers,
      getItemsForCustomer: (name) => (masters.items[name] || []).map(n => ({ name: n }))
    });
    const sheets = result.files[0].sheets;
    const byName = Object.fromEntries(sheets.map(s => [s.sheetName, s.blocks[0]]));
    const diag = LedgerExcelAnalyze.buildAnonymousDiagnosticReport(result);
    return {
      normal: byName["通常"]?.tensuCol >= 0,
      tensuMerge: byName["点数3列結合"]?.tensuCol >= 0,
      tensuMergeSpan: (byName["点数3列結合"]?.diag?.headerMergeDetails || []).some(m => m.spanC === 3 && m.parentKind === "tensu"),
      itemMergeMissing: byName["品名3列結合"]?.tensuMissing === true,
      itemMergeParent: (byName["品名3列結合"]?.diag?.headerMergeDetails || []).some(m => m.spanC === 3 && m.parentKind === "item"),
      emptyMergeMissing: byName["空3列結合"]?.tensuMissing === true,
      emptyParent: (byName["空3列結合"]?.diag?.headerMergeDetails || []).some(m => m.spanC === 3 && m.parentKind === "empty"),
      rowMergeOk: byName["品目行結合"]?.tensuCol >= 0,
      diagHasHdrMerge: diag.includes("hdrMerge"),
      leak: diag.includes("通常店") || diag.includes("白衣")
    };
  }, { b64: fs.readFileSync(XLSX_PATH).toString("base64"), masters });

  note("normal has tensu", report.normal);
  note("parentKind=tensu 3col merge detected", report.tensuMerge && report.tensuMergeSpan);
  note("parentKind=item 3col → tensu missing (no guess)", report.itemMergeMissing && report.itemMergeParent);
  note("empty 3col → tensu missing (no guess)", report.emptyMergeMissing && report.emptyParent);
  note("item-row merges still have header tensu", report.rowMergeOk);
  note("diag exposes hdrMerge without names", report.diagHasHdrMerge && !report.leak);
} catch (e) {
  note("exception", false, String(e && e.stack || e));
} finally {
  await browser.close();
  server.close();
}
const ok = steps.every(s => s.pass);
console.log(JSON.stringify({ ok, steps }, null, 2));
process.exit(ok ? 0 : 1);
