/**
 * Phase 0+1: ページ分離・スコア安全化・デモDB名の軽量検証（実名なし）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error("FAIL:", msg);
  } else {
    console.log("OK:", msg);
  }
}

function loadIife(rel) {
  const code = fs.readFileSync(path.join(ROOT, rel), "utf8");
  const sandbox = { window: {}, console, atob, btoa, Blob, setTimeout, clearTimeout };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: rel });
  return sandbox;
}

const labBox = loadIife("ledger-template-lab.js");
const Lab = labBox.LedgerTemplateLab || labBox.window.LedgerTemplateLab;
assert(!!Lab, "LedgerTemplateLab loaded");

const excelBox = loadIife("ledger-excel-analyze.js");
const Excel = excelBox.LedgerExcelAnalyze || excelBox.window.LedgerExcelAnalyze;
assert(!!Excel, "LedgerExcelAnalyze loaded");

// --- storage scope: no copy, just names ---
const prod = Lab.configureStorage({ demo: false });
assert(prod.dbName === "nexus-ledger-templates" && prod.storageScope === "prod", "prod DB name");
const demo = Lab.configureStorage({ demo: true });
assert(demo.dbName === "nexus-ledger-templates-demo" && demo.storageScope === "demo", "demo DB name isolated");
Lab.configureStorage({ demo: false });

// --- page parse ---
const p = Excel.parseCustomerPageLabel;
{
  const a = p("さくらホテル本店1/2");
  assert(a.hasPageMark && a.pageIndex === 1 && a.pageCount === 2 && a.sheetKey === "1/2", "page 1/2");
  assert(a.baseName.includes("さくら") && !/1\/2/.test(a.baseName), "base strips page");
  assert(a.original.includes("1/2"), "original kept");
}
{
  const a = p("サンプル小学校　２／３");
  assert(a.hasPageMark && a.pageIndex === 2 && a.pageCount === 3 && a.sheetKey === "2/3", "fullwidth page");
}
{
  const a = p("単ページ商店");
  assert(!a.hasPageMark && a.sheetKey === "1" && a.baseName === "単ページ商店", "no page mark");
}

// --- contentKey includes sheet ---
const k1 = Lab.contentKeyFromParts("c1", "fp", [{ printedName: "白衣", itemCode: "1", itemLabel: "白衣", enabled: true }], "1/2");
const k2 = Lab.contentKeyFromParts("c1", "fp", [{ printedName: "白衣", itemCode: "1", itemLabel: "白衣", enabled: true }], "2/2");
assert(k1 !== k2, "different sheetKey => different contentKey");
assert(k1.includes("1/2") && k2.includes("2/2"), "sheetKey in contentKey");

// --- sheet normalize legacy ---
const legacy = Lab.normalizeSheetFields({
  customerId: "c",
  customerLabel: "旧",
  page: { aspect: 0.8 }
});
assert(legacy.page.sheetKey === "1" && legacy.page.pageIndex === 1, "legacy defaults to sheet 1");

// --- scoring (inline mirror of tightened rules) ---
function normKey(s) {
  return String(s || "")
    .normalize("NFKC")
    .replace(/[\s　]+/g, "")
    .replace(/株式会社|有限会社|合同会社|\(株\)|（株）|㈱/g, "")
    .toLowerCase();
}
function score(raw, master) {
  const page = p(raw);
  const a = normKey(page.baseName);
  const b = normKey(master);
  if (!a || !b) return 0;
  if (a === b) return 100;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (longer.includes(shorter) && shorter.length >= 4) {
    const rest = longer.split(shorter).join("");
    if (/店|館|小学|中学|高等|ホテル|リゾート/.test(rest) || rest.replace(/[0-9\-_/]+/g, "").length >= 2) {
      return Math.min(68, Math.round((shorter.length / longer.length) * 80));
    }
    return 92;
  }
  if (shorter.length < 4 && longer.includes(shorter)) return 40;
  return 60;
}

assert(score("さくらホテル本店1/2", "さくらホテル本店") === 100, "page strip exact => 100");
assert(score("学", "サンプル小学校A") < 88, "1-char master not strong");
assert(score("さくらホテル本店", "さくらホテル別館") < 88, "chain branch not clear");
assert(score("第一小学校", "第二小学校") < 88, "school not clear by type alone");

{
  const clear = (raw, master) => score(raw, master) >= 100 && normKey(p(raw).baseName) === normKey(master);
  assert(clear("九州　大森　ホテル", "九州大森ホテル") || score("九州　大森　ホテル", "九州大森ホテル") === 100, "space normalize clear");
  assert(!clear("さくらホテル本店", "さくらホテル別館"), "branch not preselected");
}

if (failed) {
  console.error(`verify-phase01-page-safe: ${failed} failed`);
  process.exit(1);
}
console.log("verify-phase01-page-safe: all passed");
