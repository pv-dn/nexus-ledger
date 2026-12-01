/**
 * 実機RAWを local-fixtures/field-runs/ に箱詰めする（git外）。
 *
 * 例:
 *   node scripts/new-field-run.mjs --raw .\shot.jpg --result fail --reason orientation_uncertain
 *   node scripts/new-field-run.mjs --raw .\shot.jpg --warped .\w.jpg --annotated .\a.jpg --result ok --build 20261201-v94-orient4
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = path.join(ROOT, "local-fixtures", "field-runs");

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  return process.argv[i + 1] ?? fallback;
}
function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

const rawPath = arg("raw");
if (!rawPath) {
  console.error("Usage: node scripts/new-field-run.mjs --raw <file> [--result ok|fail] [--reason ...] [--warped ...] [--annotated ...] [--build ...] [--note ...] [--elapsed 780]");
  process.exit(2);
}
if (!fs.existsSync(rawPath)) {
  console.error("RAW not found:", rawPath);
  process.exit(2);
}

const result = (arg("result", "fail") || "fail").toLowerCase();
const reason = arg("reason", result === "ok" ? "ok" : "unspecified");
const build = arg("build", "20261201-v94-orient4");
const note = arg("note", "");
const elapsedMs = Number(arg("elapsed", "")) || null;
const warpedPath = arg("warped");
const annotatedPath = arg("annotated");

const now = new Date();
const pad = n => String(n).padStart(2, "0");
const stamp =
  `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
  `${pad(now.getHours())}${pad(now.getMinutes())}`;
const slug = `${stamp}-${result}-${String(reason).replace(/[^\w.-]+/g, "_").slice(0, 48)}`;
const dir = path.join(RUNS, slug);
fs.mkdirSync(dir, { recursive: true });

function copyAs(src, name) {
  if (!src) return null;
  if (!fs.existsSync(src)) {
    console.warn("skip missing:", src);
    return null;
  }
  const ext = path.extname(src) || ".jpg";
  const destName = name + ext.toLowerCase();
  fs.copyFileSync(src, path.join(dir, destName));
  return destName;
}

const files = {
  raw: copyAs(rawPath, "raw"),
  warped: copyAs(warpedPath, "warped"),
  annotated: copyAs(annotatedPath, "annotated")
};

const meta = {
  runId: slug,
  capturedAt: now.toISOString(),
  appBuild: build,
  cacheName: null,
  result,
  reason,
  elapsedMs,
  device: {
    label: arg("device", "借用タブレット"),
    userAgent: arg("ua", null),
    platform: arg("platform", null),
    viewport: null,
    cameraFacing: "environment"
  },
  capture: {
    handheld: !hasFlag("fixed"),
    approxAngle: arg("angle", null),
    lighting: arg("lighting", null),
    desk: arg("desk", null)
  },
  warp: {
    ok: result === "ok",
    method: arg("method", null),
    bestRot: arg("bestRot", null) != null ? Number(arg("bestRot")) : null,
    bestScore: arg("bestScore", null) != null ? Number(arg("bestScore")) : null,
    margin: arg("margin", null) != null ? Number(arg("margin")) : null,
    outW: null,
    outH: null,
    regionsOk: null
  },
  ocr: { ran: false, note: "" },
  testerNote: note,
  files
};

fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
if (note) fs.writeFileSync(path.join(dir, "notes.txt"), note + "\n", "utf8");

const indexPath = path.join(RUNS, "index.jsonl");
fs.mkdirSync(RUNS, { recursive: true });
fs.appendFileSync(
  indexPath,
  JSON.stringify({
    runId: slug,
    capturedAt: meta.capturedAt,
    result,
    reason,
    appBuild: build,
    elapsedMs,
    dir: path.relative(ROOT, dir)
  }) + "\n",
  "utf8"
);

console.log(JSON.stringify({ ok: true, dir: path.relative(ROOT, dir), meta }, null, 2));
