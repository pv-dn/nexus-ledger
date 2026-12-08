/**
 * 台帳テンプレート Lab（Phase 1）
 * - IndexedDB にテンプレ JSON とブランク画像を分離保存
 * - Firestore / 伝票 / 本番数量反映には触らない
 * - 実データは利用者がアプリ内で取り込む前提（このファイルに実名を書かない）
 */
(function (global) {
  /** 本番とデモで DB を分ける（既存本番は触らず、デモは空の別DBから開始。複製しない） */
  const DB_NAME_PROD = "nexus-ledger-templates";
  const DB_NAME_DEMO = "nexus-ledger-templates-demo";
  let _dbName = DB_NAME_PROD;
  let _storageScope = "prod";
  const DB_VERSION = 1;
  const STORE_TPL = "templates";
  const STORE_IMG = "images";
  const STORE_META = "meta";

  /**
   * @param {{ demo?: boolean }} opts
   * demo=true → 別DB。本番データの削除・コピーは行わない。
   */
  function configureStorage(opts) {
    const demo = !!(opts && opts.demo);
    _dbName = demo ? DB_NAME_DEMO : DB_NAME_PROD;
    _storageScope = demo ? "demo" : "prod";
    return { dbName: _dbName, storageScope: _storageScope };
  }

  function getDbName() { return _dbName; }
  function getStorageScope() { return _storageScope; }

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(_dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_TPL)) db.createObjectStore(STORE_TPL, { keyPath: "templateId" });
        if (!db.objectStoreNames.contains(STORE_IMG)) db.createObjectStore(STORE_IMG, { keyPath: "imageId" });
        if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META, { keyPath: "key" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("aborted"));
    });
  }

  function id() {
    return "id_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  /** Excel一括・複数客先で共有する幾何（PAPER_FORM 相当）。紙校正後に差し替え可 */
  const SHARED_LAYOUT_ID = "shared_paper_form_v1";

  /** レガシー1枚テンプレ互換。sheetKey 未設定は "1" */
  function normalizeSheetFields(tpl) {
    if (!tpl || typeof tpl !== "object") return tpl;
    if (!tpl.page || typeof tpl.page !== "object") tpl.page = { aspect: 0.8129 };
    const p = tpl.page;
    const idx = Number(p.pageIndex);
    const cnt = Number(p.pageCount);
    p.pageIndex = Number.isFinite(idx) && idx >= 1 ? Math.floor(idx) : 1;
    p.pageCount = Number.isFinite(cnt) && cnt >= 1 ? Math.floor(cnt) : 1;
    let sk = String(p.sheetKey || "").trim();
    if (!sk) {
      sk = (p.pageCount > 1 || (p.hasPageMark === true))
        ? `${p.pageIndex}/${p.pageCount}`
        : "1";
    }
    p.sheetKey = sk;
    if (typeof p.hasPageMark !== "boolean") {
      p.hasPageMark = sk.includes("/");
    }
    if (p.customerNameRaw == null) p.customerNameRaw = "";
    if (p.customerNameBase == null) p.customerNameBase = String(tpl.customerLabel || "").trim();
    return tpl;
  }

  function sheetKeyOf(tpl) {
    normalizeSheetFields(tpl);
    return String((tpl && tpl.page && tpl.page.sheetKey) || "1");
  }

  function contentKeyFromParts(customerId, layoutFingerprint, rows, sheetKey) {
    const items = (rows || [])
      .filter(r => r && r.enabled)
      .map(r => [String(r.printedName || ""), String(r.itemCode || ""), String(r.itemLabel || "")]);
    return JSON.stringify({
      customerId: String(customerId || ""),
      sheetKey: String(sheetKey || "1"),
      fp: String(layoutFingerprint || ""),
      items
    });
  }

  /** @deprecated 互換: 先頭1件。複数ページ時は listByCustomerId を使う */
  async function findByCustomerId(customerId) {
    const list = await listByCustomerId(customerId);
    return list[0] || null;
  }

  async function listByCustomerId(customerId) {
    const idStr = String(customerId || "");
    if (!idStr) return [];
    const list = await listTemplates();
    return list
      .filter(t => String(t.customerId) === idStr)
      .map(normalizeSheetFields)
      .sort((a, b) => {
        const ai = Number(a.page && a.page.pageIndex) || 1;
        const bi = Number(b.page && b.page.pageIndex) || 1;
        return ai - bi || String(a.templateId).localeCompare(String(b.templateId));
      });
  }

  async function findByCustomerSheet(customerId, sheetKey) {
    const idStr = String(customerId || "");
    const sk = String(sheetKey || "1");
    if (!idStr) return null;
    const list = await listByCustomerId(idStr);
    return list.find(t => sheetKeyOf(t) === sk) || null;
  }

  function defaultFromPaperForm(paperForm) {
    const pf = paperForm || {};
    return {
      schemaVersion: 1,
      templateId: id().replace(/^id_/, "tpl_"),
      customerId: "",
      customerLabel: "",
      blankImageId: "",
      layoutId: null,
      layoutFingerprint: null,
      page: {
        aspect: Number(pf.aspect) || 0.8129,
        widthPx: null,
        heightPx: null,
        pageIndex: 1,
        pageCount: 1,
        sheetKey: "1",
        hasPageMark: false,
        customerNameRaw: "",
        customerNameBase: ""
      },
      regions: {
        group: pf.group ? { ...pf.group } : { x: 0, y: 0, w: 0.296, h: 0.06 },
        customer: pf.customer ? { ...pf.customer } : { x: 0.296, y: 0, w: 0.705, h: 0.06 },
        itemName: { x: Number(pf.itemNameX) || 0, w: Number(pf.itemNameW) || 0.296 },
        tensu: { x: Number(pf.tensuX) || 0.296, w: Number(pf.tensuW) || 0.181 }
      },
      body: {
        top: Number(pf.bodyTop) || 0.102,
        rowH: Number(pf.itemRowH) || 0.0449,
        rowCount: Number(pf.itemRows) || 20
      },
      rows: [],
      ocr: {
        skipPrintedNameOcr: true,
        readColumns: ["tensu"],
        ignoreColumns: ["arai", "shiage", "hoso"]
      },
      detection: { source: "manual", confidence: null },
      labMeta: {
        source: "manual",
        contentKey: "",
        readVerifiedAt: null
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      notes: ""
    };
  }

  function ensureRows(tpl) {
    const n = Math.max(1, Number(tpl.body && tpl.body.rowCount) || 1);
    const rows = Array.isArray(tpl.rows) ? tpl.rows.slice() : [];
    while (rows.length < n) {
      rows.push({
        index: rows.length,
        printedName: "",
        itemCode: null,
        itemLabel: "",
        enabled: false
      });
    }
    if (rows.length > n) rows.length = n;
    rows.forEach((r, i) => { r.index = i; });
    tpl.rows = rows;
    tpl.body.rowCount = n;
    return tpl;
  }

  async function putImage(blob, meta = {}) {
    const db = await openDb();
    const imageId = meta.imageId || ("img_" + id().slice(3));
    const rec = {
      imageId,
      mime: blob.type || meta.mime || "image/png",
      blob,
      width: meta.width || null,
      height: meta.height || null,
      createdAt: new Date().toISOString(),
      label: meta.label || ""
    };
    const tx = db.transaction(STORE_IMG, "readwrite");
    tx.objectStore(STORE_IMG).put(rec);
    await txDone(tx);
    db.close();
    return rec;
  }

  async function getImage(imageId) {
    const db = await openDb();
    const rec = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_IMG, "readonly");
      const req = tx.objectStore(STORE_IMG).get(imageId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rec;
  }

  async function putTemplate(tpl) {
    const db = await openDb();
    normalizeSheetFields(tpl);
    tpl.updatedAt = new Date().toISOString();
    if (!tpl.createdAt) tpl.createdAt = tpl.updatedAt;
    const tx = db.transaction(STORE_TPL, "readwrite");
    tx.objectStore(STORE_TPL).put(tpl);
    await txDone(tx);
    db.close();
    return tpl;
  }

  async function getTemplate(templateId) {
    const db = await openDb();
    const rec = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_TPL, "readonly");
      const req = tx.objectStore(STORE_TPL).get(templateId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rec ? normalizeSheetFields(rec) : null;
  }

  async function listTemplates() {
    const db = await openDb();
    const list = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_TPL, "readonly");
      const req = tx.objectStore(STORE_TPL).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return list
      .map(normalizeSheetFields)
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  }

  async function deleteTemplate(templateId, { deleteOrphanImage = true } = {}) {
    const tpl = await getTemplate(templateId);
    const db = await openDb();
    const tx = db.transaction([STORE_TPL, STORE_IMG], "readwrite");
    tx.objectStore(STORE_TPL).delete(templateId);
    await txDone(tx);
    db.close();
    if (deleteOrphanImage && tpl && tpl.blankImageId) {
      const others = (await listTemplates()).filter(t => t.blankImageId === tpl.blankImageId);
      if (!others.length) {
        const db2 = await openDb();
        const tx2 = db2.transaction(STORE_IMG, "readwrite");
        tx2.objectStore(STORE_IMG).delete(tpl.blankImageId);
        await txDone(tx2);
        db2.close();
      }
    }
  }

  async function clearAll() {
    const db = await openDb();
    const tx = db.transaction([STORE_TPL, STORE_IMG], "readwrite");
    tx.objectStore(STORE_TPL).clear();
    tx.objectStore(STORE_IMG).clear();
    await txDone(tx);
    db.close();
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  async function imageUrl(imageId) {
    const rec = await getImage(imageId);
    if (!rec || !rec.blob) return null;
    return URL.createObjectURL(rec.blob);
  }

  async function exportBundle(templateId) {
    const tpl = await getTemplate(templateId);
    if (!tpl) throw new Error("テンプレートがありません");
    const img = tpl.blankImageId ? await getImage(tpl.blankImageId) : null;
    let imageBase64 = null;
    if (img && img.blob) {
      const dataUrl = await blobToDataUrl(img.blob);
      imageBase64 = String(dataUrl).split(",")[1] || null;
    }
    return {
      format: "nexus-ledger-template-bundle",
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      template: tpl,
      image: img ? {
        imageId: img.imageId,
        mime: img.mime,
        width: img.width,
        height: img.height,
        base64: imageBase64
      } : null
    };
  }

  function base64ToBlob(b64, mime) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime || "application/octet-stream" });
  }

  /**
   * @param {object} bundle
   * @param {{ mode?: "skip"|"replace", protectByCustomer?: boolean, protectByCustomerSheet?: boolean }} [opts]
   *   mode=skip: 同一 templateId があれば何もしない（既定・既存保護）
   *   mode=replace: 上書き
   *   protectByCustomerSheet: 同一 customerId+sheetKey の別 template があるとき skip（既定 true）
   *   protectByCustomer: 旧互換。true のときもシート単位保護に寄せる（別ページは許容）
   */
  async function importBundle(bundle, opts) {
    if (!bundle || bundle.format !== "nexus-ledger-template-bundle") {
      throw new Error("未知のバックアップ形式です");
    }
    const mode = (opts && opts.mode) || "skip";
    const protectByCustomerSheet = !opts
      || opts.protectByCustomerSheet !== false
      || opts.protectByCustomer !== false;
    const tpl = bundle.template;
    if (!tpl || !tpl.templateId) throw new Error("テンプレートが不正です");
    normalizeSheetFields(tpl);

    const existingById = await getTemplate(tpl.templateId);
    if (existingById && mode === "skip") {
      return { template: existingById, status: "skipped_id" };
    }
    if (protectByCustomerSheet && tpl.customerId) {
      const bySheet = await findByCustomerSheet(tpl.customerId, sheetKeyOf(tpl));
      if (bySheet && bySheet.templateId !== tpl.templateId && mode === "skip") {
        return { template: bySheet, status: "skipped_customer_sheet" };
      }
    }

    if (bundle.image && bundle.image.base64) {
      const blob = base64ToBlob(bundle.image.base64, bundle.image.mime || "image/png");
      const imageId = (mode === "replace" && existingById && existingById.blankImageId)
        ? existingById.blankImageId
        : (bundle.image.imageId || tpl.blankImageId || ("img_" + id().slice(3)));
      await putImage(blob, {
        imageId,
        mime: bundle.image.mime,
        width: bundle.image.width,
        height: bundle.image.height
      });
      tpl.blankImageId = imageId;
    }
    await putTemplate(tpl);
    return { template: tpl, status: existingById ? "replaced" : "added" };
  }

  async function exportAllBundles() {
    const list = await listTemplates();
    const bundles = [];
    for (const t of list) {
      bundles.push(await exportBundle(t.templateId));
    }
    return bundles;
  }

  async function importBundles(bundles, opts) {
    const results = {
      added: 0,
      replaced: 0,
      skipped_id: 0,
      skipped_customer: 0,
      skipped_customer_sheet: 0,
      errors: []
    };
    for (const b of bundles || []) {
      try {
        const r = await importBundle(b, opts);
        const st = (r && r.status) || "added";
        if (st === "added") results.added += 1;
        else if (st === "replaced") results.replaced += 1;
        else if (st === "skipped_id") results.skipped_id += 1;
        else if (st === "skipped_customer_sheet") results.skipped_customer_sheet += 1;
        else if (st === "skipped_customer") results.skipped_customer += 1;
      } catch (e) {
        results.errors.push(String(e && e.message || e));
      }
    }
    return results;
  }

  /** 画像長辺を上限で再エンコード（容量対策） */
  async function normalizeImageBlob(fileOrBlob, maxEdge = 2200) {
    const blob = fileOrBlob;
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("画像を読めません"));
        el.src = url;
      });
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      const out = await new Promise(resolve => c.toBlob(resolve, "image/jpeg", 0.92));
      return { blob: out || blob, width: w, height: h, mime: "image/jpeg" };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * 1ページ PDF → JPEG Blob（pdf.js CDN を都度読込）
   */
  async function pdfFirstPageToBlob(file) {
    if (!global.pdfjsLib) {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs";
        s.type = "module";
        // module script won't set global — use dynamic import instead
        reject(new Error("use importPdf"));
      }).catch(() => {});
    }
    const pdfjs = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs";
    const buf = await file.arrayBuffer();
    const pdf = await pdfjs.getDocument({ data: buf }).promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    const blob = await new Promise(r => canvas.toBlob(r, "image/jpeg", 0.92));
    return { blob, width: canvas.width, height: canvas.height, mime: "image/jpeg" };
  }

  async function ingestBlankFile(file) {
    const name = (file && file.name || "").toLowerCase();
    const type = (file && file.type || "").toLowerCase();
    let raw;
    if (type === "application/pdf" || name.endsWith(".pdf")) {
      raw = await pdfFirstPageToBlob(file);
    } else {
      raw = await normalizeImageBlob(file, 2200);
    }
    const saved = await putImage(raw.blob, {
      mime: raw.mime,
      width: raw.width,
      height: raw.height,
      label: file.name || "blank"
    });
    return saved;
  }

  global.LedgerTemplateLab = {
    DB_NAME_PROD,
    DB_NAME_DEMO,
    get DB_NAME() { return _dbName; },
    configureStorage,
    getDbName,
    getStorageScope,
    SHARED_LAYOUT_ID,
    contentKeyFromParts,
    normalizeSheetFields,
    sheetKeyOf,
    findByCustomerId,
    listByCustomerId,
    findByCustomerSheet,
    defaultFromPaperForm,
    ensureRows,
    putImage,
    getImage,
    putTemplate,
    getTemplate,
    listTemplates,
    deleteTemplate,
    clearAll,
    imageUrl,
    blobToDataUrl,
    exportBundle,
    importBundle,
    exportAllBundles,
    importBundles,
    normalizeImageBlob,
    ingestBlankFile,
    id
  };
})(typeof window !== "undefined" ? window : globalThis);
