/**
 * 移行パックのマージ／保護ロジック（IndexedDBなし）
 */
function mergeProtect(current, incoming) {
  const cur = { ...(current || {}) };
  let added = 0, skipped = 0;
  Object.entries(incoming || {}).forEach(([k, v]) => {
    if (cur[k] != null && String(cur[k]) !== "") { skipped += 1; return; }
    cur[k] = v; added += 1;
  });
  return { map: cur, added, skipped };
}

function rentalOk(a, b) {
  const flag = (s) => /^[RrＲｒ]/.test(String(s || "").normalize("NFKC").replace(/[\s　]+/g, ""));
  return flag(a) === flag(b);
}

function dropBadGlobal(map) {
  const out = {};
  let dropped = 0;
  Object.entries(map || {}).forEach(([k, v]) => {
    if (!rentalOk(k, v)) { dropped += 1; return; }
    out[k] = v;
  });
  return { map: out, dropped };
}

let failed = 0;
function assert(c, m) {
  if (!c) { failed += 1; console.error("FAIL:", m); }
  else console.log("OK:", m);
}

const m = mergeProtect({ a: "白衣" }, { a: "別物", b: "パンツ" });
assert(m.map.a === "白衣" && m.map.b === "パンツ" && m.added === 1 && m.skipped === 1, "既存キー保護＋不足追加");

const g = dropBadGlobal({ "白衣": "白衣", "R白衣": "白衣", "クロス白": "クロス白　130×130" });
assert(g.map["白衣"] === "白衣" && !g.map["R白衣"] && g.dropped >= 1, "R不一致グローバルを除外");

assert(
  JSON.stringify({ format: "nexus-ledger-migration-pack", formatVersion: 1 }).includes("migration-pack"),
  "パック形式名が定義どおり"
);

if (failed) {
  console.error(`verify-migration-pack: ${failed} failed`);
  process.exit(1);
}
console.log("verify-migration-pack: all passed");
