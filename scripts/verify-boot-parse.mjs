/** 起動用 module script が構文エラーで止まらないことを確認 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const m = html.match(/<script type="module">([\s\S]*?)<\/script>/i);
if (!m) {
  console.error("NG no module script");
  process.exit(1);
}
const tmp = path.join(ROOT, "_boot_check.js");
fs.writeFileSync(tmp, m[1]);
const r = spawnSync(process.execPath, ["--check", tmp], { encoding: "utf8" });
fs.unlinkSync(tmp);
if (r.status !== 0) {
  console.error("NG parse", r.stderr || r.stdout);
  process.exit(1);
}
if (!html.includes("v120b-bootfix") && !html.includes("APP_BUILD")) {
  console.error("NG unexpected build");
  process.exit(1);
}
console.log("OK module script parses");
process.exit(0);
