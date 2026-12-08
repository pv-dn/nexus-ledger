/**
 * 門番デプロイ前の最小ゲート（失敗したら非0終了 → デプロイしない）
 *
 * 必須:
 *  - index.html module script 構文チェック
 *  - シェル JS（sw / analyze / lab 等）の node --check
 *  - 起動スモーク（読込中から入力画面へ）
 *
 * 任意（PREDEPLOY_CORE=1）:
 *  - テンプレLabバックアップ系など、もう一段の回帰
 *
 * Excel 解析の長い検証はここには入れない（開発中の試験で通常業務デプロイを止めすぎない）
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;

function run(label, args, opts = {}) {
  console.log(`\n== ${label} ==`);
  const r = spawnSync(node, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: "inherit",
    ...opts
  });
  if (r.status !== 0) {
    console.error(`FAIL: ${label} (exit ${r.status})`);
    process.exit(r.status || 1);
  }
  console.log(`OK: ${label}`);
}

function checkFile(rel) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) {
    console.error(`FAIL: missing ${rel}`);
    process.exit(1);
  }
  const r = spawnSync(node, ["--check", file], { cwd: ROOT, encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`FAIL: syntax ${rel}`);
    console.error(r.stderr || r.stdout);
    process.exit(r.status || 1);
  }
  console.log(`OK syntax: ${rel}`);
}

console.log("predeploy-check: ledger shell gate");

run("boot-parse (module script)", ["scripts/verify-boot-parse.mjs"]);

[
  "sw.js",
  "ledger-excel-analyze.js",
  "ledger-template-lab.js",
  "ledger-integrity.js",
  "paper-scanner.js",
  "paper-warp.js"
].forEach(checkFile);

run("boot-smoke (input screen)", ["scripts/verify-boot-smoke.mjs"]);

run("phase01 page-safe + alias", ["scripts/verify-phase01-page-safe.mjs"]);
run("excel alias candidates", ["scripts/verify-excel-alias-candidates.mjs"]);
run("phase02 workbench smoke", ["scripts/verify-phase02-workbench.mjs"]);
run("phase-i integrity smoke", ["scripts/verify-phase-i-integrity.mjs"]);
run("workbench UX smoke", ["scripts/verify-workbench-ux.mjs"]);
run("workbench flow smoke", ["scripts/verify-workbench-flow.mjs"]);

if (process.env.PREDEPLOY_CORE === "1") {
  run("tpl-backup regression", ["scripts/verify-tpl-backup.mjs"]);
}

console.log("\nALL PASS — safe to build-site + wrangler deploy");
process.exit(0);
