/**
 * 汎用検証用架空Excel: 1列 / 2列 / 3列 / 高さ違い / 結合 / NFKCゆれ / 複数シート
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "../docs/samples/demo-multi-layout-v5.xlsx");

function makeSheet(aoa, merges = []) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  if (merges.length) ws["!merges"] = merges;
  return ws;
}

// --- sheet1: 横1列 ---
const s1 = [];
s1[0] = ["客先", "単列店（架空）"];
s1[1] = ["品名", "点数", "洗い", "仕上げ", "包装"];
s1[2] = ["白衣"];
s1[3] = ["帽子"];

// --- sheet2: 横2列・結合ヘッダ・右側点数結合・空白予備 ---
const s2 = [];
const m2 = [];
s2[0] = ["グループ", "北", "", "", "", "", "グループ", "南"];
s2[1] = ["客先", "左店アルファ（架空）", "", "", "", "", "客先", "右店ベータ（架空）"];
m2.push({ s: { r: 1, c: 1 }, e: { r: 1, c: 4 } });
m2.push({ s: { r: 1, c: 7 }, e: { r: 1, c: 10 } });
s2[2] = ["品名", "点数", "洗い", "仕上げ", "包装", "", "品名", "点数", "洗い", "仕上げ", "包装"];
m2.push({ s: { r: 2, c: 7 }, e: { r: 2, c: 8 } }); // 右の点数結合
s2[3] = ["白衣", "", "", "", "", "", "ズボン"];
s2[4] = ["黒ズボン", "", "", "", "", "", "ソックス"];
s2[5] = ["帽子", "", "", "", "", "", "タオル"];
// 下段: 左空白予備、右は客先あり・点数なし
s2[8] = ["品名", "点数", "洗い", "仕上げ", "包装", "", "客先", "右店デルタ（架空）"];
m2.push({ s: { r: 8, c: 7 }, e: { r: 8, c: 10 } });
s2[9] = ["", "", "", "", "", "", "品名", "洗い", "仕上げ", "包装"];
s2[10] = ["", "", "", "", "", "", "ジャケット"];
s2[11] = ["", "", "", "", "", "", "パンツ"];

// --- sheet3: 横3列・高さ違い・NFKCゆれ（全角スペース入り） ---
const s3 = [];
const m3 = [];
s3[0] = ["客先", "Ａ列店（架空）", "", "", "", "客先", "Ｂ列店（架空）", "", "", "", "客先", "Ｃ列店（架空）"];
m3.push({ s: { r: 0, c: 1 }, e: { r: 0, c: 3 } });
m3.push({ s: { r: 0, c: 6 }, e: { r: 0, c: 8 } });
m3.push({ s: { r: 0, c: 11 }, e: { r: 0, c: 13 } });
// マスタは「A列店（架空）」想定。Excelは全角Ａ＋不可視を混ぜない代わりに全角英字
s3[1] = ["品名", "点数", "洗い", "包装", "", "品名", "数量", "洗い", "包装", "", "品名", "点数", "洗い", "包装"];
s3[2] = ["コート", "", "", "", "", "スカート"];
s3[3] = ["ベスト", "", "", "", "", "ブラウス"];
s3[4] = ["ネクタイ"];
// C列は開始行をずらす（高さ違い）— 別ブロックとして下に
s3[6] = ["", "", "", "", "", "", "", "", "", "", "客先", "Ｃ列店（架空）"];
s3[7] = ["", "", "", "", "", "", "", "", "", "", "品名", "点数", "洗い", "包装"];
s3[8] = ["", "", "", "", "", "", "", "", "", "", "マフラー"];
s3[9] = ["", "", "", "", "", "", "", "", "", "", "手袋"];

// NFKC: 半角カナ混じりグループ名など（客先は正規化で一致させたい）
s3[0][1] = "Ａ列店（架空）"; // NFKC → A列店

const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, makeSheet(s1), "単列");
XLSX.utils.book_append_sheet(wb, makeSheet(s2, m2), "左右");
XLSX.utils.book_append_sheet(wb, makeSheet(s3, m3), "三列");
fs.mkdirSync(path.dirname(OUT), { recursive: true });
XLSX.writeFile(wb, OUT);
console.log("wrote", OUT);
