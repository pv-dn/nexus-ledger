/**
 * Excel 台帳の端末内構造解析（Phase 2a 前段）
 * v5: 物理帯（ガター分割）を先に確定 → 帯内で客先/品名/点数を分類
 * - 点数は見出し一致のみ（空列を数量と推測しない）
 * - 正規化一致は一意のときだけ確定（曖昧は自動確定しない）
 * - テンプレート保存なし / マスタ参照のみ / 実名を匿名出力に載せない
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
  const ANALYZER = "ledger-excel-analyze/v8-item-cross-global";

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

  /** Excel・マスタ共通の強い正規化（照合用） */
  function normKey(s) {
    return String(s || "")
      .normalize("NFKC")
      .replace(/[\u200B-\u200D\uFEFF\u2060\u00A0]/g, "") // 不可視・BOM・NBSP
      .replace(/[\r\n\t]+/g, "")
      .replace(/[\s　]+/g, "")
      .replace(/株式会社|有限会社|合同会社|\(株\)|（株）|㈱/g, "")
      .toLowerCase();
  }

  /**
   * 客先名末尾のページ印（1/2・２／２ 等）を分離。
   * 照合キーからは除去するが、元名称とページ情報は保持する。
   */
  function parseCustomerPageLabel(text) {
    const original = String(text || "").trim();
    if (!original) {
      return {
        original: "",
        baseName: "",
        pageIndex: 1,
        pageCount: 1,
        sheetKey: "1",
        hasPageMark: false
      };
    }
    const nfkc = original.normalize("NFKC");
    const re = /[\s　]*[（(]?\s*([0-9]{1,2})\s*[\/／\-－]\s*([0-9]{1,2})\s*[)）]?\s*$/;
    const m = nfkc.match(re);
    if (!m) {
      return {
        original,
        baseName: original,
        pageIndex: 1,
        pageCount: 1,
        sheetKey: "1",
        hasPageMark: false
      };
    }
    const pageIndex = Math.max(1, parseInt(m[1], 10) || 1);
    const pageCount = Math.max(pageIndex, parseInt(m[2], 10) || pageIndex);
    // original 上の末尾位置は NFKC 後の長さ差で近似（全角数字など）
    let baseName = original;
    const rawTail = original.match(/[\s　]*[（(]?\s*[0-9０-９]{1,2}\s*[\/／\-－]\s*[0-9０-９]{1,2}\s*[)）]?\s*$/);
    if (rawTail) baseName = original.slice(0, rawTail.index).trim();
    else baseName = nfkc.slice(0, m.index).trim();
    return {
      original,
      baseName: baseName || original,
      pageIndex,
      pageCount,
      sheetKey: `${pageIndex}/${pageCount}`,
      hasPageMark: true
    };
  }

  function cellStr(v) {
    if (v == null || v === "") return "";
    if (typeof v === "object" && v.w != null) return String(v.w).trim();
    return String(v).trim();
  }

  /** customerIndex: Map<normKey, customer[]> — ページ印付きはベース名でも照合 */
  function resolveCustomer(customerIndex, text) {
    const page = parseCustomerPageLabel(text);
    const keys = [];
    const kFull = normKey(page.original);
    const kBase = normKey(page.baseName);
    if (kFull) keys.push(kFull);
    if (kBase && kBase !== kFull) keys.push(kBase);
    if (!keys.length) {
      return { hit: null, ambiguous: false, hitCount: 0, key: "", page };
    }
    for (const k of keys) {
      const hits = customerIndex.get(k) || [];
      if (hits.length === 1) return { hit: hits[0], ambiguous: false, hitCount: 1, key: k, page };
      if (hits.length > 1) return { hit: null, ambiguous: true, hitCount: hits.length, key: k, page };
    }
    return { hit: null, ambiguous: false, hitCount: 0, key: keys[0] || "", page };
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
    const mergesAbs = sheet["!merges"] || [];
    const merges = [];
    mergesAbs.forEach(m => {
      const sr = m.s.r - range.s.r;
      const sc = m.s.c - range.s.c;
      const er = m.e.r - range.s.r;
      const ec = m.e.c - range.s.c;
      if (sr < 0 || sc < 0) return;
      const mm = { s: { r: sr, c: sc }, e: { r: er, c: ec } };
      merges.push(mm);
      const parent = cellStr((matrix[sr] || [])[sc]);
      const key = mergeKey(mm);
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

  /** 品目照合用（手入力の normalizeItemName に合わせる。会社略称は剥がさない。先頭Rは削除しない） */
  function normItemKey(s) {
    return String(s || "")
      .normalize("NFKC")
      .replace(/[\u200B-\u200D\uFEFF\u2060\u00A0]/g, "")
      .replace(/[\r\n\t]+/g, "")
      // 見た目が同じになりやすい区切り・ダッシュ類を揃える（色名・寸法の数字は残す）
      .replace(/[‐‑‒–—―−ｰ]/g, "-")
      .replace(/[･・∙⋅･]/g, "・")
      .replace(/[〜～]/g, "〜")
      .replace(/[“”＂"＇']/g, "")
      .replace(/[\s　]+/g, "")
      .toLowerCase();
  }

  /**
   * 安全に同一とみなせるか（空白・全半角・不可視・中点／ダッシュ類のみの差）。
   * R・色・寸法・店舗差はここでは判定しない（呼び出し側で別チェック）。
   */
  function itemsVisuallySameSafe(a, b) {
    const ka = normItemKey(a);
    const kb = normItemKey(b);
    return !!(ka && kb && ka === kb);
  }

  /**
   * 先頭の R/Ｒ = レンタル品。半角・全角は NFKC 後に同一視。
   * RありとRなしは業務上の別品目（照合禁止）。
   */
  function itemRentalFlag(s) {
    const t = String(s || "")
      .normalize("NFKC")
      .replace(/[\u200B-\u200D\uFEFF\u2060\u00A0]/g, "")
      .replace(/[\s　]+/g, "");
    if (!t) return false;
    const c = t.charAt(0);
    return c === "R" || c === "r" || c === "Ｒ" || c === "ｒ";
  }

  function itemsRentalCompatible(a, b) {
    return itemRentalFlag(a) === itemRentalFlag(b);
  }

  /** Rを除いた比較用（R衝突検出のみ。通常照合キーには使わない） */
  function normItemKeyStripRental(s) {
    return normItemKey(s).replace(/^r+/, "");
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

  /** 物理帯内の見出し指紋（空列で切らず、item/tensu/ignore のみ列挙） */
  function layoutFingerprintInBand(row, colStart, colEnd) {
    const kinds = [];
    for (let c = colStart; c <= colEnd; c++) {
      const k = classifyHeader(cellStr((row || [])[c]));
      if (k !== "item" && k !== "tensu" && k !== "ignore") continue;
      // 結合展開で品名が横に複製されても1回だけ
      if (k === "item" && kinds.length && kinds[kinds.length - 1] === "item") continue;
      kinds.push(k);
    }
    return kinds.join(">") || "unknown";
  }

  /**
   * 点数列: 物理帯内のみ。見出し一致のみ（空列を点数と推測しない）
   */
  function findTensuColInBand(matrix, headerRow, itemCol, colStart, colEnd) {
    const scanRow = (r) => {
      if (r < 0 || r >= matrix.length) return -1;
      const row = matrix[r] || [];
      for (let c = Math.max(colStart, itemCol + 1); c <= colEnd && c < row.length; c++) {
        if (isTensuHeaderCell(row[c])) return c;
      }
      return -1;
    };
    let col = scanRow(headerRow);
    if (col >= 0) return col;
    col = scanRow(headerRow - 1);
    if (col >= 0) return col;
    return scanRow(headerRow + 1);
  }

  function detectBlocks2D(matrix, customerIndex, allItemKeys, getItemsForCustomer, aux) {
    const types = (aux && aux.types) || [];
    const formulas = (aux && aux.formulas) || [];
    const mergeFlags = (aux && aux.mergeFlags) || [];
    const merges = (aux && aux.merges) || [];
    /** { [customerId]: { [excelItemNormKey]: masterItemName } } */
    const itemAliases = (aux && aux.itemAliases) || {};
    /** { [excelItemNormKey]: masterItemName } — 条件付きのみ適用 */
    const globalItemAliases = (aux && aux.globalItemAliases) || {};
    const maxR = matrix.length;
    const maxC = matrix.reduce((m, r) => Math.max(m, (r || []).length), 0);

    function mergesOverlapping(r0, r1, c0, c1) {
      return merges
        .filter(m => !(m.e.r < r0 || m.s.r > r1 || m.e.c < c0 || m.s.c > c1))
        .map(mergeKey);
    }

    /** 結合の匿名記述（親文字は出さず、種別・寸法・文字種のみ） */
    function describeMerges(r0, r1, c0, c1, itemCol) {
      return merges
        .filter(m => !(m.e.r < r0 || m.s.r > r1 || m.e.c < c0 || m.s.c > c1))
        .map(m => {
          const parent = cellStr((matrix[m.s.r] || [])[m.s.c]);
          const kind = !parent ? "empty" : (classifyHeader(parent) || "other");
          const spanC = m.e.c - m.s.c + 1;
          const spanR = m.e.r - m.s.r + 1;
          return {
            at: mergeKey(m),
            spanC,
            spanR,
            parentKind: kind,
            parentProfile: parent ? scriptProfile(parent) : { len: 0 },
            coversItemCol: m.s.c <= itemCol && itemCol <= m.e.c,
            startsRightOfItem: m.s.c > itemCol
          };
        });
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
          const res = resolveCustomer(customerIndex, v);
          if (res.hitCount === 1) { masterHit += 1; continue; }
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
        // 結合展開で同じ「品名」が横に複製されている場合は親（左端）だけ
        if (c > 0 && isItemHeaderCell(row[c - 1]) && normKey(row[c]) === normKey(row[c - 1])) continue;
        anchors.push({ headerRow: r, itemCol: c });
      }
    }
    anchors.sort((a, b) => a.headerRow - b.headerRow || a.itemCol - b.itemCol);

    /** 同一行の品名アンカー間のガター（空列優先、なければ中点） */
    function findGutter(leftItem, rightItem, headerRow) {
      let gutter = Math.floor((leftItem + rightItem) / 2);
      let foundEmpty = false;
      for (let c = leftItem + 1; c < rightItem; c++) {
        if (!cellStr((matrix[headerRow] || [])[c])) {
          gutter = c;
          foundEmpty = true;
        }
      }
      if (!foundEmpty) gutter = Math.floor((leftItem + rightItem) / 2);
      return gutter;
    }

    /**
     * 物理帯: シート全体の品名列位置でレーンを決め、各アンカーに割り当てる。
     * 同一行に隣が無くても、他行の左右配置を継承（単独行の全幅化を防ぐ）。
     */
    function physicalBands() {
      const laneCols = [...new Set(anchors.map(a => a.itemCol))].sort((a, b) => a - b);
      const laneBounds = laneCols.map((itemCol, i) => {
        // ガター判定は、その品名列を持つ行の見出しを使う
        const sample = anchors.find(a => a.itemCol === itemCol);
        const hr = sample ? sample.headerRow : 0;
        let colStart;
        let colEnd;
        if (i === 0) colStart = 0;
        else colStart = findGutter(laneCols[i - 1], itemCol, hr) + 1;
        if (i === laneCols.length - 1) colEnd = Math.max(maxC - 1, itemCol);
        else colEnd = findGutter(itemCol, laneCols[i + 1], hr);
        colStart = Math.min(colStart, itemCol);
        colEnd = Math.max(colEnd, itemCol);
        return { itemCol, colStart, colEnd };
      });
      const boundOf = (itemCol) => laneBounds.find(b => b.itemCol === itemCol) || {
        itemCol, colStart: itemCol, colEnd: itemCol
      };

      const bands = [];
      const byRow = new Map();
      anchors.forEach(a => {
        if (!byRow.has(a.headerRow)) byRow.set(a.headerRow, []);
        byRow.get(a.headerRow).push(a);
      });
      anchors.forEach(a => {
        const b = boundOf(a.itemCol);
        bands.push({
          headerRow: a.headerRow,
          itemCol: a.itemCol,
          colStart: b.colStart,
          colEnd: b.colEnd,
          sameRowLedgerCount: (byRow.get(a.headerRow) || []).length
        });
      });
      return bands;
    }

    function rowBandEnd(band) {
      let end = maxR;
      for (const a of anchors) {
        if (a.headerRow <= band.headerRow) continue;
        // 同じレーン（品名列一致）の次ヘッダまで
        if (a.itemCol !== band.itemCol) continue;
        end = Math.min(end, a.headerRow);
      }
      let emptyStreak = 0;
      let lastContent = band.headerRow;
      for (let r = band.headerRow + 1; r < end; r++) {
        const v = cellStr((matrix[r] || [])[band.itemCol]);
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
      return Math.max(band.headerRow + 1, end);
    }

    function metaTopRow(band) {
      // 客先は見出し直上付近。前レーン台帳の品目行をメタに混ぜない
      let top = Math.max(0, band.headerRow - 4);
      for (const a of anchors) {
        if (a.headerRow >= band.headerRow) continue;
        if (a.itemCol !== band.itemCol) continue;
        top = Math.max(top, a.headerRow + 1);
      }
      return top;
    }

    /**
     * 客先名: 物理帯内のみ。正規化一意一致のみ自動確定。曖昧は確定しない。
     * 生テキストは mismatch 診断用に保持（実名は匿名出力に出さない）。
     */
    function extractMeta(headerRow, metaColStart, metaColEnd, top0) {
      let groupName = "";
      let customerName = "";
      let customerNameRaw = "";
      let customerId = null;
      let customerSource = "";
      let customerAmbiguous = false;
      let normHitCount = 0;
      top0 = Math.max(0, top0);
      const unlabeledCandidates = [];

      let customerPageMeta = parseCustomerPageLabel("");
      const tryAssign = (text, source) => {
        const res = resolveCustomer(customerIndex, text);
        customerNameRaw = text;
        customerPageMeta = res.page || parseCustomerPageLabel(text);
        normHitCount = res.hitCount;
        if (res.ambiguous) {
          customerAmbiguous = true;
          customerSource = source + "+ambiguous";
          return false;
        }
        if (!res.hit) {
          customerSource = source + "+nohit";
          return false;
        }
        customerName = res.hit.name;
        customerId = res.hit.id || res.hit.name;
        customerSource = source + "+unique";
        customerAmbiguous = false;
        return true;
      };

      // 1) ラベル隣接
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
              cellStr((matrix[r + 1] || [])[c]),
              cellStr((matrix[r + 1] || [])[c + 1])
            ];
            for (const cand of candidates) {
              if (!cand || classifyHeader(cand)) continue;
              if (looksLikeNoteOrJunk(cand) && cand.length < 2) continue;
              tryAssign(cand, "label");
              break;
            }
          }
        }
      }

      // 2) 帯内の非見出しテキストを走査（一意一致のみ）
      if (!customerId) {
        for (let r = top0; r < headerRow; r++) {
          const row = matrix[r] || [];
          for (let c = metaColStart; c <= metaColEnd; c++) {
            const v = cellStr(row[c]);
            if (!v || classifyHeader(v) || looksLikeNoteOrJunk(v)) continue;
            unlabeledCandidates.push(v);
            if (!customerId && !customerAmbiguous) tryAssign(v, "band-text");
          }
        }
      }

      // 3) 不一致でも生テキストを残す（nameFoundButMasterMismatch 用）
      if (!customerId && !customerNameRaw && unlabeledCandidates.length) {
        // 最長の非見出しを代表値に（表示・診断用。自動確定はしない）
        customerNameRaw = unlabeledCandidates.slice().sort((a, b) => b.length - a.length)[0];
        customerSource = customerSource || "band-text+nohit";
        customerPageMeta = parseCustomerPageLabel(customerNameRaw);
      }
      if (!customerId) customerName = "";

      if (!customerPageMeta || !(customerPageMeta.original || customerPageMeta.baseName)) {
        customerPageMeta = parseCustomerPageLabel(customerNameRaw || "");
      }
      return {
        groupName,
        customerName,
        customerNameRaw,
        customerNameBase: customerPageMeta.baseName || customerNameRaw || "",
        pageIndex: customerPageMeta.pageIndex,
        pageCount: customerPageMeta.pageCount,
        sheetKey: customerPageMeta.sheetKey,
        hasPageMark: !!customerPageMeta.hasPageMark,
        customerId,
        customerSource,
        customerAmbiguous,
        normHitCount,
        unlabeledCandidateCount: unlabeledCandidates.length
      };
    }

    function extractItems(headerRow, endRow, itemCol) {
      const items = [];
      const seen = new Set();
      for (let r = headerRow + 1; r < endRow; r++) {
        const v = cellStr((matrix[r] || [])[itemCol]);
        if (!v || looksLikeNoteOrJunk(v)) continue;
        const k = normItemKey(v);
        if (seen.has(k)) continue;
        if ((customerIndex.get(normKey(v)) || []).length) continue;
        seen.add(k);
        items.push(v);
      }
      return items;
    }

    function classifyBlockKind(meta, itemCount, tensuCol) {
      // 品目0かつ客先マスタ未確定 → 空白台帳（上段の拾い物 raw は無視）
      if (!meta.customerId && itemCount === 0) return "blankSpare";
      if (!meta.customerId && itemCount > 0) return "customerUnknown";
      if (meta.customerId && itemCount === 0) return "customerEmpty";
      if (tensuCol < 0) return "tensuMissing";
      if (meta.customerId) return "ok";
      return "customerUnknown";
    }

    const blocks = [];
    const used = new Set();
    const bands = physicalBands();
    for (const band of bands) {
      const contentStart = band.colStart;
      const colEnd = band.colEnd;
      const tensuCol = findTensuColInBand(matrix, band.headerRow, band.itemCol, band.colStart, band.colEnd);
      const key = `${band.headerRow}:${band.itemCol}`;
      if (used.has(key)) continue;
      used.add(key);

      // メタ探索は物理帯そのもの（左右台帳の結合を跨がない）
      const metaColStart = band.colStart;
      const metaColEnd = band.colEnd;

      const endRow = rowBandEnd(band);
      const top0 = metaTopRow(band);
      const meta = extractMeta(band.headerRow, metaColStart, metaColEnd, top0);
      const itemNames = extractItems(band.headerRow, endRow, band.itemCol);

      const customerItemKeys = new Set();
      const customerItemNames = [];
      let customerItemsRawCount = 0;
      if (meta.customerId || meta.customerName) {
        const list = getItemsForCustomer(meta.customerName || meta.customerId) || [];
        customerItemsRawCount = list.length;
        list.forEach(p => {
          const k = normItemKey(p.name);
          if (k) customerItemKeys.add(k);
          if (p.code) customerItemKeys.add(normItemKey(p.code));
          if (p.name) customerItemNames.push(String(p.name));
        });
      }
      const custItemAliasMap = (meta.customerId && itemAliases[String(meta.customerId)]) || {};

      const itemMatch = itemNames.map(name => {
        const rawKey = normItemKey(name);
        let aliasName = rawKey ? custItemAliasMap[rawKey] : "";
        let aliasSource = aliasName ? "customer" : "";
        if (aliasName && !itemsRentalCompatible(name, aliasName)) {
          aliasName = "";
          aliasSource = "";
        }
        if (aliasName && !customerItemKeys.has(normItemKey(aliasName))) {
          aliasName = "";
          aliasSource = "";
        }
        // 客先エイリアスが無いときだけグローバル辞書を条件付き適用（無条件適用禁止）
        if (!aliasName && rawKey && globalItemAliases[rawKey]) {
          const gName = globalItemAliases[rawKey];
          if (itemsRentalCompatible(name, gName) && customerItemKeys.has(normItemKey(gName))) {
            aliasName = gName;
            aliasSource = "global";
          }
        }
        const resolved = aliasName || name;
        const k = normItemKey(resolved);
        const globalMatched = allItemKeys.has(k) || allItemKeys.has(rawKey);
        const customerMatched = meta.customerId ? customerItemKeys.has(k) : false;
        let mismatchKind = null;
        let suggestedGlobal = null;
        if (!meta.customerId) {
          mismatchKind = "customer_pending";
        } else if (!customerMatched) {
          // 以前: 「客先に他品目がある」だけで name_diff になり、ほぼ全件が表記差確認になっていた
          const similar = customerItemNames
            .filter(mn => itemsRentalCompatible(name, mn))
            .map(mn => {
              const mk = normItemKey(mn);
              let score = 0;
              if (!mk) score = 0;
              else if (mk === rawKey) score = 100;
              else if (rawKey.length >= 4 && mk.length >= 4 && (mk.includes(rawKey) || rawKey.includes(mk))) {
                const shorter = rawKey.length <= mk.length ? rawKey : mk;
                const longer = rawKey.length <= mk.length ? mk : rawKey;
                score = Math.round((shorter.length / longer.length) * 90);
              } else score = 0;
              return { name: mn, score };
            })
            .filter(x => x.score >= 70)
            .sort((a, b) => b.score - a.score);
          const bestSimilar = similar[0] || null;
          const rentalConflict = customerItemNames.some(mn => {
            if (itemsRentalCompatible(name, mn)) return false;
            const sa = normItemKeyStripRental(name);
            const sb = normItemKeyStripRental(mn);
            return !!(sa && sb && (sa === sb || sa.includes(sb) || sb.includes(sa)));
          });
          const globalExact = allItemKeys.has(rawKey) || allItemKeys.has(k);
          if (rentalConflict && !bestSimilar) mismatchKind = "rental_conflict";
          else if (bestSimilar) {
            mismatchKind = "name_diff";
            suggestedGlobal = bestSimilar.name;
          } else if (globalExact) mismatchKind = "not_in_customer_prices";
          else mismatchKind = "not_in_global";
          if (!suggestedGlobal && rawKey && globalItemAliases[rawKey]) suggestedGlobal = globalItemAliases[rawKey];
        }
        return {
          name,
          resolvedName: resolved,
          usedAlias: !!aliasName,
          aliasSource: aliasSource || null,
          suggestedGlobal,
          globalMatched,
          customerMatched,
          matched: meta.customerId ? customerMatched : false,
          mismatchKind,
          rental: itemRentalFlag(name)
        };
      });

      const hdrRow = matrix[band.headerRow] || [];
      const fp = layoutFingerprintInBand(hdrRow, band.colStart, band.colEnd);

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
      } else if (meta.customerAmbiguous) {
        registrationStatus = "notRegistrable";
        registrationReason = "customer_ambiguous";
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

      const metaDiag = scanMetaDiag(top0, band.headerRow, metaColStart, metaColEnd);
      let customerFailReason = "ok";
      if (customerMatched) customerFailReason = "ok";
      else if (kind === "blankSpare") customerFailReason = "blank_spare";
      else if (meta.customerAmbiguous) customerFailReason = "normalized_match_ambiguous";
      else if (meta.customerNameRaw) customerFailReason = "text_found_but_master_mismatch";
      else if (metaDiag.other > 0) customerFailReason = "meta_has_nonempty_but_no_master_hit";
      else if (metaDiag.label > 0 && metaDiag.other === 0) customerFailReason = "meta_labels_only_no_value";
      else if (metaDiag.empty > 0 && metaDiag.label === 0 && metaDiag.other === 0) customerFailReason = "meta_band_all_empty";
      else customerFailReason = "customer_not_resolved";

      let tensuFailReason = "ok";
      if (!tensuMissing) tensuFailReason = "ok";
      else {
        const row = matrix[band.headerRow] || [];
        const rightKinds = [];
        for (let c = band.itemCol + 1; c <= band.colEnd; c++) {
          const v = cellStr(row[c]);
          if (!v) rightKinds.push("empty");
          else rightKinds.push(classifyHeader(v) || "other");
        }
        if (!rightKinds.length || rightKinds.every(k => k === "empty")) tensuFailReason = "band_right_of_item_all_empty";
        else if (rightKinds.includes("other")) tensuFailReason = "band_right_has_unclassified_text";
        else tensuFailReason = "band_right_has_labels_but_no_tensu";
      }

      const headerCellTypes = [];
      for (let c = band.colStart; c <= band.colEnd; c++) {
        headerCellTypes.push((types[band.headerRow] || [])[c] || "z");
      }

      blocks.push({
        startRow: top0,
        headerRow: band.headerRow,
        endRow,
        colStart: band.colStart,
        colEnd: band.colEnd,
        metaColStart,
        metaColEnd,
        metaTopRow: top0,
        itemCol: band.itemCol,
        tensuCol,
        tensuMissing,
        groupName: meta.groupName || "",
        customerName: customerMatched ? meta.customerName : "",
        customerNameRaw: meta.customerNameRaw || "",
        customerNameBase: meta.customerNameBase || meta.customerNameRaw || "",
        pageIndex: meta.pageIndex || 1,
        pageCount: meta.pageCount || 1,
        sheetKey: meta.sheetKey || "1",
        hasPageMark: !!meta.hasPageMark,
        customerId: meta.customerId,
        customerMatched,
        customerSource: meta.customerSource || "",
        customerAmbiguous: !!meta.customerAmbiguous,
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
        customerItemsLookupCount: customerItemKeys.size,
        customerItemsRawCount,
        itemDetails: itemMatch,
        layoutFingerprint: fp,
        headerKinds: fp,
        diag: {
          meta: metaDiag,
          mergesInMeta: mergesOverlapping(top0, Math.max(top0, band.headerRow - 1), metaColStart, metaColEnd),
          mergesInHeader: mergesOverlapping(band.headerRow, band.headerRow, band.colStart, band.colEnd),
          headerMergeDetails: describeMerges(band.headerRow, band.headerRow, band.colStart, band.colEnd, band.itemCol),
          itemRowMergeDetails: describeMerges(
            band.headerRow + 1,
            Math.min(endRow - 1, band.headerRow + 3),
            band.colStart,
            band.colEnd,
            band.itemCol
          ),
          headerCellTypes,
          sameRowLedgerCount: band.sameRowLedgerCount,
          unlabeledCandidateCount: meta.unlabeledCandidateCount || 0,
          normHitCount: meta.normHitCount || 0,
          bandMode: "physical-gutter",
          itemKeyMode: "normItemKey≈handEntry"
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
    /** { excelKey: masterName } — 利用者が確定した紐づけ（マスタ本体は改変しない） */
    const aliases = (opts && opts.customerAliases) || {};
    /** { [customerId]: { [excelItemNormKey]: masterItemName } } */
    const itemAliases = (opts && opts.itemAliases) || {};
    const globalItemAliases = (opts && opts.globalItemAliases) || {};
    const customerIndex = new Map();
    customers.forEach(c => {
      const k = normKey(c.name);
      if (!k) return;
      if (!customerIndex.has(k)) customerIndex.set(k, []);
      customerIndex.get(k).push(c);
    });
    // エイリアス: Excel表記キー → マスタ客先（一意のときだけ index に載せる）
    // ページ印付きキーはベース名キーも載せる（照合用。元表記はブロック側で保持）
    Object.entries(aliases).forEach(([excelKey, masterName]) => {
      const mk = normKey(masterName);
      const hits = customerIndex.get(mk) || [];
      if (hits.length !== 1) return;
      const page = parseCustomerPageLabel(excelKey);
      const keys = [normKey(excelKey), normKey(page.baseName)].filter(Boolean);
      keys.forEach(ek => {
        if (!ek || ek === mk) return;
        const existing = customerIndex.get(ek) || [];
        if (existing.length === 0) customerIndex.set(ek, [hits[0]]);
      });
    });
    const allItemKeys = new Set();
    customers.forEach(c => {
      getItems(c.name).forEach(p => {
        const k = normItemKey(p.name);
        if (k) allItemKeys.add(k);
        if (p.code) allItemKeys.add(normItemKey(p.code));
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
          types, formulas, mergeFlags, merges, itemAliases, globalItemAliases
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
            `  items: n=${b.itemCount} custMatch=${b.itemsMatchedCustomer||0} globalMatch=${b.itemsMatchedGlobal||0} fullCust=${!!b.itemsFullyMatchedCustomer} custItemKeys=${b.customerItemsLookupCount||0} custItemsRaw=${b.customerItemsRawCount||0}`
          );
          lines.push(
            `  band: mode=${d.bandMode||"?"} itemKey=${d.itemKeyMode||"?"} unlabeledCand=${d.unlabeledCandidateCount||0} normHitCount=${d.normHitCount||0}`
          );
          (d.headerMergeDetails || []).forEach((hm, hi) => {
            lines.push(
              `  hdrMerge${hi + 1}: ${hm.at} spanC=${hm.spanC} spanR=${hm.spanR} parentKind=${hm.parentKind} coversItem=${!!hm.coversItemCol} rightOfItem=${!!hm.startsRightOfItem} parentLen=${hm.parentProfile?.len||0}`
            );
          });
          (d.itemRowMergeDetails || []).forEach((im, ii) => {
            lines.push(
              `  itemMerge${ii + 1}: ${im.at} spanC=${im.spanC} spanR=${im.spanR} parentKind=${im.parentKind} rightOfItem=${!!im.startsRightOfItem}`
            );
          });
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
    normKey,
    parseCustomerPageLabel,
    normItemKey,
    itemsVisuallySameSafe,
    itemRentalFlag,
    itemsRentalCompatible,
    normItemKeyStripRental
  };
})(typeof window !== "undefined" ? window : globalThis);
