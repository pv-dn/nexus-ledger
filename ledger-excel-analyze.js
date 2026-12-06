/**
 * Excel 台帳の端末内構造解析（Phase 2a 前段）
 * v2: 「品名」「点数」見出しを起点に左右・上下の矩形ブロック分離
 * - テンプレート保存はしない / マスタは参照のみ
 * - 匿名レポートに実名・実ファイル名を載せない
 */
(function (global) {
  const XLSX_CDN = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
  const HEADER_HINTS = {
    group: ["グループ", "ｸﾞﾙｰﾌﾟ"],
    customer: ["客先", "得意先", "店舗", "届け先", "納品先", "取引先"],
    item: ["品名", "品目", "商品名"],
    tensu: ["点数", "数量"],
    ignore: ["洗い", "仕上げ", "包装", "単価", "金額", "備考"]
  };
  const NOTE_PREFIX = /^(※|＊|\*|注意|備考|合計|小計|以上|以下|空欄)/;
  const ANALYZER = "ledger-excel-analyze/v2-2d-blocks";

  let _xlsxLoading = null;

  function loadXlsx() {
    if (global.XLSX) return Promise.resolve(global.XLSX);
    if (_xlsxLoading) return _xlsxLoading;
    _xlsxLoading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = XLSX_CDN;
      s.async = true;
      s.onload = () => (global.XLSX ? resolve(global.XLSX) : reject(new Error("SheetJSの読込に失敗しました")));
      s.onerror = () => reject(new Error("SheetJSを取得できません（ネット接続を確認）"));
      document.head.appendChild(s);
    });
    return _xlsxLoading;
  }

  function normKey(s) {
    return String(s || "")
      .normalize("NFKC")
      .replace(/[\s　]/g, "")
      .replace(/株式会社|有限会社|合同会社|\(株\)|（株）/g, "")
      .toLowerCase();
  }

  function cellStr(v) {
    if (v == null || v === "") return "";
    if (typeof v === "object" && v.w != null) return String(v.w).trim();
    return String(v).trim();
  }

  function sheetToMatrix(XLSX, sheet) {
    const ref = sheet["!ref"];
    if (!ref) return [];
    const range = XLSX.utils.decode_range(ref);
    const rows = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = sheet[addr];
        row.push(cellStr(cell && (cell.w != null ? cell.w : cell.v)));
      }
      rows.push(row);
    }
    return rows;
  }

  function classifyHeader(text) {
    const t = normKey(text);
    if (!t) return null;
    for (const h of HEADER_HINTS.ignore) if (t === normKey(h) || t.startsWith(normKey(h))) return "ignore";
    for (const h of HEADER_HINTS.tensu) if (t === normKey(h)) return "tensu";
    for (const h of HEADER_HINTS.item) if (t === normKey(h)) return "item";
    for (const h of HEADER_HINTS.group) if (t === normKey(h)) return "group";
    for (const h of HEADER_HINTS.customer) if (t === normKey(h) || t.startsWith(normKey(h))) return "customer";
    return null;
  }

  function isItemHeaderCell(text) {
    const t = normKey(text);
    return HEADER_HINTS.item.some(h => t === normKey(h));
  }

  function isTensuHeaderCell(text) {
    const t = normKey(text);
    return HEADER_HINTS.tensu.some(h => t === normKey(h));
  }

  function looksLikeNoteOrJunk(text) {
    const s = String(text || "").trim();
    if (!s) return true;
    if (NOTE_PREFIX.test(s)) return true;
    if (s.length > 40) return true;
    if (classifyHeader(s)) return true;
    return false;
  }

  /** 書式指紋: 品名〜点数〜無視列の並びのみ（品目数・結合数・余白列は使わない） */
  function layoutFingerprintFromHeaderRow(row, colStart, colEnd) {
    const kinds = [];
    for (let c = colStart; c <= colEnd; c++) {
      const k = classifyHeader(cellStr((row || [])[c]));
      if (!k) {
        // 先頭の空/otherは無視。途中の空は帯の終わりとみなす
        if (kinds.length) break;
        continue;
      }
      if (k === "item" || k === "tensu" || k === "ignore") kinds.push(k);
      else if (kinds.length) break;
    }
    return kinds.join(">") || "unknown";
  }

  /**
   * 品名見出しセルをアンカーに、左右独立の矩形ブロックを切る
   */
  function detectBlocks2D(matrix, customerIndex, allItemKeys) {
    const maxR = matrix.length;
    const maxC = matrix.reduce((m, r) => Math.max(m, (r || []).length), 0);

    // 1) 品名アンカー（同じ行に点数があるものを優先）
    const anchors = [];
    for (let r = 0; r < maxR; r++) {
      const row = matrix[r] || [];
      for (let c = 0; c < row.length; c++) {
        if (!isItemHeaderCell(row[c])) continue;
        let tensuCol = -1;
        for (let k = c + 1; k <= Math.min(c + 6, row.length - 1); k++) {
          if (isTensuHeaderCell(row[k])) {
            tensuCol = k;
            break;
          }
        }
        anchors.push({ headerRow: r, itemCol: c, tensuCol, score: tensuCol >= 0 ? 2 : 1 });
      }
    }
    // 点数なし品名は、近くに点数が無い弱い候補として残す
    anchors.sort((a, b) => a.headerRow - b.headerRow || a.itemCol - b.itemCol);

    // 2) 同じ行の次の品名までが横幅。縦は「同じ itemCol 帯の次の品名」まで
    function colBandEnd(anchor) {
      const sameRow = anchors
        .filter(a => a.headerRow === anchor.headerRow && a.itemCol > anchor.itemCol)
        .sort((a, b) => a.itemCol - b.itemCol);
      const hardStop = sameRow.length ? sameRow[0].itemCol : maxC;
      const row = matrix[anchor.headerRow] || [];
      let end = anchor.itemCol;
      for (let c = anchor.itemCol; c < hardStop; c++) {
        const raw = cellStr(row[c]);
        const k = classifyHeader(raw);
        if (c === anchor.itemCol) {
          end = c;
          continue;
        }
        if (k === "tensu" || k === "ignore") {
          end = c;
          continue;
        }
        // 空列や別内容に当たったら終了（右隣台帳との隙間）
        break;
      }
      return end;
    }

    function rowBandEnd(anchor, colStart, colEnd) {
      // 下方向で、重なる列帯に次の品名見出しがあればそこまで
      let end = maxR;
      for (const a of anchors) {
        if (a.headerRow <= anchor.headerRow) continue;
        if (a.itemCol < colStart || a.itemCol > colEnd) continue;
        end = Math.min(end, a.headerRow);
      }
      // 品名列が連続空なら早めに切る（注意書きだけの行はスキップ）
      let emptyStreak = 0;
      let lastContent = anchor.headerRow;
      for (let r = anchor.headerRow + 1; r < end; r++) {
        const v = cellStr((matrix[r] || [])[anchor.itemCol]);
        if (!v || looksLikeNoteOrJunk(v)) {
          emptyStreak += 1;
          if (emptyStreak >= 3 && r > lastContent + 1) {
            end = Math.min(end, r);
            break;
          }
          continue;
        }
        emptyStreak = 0;
        lastContent = r;
      }
      return Math.max(anchor.headerRow + 1, end);
    }

    function extractMeta(headerRow, colStart, colEnd) {
      let groupName = "";
      let customerName = "";
      let customerId = null;
      const top0 = Math.max(0, headerRow - 4);
      for (let r = top0; r < headerRow; r++) {
        const row = matrix[r] || [];
        for (let c = colStart; c <= colEnd; c++) {
          const lab = classifyHeader(row[c]);
          const right = cellStr(row[c + 1]);
          if (lab === "group" && right && !classifyHeader(right)) groupName = right;
          if (lab === "customer" && right && !classifyHeader(right)) {
            customerName = right;
            const hit = customerIndex.get(normKey(right));
            if (hit) {
              customerName = hit.name;
              customerId = hit.id || hit.name;
            }
          }
        }
        // ラベル無しでもマスタ一致セルがあれば客先
        for (let c = colStart; c <= colEnd; c++) {
          const hit = customerIndex.get(normKey(row[c]));
          if (hit) {
            customerName = hit.name;
            customerId = hit.id || hit.name;
          }
        }
      }
      return { groupName, customerName, customerId };
    }

    function extractItems(headerRow, endRow, itemCol) {
      const items = [];
      const seen = new Set();
      for (let r = headerRow + 1; r < endRow; r++) {
        const v = cellStr((matrix[r] || [])[itemCol]);
        if (!v || looksLikeNoteOrJunk(v)) continue;
        const k = normKey(v);
        if (seen.has(k)) continue;
        if (customerIndex.has(k)) continue;
        seen.add(k);
        items.push(v);
      }
      return items;
    }

    const blocks = [];
    const used = new Set();
    for (const anchor of anchors) {
      // 点数があるアンカーを優先。無い場合も使う
      const colStart = Math.max(0, anchor.itemCol - 0); // 品名列を左端（上段ラベルも同帯）
      // グループ/客先が品名より左にある場合に備え、最大2列左まで広げる
      let left = colStart;
      for (let c = Math.max(0, anchor.itemCol - 3); c < anchor.itemCol; c++) {
        left = c;
        break;
      }
      // 実際はヘッダ行の左側にラベルが無いことが多いので、ブロック内容列は itemCol 起点
      const contentStart = anchor.itemCol;
      const colEnd = colBandEnd(anchor);
      const key = `${anchor.headerRow}:${contentStart}`;
      if (used.has(key)) continue;
      used.add(key);

      const endRow = rowBandEnd(anchor, contentStart, colEnd);
      const meta = extractMeta(anchor.headerRow, Math.max(0, contentStart - 3), colEnd);
      const itemNames = extractItems(anchor.headerRow, endRow, anchor.itemCol);
      const itemMatch = itemNames.map(name => ({
        name,
        matched: allItemKeys.has(normKey(name))
      }));
      const hdrRow = matrix[anchor.headerRow] || [];
      const fp = layoutFingerprintFromHeaderRow(hdrRow, contentStart, colEnd);

      blocks.push({
        startRow: Math.max(0, anchor.headerRow - 4),
        headerRow: anchor.headerRow,
        endRow,
        colStart: contentStart,
        colEnd,
        itemCol: anchor.itemCol,
        tensuCol: anchor.tensuCol,
        groupName: meta.groupName || "",
        customerName: meta.customerName || "",
        customerId: meta.customerId,
        customerMatched: !!(meta.customerId || (meta.customerName && customerIndex.has(normKey(meta.customerName)))),
        itemCount: itemNames.length,
        itemsMatched: itemMatch.filter(x => x.matched).length,
        itemsUnmatched: itemMatch.filter(x => !x.matched).length,
        itemDetails: itemMatch,
        layoutFingerprint: fp,
        headerKinds: fp
      });
    }

    // 列→行の順で安定ソート
    blocks.sort((a, b) => a.headerRow - b.headerRow || a.colStart - b.colStart);
    return blocks;
  }

  async function analyzeFiles(fileList, opts) {
    const XLSX = await loadXlsx();
    const customers = (opts && opts.customers) || [];
    const getItems = (opts && opts.getItemsForCustomer) || (() => []);
    const customerIndex = new Map();
    customers.forEach(c => {
      const k = normKey(c.name);
      if (k) customerIndex.set(k, c);
    });
    const allItemKeys = new Set();
    customers.forEach(c => {
      getItems(c.name).forEach(p => {
        const k = normKey(p.name);
        if (k) allItemKeys.add(k);
        if (p.code) allItemKeys.add(normKey(p.code));
      });
    });

    const files = [];
    let fileSeq = 0;
    for (const file of fileList) {
      fileSeq += 1;
      const fileAlias = `file_${fileSeq}`;
      const buf = await file.arrayBuffer();
      let wb;
      try {
        wb = XLSX.read(buf, { type: "array", cellDates: true });
      } catch (e) {
        files.push({ alias: fileAlias, error: "parse_failed", sheets: [] });
        continue;
      }
      const sheets = [];
      for (const sheetName of wb.SheetNames || []) {
        const sheet = wb.Sheets[sheetName];
        const matrix = sheetToMatrix(XLSX, sheet);
        const merges = (sheet["!merges"] || []).length;
        const nonEmptyRows = matrix.filter(r => r.some(c => c)).length;
        const maxCols = matrix.reduce((m, r) => Math.max(m, r.length), 0);

        const blocks = detectBlocks2D(matrix, customerIndex, allItemKeys);

        const vocabSafe = new Set();
        matrix.forEach(row => {
          (row || []).forEach(cell => {
            const k = classifyHeader(cell);
            if (!k) return;
            Object.entries(HEADER_HINTS).forEach(([kind, labels]) => {
              if (kind === "ignore" || kind === "group") {
                /* group label word is ok in safe vocab */
              }
              labels.forEach(label => {
                if (normKey(cell) === normKey(label)) vocabSafe.add(label);
              });
            });
          });
        });

        sheets.push({
          sheetIndex: sheets.length + 1,
          sheetAlias: `sheet_${sheets.length + 1}`,
          sheetName,
          rowCount: matrix.length,
          colCount: maxCols,
          nonEmptyRows,
          mergeCount: merges,
          headerCandidateCount: blocks.length,
          headerVocabSafe: [...vocabSafe].sort(),
          blocks,
          layoutFingerprints: [...new Set(blocks.map(b => b.layoutFingerprint))]
        });
      }
      files.push({
        alias: fileAlias,
        fileName: file.name || fileAlias,
        size: file.size || 0,
        sheets
      });
    }

    return summarize(files, customers.length);
  }

  function summarize(files, masterCustomerCount) {
    const layoutMap = new Map();
    let totalBlocks = 0;
    let custMatched = 0;
    let custUnmatched = 0;
    let itemMatched = 0;
    let itemUnmatched = 0;
    const headerVocabSafe = new Set();
    let parseErrors = 0;

    files.forEach(f => {
      if (f.error) parseErrors += 1;
      (f.sheets || []).forEach(sh => {
        (sh.headerVocabSafe || []).forEach(v => headerVocabSafe.add(v));
        (sh.blocks || []).forEach(b => {
          totalBlocks += 1;
          if (b.customerMatched) custMatched += 1;
          else custUnmatched += 1;
          itemMatched += b.itemsMatched || 0;
          itemUnmatched += b.itemsUnmatched || 0;
          const fp = b.layoutFingerprint || "unknown";
          layoutMap.set(fp, (layoutMap.get(fp) || 0) + 1);
        });
      });
    });

    const layouts = [...layoutMap.entries()]
      .map(([fingerprint, count]) => ({ fingerprint, count }))
      .sort((a, b) => b.count - a.count);

    return {
      analyzedAt: new Date().toISOString(),
      analyzer: ANALYZER,
      library: "SheetJS Community (CDN script only; workbook stays in-memory)",
      masterCustomerCount,
      files,
      totals: {
        fileCount: files.length,
        sheetCount: files.reduce((n, f) => n + (f.sheets || []).length, 0),
        blockCount: totalBlocks,
        layoutTypeCount: layouts.length,
        customerMatched: custMatched,
        customerUnmatched: custUnmatched,
        itemCellMatched: itemMatched,
        itemCellUnmatched: itemUnmatched,
        parseErrors
      },
      layouts,
      headerVocabSafe: [...headerVocabSafe].sort()
    };
  }

  function buildAnonymousReport(result) {
    if (!result) return "";
    const t = result.totals || {};
    const lines = [];
    lines.push("NEXUS_LEDGER_EXCEL_ANON_REPORT v2");
    lines.push(`analyzedAt: ${result.analyzedAt}`);
    lines.push(`analyzer: ${result.analyzer}`);
    lines.push(`library: ${result.library}`);
    lines.push("---");
    lines.push(`files: ${t.fileCount}`);
    lines.push(`sheets: ${t.sheetCount}`);
    lines.push(`customerBlocks: ${t.blockCount}`);
    lines.push(`layoutTypes: ${t.layoutTypeCount}`);
    lines.push(`parseErrors: ${t.parseErrors}`);
    lines.push(`masterCustomersAvailable: ${result.masterCustomerCount}`);
    lines.push(`customerBlocksMatched: ${t.customerMatched}`);
    lines.push(`customerBlocksUnmatched: ${t.customerUnmatched}`);
    lines.push(`itemCellsMatched: ${t.itemCellMatched}`);
    lines.push(`itemCellsUnmatched: ${t.itemCellUnmatched}`);
    lines.push("--- layouts (column-label sequence fingerprint -> count) ---");
    (result.layouts || []).forEach((L, i) => {
      lines.push(`L${i + 1}: count=${L.count} fp=${L.fingerprint}`);
    });
    lines.push("--- headerVocabSafe (known column labels only) ---");
    lines.push((result.headerVocabSafe || []).join(", ") || "(none)");
    lines.push("--- per file (aliases only) ---");
    (result.files || []).forEach(f => {
      lines.push(`${f.alias}: sheets=${(f.sheets || []).length}${f.error ? " ERROR=" + f.error : ""}`);
      (f.sheets || []).forEach(sh => {
        const cols = (sh.blocks || []).map(b => `${b.colStart}-${b.colEnd}@r${b.headerRow}`);
        lines.push(
          `  ${sh.sheetAlias}: rows=${sh.rowCount} cols=${sh.colCount} merges=${sh.mergeCount} blocks=${(sh.blocks || []).length} bands=${cols.join("|") || "-"}`
        );
      });
    });
    lines.push("---");
    lines.push("NOTE: Real customer/item/group/file names are omitted by design.");
    return lines.join("\n");
  }

  global.LedgerExcelAnalyze = {
    loadXlsx,
    analyzeFiles,
    buildAnonymousReport,
    detectBlocks2D,
    normKey
  };
})(typeof window !== "undefined" ? window : globalThis);
