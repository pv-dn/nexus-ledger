/**
 * Excel 台帳の端末内構造解析（Phase 2a 前段）
 * v3: 結合セル親値展開 / 空白台帳区別 / 点数必須 / 品目照合の二層化
 * - テンプレート保存はしない / マスタは参照のみ / 推測マッチ禁止
 * - 匿名レポートに実名・実ファイル名を載せない
 */
(function (global) {
  const XLSX_CDN = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
  const HEADER_HINTS = {
    group: ["グループ", "ｸﾞﾙｰﾌﾟ"],
    customer: ["客先", "得意先", "店舗", "届け先", "納品先", "取引先"],
    item: ["品名", "品目", "商品名"],
    tensu: ["点数", "数量", "点", "枚数", "個数", "入数", "点数欄"],
    ignore: ["洗い", "仕上げ", "包装", "単価", "金額", "備考"]
  };
  const NOTE_PREFIX = /^(※|＊|\*|注意|備考|合計|小計|以上|以下|空欄|予備)/;
  const ANALYZER = "ledger-excel-analyze/v4-diag";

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

  /** 値の文字種プロファイル（実テキストは出さない） */
  function scriptProfile(s) {
    const t = String(s || "");
    let kanji = 0, hira = 0, kata = 0, ascii = 0, digit = 0, other = 0, space = 0;
    for (const ch of t) {
      const cp = ch.codePointAt(0);
      if (ch === " " || ch === "\u3000" || ch === "\n" || ch === "\r" || ch === "\t") space += 1;
      else if (cp >= 0x30 && cp <= 0x39) digit += 1;
      else if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) ascii += 1;
      else if (cp >= 0x3040 && cp <= 0x309f) hira += 1;
      else if (cp >= 0x30a0 && cp <= 0x30ff) kata += 1;
      else if (cp >= 0x4e00 && cp <= 0x9fff) kanji += 1;
      else other += 1;
    }
    return { len: t.length, kanji, hira, kata, ascii, digit, other, space, nfkcChanged: t.normalize("NFKC") !== t };
  }

  function mergeKey(m) {
    return `R${m.s.r}C${m.s.c}:R${m.e.r}C${m.e.c}`;
  }

  /** 結合範囲の親セル値を子セルへ展開した行列＋セル種別を返す */
  function sheetToMatrix(XLSX, sheet) {
    const ref = sheet["!ref"];
    if (!ref) return { matrix: [], types: [], formulas: [], mergeFlags: [], merges: [], sheetKeys: [] };
    const range = XLSX.utils.decode_range(ref);
    const matrix = [];
    const types = [];
    const formulas = [];
    const mergeFlags = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row = [];
      const trow = [];
      const frow = [];
      const mrow = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = sheet[addr];
        row.push(cellStr(cell && (cell.w != null ? cell.w : cell.v)));
        trow.push(cell ? (cell.t || "?") : "z");
        frow.push(!!(cell && cell.f));
        mrow.push("");
      }
      matrix.push(row);
      types.push(trow);
      formulas.push(frow);
      mergeFlags.push(mrow);
    }
    const merges = sheet["!merges"] || [];
    merges.forEach(m => {
      const sr = m.s.r - range.s.r;
      const sc = m.s.c - range.s.c;
      const er = m.e.r - range.s.r;
      const ec = m.e.c - range.s.c;
      if (sr < 0 || sc < 0) return;
      const parent = cellStr((matrix[sr] || [])[sc]);
      const key = mergeKey({ s: { r: m.s.r, c: m.s.c }, e: { r: m.e.r, c: m.e.c } });
      for (let r = sr; r <= er && r < matrix.length; r++) {
        for (let c = sc; c <= ec; c++) {
          mergeFlags[r] = mergeFlags[r] || [];
          mergeFlags[r][c] = r === sr && c === sc ? `parent:${key}` : `child:${key}`;
          if (!(matrix[r] || [])[c] && parent) {
            matrix[r] = matrix[r] || [];
            matrix[r][c] = parent;
            if (types[r]) types[r][c] = types[sr][sc];
          }
        }
      }
    });
    const sheetKeys = Object.keys(sheet).filter(k => k.startsWith("!")).sort();
    return { matrix, types, formulas, mergeFlags, merges, sheetKeys, rangeOrigin: { r: range.s.r, c: range.s.c } };
  }

  function classifyHeader(text) {
    const t = normKey(text);
    if (!t) return null;
    for (const h of HEADER_HINTS.ignore) if (t === normKey(h) || t.startsWith(normKey(h))) return "ignore";
    for (const h of HEADER_HINTS.tensu) {
      const hk = normKey(h);
      if (hk.length <= 1) { if (t === hk) return "tensu"; }
      else if (t === hk || t.startsWith(hk)) return "tensu";
    }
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
    if (!t) return false;
    return HEADER_HINTS.tensu.some(h => {
      const hk = normKey(h);
      if (hk.length <= 1) return t === hk;
      return t === hk || t.startsWith(hk);
    });
  }

  function looksLikeNoteOrJunk(text) {
    const s = String(text || "").trim();
    if (!s) return true;
    if (NOTE_PREFIX.test(s)) return true;
    if (s.length > 40) return true;
    if (classifyHeader(s)) return true;
    return false;
  }

  function layoutFingerprintFromHeaderRow(row, colStart, colEnd) {
    const kinds = [];
    for (let c = colStart; c <= colEnd; c++) {
      const k = classifyHeader(cellStr((row || [])[c]));
      if (!k) {
        if (kinds.length) break;
        continue;
      }
      if (k === "item" || k === "tensu" || k === "ignore") kinds.push(k);
      else if (kinds.length) break;
    }
    return kinds.join(">") || "unknown";
  }

  /**
   * 点数列: 同一行の右方、および見出し行±1（結合ヘッダ）を探索
   */
  function findTensuCol(matrix, headerRow, itemCol, hardStop) {
    const scanRow = (r) => {
      if (r < 0 || r >= matrix.length) return -1;
      const row = matrix[r] || [];
      for (let c = itemCol + 1; c < Math.min(hardStop, row.length, itemCol + 8); c++) {
        if (isTensuHeaderCell(row[c])) return c;
      }
      return -1;
    };
    let col = scanRow(headerRow);
    if (col >= 0) return col;
    col = scanRow(headerRow - 1);
    if (col >= 0) return col;
    col = scanRow(headerRow + 1);
    return col;
  }

  function detectBlocks2D(matrix, customerIndex, allItemKeys, getItemsForCustomer, aux) {
    const types = (aux && aux.types) || [];
    const formulas = (aux && aux.formulas) || [];
    const mergeFlags = (aux && aux.mergeFlags) || [];
    const merges = (aux && aux.merges) || [];
    const maxR = matrix.length;
    const maxC = matrix.reduce((m, r) => Math.max(m, (r || []).length), 0);

    function mergesOverlapping(r0, r1, c0, c1) {
      return merges
        .filter(m => !(m.e.r < r0 || m.s.r > r1 || m.e.c < c0 || m.s.c > c1))
        .map(mergeKey);
    }

    function scanMetaDiag(top0, headerRow, metaColStart, metaColEnd) {
      let empty = 0, label = 0, masterHit = 0, other = 0, formula = 0, mergeParent = 0, mergeChild = 0;
      const otherProfiles = [];
      for (let r = top0; r < headerRow; r++) {
        for (let c = metaColStart; c <= metaColEnd; c++) {
          const v = cellStr((matrix[r] || [])[c]);
          const mf = ((mergeFlags[r] || [])[c]) || "";
          if (mf.startsWith("parent:")) mergeParent += 1;
          if (mf.startsWith("child:")) mergeChild += 1;
          if ((formulas[r] || [])[c]) formula += 1;
          if (!v) { empty += 1; continue; }
          const lab = classifyHeader(v);
          if (lab) { label += 1; continue; }
          if (customerIndex.has(normKey(v))) { masterHit += 1; continue; }
          other += 1;
          if (otherProfiles.length < 8) otherProfiles.push(scriptProfile(v));
        }
      }
      return { empty, label, masterHit, other, formula, mergeParent, mergeChild, otherProfiles };
    }

    const anchors = [];
    for (let r = 0; r < maxR; r++) {
      const row = matrix[r] || [];
      for (let c = 0; c < row.length; c++) {
        if (!isItemHeaderCell(row[c])) continue;
        anchors.push({ headerRow: r, itemCol: c });
      }
    }
    anchors.sort((a, b) => a.headerRow - b.headerRow || a.itemCol - b.itemCol);

    function nextItemColSameRow(anchor) {
      const same = anchors
        .filter(a => a.headerRow === anchor.headerRow && a.itemCol > anchor.itemCol)
        .sort((a, b) => a.itemCol - b.itemCol);
      return same.length ? same[0].itemCol : maxC;
    }

    function prevBandEnd(anchor) {
      const left = anchors
        .filter(a => a.headerRow === anchor.headerRow && a.itemCol < anchor.itemCol)
        .sort((a, b) => b.itemCol - a.itemCol);
      if (!left.length) return -1;
      const prev = left[0];
      return colBandEnd(prev);
    }

    function colBandEnd(anchor) {
      const hardStop = nextItemColSameRow(anchor);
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
        // 結合展開後も空のままなら帯の隙間 → 終了
        if (!raw) break;
        // 見出し以外の文字列は帯に含めない
        break;
      }
      // 点数だけ別行にある場合でも最低限 item+1 までを候補に
      const tensuGuess = findTensuCol(matrix, anchor.headerRow, anchor.itemCol, hardStop);
      if (tensuGuess > end) end = tensuGuess;
      return end;
    }

    function rowBandEnd(anchor, colStart, colEnd) {
      let end = maxR;
      for (const a of anchors) {
        if (a.headerRow <= anchor.headerRow) continue;
        if (a.itemCol < colStart || a.itemCol > colEnd) continue;
        end = Math.min(end, a.headerRow);
      }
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

    /** 同じ列帯の直前品名見出しより下だけをメタ探索（上の台帳の客先を盗まない） */
    function metaTopRow(anchor, colStart, colEnd) {
      let top = Math.max(0, anchor.headerRow - 8);
      for (const a of anchors) {
        if (a.headerRow >= anchor.headerRow) continue;
        if (a.itemCol < colStart || a.itemCol > colEnd) continue;
        top = Math.max(top, a.headerRow + 1);
      }
      return top;
    }

    /**
     * 客先名: 推測マッチ禁止。ラベル隣接 or マスタ完全一致のみ。
     * 結合は matrix 展開済み前提。左右帯は隣台帳の右端〜自品名列。
     */
    function extractMeta(headerRow, metaColStart, metaColEnd, top0) {
      let groupName = "";
      let customerName = "";
      let customerNameRaw = "";
      let customerId = null;
      let customerSource = "";
      top0 = Math.max(0, top0);

      const tryAssignMaster = (text, source) => {
        const hit = customerIndex.get(normKey(text));
        if (!hit) return false;
        customerName = hit.name;
        customerId = hit.id || hit.name;
        customerNameRaw = text;
        customerSource = source;
        return true;
      };

      // 1) ラベル付き（客先/店舗/届け先 など）の右隣・下隣
      for (let r = top0; r < headerRow; r++) {
        const row = matrix[r] || [];
        for (let c = metaColStart; c <= metaColEnd; c++) {
          const lab = classifyHeader(row[c]);
          if (lab === "group") {
            const right = cellStr(row[c + 1]);
            const below = cellStr((matrix[r + 1] || [])[c]);
            if (right && !classifyHeader(right)) groupName = right;
            else if (below && !classifyHeader(below) && r + 1 < headerRow) groupName = below;
          }
          if (lab === "customer") {
            const candidates = [
              cellStr(row[c + 1]),
              cellStr(row[c]),
              cellStr((matrix[r + 1] || [])[c]),
              cellStr((matrix[r + 1] || [])[c + 1])
            ];
            // ラベルセル自体が「客先〇〇」ではない前提。右隣優先
            for (const cand of candidates) {
              if (!cand || classifyHeader(cand) === "customer") continue;
              if (looksLikeNoteOrJunk(cand) && cand.length < 2) continue;
              if (classifyHeader(cand)) continue;
              customerNameRaw = cand;
              customerSource = "label";
              tryAssignMaster(cand, "label+master");
              break;
            }
          }
        }
      }

      // 2) 帯内のマスタ完全一致（ラベル無し結合セルなど）— 部分一致や類似はしない
      if (!customerId) {
        for (let r = top0; r < headerRow; r++) {
          const row = matrix[r] || [];
          for (let c = metaColStart; c <= metaColEnd; c++) {
            const v = cellStr(row[c]);
            if (!v || classifyHeader(v) || looksLikeNoteOrJunk(v)) continue;
            if (tryAssignMaster(v, "master-exact")) break;
          }
          if (customerId) break;
        }
      }

      // 3) ラベル由来の生テキストはあるがマスタ不一致 → 名前は保持、不一致扱い
      if (!customerId && customerNameRaw) {
        customerName = "";
      }

      return { groupName, customerName, customerNameRaw, customerId, customerSource };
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

    function classifyBlockKind(meta, itemCount, tensuCol) {
      const hasCust = !!(meta.customerId || meta.customerNameRaw);
      if (!hasCust && itemCount === 0) return "blankSpare";
      if (!meta.customerId && itemCount > 0) return "customerUnknown";
      if (meta.customerId && itemCount === 0) return "customerEmpty";
      if (tensuCol < 0) return "tensuMissing";
      if (meta.customerId) return "ok";
      return "customerUnknown";
    }

    const blocks = [];
    const used = new Set();
    for (const anchor of anchors) {
      const hardStop = nextItemColSameRow(anchor);
      const contentStart = anchor.itemCol;
      const colEnd = colBandEnd(anchor);
      const tensuCol = findTensuCol(matrix, anchor.headerRow, anchor.itemCol, hardStop);
      const key = `${anchor.headerRow}:${contentStart}`;
      if (used.has(key)) continue;
      used.add(key);

      const prevEnd = prevBandEnd(anchor);
      const metaColStart = prevEnd >= 0 ? prevEnd + 1 : Math.max(0, contentStart - 5);
      const metaColEnd = Math.max(colEnd, contentStart);

      const endRow = rowBandEnd(anchor, contentStart, colEnd);
      const top0 = metaTopRow(anchor, contentStart, colEnd);
      const meta = extractMeta(anchor.headerRow, metaColStart, metaColEnd, top0);
      const itemNames = extractItems(anchor.headerRow, endRow, anchor.itemCol);

      const customerItemKeys = new Set();
      if (meta.customerId || meta.customerName) {
        const list = getItemsForCustomer(meta.customerName || meta.customerId) || [];
        list.forEach(p => {
          const k = normKey(p.name);
          if (k) customerItemKeys.add(k);
          if (p.code) customerItemKeys.add(normKey(p.code));
        });
      }

      const itemMatch = itemNames.map(name => {
        const k = normKey(name);
        const globalMatched = allItemKeys.has(k);
        const customerMatched = meta.customerId ? customerItemKeys.has(k) : false;
        return {
          name,
          globalMatched,
          customerMatched,
          // 後方互換: 客先確定時は客先品目、未確定時は全体一致を matched にしない
          matched: meta.customerId ? customerMatched : false
        };
      });

      const hdrRow = matrix[anchor.headerRow] || [];
      let fp = layoutFingerprintFromHeaderRow(hdrRow, contentStart, colEnd);
      if (tensuCol >= 0 && !fp.split(">").includes("tensu")) {
        // 点数が見出し指紋に無いが検出できた → item>tensu を補完
        const parts = fp.split(">").filter(Boolean);
        if (parts[0] === "item") parts.splice(1, 0, "tensu");
        else parts.unshift("item", "tensu");
        fp = parts.join(">");
      }

      const kind = classifyBlockKind(meta, itemNames.length, tensuCol);
      const customerMatched = !!meta.customerId;
      const tensuMissing = tensuCol < 0;
      const itemsMatchedCustomer = itemMatch.filter(x => x.customerMatched).length;
      const itemsMatchedGlobal = itemMatch.filter(x => x.globalMatched).length;
      const itemsUnmatched = itemMatch.filter(x => !x.matched).length;
      const itemsFullyMatchedCustomer = customerMatched && itemNames.length > 0 && itemsMatchedCustomer === itemNames.length;

      let registrationStatus = "notRegistrable";
      let registrationReason = "";
      if (kind === "blankSpare") {
        registrationStatus = "blankSpare";
        registrationReason = "blank_spare";
      } else if (!customerMatched) {
        registrationStatus = "notRegistrable";
        registrationReason = meta.customerNameRaw ? "customer_raw_master_mismatch" : "customer_not_found";
      } else if (tensuMissing) {
        registrationStatus = "notRegistrable";
        registrationReason = "tensu_missing";
      } else if (itemNames.length === 0) {
        registrationStatus = "notRegistrable";
        registrationReason = "no_items";
      } else if (!itemsFullyMatchedCustomer) {
        registrationStatus = "needsReview";
        registrationReason = "customer_items_incomplete";
      } else {
        registrationStatus = "autoRegistrable";
        registrationReason = "all_checks_ok";
      }
      const registrable = registrationStatus === "autoRegistrable";

      const metaDiag = scanMetaDiag(top0, anchor.headerRow, metaColStart, metaColEnd);
      let customerFailReason = "ok";
      if (customerMatched) customerFailReason = "ok";
      else if (kind === "blankSpare") customerFailReason = "blank_spare";
      else if (meta.customerNameRaw) customerFailReason = "text_found_but_master_mismatch";
      else if (metaDiag.other > 0) customerFailReason = "meta_has_nonempty_but_no_master_hit";
      else if (metaDiag.label > 0 && metaDiag.other === 0) customerFailReason = "meta_labels_only_no_value";
      else if (metaDiag.empty > 0 && metaDiag.label === 0 && metaDiag.other === 0) customerFailReason = "meta_band_all_empty";
      else customerFailReason = "customer_not_resolved";

      let tensuFailReason = "ok";
      if (!tensuMissing) tensuFailReason = "ok";
      else {
        const row = matrix[anchor.headerRow] || [];
        const rightKinds = [];
        for (let c = contentStart + 1; c < Math.min(hardStop, contentStart + 8); c++) {
          const v = cellStr(row[c]);
          if (!v) rightKinds.push("empty");
          else rightKinds.push(classifyHeader(v) || "other");
        }
        if (rightKinds.every(k => k === "empty")) tensuFailReason = "right_of_item_all_empty";
        else if (rightKinds.includes("other")) tensuFailReason = "right_has_unclassified_text";
        else tensuFailReason = "right_has_labels_but_no_tensu";
      }

      const headerCellTypes = [];
      for (let c = contentStart; c <= colEnd; c++) {
        headerCellTypes.push((types[anchor.headerRow] || [])[c] || "z");
      }

      blocks.push({
        startRow: top0,
        headerRow: anchor.headerRow,
        endRow,
        colStart: contentStart,
        colEnd,
        metaColStart,
        metaColEnd,
        metaTopRow: top0,
        itemCol: anchor.itemCol,
        tensuCol,
        tensuMissing,
        groupName: meta.groupName || "",
        customerName: customerMatched ? meta.customerName : "",
        customerNameRaw: meta.customerNameRaw || "",
        customerId: meta.customerId,
        customerMatched,
        customerSource: meta.customerSource || "",
        blockKind: kind,
        registrable,
        registrationStatus,
        registrationReason,
        customerFailReason,
        tensuFailReason,
        itemCount: itemNames.length,
        itemsMatched: itemMatch.filter(x => x.matched).length,
        itemsUnmatched,
        itemsMatchedGlobal,
        itemsMatchedCustomer,
        itemsFullyMatchedCustomer,
        itemDetails: itemMatch,
        layoutFingerprint: fp,
        headerKinds: fp,
        diag: {
          meta: metaDiag,
          mergesInMeta: mergesOverlapping(top0, Math.max(top0, anchor.headerRow - 1), metaColStart, metaColEnd),
          mergesInHeader: mergesOverlapping(anchor.headerRow, anchor.headerRow, contentStart, Math.max(colEnd, contentStart + 6)),
          headerCellTypes,
          sameRowLedgerCount: anchors.filter(a => a.headerRow === anchor.headerRow).length
        }
      });
    }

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
        const parsed = sheetToMatrix(XLSX, sheet);
        const { matrix, types, formulas, mergeFlags, merges, sheetKeys } = parsed;
        const mergeCount = (merges || []).length;
        const nonEmptyRows = matrix.filter(r => r.some(c => c)).length;
        const maxCols = matrix.reduce((m, r) => Math.max(m, r.length), 0);
        const formulaCellCount = formulas.reduce((n, row) => n + row.filter(Boolean).length, 0);
        const maybeDrawings = sheetKeys.some(k => /draw|image|vml|shape/i.test(k));

        const blocks = detectBlocks2D(matrix, customerIndex, allItemKeys, getItems, {
          types, formulas, mergeFlags, merges
        });

        const vocabSafe = new Set();
        matrix.forEach(row => {
          (row || []).forEach(cell => {
            if (!classifyHeader(cell)) return;
            Object.entries(HEADER_HINTS).forEach(([, labels]) => {
              labels.forEach(label => {
                if (normKey(cell) === normKey(label) || normKey(cell).startsWith(normKey(label))) {
                  vocabSafe.add(label);
                }
              });
            });
          });
        });

        // 横方向の同時台帳数（列数固定しない設計の健全性チェック）
        const sameRowCounts = {};
        blocks.forEach(b => {
          const k = String(b.headerRow);
          sameRowCounts[k] = (sameRowCounts[k] || 0) + 1;
        });
        const maxLedgersPerRow = Object.values(sameRowCounts).reduce((a, b) => Math.max(a, b), 0);

        sheets.push({
          sheetIndex: sheets.length + 1,
          sheetAlias: `sheet_${sheets.length + 1}`,
          sheetName,
          rowCount: matrix.length,
          colCount: maxCols,
          nonEmptyRows,
          mergeCount,
          formulaCellCount,
          sheetMetaKeys: sheetKeys,
          maybeDrawingsOrShapes: maybeDrawings,
          maxLedgersPerRow,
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
    let custUnknown = 0;
    let custNameFoundUnmatched = 0;
    let blankSpare = 0;
    let tensuMissing = 0;
    let registrable = 0;
    let needsReview = 0;
    let notRegistrable = 0;
    const customerFailReasons = {};
    const tensuFailReasons = {};
    let itemMatchedCustomer = 0;
    let itemMatchedGlobal = 0;
    let itemMatchedGlobalOnly = 0;
    let itemUnmatched = 0;
    const headerVocabSafe = new Set();
    let parseErrors = 0;

    files.forEach(f => {
      if (f.error) parseErrors += 1;
      (f.sheets || []).forEach(sh => {
        (sh.headerVocabSafe || []).forEach(v => headerVocabSafe.add(v));
        (sh.blocks || []).forEach(b => {
          totalBlocks += 1;
          if (b.blockKind === "blankSpare") blankSpare += 1;
          else if (b.customerMatched) custMatched += 1;
          else {
            custUnknown += 1;
            if (b.customerNameRaw) custNameFoundUnmatched += 1;
          }
          if (b.tensuMissing) tensuMissing += 1;
          if (b.registrationStatus === "autoRegistrable") registrable += 1;
          else if (b.registrationStatus === "needsReview") needsReview += 1;
          else if (b.registrationStatus !== "blankSpare") notRegistrable += 1;
          if (b.customerFailReason) {
            customerFailReasons[b.customerFailReason] = (customerFailReasons[b.customerFailReason] || 0) + 1;
          }
          if (b.tensuFailReason) {
            tensuFailReasons[b.tensuFailReason] = (tensuFailReasons[b.tensuFailReason] || 0) + 1;
          }
          itemMatchedCustomer += b.itemsMatchedCustomer || 0;
          itemMatchedGlobal += b.itemsMatchedGlobal || 0;
          (b.itemDetails || []).forEach(d => {
            if (d.globalMatched && !d.customerMatched) itemMatchedGlobalOnly += 1;
          });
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
        customerUnknown: custUnknown,
        customerNameFoundButUnmatched: custNameFoundUnmatched,
        customerUnmatched: custUnknown, // 互換
        blankSpareCount: blankSpare,
        tensuMissingCount: tensuMissing,
        registrableCount: registrable,
        autoRegistrableCount: registrable,
        needsReviewCount: needsReview,
        notRegistrableCount: notRegistrable,
        customerFailReasons,
        tensuFailReasons,
        itemCellMatched: itemMatchedCustomer,
        itemCellMatchedGlobal: itemMatchedGlobal,
        itemCellMatchedGlobalOnly: itemMatchedGlobalOnly,
        itemCellMatchedCustomer: itemMatchedCustomer,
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
    lines.push("NEXUS_LEDGER_EXCEL_ANON_REPORT v3");
    lines.push(`analyzedAt: ${result.analyzedAt}`);
    lines.push(`analyzer: ${result.analyzer}`);
    lines.push(`library: ${result.library}`);
    lines.push("---");
    lines.push(`files: ${t.fileCount}`);
    lines.push(`sheets: ${t.sheetCount}`);
    lines.push(`blocksTotal: ${t.blockCount}`);
    lines.push(`layoutTypes: ${t.layoutTypeCount}`);
    lines.push(`parseErrors: ${t.parseErrors}`);
    lines.push(`masterCustomersAvailable: ${result.masterCustomerCount}`);
    lines.push("--- customer / blank / tensu ---");
    lines.push(`customerNameMatched: ${t.customerMatched}`);
    lines.push(`customerUnknown: ${t.customerUnknown}`);
    lines.push(`customerNameFoundButMasterMismatch: ${t.customerNameFoundButUnmatched}`);
    lines.push(`blankSpareLedgers: ${t.blankSpareCount}`);
    lines.push(`tensuMissing: ${t.tensuMissingCount}`);
    lines.push(`autoRegistrableBlocks: ${t.autoRegistrableCount}`);
    lines.push(`needsReviewBlocks: ${t.needsReviewCount}`);
    lines.push(`notRegistrableBlocks: ${t.notRegistrableCount}`);
    lines.push("--- customerFailReasons ---");
    Object.entries(t.customerFailReasons || {}).forEach(([k, n]) => lines.push(`  ${k}: ${n}`));
    lines.push("--- tensuFailReasons ---");
    Object.entries(t.tensuFailReasons || {}).forEach(([k, n]) => lines.push(`  ${k}: ${n}`));
    lines.push("--- items ---");
    lines.push(`itemCellsMatchedCustomer: ${t.itemCellMatchedCustomer}`);
    lines.push(`itemCellsMatchedGlobal: ${t.itemCellMatchedGlobal}`);
    lines.push(`itemCellsMatchedGlobalOnlyNotCustomer: ${t.itemCellMatchedGlobalOnly}`);
    lines.push(`itemCellsUnmatchedVsCustomerOrPending: ${t.itemCellUnmatched}`);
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
        const kinds = {};
        (sh.blocks || []).forEach(b => {
          kinds[b.blockKind] = (kinds[b.blockKind] || 0) + 1;
        });
        const kindStr = Object.entries(kinds).map(([k, n]) => `${k}=${n}`).join(",") || "-";
        const cols = (sh.blocks || []).map(b => `${b.colStart}-${b.colEnd}@r${b.headerRow}:${b.blockKind}${b.tensuMissing ? ":noTensu" : ""}`);
        lines.push(
          `  ${sh.sheetAlias}: rows=${sh.rowCount} cols=${sh.colCount} merges=${sh.mergeCount} blocks=${(sh.blocks || []).length} kinds={${kindStr}} bands=${cols.join("|") || "-"}`
        );
      });
    });
    lines.push("---");
    lines.push("NOTE: Real customer/item/group/file names are omitted by design.");
    return lines.join("\n");
  }

  /** セル位置・結合・失敗理由の匿名診断（実名・実品名なし） */
  function buildAnonymousDiagnosticReport(result) {
    if (!result) return "";
    const lines = [];
    lines.push("NEXUS_LEDGER_EXCEL_ANON_DIAG v1");
    lines.push(`analyzedAt: ${result.analyzedAt}`);
    lines.push(`analyzer: ${result.analyzer}`);
    lines.push("NOTE: No customer/item/group/file names. Positions are 0-based.");
    lines.push("--- totals ---");
    const t = result.totals || {};
    lines.push(`blocks=${t.blockCount} matched=${t.customerMatched} unknown=${t.customerUnknown} blank=${t.blankSpareCount} tensuMissing=${t.tensuMissingCount}`);
    lines.push(`autoRegistrable=${t.autoRegistrableCount} needsReview=${t.needsReviewCount} notRegistrable=${t.notRegistrableCount}`);
    lines.push(`nameFoundButMasterMismatch=${t.customerNameFoundButUnmatched}`);
    lines.push("--- failReasonHistograms ---");
    Object.entries(t.customerFailReasons || {}).forEach(([k, n]) => lines.push(`customer.${k}=${n}`));
    Object.entries(t.tensuFailReasons || {}).forEach(([k, n]) => lines.push(`tensu.${k}=${n}`));
    (result.files || []).forEach(f => {
      lines.push(`--- ${f.alias} ---`);
      (f.sheets || []).forEach(sh => {
        lines.push(`${sh.sheetAlias}: rows=${sh.rowCount} cols=${sh.colCount} merges=${sh.mergeCount} formulas=${sh.formulaCellCount || 0} maxLedgersPerRow=${sh.maxLedgersPerRow || 0} maybeDrawings=${!!sh.maybeDrawingsOrShapes} metaKeys=${(sh.sheetMetaKeys || []).join("|") || "-"}`);
        (sh.blocks || []).forEach((b, i) => {
          const d = b.diag || {};
          const md = d.meta || {};
          lines.push(
            `B${i + 1}: hdrR=${b.headerRow} itemC=${b.itemCol} bandC=${b.colStart}-${b.colEnd} metaR=${b.metaTopRow}-${b.headerRow - 1} metaC=${b.metaColStart}-${b.metaColEnd} sameRowLedgers=${(d.sameRowLedgerCount || 1)}`
          );
          lines.push(
            `  status: kind=${b.blockKind} reg=${b.registrationStatus}/${b.registrationReason} custFail=${b.customerFailReason} tensuFail=${b.tensuFailReason} tensuCol=${b.tensuCol}`
          );
          lines.push(
            `  metaCells: empty=${md.empty||0} label=${md.label||0} masterHit=${md.masterHit||0} other=${md.other||0} formula=${md.formula||0} mergeParent=${md.mergeParent||0} mergeChild=${md.mergeChild||0}`
          );
          lines.push(`  mergesMeta: ${(d.mergesInMeta || []).join(",") || "-"}`);
          lines.push(`  mergesHeader: ${(d.mergesInHeader || []).join(",") || "-"}`);
          lines.push(`  headerTypes: ${(d.headerCellTypes || []).join(">") || "-"} fp=${b.layoutFingerprint}`);
          lines.push(
            `  items: n=${b.itemCount} custMatch=${b.itemsMatchedCustomer||0} globalMatch=${b.itemsMatchedGlobal||0} fullCust=${!!b.itemsFullyMatchedCustomer}`
          );
          (md.otherProfiles || []).forEach((p, pi) => {
            lines.push(`  otherProfile${pi + 1}: len=${p.len} kanji=${p.kanji} hira=${p.hira} kata=${p.kata} ascii=${p.ascii} digit=${p.digit} other=${p.other} space=${p.space} nfkcChanged=${p.nfkcChanged}`);
          });
        });
      });
    });
    lines.push("--- end ---");
    return lines.join("\n");
  }

  global.LedgerExcelAnalyze = {
    loadXlsx,
    analyzeFiles,
    buildAnonymousReport,
    buildAnonymousDiagnosticReport,
    detectBlocks2D,
    normKey
  };
})(typeof window !== "undefined" ? window : globalThis);
