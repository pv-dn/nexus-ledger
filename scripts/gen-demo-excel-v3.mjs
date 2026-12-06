/**
 * 架空Excel（結合セル・空白台帳・点数表記ゆれ・左右高さ違い）を生成
 * 実データを一切使わない
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "../docs/samples/demo-left-right-v3.xlsx");

const rows = [];
const merges = [];
const maxCols = 12;

function set(r, c, v) {
  while (rows.length <= r) rows.push(Array(maxCols).fill(""));
  rows[r][c] = v;
}
function merge(r1, c1, r2, c2) {
  merges.push({ s: { r: r1, c: c1 }, e: { r: r2, c: c2 } });
}

// --- 上段左: 結合セルに客先名（ラベルなし・マスタ一致想定） ---
set(0, 0, "グループ"); set(0, 1, "架空北");
set(1, 0, "客先");
set(1, 1, "左店アルファ（架空）");
merge(1, 1, 1, 4); // 客先名が結合
set(2, 0, "品名"); set(2, 1, "点数"); set(2, 2, "洗い"); set(2, 3, "仕上げ"); set(2, 4, "包装");
set(3, 0, "白衣"); set(4, 0, "黒ズボン"); set(5, 0, "帽子"); set(6, 0, "エプロン"); set(7, 0, "シャツ");

// --- 上段右: 客先ラベル＋結合名、点数は「数量」表記 ---
set(0, 6, "グループ"); set(0, 7, "架空南");
set(1, 6, "店舗");
set(1, 7, "右店ベータ（架空）");
merge(1, 7, 1, 10);
set(2, 6, "品名"); set(2, 7, "数量"); set(2, 8, "洗い"); set(2, 9, "仕上げ"); set(2, 10, "包装");
set(3, 6, "ズボン"); set(4, 6, "ソックス"); set(5, 6, "タオル");
set(6, 6, "※予備欄は空です"); // 注意書き

// --- 中段左: 客先名が品名より上の結合のみ（ラベル「届け先」）・点数は縦結合ヘッダ風 ---
set(9, 0, "届け先");
set(9, 1, "左店ガンマ（架空）");
merge(9, 1, 9, 4);
set(10, 0, "品名");
set(10, 1, "点数"); // 通常
merge(10, 1, 10, 1);
set(10, 2, "洗い"); set(10, 3, "仕上げ"); set(10, 4, "包装");
set(11, 0, "コート"); set(12, 0, "ベスト"); set(13, 0, "ネクタイ"); set(14, 0, "ベルト");

// --- 中段右: 点数見出しが結合セル（親セルのみ値）・客先はマスタ外の生テキスト ---
set(9, 6, "客先");
set(9, 7, "右店オメガ（未登録架空）");
merge(9, 7, 9, 10);
set(10, 6, "品名");
set(10, 7, "点数"); // 親
merge(10, 7, 10, 8); // 点数が見出し結合
set(10, 9, "洗い"); set(10, 10, "包装");
set(11, 6, "スカート"); set(12, 6, "ブラウス"); set(13, 6, "カーディガン");

// --- 下段左: 空白予備台帳（品名・点数ヘッダのみ・品目なし・客先なし） ---
set(16, 0, "品名"); set(16, 1, "点数"); set(16, 2, "洗い"); set(16, 3, "仕上げ"); set(16, 4, "包装");
// no items, no customer

// --- 下段右: 品名ヘッダのみ（点数未検出）＋品目あり・客先あり → 登録不可 ---
set(16, 6, "客先"); set(16, 7, "右店デルタ（架空）");
merge(16, 7, 16, 10);
set(17, 6, "品名"); // 点数列なし（意図的）
set(17, 7, "洗い"); set(17, 8, "仕上げ"); set(17, 9, "包装");
set(18, 6, "ジャケット"); set(19, 6, "パンツ"); set(20, 6, "マフラー");

const aoa = rows.map(r => {
  const row = r.slice();
  while (row.length < maxCols) row.push("");
  return row;
});
const ws = XLSX.utils.aoa_to_sheet(aoa);
ws["!merges"] = merges;
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, "架空台帳");
fs.mkdirSync(path.dirname(OUT), { recursive: true });
XLSX.writeFile(wb, OUT);
console.log("wrote", OUT, "merges=", merges.length);
