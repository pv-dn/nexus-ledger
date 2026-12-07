/**
 * Excel→テンプレ一括登録の決定ロジック（IndexedDBなし）
 */
function contentKey(customerId, fp, rows) {
  const items = (rows || []).filter(r => r && r.enabled)
    .map(r => [String(r.printedName || ""), String(r.itemCode || ""), String(r.itemLabel || "")]);
  return JSON.stringify({ customerId: String(customerId || ""), fp: String(fp || ""), items });
}

function decide(existing, nextKey) {
  if (!existing) return "created";
  const prevKey = (existing.labMeta && existing.labMeta.contentKey) || "";
  if (prevKey && prevKey === nextKey) return "unchanged";
  if (existing.labMeta && existing.labMeta.readVerifiedAt) return "protectedSkip";
  return "updated";
}

let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error("FAIL:", msg); }
  else console.log("OK:", msg);
}

const rowsA = [{ printedName: "シャツ", itemCode: "1", itemLabel: "シャツ", enabled: true }];
const rowsB = [{ printedName: "パンツ", itemCode: "2", itemLabel: "パンツ", enabled: true }];
const keyA = contentKey("c1", "fp1", rowsA);
const keyB = contentKey("c1", "fp1", rowsB);

assert(decide(null, keyA) === "created", "新規は created");
assert(decide({ labMeta: { contentKey: keyA } }, keyA) === "unchanged", "同一キーは unchanged");
assert(decide({ labMeta: { contentKey: keyA, readVerifiedAt: null } }, keyB) === "updated", "未検証の変更は updated");
assert(
  decide({ labMeta: { contentKey: keyA, readVerifiedAt: "2026-12-07T00:00:00.000Z" } }, keyB) === "protectedSkip",
  "検証済の変更は上書きしない"
);

const blocks = [
  { registrationStatus: "autoRegistrable", customerId: "a", customerMatched: true, itemsFullyMatchedCustomer: true },
  { registrationStatus: "autoRegistrable", customerId: "a", customerMatched: true, itemsFullyMatchedCustomer: true },
  { registrationStatus: "needsReview", customerId: "b", customerMatched: true, itemsFullyMatchedCustomer: false },
  { registrationStatus: "autoRegistrable", customerId: "c", customerMatched: true, itemsFullyMatchedCustomer: true }
];
const by = new Map();
blocks.forEach(b => {
  if (b.registrationStatus !== "autoRegistrable") return;
  if (!b.customerId || !b.customerMatched || !b.itemsFullyMatchedCustomer) return;
  if (!by.has(b.customerId)) by.set(b.customerId, b);
});
assert(by.size === 2, "autoRegistrable は客先単位で重複排除");

if (failed) {
  console.error(`verify-excel-tpl-bulk: ${failed} failed`);
  process.exit(1);
}
console.log("verify-excel-tpl-bulk: all passed");
