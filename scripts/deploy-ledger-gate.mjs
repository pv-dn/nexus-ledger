/**
 * 入出荷台帳 → 門番デプロイ（predeploy-check 成功時のみ）
 * 使い方: npm run deploy:gate
 * 追加回帰: set PREDEPLOY_CORE=1 && npm run deploy:gate
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GATE = "C:/Users/e--yo/projects/nexus-gate";
const node = process.execPath;

function run(cwd, cmd, args, label) {
  console.log(`\n== ${label} ==`);
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: "inherit",
    shell: process.platform === "win32" && cmd !== node
  });
  if (r.status !== 0) {
    console.error(`STOP: ${label} failed — deploy aborted`);
    process.exit(r.status || 1);
  }
}

run(ROOT, node, ["scripts/predeploy-check.mjs"], "predeploy-check");
run(GATE, node, ["scripts/build-site.mjs"], "gate build-site");
run(GATE, "npx", ["wrangler", "deploy"], "wrangler deploy");
console.log("\nDEPLOY DONE");
