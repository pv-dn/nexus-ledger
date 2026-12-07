/**
 * R（レンタル）規則と品目エイリアス可否の回帰
 */
function itemRentalFlag(s) {
  const t = String(s || "").normalize("NFKC").replace(/[\s　]+/g, "");
  if (!t) return false;
  const c = t.charAt(0);
  return c === "R" || c === "r" || c === "Ｒ" || c === "ｒ";
}
function itemsRentalCompatible(a, b) {
  return itemRentalFlag(a) === itemRentalFlag(b);
}
function normItemKey(s) {
  return String(s || "").normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();
}

let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error("FAIL:", msg); }
  else console.log("OK:", msg);
}

assert(itemRentalFlag("R白衣") === true, "半角Rはレンタル");
assert(itemRentalFlag("Ｒ白衣") === true, "全角Ｒはレンタル（NFKC）");
assert(itemRentalFlag("白衣") === false, "Rなしは非レンタル");
assert(itemsRentalCompatible("白衣", "R白衣") === false, "Rあり/なしは非互換");
assert(itemsRentalCompatible("R白衣", "Ｒ白衣") === true, "半角Rと全角Ｒは互換");
assert(itemsRentalCompatible("白衣", "白い衣") === true, "どちらも非Rなら互換フラグOK");
assert(normItemKey("Ｒ白衣") === normItemKey("R白衣"), "全角Ｒと半角Rのキー一致");
assert(normItemKey("R白衣") !== normItemKey("白衣"), "Rをキーから削除しない");

// エイリアス保存可否の簡易モデル
function canSave(excelName, masterName, customerItems) {
  if (!itemsRentalCompatible(excelName, masterName)) return false;
  const mk = normItemKey(masterName);
  return customerItems.some(n => normItemKey(n) === mk);
}
assert(canSave("白衣（大）", "白衣", ["白衣", "R白衣"]) === true, "客先品目内の表記差は可");
assert(canSave("白衣", "R白衣", ["白衣", "R白衣"]) === false, "R不一致は不可");
assert(canSave("エプロン", "エプロン", ["白衣"]) === false, "客先に無い品は不可（全体にあっても）");

if (failed) {
  console.error(`verify-item-rental-alias: ${failed} failed`);
  process.exit(1);
}
console.log("verify-item-rental-alias: all passed");
