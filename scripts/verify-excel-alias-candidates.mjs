/**
 * 客先候補スコアの回帰（ブラウザ外の軽量チェック）。
 * scoreCustomerNameMatch と同等の簡易版で、閾値ロジックだけ検証する。
 */
function normKey(s) {
  return String(s || "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF\u2060\u00A0]/g, "")
    .replace(/[\r\n\t]+/g, "")
    .replace(/[\s　]+/g, "")
    .replace(/株式会社|有限会社|合同会社|\(株\)|（株）|㈱/g, "")
    .toLowerCase();
}

function levenshteinRatio(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return 1 - dp[m][n] / Math.max(m, n);
}

function score(aRaw, bRaw) {
  const a = normKey(aRaw);
  const b = normKey(bRaw);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (a.includes(b) || b.includes(a)) return 96;
  return Math.min(100, Math.round(levenshteinRatio(a, b) * 100));
}

const CLEAR = 88;
const GAP = 10;
const SHOW = 55;

function suggest(raw, names) {
  const scored = names.map(name => ({ name, score: score(raw, name) }))
    .filter(x => x.score >= SHOW)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "ja"));
  const top = scored[0] || null;
  const second = scored[1] || null;
  const clear = !!(top && top.score >= CLEAR && (!second || top.score - second.score >= GAP));
  return { top, clear, ambiguous: !!(top && second && top.score - second.score < GAP && second.score >= SHOW) };
}

const masters = ["九州大森ホテル", "九州大森リゾート", "東京ステーション", "サンプル旅館A"];

let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error("FAIL:", msg);
  } else {
    console.log("OK:", msg);
  }
}

{
  const s = suggest("九州大森ホテル", masters);
  assert(s.clear && s.top.name === "九州大森ホテル", "完全一致は一括確定向け");
}
{
  const s = suggest("九州　大森　ホテル", masters);
  assert(s.clear && s.top.name === "九州大森ホテル", "空白差は正規化で一括確定向け");
}
{
  const s = suggest("九州大森", masters);
  assert(s.top, "部分一致は候補あり");
  assert(s.ambiguous || !s.clear, "近い候補が複数なら曖昧扱い（自動確定しない）");
}
{
  const s = suggest("存在しない架空店名XYZ", masters);
  assert(!s.clear && (!s.top || s.top.score < CLEAR), "無関係名は一括確定にしない");
}

if (failed) {
  console.error(`verify-excel-alias-candidates: ${failed} failed`);
  process.exit(1);
}
console.log("verify-excel-alias-candidates: all passed");
