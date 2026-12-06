/**
 * Excel 台帳の端末内構造解析（Phase 2a 前段）
 * - テンプレート保存はしない
 * - マスタは参照のみ（書込なし）
 * - 匿名レポートに実名・実ファイル名を載せない
 */
(function (global) {
  const XLSX_CDN = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
  const HEADER_HINTS = {
    customer: ["客先", "得意先", "店舗", "届け先", "納品先", "取引先"],
    item: ["品名", "品目", "商品名", "品番名"],
    tensu: ["点数", "数量", "数"],
    ignore: ["洗い", "仕上げ", "包装", "単価", "金額", "備考"]
  };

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
    for (const h of HEADER_HINTS.ignore) if (t.includes(normKey(h))) return "ignore";
    for (const h of HEADER_HINTS.tensu) if (t === normKey(h) || t.includes(normKey(h))) return "tensu";
    for (const h of HEADER_HINTS.item) if (t.includes(normKey(h))) return "item";
    for (const h of HEADER_HINTS.customer) if (t.includes(normKey(h))) return "customer";
    return null;
  }

  function headerRowSignature(row) {
    const kinds = [];
    const vocab = [];
    (row || []).forEach(cell => {
      const k = classifyHeader(cell);
      if (k) kinds.push(k);
      const t = String(cell || "").trim();
      if (t && t.length <= 12) vocab.push(t);
    });
    return {
      kinds: kinds.slice().sort().join("+") || "none",
      vocab: [...new Set(vocab)].sort()
    };
  }

  function layoutFingerprint(sigKinds, approxCols, medianItems) {
    return `k:${sigKinds}|c:${approxCols}|m:${medianItems || 0}`;
  }

  function findCustomerHits(row, customerIndex) {
    const hits = [];
    (row || []).forEach((cell, col) => {
      const key = normKey(cell);
      if (!key || key.length < 2) return;
      const hit = customerIndex.get(key);
      if (hit) hits.push({ col, name: hit.name, id: hit.id || hit.name });
    });
    return hits;
  }

  /**
   * @param {object} opts
   * @param {Array<{name:string,id?:string}>} opts.customers
   * @param {function(string): Array<{name:string,code?:string}>} opts.getItemsForCustomer
   */
  async function analyzeFiles(fileList, opts) {
    const XLSX = await loadXlsx();
    const customers = (opts && opts.customers) || [];
    const getItems = (opts && opts.getItemsForCustomer) || (() => []);
    const customerIndex = new Map();
    customers.forEach(c => {
      const k = normKey(c.name);
      if (k) customerIndex.set(k, c);
    });
    // 全品目索引（客先横断・厳密一致用）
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
        files.push({
          alias: fileAlias,
          error: "parse_failed",
          sheets: []
        });
        continue;
      }
      const sheets = [];
      for (const sheetName of wb.SheetNames || []) {
        const sheet = wb.Sheets[sheetName];
        const matrix = sheetToMatrix(XLSX, sheet);
        const merges = (sheet["!merges"] || []).length;
        const nonEmptyRows = matrix.filter(r => r.some(c => c)).length;
        const maxCols = matrix.reduce((m, r) => Math.max(m, r.length), 0);

        // ヘッダ行候補
        const headerCandidates = [];
        matrix.forEach((row, ri) => {
          const sig = headerRowSignature(row);
          if (sig.kinds.includes("item") || sig.kinds.includes("tensu") || sig.kinds.includes("customer")) {
            headerCandidates.push({ row: ri, ...sig });
          }
        });

        // 客先ヒット行 → ブロック候補
        const blockStarts = [];
        matrix.forEach((row, ri) => {
          const hits = findCustomerHits(row, customerIndex);
          if (hits.length) {
            blockStarts.push({
              row: ri,
              customers: hits.map(h => ({ name: h.name, id: h.id, col: h.col }))
            });
          }
        });
        // マスタに無いが「客先」ラベル右隣の値も候補（要確認）
        matrix.forEach((row, ri) => {
          row.forEach((cell, ci) => {
            if (classifyHeader(cell) !== "customer") return;
            const next = cellStr(row[ci + 1]);
            if (!next) return;
            const key = normKey(next);
            if (customerIndex.has(key)) return;
            if (blockStarts.some(b => b.row === ri)) return;
            blockStarts.push({
              row: ri,
              customers: [{ name: next, id: null, col: ci + 1, unmatched: true }]
            });
          });
        });
        blockStarts.sort((a, b) => a.row - b.row);

        // ブロック範囲（次の開始まで）
        const blocks = blockStarts.map((b, i) => {
          const end = i + 1 < blockStarts.length ? blockStarts[i + 1].row : matrix.length;
          const slice = matrix.slice(b.row, end);
          // 品名らしき列: ヘッダに item がある列、または左寄りでマスタ品目ヒットが多い列
          let itemCol = -1;
          const hdr = headerCandidates.find(h => h.row >= b.row && h.row < end) || headerCandidates[0];
          if (hdr) {
            const row = matrix[hdr.row] || [];
            row.forEach((cell, ci) => {
              if (classifyHeader(cell) === "item") itemCol = ci;
            });
          }
          const itemNames = [];
          if (itemCol >= 0) {
            for (let r = b.row + 1; r < end; r++) {
              const v = cellStr((matrix[r] || [])[itemCol]);
              if (!v) continue;
              if (classifyHeader(v)) continue;
              itemNames.push(v);
            }
          } else {
            // フォールバック: ブロック内で品目マスタに当たるセルを収集
            slice.forEach(row => {
              row.forEach(cell => {
                const k = normKey(cell);
                if (k && allItemKeys.has(k) && !customerIndex.has(k)) itemNames.push(cell);
              });
            });
          }
          const uniqItems = [];
          const seen = new Set();
          itemNames.forEach(n => {
            const k = normKey(n);
            if (!k || seen.has(k)) return;
            seen.add(k);
            uniqItems.push(n);
          });

          const cust = b.customers[0] || { name: "", id: null, unmatched: true };
          const itemMatch = uniqItems.map(name => {
            const k = normKey(name);
            const ok = allItemKeys.has(k);
            return { name, matched: ok };
          });

          const sig = hdr ? hdr.kinds : "none";
          const fp = layoutFingerprint(sig, maxCols, uniqItems.length);

          return {
            startRow: b.row,
            endRow: end,
            customerName: cust.name,
            customerId: cust.id,
            customerMatched: !!(cust.id || customerIndex.has(normKey(cust.name))),
            itemCount: uniqItems.length,
            itemsMatched: itemMatch.filter(x => x.matched).length,
            itemsUnmatched: itemMatch.filter(x => !x.matched).length,
            itemDetails: itemMatch,
            layoutFingerprint: fp,
            headerKinds: sig
          };
        });

        const vocabRaw = new Set();
        const vocabSafe = new Set();
        headerCandidates.forEach(h => {
          (h.vocab || []).forEach(v => vocabRaw.add(v));
        });
        // 匿名用: 既知の列ラベル語だけ（客先名・グループ名を落とす）
        Object.values(HEADER_HINTS).flat().forEach(label => {
          const hit = [...vocabRaw].some(v => normKey(v) === normKey(label) || normKey(v).includes(normKey(label)));
          if (hit) vocabSafe.add(label);
        });

        sheets.push({
          sheetIndex: sheets.length + 1,
          sheetAlias: `sheet_${sheets.length + 1}`,
          // 実シート名は画面用に保持（匿名レポートには出さない）
          sheetName,
          rowCount: matrix.length,
          colCount: maxCols,
          nonEmptyRows,
          mergeCount: merges,
          headerCandidateCount: headerCandidates.length,
          headerVocab: [...vocabRaw].sort(),
          headerVocabSafe: [...vocabSafe].sort(),
          blocks,
          layoutFingerprints: [...new Set(blocks.map(b => b.layoutFingerprint))]
        });
      }
      files.push({
        alias: fileAlias,
        // 実ファイル名は画面用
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
      analyzer: "ledger-excel-analyze/v1",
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

  /** 外部共有用。実名・実ファイル名・グループ固有名を含めない */
  function buildAnonymousReport(result) {
    if (!result) return "";
    const t = result.totals || {};
    const lines = [];
    lines.push("NEXUS_LEDGER_EXCEL_ANON_REPORT v1");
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
    lines.push("--- layouts (fingerprint -> count) ---");
    (result.layouts || []).forEach((L, i) => {
      lines.push(`L${i + 1}: count=${L.count} fp=${L.fingerprint}`);
    });
    lines.push("--- headerVocabSafe (known column labels only) ---");
    lines.push((result.headerVocabSafe || []).join(", ") || "(none)");
    lines.push("--- per file (aliases only) ---");
    (result.files || []).forEach(f => {
      lines.push(`${f.alias}: sheets=${(f.sheets || []).length}${f.error ? " ERROR=" + f.error : ""}`);
      (f.sheets || []).forEach(sh => {
        lines.push(
          `  ${sh.sheetAlias}: rows=${sh.rowCount} cols=${sh.colCount} merges=${sh.mergeCount} blocks=${(sh.blocks || []).length} layouts=${(sh.layoutFingerprints || []).length}`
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
    normKey
  };
})(typeof window !== "undefined" ? window : globalThis);
