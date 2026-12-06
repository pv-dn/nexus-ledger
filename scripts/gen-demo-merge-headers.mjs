/** 見出し3列結合のパターン比較用架空Excel（実データなし） */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../docs/samples/demo-merge-headers.xlsx");

function sheet(aoa, merges) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!merges"] = merges;
  return ws;
}

const wb = XLSX.utils.book_new();

// A: 通常（結合なし）
XLSX.utils.book_append_sheet(wb, sheet([
  ["客先", "通常店（架空）"],
  ["品名", "点数", "洗い", "仕上げ", "包装"],
  ["白衣"], ["帽子"]
], []), "通常");

// B: 点数が見出し3列結合（親=点数）→ 検出できるべき
XLSX.utils.book_append_sheet(wb, sheet([
  ["客先", "結合点数店（架空）"],
  ["品名", "点数", "", "", "洗い", "包装"],
  ["白衣"], ["帽子"]
], [{ s: { r: 1, c: 1 }, e: { r: 1, c: 3 } }]), "点数3列結合");

// C: 品名が3列結合（親=品名）→ 点数見出し無し＝未検出が正しい
XLSX.utils.book_append_sheet(wb, sheet([
  ["客先", "品名結合店（架空）"],
  ["品名", "", "", "洗い", "包装"],
  ["白衣"], ["帽子"]
], [{ s: { r: 1, c: 0 }, e: { r: 1, c: 2 } }]), "品名3列結合");

// D: 空の3列結合（親空）→ 未検出が正しい（推測禁止）
XLSX.utils.book_append_sheet(wb, sheet([
  ["客先", "空結合店（架空）"],
  ["品名", "", "", "", "洗い"],
  ["白衣"], ["帽子"]
], [{ s: { r: 1, c: 1 }, e: { r: 1, c: 3 } }]), "空3列結合");

// E: 品目行側だけ3列結合（見出しは通常）
XLSX.utils.book_append_sheet(wb, sheet([
  ["客先", "行結合店（架空）"],
  ["品名", "点数", "洗い", "包装"],
  ["白衣", "", ""],
  ["帽子", "", ""]
], [
  { s: { r: 2, c: 1 }, e: { r: 2, c: 2 } },
  { s: { r: 3, c: 1 }, e: { r: 3, c: 2 } }
]), "品目行結合");

fs.mkdirSync(path.dirname(OUT), { recursive: true });
XLSX.writeFile(wb, OUT);
console.log("wrote", OUT);
