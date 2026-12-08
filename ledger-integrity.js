/**
 * 紙台帳・マスタ照合（端末内のみ）。共有マスタ・伝票・履歴には書かない。
 * 照合メタは localStorage。移行パック同梱で PC↔タブレット手渡し。
 *
 * 設計: 未調査だけでは確認事項を作らない。人が判断が必要なときだけ票にする。
 */
(function (global) {
  const STORE_PROD = "lg_integrity_meta_v1";
  const STORE_DEMO = "lg_integrity_meta_demo_v1";

  function storeKey(isDemo) {
    return isDemo ? STORE_DEMO : STORE_PROD;
  }

  function emptyStore() {
    return {
      version: 2,
      updatedAt: "",
      survey: {
        targets: [],
        allTargetsReviewed: false,
        markedCompleteAt: null,
        markedCompleteBy: "",
        inventoryConfirmed: false
      },
      issues: {},
      customers: {},
      ticketSeq: 0
    };
  }

  function loadStore(isDemo) {
    try {
      const raw = localStorage.getItem(storeKey(isDemo));
      if (!raw) return emptyStore();
      const d = JSON.parse(raw);
      if (!d || typeof d !== "object") return emptyStore();
      const base = emptyStore();
      d.survey = Object.assign({}, base.survey, d.survey || {});
      d.survey.targets = Array.isArray(d.survey.targets) ? d.survey.targets : [];
      d.issues = d.issues && typeof d.issues === "object" ? d.issues : {};
      d.customers = d.customers && typeof d.customers === "object" ? d.customers : {};
      d.ticketSeq = Number(d.ticketSeq) || 0;
      d.version = Math.max(2, Number(d.version) || 2);
      return d;
    } catch {
      return emptyStore();
    }
  }

  function saveStore(isDemo, store) {
    const s = store || emptyStore();
    s.updatedAt = new Date().toISOString();
    localStorage.setItem(storeKey(isDemo), JSON.stringify(s));
    return s;
  }

  function mergeStoreProtect(current, incoming) {
    const cur = current || emptyStore();
    const inc = incoming || emptyStore();
    const out = emptyStore();
    out.survey = {
      targets: (cur.survey.targets || []).slice(),
      allTargetsReviewed: !!cur.survey.allTargetsReviewed,
      markedCompleteAt: cur.survey.markedCompleteAt || null,
      markedCompleteBy: cur.survey.markedCompleteBy || "",
      inventoryConfirmed: !!(cur.survey.inventoryConfirmed || inc.survey.inventoryConfirmed)
    };
    const seen = new Set(out.survey.targets.map(t => t.id || t.fingerprint).filter(Boolean));
    (inc.survey.targets || []).forEach(t => {
      if (!t) return;
      const key = t.id || t.fingerprint;
      if (!key || seen.has(key)) return;
      out.survey.targets.push(t);
      seen.add(key);
    });
    if (!out.survey.allTargetsReviewed && inc.survey.allTargetsReviewed) {
      out.survey.allTargetsReviewed = true;
      out.survey.markedCompleteAt = inc.survey.markedCompleteAt || out.survey.markedCompleteAt;
      out.survey.markedCompleteBy = inc.survey.markedCompleteBy || out.survey.markedCompleteBy;
    }
    out.issues = { ...(inc.issues || {}), ...(cur.issues || {}) };
    out.customers = { ...(inc.customers || {}), ...(cur.customers || {}) };
    Object.keys(inc.customers || {}).forEach(k => {
      if (!cur.customers[k]) out.customers[k] = inc.customers[k];
    });
    out.ticketSeq = Math.max(Number(cur.ticketSeq) || 0, Number(inc.ticketSeq) || 0);
    return out;
  }

  function issueId(parts) {
    return "iss_" + String(parts || "").replace(/[^\w\u3040-\u30ff\u4e00-\u9fff\-]+/g, "_").slice(0, 80)
      + "_" + Math.abs(hashStr(String(parts))).toString(36);
  }

  function hashStr(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return h;
  }

  function normName(s) {
    if (global.LedgerExcelAnalyze && LedgerExcelAnalyze.normKey) return LedgerExcelAnalyze.normKey(s);
    return String(s || "").normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();
  }

  function sheetKeyOfTpl(t) {
    if (global.LedgerTemplateLab && LedgerTemplateLab.sheetKeyOf) return LedgerTemplateLab.sheetKeyOf(t);
    return String((t && t.page && t.page.sheetKey) || "1");
  }

  function itemKey(name) {
    if (global.LedgerExcelAnalyze && LedgerExcelAnalyze.normItemKey) return LedgerExcelAnalyze.normItemKey(name);
    return normName(name);
  }

  function fileFingerprint(meta) {
    const m = meta || {};
    return [m.name || "", m.size || 0, m.lastModified || 0].join("|");
  }

  /** 利用者向けステータス（内部キーは英語のまま） */
  const STATUS = {
    unsurveyed: { key: "unsurveyed", label: "未調査", color: "#5a7a90", bg: "#eef2f6" },
    in_progress: { key: "in_progress", label: "確認作業中", color: "#0b5cab", bg: "#e7f1fb" },
    needs_review: { key: "needs_review", label: "不一致・要確認", color: "#854f0b", bg: "#fff8e8" },
    matched: { key: "matched", label: "照合済み", color: "#0f6e56", bg: "#e7f6ee" },
    no_paper_confirmed: { key: "no_paper_confirmed", label: "調査完了後も紙台帳なし", color: "#5a4010", bg: "#f5e6cc" },
    excluded: { key: "excluded", label: "確認済み・対象外", color: "#666", bg: "#f0f0f0" },
    stale: { key: "stale", label: "照合後に変更あり", color: "#993c1d", bg: "#fde8e4" }
  };

  const ITEM_STATUS = {
    matched: { key: "matched", label: "照合済み", color: "#0f6e56", bg: "#e7f6ee" },
    paper_only: { key: "paper_only", label: "紙のみ", color: "#854f0b", bg: "#fff8e8" },
    master_only: { key: "master_only", label: "マスタのみ", color: "#185fa5", bg: "#e8f0fe" },
    name_diff: { key: "name_diff", label: "名称差", color: "#0b5cab", bg: "#e7f1fb" },
    excluded: { key: "excluded", label: "対象外", color: "#666", bg: "#f0f0f0" },
    unmatched: { key: "unmatched", label: "未確認", color: "#5a7a90", bg: "#eef2f6" }
  };

  const NEXT_ACTION = {
    customer_name_diff: "同じ客先なら名称の対応を登録作業台で確定する。別客先なら取り違えを直す。",
    no_template: "紙が無いと確認できたら「紙台帳なし」にする。紙があるなら登録作業台でテンプレートを登録する。",
    missing_page: "不足ページの紙をスキャン／登録する。ページ数が違うなら表記を直す。",
    paper_only_item: "名称差なら対応を付ける。追加が必要なら確認票の回答後に登録する（自動削除・自動追加はしない）。",
    master_only_item: "紙に載せない運用なら「マスタに残す」。紙へ追加が必要ならテンプレートを直す。マスタから勝手に消さない。",
    rental: "レンタル（R）の有無を確認し、一致する品目へ対応付ける。"
  };

  function describeIssue(kind, ctx) {
    const c = ctx || {};
    const excel = c.excelName || c.customerNameRaw || "";
    const master = c.masterName || c.customerName || "";
    const map = {
      customer_name_diff: {
        title: "客先名の表記が違います",
        why: `紙／Excelの「${excel}」とマスタの「${master}」が一致していません。`,
        ask: "この2つの客先名は同じ店舗ですか？",
        choices: [
          { v: "same", t: "同じ客先です" },
          { v: "different", t: "別の客先です" },
          { v: "excluded", t: "対象外（取引終了など）" },
          { v: "hold", t: "分からないので保留" }
        ]
      },
      no_template: {
        title: "調査した範囲では紙台帳テンプレートがありません",
        why: "対象Excelの調査を終えたあとでも、この客先の紙台帳テンプレートが見つかりません。",
        ask: "この客先は紙台帳を使わない運用ですか？　取引は続いていますか？",
        choices: [
          { v: "no_paper", t: "紙台帳なし（確認済）" },
          { v: "has_paper", t: "紙はある（まだ登録していない）" },
          { v: "excluded", t: "対象外" },
          { v: "hold", t: "保留" }
        ]
      },
      missing_page: {
        title: "紙台帳のページが不足しています",
        why: `必要なページ数は ${c.pageCount || "?"} 枚ですが、登録済みは ${c.havePages || 0} 枚です。`,
        ask: "この客先の台帳は全部で何ページありますか？　不足ページはありませんか？",
        choices: [
          { v: "pages_ok", t: "ページは揃っている（再確認する）" },
          { v: "hold", t: "保留" }
        ]
      },
      paper_only_item: {
        title: "紙にある品目がマスタにありません",
        why: `紙の「${excel}」に対応する取扱品目が、この客先のマスタに見つかりません。`,
        ask: "この品目は現在も取り扱っていますか？　別の正式名称ですか？",
        choices: [
          { v: "same_item", t: "同じ品物（名称差）" },
          { v: "add_needed", t: "マスタへ追加が必要" },
          { v: "paper_fix", t: "紙側の修正が必要" },
          { v: "excluded", t: "対象外" },
          { v: "hold", t: "保留" }
        ]
      },
      master_only_item: {
        title: "マスタにある品目が紙にありません",
        why: `マスタの「${master}」は紙台帳に載っていません（自動では削除しません）。`,
        ask: "この品目は現在も取り扱っていますか？　紙に載せない運用ですか？",
        choices: [
          { v: "keep_master", t: "マスタに残す（紙非掲載でよい）" },
          { v: "add_to_paper", t: "紙／テンプレートへ追加が必要" },
          { v: "excluded", t: "対象外（取扱終了）" },
          { v: "hold", t: "保留" }
        ]
      },
      rental: {
        title: "レンタル（R）区分の確認",
        why: `「${excel || master}」のレンタル区分が一致しない、または未確認です。`,
        ask: "この品物はレンタル品ですか？",
        choices: [
          { v: "rental_yes", t: "レンタル品です" },
          { v: "rental_no", t: "レンタルではありません" },
          { v: "hold", t: "保留" }
        ]
      }
    };
    const base = map[kind] || {
      title: "確認が必要です",
      why: c.why || "自動では照合完了と判定できません。",
      ask: c.ask || "内容を確認してください。",
      choices: [
        { v: "resolved", t: "解決した" },
        { v: "hold", t: "保留" },
        { v: "excluded", t: "対象外" }
      ]
    };
    return Object.assign({ nextOk: NEXT_ACTION[kind] || "回答に沿って登録作業台で対応する。" }, base);
  }

  function ensurePublicNo(store, iss) {
    if (iss.publicNo) return iss.publicNo;
    store.ticketSeq = (Number(store.ticketSeq) || 0) + 1;
    iss.publicNo = "K-" + String(store.ticketSeq).padStart(3, "0");
    return iss.publicNo;
  }

  function issueIsOpen(iss) {
    if (!iss) return false;
    if (iss.status === "resolved" || iss.status === "excluded") return false;
    if (iss.answer) {
      const ch = iss.answer.choice;
      if (["keep_master", "excluded", "same", "same_item", "no_paper", "resolved"].includes(ch)) return false;
      if (ch === "hold") return true;
    }
    return iss.status === "open" || iss.status === "held" || iss.status === "answered" || !iss.answer;
  }

  function upsertIssue(store, id, fields, opts) {
    const allowCreate = !opts || opts.allowCreate !== false;
    const prev = store.issues[id];
    if (!prev && !allowCreate) return null;
    const next = {
      ...(prev || {}),
      ...fields,
      id,
      status: (prev && prev.status) || "open",
      answer: (prev && prev.answer) || null,
      createdAt: (prev && prev.createdAt) || new Date().toISOString(),
      ticketable: fields.ticketable !== false
    };
    if (prev && prev.answer) {
      next.answer = prev.answer;
      next.status = prev.status || "answered";
      next.publicNo = prev.publicNo || next.publicNo;
    }
    if (next.ticketable && issueIsOpen(next)) ensurePublicNo(store, next);
    store.issues[id] = next;
    return next;
  }

  /**
   * Excel読込結果から調査対象を自動更新。読込＝調査完了にはしない。
   * @returns {{ added, updated, recheck, targets }}
   */
  function syncSurveyFromExcel(isDemo, analyzeResult, fileList) {
    const store = loadStore(!!isDemo);
    const filesMeta = [];
    const list = fileList ? [...fileList] : [];
    const resultFiles = (analyzeResult && analyzeResult.files) || [];

    if (list.length) {
      list.forEach((f, i) => {
        const rf = resultFiles[i] || {};
        filesMeta.push({
          name: f.name || rf.fileName || rf.name || `file-${i + 1}`,
          size: f.size || rf.size || 0,
          lastModified: f.lastModified || rf.lastModified || 0,
          groupHint: rf.groupName || guessGroupFromResult(analyzeResult, f.name || rf.fileName) || ""
        });
      });
    } else {
      resultFiles.forEach((rf, i) => {
        filesMeta.push({
          name: rf.fileName || rf.name || `file-${i + 1}`,
          size: rf.size || 0,
          lastModified: rf.lastModified || 0,
          groupHint: rf.groupName || ""
        });
      });
    }

    let added = 0;
    let updated = 0;
    let recheck = 0;
    const now = new Date().toISOString();

    filesMeta.forEach(meta => {
      const fp = fileFingerprint(meta);
      const byFp = (store.survey.targets || []).find(t => t.fingerprint === fp);
      const byName = (store.survey.targets || []).find(t =>
        !byFp && t.fileName && meta.name && String(t.fileName).toLowerCase() === String(meta.name).toLowerCase()
      );

      if (byFp) {
        byFp.loadedAt = now;
        byFp.label = byFp.label || meta.name;
        byFp.fileName = meta.name;
        if (meta.groupHint && !byFp.groupName) byFp.groupName = meta.groupHint;
        if (byFp.status === "pending") byFp.status = "loaded";
        updated += 1;
        return;
      }

      if (byName) {
        // 同名だが中身（サイズ／更新日時）が変わった → 再確認
        byName.fingerprint = fp;
        byName.size = meta.size;
        byName.lastModified = meta.lastModified;
        byName.fileName = meta.name;
        byName.loadedAt = now;
        byName.status = "loaded";
        byName.reviewedAt = null;
        byName.note = (byName.note ? byName.note + " / " : "") + "ファイルが変わったため再確認が必要";
        if (meta.groupHint) byName.groupName = byName.groupName || meta.groupHint;
        store.survey.allTargetsReviewed = false;
        recheck += 1;
        updated += 1;
        return;
      }

      store.survey.targets.push({
        id: "svy_" + Math.abs(hashStr(fp)).toString(36) + "_" + Date.now().toString(36).slice(-4),
        fingerprint: fp,
        label: meta.name,
        fileName: meta.name,
        fileNameHint: meta.name,
        groupName: meta.groupHint || "",
        size: meta.size,
        lastModified: meta.lastModified,
        status: "loaded",
        loadedAt: now,
        reviewedAt: null,
        note: "登録作業台のExcel読込から自動追加"
      });
      store.survey.allTargetsReviewed = false;
      added += 1;
    });

    // Excel上で見えた客先を「確認作業中」候補に
    const blocks = [];
    resultFiles.forEach(f => {
      (f.blocks || f.customers || []).forEach(b => blocks.push(b));
    });
    if (analyzeResult && Array.isArray(analyzeResult.blocks)) {
      analyzeResult.blocks.forEach(b => blocks.push(b));
    }
    blocks.forEach(b => {
      if (!b) return;
      const masterName = b.matchedCustomer || b.customerMaster || b.masterName || "";
      const excelName = b.customerName || b.excelName || b.label || "";
      const key = String(b.customerId || masterName || excelName || "").trim();
      if (!key) return;
      const prev = store.customers[key] || {};
      store.customers[key] = {
        ...prev,
        seenInExcelAt: now,
        lastExcelName: excelName || prev.lastExcelName || "",
        inProgress: prev.overrideStatus ? prev.inProgress : true
      };
    });

    saveStore(!!isDemo, store);
    return { added, updated, recheck, targets: store.survey.targets };
  }

  function guessGroupFromResult(result, fileName) {
    if (!result) return "";
    const files = result.files || [];
    const hit = files.find(f => (f.fileName || f.name) === fileName);
    if (hit && hit.groupName) return hit.groupName;
    const groups = new Set();
    (result.blocks || []).forEach(b => {
      if (b && b.groupName) groups.add(b.groupName);
    });
    if (groups.size === 1) return [...groups][0];
    return "";
  }

  function surveyIsComplete(store) {
    const targets = store.survey.targets || [];
    if (!targets.length) return false;
    if (!store.survey.allTargetsReviewed) return false;
    return targets.every(t => t.status === "reviewed" || t.status === "skipped");
  }

  function computeSnapshot(ctx) {
    const c = ctx || {};
    const store = loadStore(!!c.isDemo);
    const customers = Array.isArray(c.customers) ? c.customers : [];
    const templates = Array.isArray(c.templates) ? c.templates : [];
    const getItems = typeof c.getItemsForCustomer === "function"
      ? c.getItemsForCustomer
      : () => [];
    const custAliases = c.customerAliases || {};
    const itemAliases = c.itemAliases || {};
    const surveyComplete = surveyIsComplete(store);

    const tplsByCust = new Map();
    templates.forEach(t => {
      if (!t) return;
      const keys = [String(t.customerId || ""), String(t.customerLabel || "")].filter(Boolean);
      keys.forEach(k => {
        if (!tplsByCust.has(k)) tplsByCust.set(k, []);
        tplsByCust.get(k).push(t);
      });
    });

    const activeIssueIds = new Set();
    const rows = [];

    customers.forEach(cust => {
      if (!cust || !cust.name) return;
      const name = cust.name;
      const cid = String(cust.id || name);
      const meta = store.customers[cid] || store.customers[name] || {};
      const groupName = (cust.groups && cust.groups[0]) || cust.group || "";

      if (meta.overrideStatus === "excluded") {
        rows.push(rowBase({
          customerKey: cid, customerName: name, groupName, status: "excluded",
          templateCount: 0, pageCountExpected: 0, pageCountHave: 0,
          items: [], issueIds: [], registered: false, matched: false, readVerified: false
        }));
        return;
      }
      if (meta.overrideStatus === "no_paper_confirmed") {
        rows.push(rowBase({
          customerKey: cid, customerName: name, groupName, status: "no_paper_confirmed",
          templateCount: 0, pageCountExpected: 0, pageCountHave: 0,
          items: [], issueIds: [], registered: false, matched: false, readVerified: false
        }));
        return;
      }

      let tpls = tplsByCust.get(cid) || tplsByCust.get(name) || [];
      const uniq = new Map();
      tpls.forEach(t => uniq.set(t.templateId, t));
      tpls = [...uniq.values()];

      const issueIds = [];
      const itemRows = [];
      const masterItems = getItems(name) || [];
      const masterByKey = new Map();
      masterItems.forEach(p => {
        const k = itemKey(p.name);
        if (k) masterByKey.set(k, p);
        if (p.code) masterByKey.set(normName(p.code), p);
      });
      const aliasMap = itemAliases[cid] || itemAliases[name] || {};
      const registered = tpls.length > 0;
      const seenInExcel = !!(meta.seenInExcelAt || meta.inProgress);

      // —— 未調査: テンプレなし＆調査未完了 → 確認事項を作らない ——
      if (!registered) {
        if (!surveyComplete) {
          const status = seenInExcel ? "in_progress" : "unsurveyed";
          rows.push(rowBase({
            customerKey: cid, customerName: name, groupName, status,
            templateCount: 0, pageCountExpected: 0, pageCountHave: 0,
            items: [], issueIds: [], registered: false, matched: false, readVerified: false
          }));
          return;
        }
        // 調査完了後もテンプレなし → 確認事項を1件だけ（紙なし確認）
        const id = issueId(`no_template:${cid}`);
        const desc = describeIssue("no_template", {});
        const iss = upsertIssue(store, id, {
          kind: "no_template",
          customerKey: cid,
          customerName: name,
          groupName,
          ticketable: true,
          ...desc
        });
        if (iss) {
          issueIds.push(id);
          activeIssueIds.add(id);
        }
        const open = issueIds.some(iid => issueIsOpen(store.issues[iid]));
        rows.push(rowBase({
          customerKey: cid, customerName: name, groupName,
          status: open ? "needs_review" : "no_paper_confirmed",
          templateCount: 0, pageCountExpected: 0, pageCountHave: 0,
          items: [], issueIds, registered: false, matched: false, readVerified: false
        }));
        return;
      }

      let pageCountExpected = 1;
      let pageCountHave = tpls.length;
      tpls.forEach(t => {
        const pc = Number(t.page && t.page.pageCount) || 1;
        if (pc > pageCountExpected) pageCountExpected = pc;
        const label = String(t.customerLabel || "");
        if (!label) return;
        const ln = normName(label);
        const mn = normName(name);
        if (ln && mn && ln !== mn) {
          const aliasHit = Object.entries(custAliases).some(([ek, mv]) =>
            (normName(ek) === ln && normName(mv) === mn) || (normName(ek) === mn && normName(mv) === ln)
          );
          if (!aliasHit) {
            const id = issueId(`customer_name_diff:${cid}:${ln}`);
            const desc = describeIssue("customer_name_diff", { excelName: label, masterName: name });
            upsertIssue(store, id, {
              kind: "customer_name_diff",
              customerKey: cid, customerName: name, groupName,
              excelName: label, masterName: name, ticketable: true, ...desc
            });
            issueIds.push(id);
            activeIssueIds.add(id);
          }
        }
      });

      if (pageCountHave < pageCountExpected) {
        const id = issueId(`missing_page:${cid}:${pageCountExpected}`);
        const desc = describeIssue("missing_page", { pageCount: pageCountExpected, havePages: pageCountHave });
        upsertIssue(store, id, {
          kind: "missing_page",
          customerKey: cid, customerName: name, groupName,
          pageCount: pageCountExpected, havePages: pageCountHave, ticketable: true, ...desc
        });
        issueIds.push(id);
        activeIssueIds.add(id);
      }

      const paperKeys = new Set();
      tpls.forEach(t => {
        (t.rows || []).filter(r => r && r.enabled && r.printedName).forEach(r => {
          const printed = String(r.printedName || "");
          const pk = itemKey(printed);
          paperKeys.add(pk);
          const aliasTo = aliasMap[pk] || aliasMap[normName(printed)];
          const resolvedName = aliasTo || r.itemLabel || printed;
          const rk = itemKey(resolvedName);
          const hit = masterByKey.get(rk) || masterByKey.get(pk)
            || (r.itemCode && masterByKey.get(normName(r.itemCode)));
          if (hit) {
            itemRows.push({
              key: pk,
              name: hit.name,
              code: hit.code || r.itemCode || "",
              status: aliasTo && itemKey(aliasTo) !== pk ? "name_diff" : "matched",
              source: "both"
            });
          } else {
            const id = issueId(`paper_only:${cid}:${pk}`);
            const desc = describeIssue("paper_only_item", { excelName: printed });
            upsertIssue(store, id, {
              kind: "paper_only_item",
              customerKey: cid, customerName: name, groupName,
              excelName: printed, ticketable: true, ...desc
            });
            issueIds.push(id);
            activeIssueIds.add(id);
            itemRows.push({ key: pk, name: printed, code: r.itemCode || "", status: "paper_only", source: "paper" });
          }
        });
      });

      masterItems.forEach(p => {
        const mk = itemKey(p.name);
        if (!mk || paperKeys.has(mk)) return;
        const covered = Object.entries(aliasMap).some(([ek, master]) => itemKey(master) === mk && paperKeys.has(ek));
        if (covered) return;
        const id = issueId(`master_only:${cid}:${mk}`);
        const ans = store.issues[id];
        const settled = ans && ans.answer && (ans.answer.choice === "excluded" || ans.answer.choice === "keep_master");
        if (settled) {
          itemRows.push({ key: mk, name: p.name, code: p.code || "", status: "excluded", source: "master" });
          return;
        }
        const desc = describeIssue("master_only_item", { masterName: p.name });
        upsertIssue(store, id, {
          kind: "master_only_item",
          customerKey: cid, customerName: name, groupName,
          masterName: p.name, itemCode: p.code || "", ticketable: true, ...desc
        });
        issueIds.push(id);
        activeIssueIds.add(id);
        itemRows.push({ key: mk, name: p.name, code: p.code || "", status: "master_only", source: "master" });
      });

      const readVerified = tpls.every(t => t.labMeta && t.labMeta.readVerifiedAt);
      const blocking = issueIds.filter(id => issueIsOpen(store.issues[id]));
      let status = "matched";
      if (blocking.length) status = "needs_review";
      else if (pageCountHave < pageCountExpected) status = "in_progress";
      else if (meta.matchedContentKey && tpls.some(t => contentKeyOf(t) && contentKeyOf(t) !== meta.matchedContentKey)) {
        status = "stale";
      } else {
        status = "matched";
        store.customers[cid] = {
          ...meta,
          matchedAt: meta.matchedAt || new Date().toISOString(),
          matchedContentKey: tpls.map(contentKeyOf).filter(Boolean).sort().join(",")
        };
      }

      rows.push(rowBase({
        customerKey: cid,
        customerName: name,
        groupName,
        status,
        templateCount: tpls.length,
        pageCountExpected,
        pageCountHave,
        items: itemRows,
        issueIds: [...new Set(issueIds)],
        registered: true,
        matched: status === "matched",
        readVerified: !!readVerified,
        templates: tpls.map(t => ({
          templateId: t.templateId,
          sheetKey: sheetKeyOfTpl(t),
          registeredAt: t.labMeta && t.labMeta.registeredAt,
          readVerifiedAt: t.labMeta && t.labMeta.readVerifiedAt
        }))
      }));
    });

    // 未調査由来の古い no_template を掃除（回答なしのみ）
    Object.keys(store.issues).forEach(id => {
      const iss = store.issues[id];
      if (!iss || iss.kind !== "no_template") return;
      if (iss.answer) {
        activeIssueIds.add(id);
        return;
      }
      if (!surveyComplete || !activeIssueIds.has(id)) {
        delete store.issues[id];
      }
    });

    saveStore(!!c.isDemo, store);

    const openIssues = Object.values(store.issues).filter(i => {
      if (!i || !issueIsOpen(i) || i.ticketable === false) return false;
      if (i.kind === "no_template" && !surveyComplete) return false;
      const crow = rows.find(r => r.customerKey === i.customerKey || r.customerName === i.customerName);
      if (crow && (crow.status === "unsurveyed" || crow.status === "in_progress") && i.kind === "no_template") return false;
      if (crow && crow.status === "unsurveyed") return false;
      return true;
    });

    const counts = countByStatus(rows);
    return {
      store,
      surveyComplete,
      survey: store.survey,
      customers: rows,
      issues: store.issues,
      openIssueCount: openIssues.length,
      counts,
      statusMeta: STATUS,
      itemStatusMeta: ITEM_STATUS
    };
  }

  function contentKeyOf(t) {
    return (t && (t.contentKey || (t.labMeta && t.labMeta.contentKey))) || "";
  }

  function rowBase(o) {
    return Object.assign({
      templateCount: 0,
      pageCountExpected: 0,
      pageCountHave: 0,
      items: [],
      issueIds: [],
      registered: false,
      matched: false,
      readVerified: false,
      templates: []
    }, o);
  }

  function countByStatus(rows) {
    const c = {};
    Object.keys(STATUS).forEach(k => { c[k] = 0; });
    (rows || []).forEach(r => { c[r.status] = (c[r.status] || 0) + 1; });
    return c;
  }

  function answerIssue(isDemo, id, answer) {
    const store = loadStore(isDemo);
    const iss = store.issues[id];
    if (!iss) return null;
    iss.answer = {
      choice: answer.choice || "",
      note: answer.note || "",
      formalName: answer.formalName || "",
      by: answer.by || "",
      at: new Date().toISOString()
    };
    const ch = iss.answer.choice;
    if (ch === "hold") iss.status = "held";
    else if (ch === "excluded" || ch === "no_paper") {
      iss.status = "excluded";
      if (iss.customerKey) {
        const ov = ch === "no_paper" ? "no_paper_confirmed" : "excluded";
        store.customers[iss.customerKey] = {
          ...(store.customers[iss.customerKey] || {}),
          overrideStatus: ov,
          note: iss.answer.note || ""
        };
      }
    } else if (ch === "has_paper") {
      iss.status = "answered";
      if (iss.customerKey) {
        store.customers[iss.customerKey] = {
          ...(store.customers[iss.customerKey] || {}),
          inProgress: true,
          overrideStatus: null
        };
      }
    } else iss.status = "answered";
    ensurePublicNo(store, iss);
    saveStore(isDemo, store);
    return iss;
  }

  function buildTicketRows(snapshot, filter) {
    const f = filter || {};
    const snap = snapshot || {};
    const issues = Object.values(snap.issues || {});
    const custMap = new Map((snap.customers || []).map(r => [r.customerKey, r]));
    return issues.filter(iss => {
      if (!iss || iss.ticketable === false) return false;
      if (iss.kind === "no_template" && !snap.surveyComplete) return false;
      const crow = custMap.get(iss.customerKey);
      if (crow && crow.status === "unsurveyed") return false;
      if (f.groupName && iss.groupName !== f.groupName) return false;
      if (f.customerName) {
        const q = String(f.customerName).trim();
        if (q && !String(iss.customerName || "").includes(q)) return false;
      }
      if (f.openOnly !== false && !issueIsOpen(iss)) return false;
      if (f.openOnly === false && f.onlyOpen) return issueIsOpen(iss);
      return true;
    }).map(iss => {
      const desc = describeIssue(iss.kind, iss);
      return {
        issueId: iss.id,
        publicNo: iss.publicNo || "",
        groupName: iss.groupName || "",
        customerName: iss.customerName || "",
        customerKey: iss.customerKey || "",
        problem: iss.title || desc.title,
        why: iss.why || desc.why,
        ask: iss.ask || desc.ask,
        choices: (iss.choices || desc.choices || []).map(x => x.t || x).join(" / "),
        formalNameBlank: "",
        noteBlank: "",
        answeredBy: (iss.answer && iss.answer.by) || "",
        answeredAt: (iss.answer && iss.answer.at) || "",
        answerChoice: (iss.answer && iss.answer.choice) || "",
        nextAction: iss.nextOk || desc.nextOk || NEXT_ACTION[iss.kind] || "",
        status: iss.status || "open",
        kind: iss.kind
      };
    }).sort((a, b) => String(a.customerName).localeCompare(String(b.customerName), "ja")
      || String(a.publicNo).localeCompare(String(b.publicNo)));
  }

  /** 客先単位にまとめた確認票用 */
  function buildTicketGroups(snapshot, filter) {
    const rows = buildTicketRows(snapshot, filter);
    const map = new Map();
    rows.forEach(r => {
      const k = r.customerKey || r.customerName;
      if (!map.has(k)) {
        map.set(k, {
          customerKey: r.customerKey,
          customerName: r.customerName,
          groupName: r.groupName,
          problems: []
        });
      }
      map.get(k).problems.push(r);
    });
    return [...map.values()];
  }

  function ticketsToCsv(rows) {
    const header = [
      "確認番号", "内部参照", "グループ", "客先名", "問題", "なぜ問題か", "確認事項",
      "回答選択肢", "正式名称・補足", "確認者", "確認日", "回答", "回答後の対応", "状態"
    ];
    const lines = [header.join(",")];
    (rows || []).forEach(r => {
      const cells = [
        r.publicNo, r.issueId, r.groupName, r.customerName, r.problem, r.why, r.ask,
        r.choices, r.formalNameBlank, r.answeredBy, r.answeredAt, r.answerChoice, r.nextAction, r.status
      ].map(v => `"${String(v ?? "").replace(/"/g, '""')}"`);
      lines.push(cells.join(","));
    });
    return "\uFEFF" + lines.join("\r\n");
  }

  function groupProgress(rows) {
    const map = new Map();
    (rows || []).forEach(r => {
      const g = r.groupName || "（未分類）";
      if (!map.has(g)) {
        map.set(g, { groupName: g, total: 0, matched: 0, needs_review: 0, unsurveyed: 0, in_progress: 0, other: 0 });
      }
      const o = map.get(g);
      o.total += 1;
      if (r.status === "matched") o.matched += 1;
      else if (r.status === "needs_review") o.needs_review += 1;
      else if (r.status === "unsurveyed") o.unsurveyed += 1;
      else if (r.status === "in_progress") o.in_progress += 1;
      else o.other += 1;
    });
    return [...map.values()].sort((a, b) => a.groupName.localeCompare(b.groupName, "ja"));
  }

  global.LedgerIntegrity = {
    STORE_PROD,
    STORE_DEMO,
    STATUS,
    ITEM_STATUS,
    loadStore,
    saveStore,
    mergeStoreProtect,
    computeSnapshot,
    answerIssue,
    describeIssue,
    buildTicketRows,
    buildTicketGroups,
    ticketsToCsv,
    syncSurveyFromExcel,
    groupProgress,
    issueId,
    issueIsOpen
  };
})(typeof window !== "undefined" ? window : globalThis);
