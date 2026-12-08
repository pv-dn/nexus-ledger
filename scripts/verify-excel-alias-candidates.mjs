/**
 * 客先候補スコアの回帰（ブラウザ外）。
 * Phase1: includes即96廃止・短名・チェーン・学校・ページ印。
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

function parseCustomerPageLabel(text) {
  const original = String(text || "").trim();
  if (!original) {
    return { original: "", baseName: "", pageIndex: 1, pageCount: 1, sheetKey: "1", hasPageMark: false };
  }
  const nfkc = original.normalize("NFKC");
  const re = /[\s　]*[（(]?\s*([0-9]{1,2})\s*[\/／\-－]\s*([0-9]{1,2})\s*[)）]?\s*$/;
  const m = nfkc.match(re);
  if (!m) {
    return { original, baseName: original, pageIndex: 1, pageCount: 1, sheetKey: "1", hasPageMark: false };
  }
  const pageIndex = Math.max(1, parseInt(m[1], 10) || 1);
  const pageCount = Math.max(pageIndex, parseInt(m[2], 10) || pageIndex);
  const rawTail = original.match(/[\s　]*[（(]?\s*[0-9０-９]{1,2}\s*[\/／\-－]\s*[0-9０-９]{1,2}\s*[)）]?\s*$/);
  const baseName = rawTail ? original.slice(0, rawTail.index).trim() : nfkc.slice(0, m.index).trim();
  return {
    original,
    baseName: baseName || original,
    pageIndex,
    pageCount,
    sheetKey: `${pageIndex}/${pageCount}`,
    hasPageMark: true
  };
}

function customerRestHasDiscriminator(rest) {
  const r = String(rest || "").normalize("NFKC").replace(/[\s　]+/g, "");
  if (!r) return false;
  if (/店|館|支店|本店|別館|小学|中学|高等|大学|ホテル|旅館|リゾート/.test(r)) return true;
  const meaningful = r.replace(/[0-9０-９\-_/／・･.．。,，、()（）【】\[\]]+/g, "");
  return meaningful.length >= 2;
}

function score(aRaw, bRaw) {
  const aPage = parseCustomerPageLabel(aRaw);
  const bPage = parseCustomerPageLabel(bRaw);
  const a = normKey(aPage.baseName);
  const b = normKey(bPage.baseName);
  if (!a || !b) return 0;
  if (a === b) return 100;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (longer.includes(shorter) && shorter.length >= 4) {
    const rest = longer.split(shorter).join("");
    if (!customerRestHasDiscriminator(rest)) return 92;
    return Math.min(68, Math.round((shorter.length / longer.length) * 80));
  }
  if (shorter.length < 4 && longer.includes(shorter)) return 40;
  return 60;
}

const CLEAR = 100;
const SHOW = 55;

function suggest(raw, names) {
  const page = parseCustomerPageLabel(raw);
  const scored = names.map(name => ({ name, score: score(raw, name) }))
    .filter(x => x.score >= SHOW)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "ja"));
  const top = scored[0] || null;
  const second = scored[1] || null;
  const clear = !!(top && top.score >= CLEAR && normKey(page.baseName) === normKey(top.name));
  return { top, clear, ambiguous: !!(top && !clear), page };
}

const masters = [
  "九州大森ホテル",
  "九州大森リゾート",
  "さくらホテル本店",
  "さくらホテル別館",
  "第一小学校",
  "第二小学校",
  "学",
  "東京ステーション",
  "サンプル旅館A"
];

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
  const s = suggest("さくらホテル本店1/2", masters);
  assert(s.clear && s.top.name === "さくらホテル本店", "ページ印除去後の一致は一括確定向け");
  assert(s.page.sheetKey === "1/2", "ページ情報は保持");
}
{
  const s = suggest("九州大森", masters);
  assert(s.top, "部分一致は候補あり");
  assert(!s.clear, "部分一致は事前選択しない");
}
{
  const s = suggest("さくらホテル本店", masters);
  assert(!s.clear || s.top.name === "さくらホテル本店", "本店は本店へ");
  const branch = suggest("さくらホテル別館", masters);
  assert(branch.clear && branch.top.name === "さくらホテル別館", "別館は別館へ完全一致");
}
{
  const s = suggest("第一小学校", ["第一小学校", "第二小学校"]);
  assert(s.clear && s.top.name === "第一小学校", "学校は完全一致のみクリア");
  const fuzzy = suggest("小学校", ["第一小学校", "第二小学校"]);
  assert(!fuzzy.clear, "校種だけは事前選択しない");
}
{
  const s = suggest("サンプル小学校A", ["学", "サンプル小学校A"]);
  assert(!(s.clear && s.top.name === "学"), "一文字マスタを有力にしない");
  assert(!s.clear || s.top.name === "サンプル小学校A", "正式名があればそちら");
}
{
  const s = suggest("存在しない架空店名XYZ", masters);
  assert(!s.clear, "無関係名は一括確定にしない");
}

if (failed) {
  console.error(`verify-excel-alias-candidates: ${failed} failed`);
  process.exit(1);
}
console.log("verify-excel-alias-candidates: all passed");
