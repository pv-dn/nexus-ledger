/**
 * 品目横断集約・グローバル辞書の条件付き適用（IndexedDBなし）
 */
function normItemKey(s) {
  return String(s || "").normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();
}
function itemRentalFlag(s) {
  const t = String(s || "").normalize("NFKC").replace(/[\s　]+/g, "");
  return !!(t && /^[RrＲｒ]/.test(t));
}
function itemsRentalCompatible(a, b) {
  return itemRentalFlag(a) === itemRentalFlag(b);
}

function canApplyGlobal(excelName, masterName, customerItems, custAlias) {
  if (!itemsRentalCompatible(excelName, masterName)) return false;
  const mk = normItemKey(masterName);
  if (!customerItems.some(n => normItemKey(n) === mk)) return false;
  if (custAlias && normItemKey(custAlias) !== mk) return false;
  return true;
}

function groupMode(rows) {
  // rows: { customerName, top, existingCustAlias, customerItems }
  const votes = new Map();
  rows.forEach(r => {
    if (r.top) votes.set(r.top, (votes.get(r.top) || 0) + 1);
  });
  const targets = [...votes.keys()];
  if (targets.length !== 1) return "individual";
  const primary = targets[0];
  if (rows.some(r => r.existingCustAlias && normItemKey(r.existingCustAlias) !== normItemKey(primary))) {
    return "individual";
  }
  const applicable = rows.filter(r => canApplyGlobal(r.excelName, primary, r.customerItems, r.existingCustAlias));
  return applicable.length ? "cross" : "individual";
}

let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error("FAIL:", msg); }
  else console.log("OK:", msg);
}

assert(
  groupMode([
    { excelName: "ホワイト白衣", top: "白衣", customerItems: ["白衣", "パンツ"], existingCustAlias: "" },
    { excelName: "ホワイト白衣", top: "白衣", customerItems: ["白衣"], existingCustAlias: "" }
  ]) === "cross",
  "同一照合先なら横断可"
);
assert(
  groupMode([
    { excelName: "ホワイト白衣", top: "白衣", customerItems: ["白衣"], existingCustAlias: "" },
    { excelName: "ホワイト白衣", top: "R白衣", customerItems: ["R白衣"], existingCustAlias: "" }
  ]) === "individual",
  "照合先が分かれたら個別"
);
assert(
  canApplyGlobal("ホワイト白衣", "白衣", ["白衣"], "") === true,
  "客先に存在する表記差は適用可"
);
assert(
  canApplyGlobal("ホワイト白衣", "白衣", ["パンツ"], "") === false,
  "客先に無い照合先は適用不可"
);
assert(
  canApplyGlobal("白衣", "R白衣", ["白衣", "R白衣"], "") === false,
  "R不一致は適用不可"
);
assert(
  canApplyGlobal("ホワイト白衣", "白衣", ["白衣"], "別物") === false,
  "客先エイリアス矛盾は適用不可"
);

// 色・寸法ガード（index.html と同趣旨の簡易版）
function sizeTok(s) {
  const t = String(s || "").normalize("NFKC").replace(/[\s　]+/g, "");
  const m = t.match(/([0-9]+[×xX*][0-9]+|[φΦ][0-9]+)/);
  return m ? m[1].replace(/[xX*]/g, "×").toLowerCase() : "";
}
function colorTok(s) {
  const t = String(s || "").normalize("NFKC").replace(/[\s　]+/g, "");
  for (const c of ["シャンパン", "白", "黒", "ピンク", "青"]) {
    if (t.includes(c)) return c;
  }
  return "";
}
function attrBlock(a, b) {
  if (!a || !b) return "入力不足";
  const na = String(a).normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();
  const nb = String(b).normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();
  if (na === nb) return "";
  const sa = sizeTok(a), sb = sizeTok(b);
  if (sa && sb && sa !== sb) return "寸法差";
  if (sa !== sb && (/クロス|のれん|トーション/.test(a + b) || sa || sb)) return "寸法不足";
  const ca = colorTok(a), cb = colorTok(b);
  if (ca && cb && ca !== cb) return "色差";
  if (/クロス|のれん|トーション/.test(String(a) + String(b))) return "特殊系は完全一致以外不可";
  return "";
}
assert(!attrBlock("トーション　白", "トーション白"), "色付き表記ゆれ（空白差）は許可");
assert(!!attrBlock("トーション　白", "トーション　黒"), "色違いは禁止");
assert(!!attrBlock("クロス白　130×130", "クロス白　150×150"), "寸法違いは禁止");
assert(!!attrBlock("クロス白", "クロス白　130×130"), "寸法不足は確認");
assert(!!attrBlock("のれん大", "のれん"), "のれんサイズ語は確認");

if (failed) {
  console.error(`verify-item-cross-global: ${failed} failed`);
  process.exit(1);
}
console.log("verify-item-cross-global: all passed");
