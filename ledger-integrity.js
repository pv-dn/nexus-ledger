/**
 * マスタ整合性（Phase I）— 端末内のみ。共有マスタ・伝票・履歴には書かない。
 * 照合メタは localStorage。移行パック同梱で PC↔タブレット手渡し。
 */
(function (global) {
  const STORE_PROD = "lg_integrity_meta_v1";
  const STORE_DEMO = "lg_integrity_meta_demo_v1";

  function storeKey(isDemo) {
    return isDemo ? STORE_DEMO : STORE_PROD;
  }

  function emptyStore() {
    return {
      version: 1,
      updatedAt: "",
      survey: {
        targets: [],
        allTargetsReviewed: false,
        markedCompleteAt: null,
        markedCompleteBy: ""
      },
      issues: {},
      customers: {}
    };
  }

  function loadStore(isDemo) {
    try {
      const raw = localStorage.getItem(storeKey(isDemo));
      if (!raw) return emptyStore();
      const d = JSON.parse(raw);
      if (!d || typeof d !== "object") return emptyStore();
      d.survey = d.survey || emptyStore().survey;
      d.survey.targets = Array.isArray(d.survey.targets) ? d.survey.targets : [];
      d.issues = d.issues && typeof d.issues === "object" ? d.issues : {};
      d.customers = d.customers && typeof d.customers === "object" ? d.customers : {};
      d.version = 1;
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
      markedCompleteBy: cur.survey.markedCompleteBy || ""
    };
    const seen = new Set(out.survey.targets.map(t => t.id));
    (inc.survey.targets || []).forEach(t => {
      if (!t || !t.id || seen.has(t.id)) return;
      out.survey.targets.push(t);
      seen.add(t.id);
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

  function parsePage(text) {
    if (global.LedgerExcelAnalyze && LedgerExcelAnalyze.parseCustomerPageLabel) {
      return LedgerExcelAnalyze.parseCustomerPageLabel(text);
    }
    return { original: text, baseName: text, pageIndex: 1, pageCount: 1, sheetKey: "1", hasPageMark: false };
  }

  function sheetKeyOfTpl(t) {
    if (global.LedgerTemplateLab && LedgerTemplateLab.sheetKeyOf) return LedgerTemplateLab.sheetKeyOf(t);
    return String((t && t.page && t.page.sheetKey) || "1");
  }

  function itemKey(name) {
    if (global.LedgerExcelAnalyze && LedgerExcelAnalyze.normItemKey) return LedgerExcelAnalyze.normItemKey(name);
    return normName(name);
  }

  const STATUS = {
    matched: { key: "matched", label: "照合済", color: "#0f6e56", bg: "#e7f6ee" },
    unmatched: { key: "unmatched", label: "未照合", color: "#5a7a90", bg: "#eef2f6" },
    name_alias: { key: "name_alias", label: "名称差確認済", color: "#185fa5", bg: "#e8f0fe" },
    item_mismatch: { key: "item_mismatch", label: "品目不一致", color: "#854f0b", bg: "#fff8e8" },
    no_paper_pending: { key: "no_paper_pending", label: "紙なし(調査中)", color: "#854f0b", bg: "#fff3e0" },
    no_paper_confirmed: { key: "no_paper_confirmed", label: "紙なし(確認済)", color: "#5a4010", bg: "#f5e6cc" },
    excluded: { key: "excluded", label: "対象外", color: "#666", bg: "#f0f0f0" },
    duplicate: { key: "duplicate", label: "重複候補", color: "#993556", bg: "#fce8ef" },
    stale: { key: "stale", label: "照合後に変更", color: "#993c1d", bg: "#fde8e4" },
    partial: { key: "partial", label: "一部のみ", color: "#0b5cab", bg: "#e7f1fb" }
  };

  const ITEM_STATUS = {
    matched: { key: "matched", label: "照合済", color: "#0f6e56", bg: "#e7f6ee" },
    paper_only: { key: "paper_only", label: "紙のみ", color: "#854f0b", bg: "#fff8e8" },
    master_only: { key: "master_only", label: "マスタのみ", color: "#185fa5", bg: "#e8f0fe" },
    name_diff: { key: "name_diff", label: "名称差", color: "#0b5cab", bg: "#e7f1fb" },
    excluded: { key: "excluded", label: "対象外", color: "#666", bg: "#f0f0f0" },
    unmatched: { key: "unmatched", label: "未確認", color: "#5a7a90", bg: "#eef2f6" }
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
        title: "対応する紙台帳テンプレートがありません",
        why: c.surveyComplete
          ? "対象Excelの調査完了後も、この客先のテンプレートが見つかりません。"
          : "まだ読み込んでいない／確認していないExcelがあるため、「紙台帳なし」とは断定できません。",
        ask: c.surveyComplete
          ? "この客先は紙台帳を使わない運用ですか？　取引は続いていますか？"
          : "対象のExcelはすべて確認しましたか？　この客先の紙台帳はありますか？",
        choices: c.surveyComplete
          ? [
            { v: "no_paper", t: "紙台帳なし（確認済）" },
            { v: "has_paper", t: "紙はある（Excel未登録）" },
            { v: "excluded", t: "対象外" },
            { v: "hold", t: "保留" }
          ]
          : [
            { v: "pending_survey", t: "調査継続（Excel未確認あり）" },
            { v: "hold", t: "保留" }
          ]
      },
      missing_page: {
        title: "紙台帳のページが不足しています",
        why: `必要なページ数は ${c.pageCount || "?"} 枚ですが、登録テンプレートは ${c.havePages || 0} 枚です。`,
        ask: `この客先の台帳は全部で何ページありますか？　不足ページはありませんか？`,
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
        why: `マスタの「${master}」は紙台帳テンプレートに載っていません（削除は自動ではしません）。`,
        ask: "この品目は現在も取り扱っていますか？　紙に載せない運用ですか？",
        choices: [
          { v: "keep_master", t: "マスタに残す（紙非掲載でよい）" },
          { v: "add_to_paper", t: "紙／テンプレへ追加が必要" },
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
    return map[kind] || {
      title: "確認が必要です",
      why: c.why || "自動では照合完了と判定できません。",
      ask: c.ask || "内容を確認してください。",
      choices: [
        { v: "resolved", t: "解決した" },
        { v: "hold", t: "保留" },
        { v: "excluded", t: "対象外" }
      ]
    };
  }

  /**
   * @param {object} ctx
   *  customers, prices, templates, customerAliases, itemAliases, isDemo,
   *  getItemsForCustomer(name) => [{code,name}]
   */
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
    const surveyComplete = !!store.survey.allTargetsReviewed
      && (store.survey.targets || []).every(t => t.status === "reviewed" || t.status === "skipped");

    const tplsByCust = new Map();
    templates.forEach(t => {
      if (!t) return;
      const keys = [String(t.customerId || ""), String(t.customerLabel || "")].filter(Boolean);
      keys.forEach(k => {
        if (!tplsByCust.has(k)) tplsByCust.set(k, []);
        tplsByCust.get(k).push(t);
      });
    });

    const aliasRev = {};
    Object.entries(custAliases).forEach(([excelKey, master]) => {
      const mk = normName(master);
      if (!aliasRev[mk]) aliasRev[mk] = [];
      aliasRev[mk].push(excelKey);
    });

    const rows = [];
    const openIssues = [];

    customers.forEach(cust => {
      if (!cust || !cust.name) return;
      const name = cust.name;
      const cid = String(cust.id || name);
      const meta = store.customers[cid] || store.customers[name] || {};
      if (meta.overrideStatus === "excluded") {
        rows.push({
          customerKey: cid,
          customerName: name,
          groupName: (cust.groups && cust.groups[0]) || cust.group || "",
          status: "excluded",
          templateCount: 0,
          pageCountExpected: 0,
          pageCountHave: 0,
          items: [],
          issueIds: [],
          registered: false,
          matched: false,
          readVerified: false
        });
        return;
      }

      let tpls = tplsByCust.get(cid) || tplsByCust.get(name) || [];
      // エイリアス経由のテンプレ（customerLabel がExcel名のまま等）は customerId で紐づく想定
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
            openIssues.push(upsertIssue(store, id, {
              kind: "customer_name_diff",
              customerKey: cid,
              customerName: name,
              groupName: (cust.groups && cust.groups[0]) || cust.group || "",
              excelName: label,
              masterName: name,
              ...desc
            }));
            issueIds.push(id);
          }
        }
      });
      if (tpls.length && pageCountHave < pageCountExpected) {
        const id = issueId(`missing_page:${cid}:${pageCountExpected}`);
        const desc = describeIssue("missing_page", { pageCount: pageCountExpected, havePages: pageCountHave });
        openIssues.push(upsertIssue(store, id, {
          kind: "missing_page",
          customerKey: cid,
          customerName: name,
          groupName: (cust.groups && cust.groups[0]) || cust.group || "",
          ...desc,
          pageCount: pageCountExpected,
          havePages: pageCountHave
        }));
        issueIds.push(id);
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
            const desc = describeIssue("paper_only_item", { excelName: printed, masterName: "" });
            openIssues.push(upsertIssue(store, id, {
              kind: "paper_only_item",
              customerKey: cid,
              customerName: name,
              excelName: printed,
              ...desc
            }));
            issueIds.push(id);
            itemRows.push({
              key: pk,
              name: printed,
              code: r.itemCode || "",
              status: "paper_only",
              source: "paper"
            });
          }
        });
      });

      masterItems.forEach(p => {
        const mk = itemKey(p.name);
        if (!mk) return;
        if (paperKeys.has(mk)) return;
        // 紙側エイリアスで既に紙キーへ解決済みならスキップ
        const covered = Object.entries(aliasMap).some(([ek, master]) => itemKey(master) === mk && paperKeys.has(ek));
        if (covered) return;
        if (!tpls.length) return; // テンプレ無しのときはマスタのみ品目を一括で出さない（紙なし状態で扱う）
        const ans = store.issues[issueId(`master_only:${cid}:${mk}`)];
        const excluded = ans && ans.answer && (ans.answer.choice === "excluded" || ans.answer.choice === "keep_master");
        if (excluded) {
          itemRows.push({
            key: mk,
            name: p.name,
            code: p.code || "",
            status: "excluded",
            source: "master"
          });
          return;
        }
        const id = issueId(`master_only:${cid}:${mk}`);
        const desc = describeIssue("master_only_item", { masterName: p.name, excelName: "" });
        openIssues.push(upsertIssue(store, id, {
          kind: "master_only_item",
          customerKey: cid,
          customerName: name,
          masterName: p.name,
          itemCode: p.code || "",
          ...desc
        }));
        issueIds.push(id);
        itemRows.push({
          key: mk,
          name: p.name,
          code: p.code || "",
          status: "master_only",
          source: "master"
        });
      });

      let status = "unmatched";
      const registered = tpls.length > 0;
      const readVerified = tpls.length > 0 && tpls.every(t => t.labMeta && t.labMeta.readVerifiedAt);
      const blocking = issueIds.filter(id => {
        const iss = store.issues[id];
        if (!iss) return true;
        if (iss.status === "resolved" || iss.status === "excluded") return false;
        if (iss.answer && (iss.answer.choice === "keep_master" || iss.answer.choice === "excluded" || iss.answer.choice === "same" || iss.answer.choice === "same_item")) return false;
        return iss.status !== "answered" || !iss.answer;
      });

      if (!registered) {
        status = surveyComplete ? "no_paper_confirmed" : "no_paper_pending";
        if (status === "no_paper_pending" || (status === "no_paper_confirmed" && meta.overrideStatus !== "no_paper_confirmed")) {
          const id = issueId(`no_template:${cid}`);
          const desc = describeIssue("no_template", { surveyComplete });
          openIssues.push(upsertIssue(store, id, {
            kind: "no_template",
            customerKey: cid,
            customerName: name,
            groupName: (cust.groups && cust.groups[0]) || cust.group || "",
            surveyComplete,
            ...desc
          }));
          issueIds.push(id);
          if (!surveyComplete) status = "no_paper_pending";
          else if (meta.overrideStatus === "no_paper_confirmed") status = "no_paper_confirmed";
          else status = "no_paper_pending"; // 要人確認後に confirmed
        }
        if (meta.overrideStatus === "no_paper_confirmed") status = "no_paper_confirmed";
      } else if (blocking.length) {
        status = "item_mismatch";
        if (pageCountHave < pageCountExpected) status = "partial";
      } else if (pageCountHave < pageCountExpected) {
        status = "partial";
      } else {
        // 全ページ・紙品目解決・マスタのみは keep/excluded 回答済み
        status = "matched";
      }

      // 名称差エイリアスのみで matched にしない（上で items も見ている）
      if (registered && status === "matched" && aliasRev[normName(name)] && aliasRev[normName(name)].length) {
        // 名称差確認済みでも品目が揃っていれば matched のまま。部分なら name_alias
      }
      if (registered && status === "item_mismatch" && aliasRev[normName(name)]) {
        // keep item_mismatch as primary
      }

      rows.push({
        customerKey: cid,
        customerName: name,
        groupName: (cust.groups && cust.groups[0]) || cust.group || "",
        status,
        templateCount: tpls.length,
        pageCountExpected,
        pageCountHave,
        items: itemRows,
        issueIds: [...new Set(issueIds)],
        registered,
        matched: status === "matched",
        readVerified: !!readVerified,
        templates: tpls.map(t => ({
          templateId: t.templateId,
          sheetKey: sheetKeyOfTpl(t),
          registeredAt: t.labMeta && t.labMeta.registeredAt,
          readVerifiedAt: t.labMeta && t.labMeta.readVerifiedAt
        }))
      });
    });

    saveStore(!!c.isDemo, store);
    return {
      store,
      surveyComplete,
      survey: store.survey,
      customers: rows,
      issues: store.issues,
      openIssueCount: Object.values(store.issues).filter(i => i && i.status !== "resolved" && i.status !== "excluded").length,
      statusMeta: STATUS,
      itemStatusMeta: ITEM_STATUS
    };
  }

  function upsertIssue(store, id, fields) {
    const prev = store.issues[id] || {};
    const next = {
      ...prev,
      ...fields,
      id,
      status: prev.status || "open",
      answer: prev.answer || null,
      createdAt: prev.createdAt || new Date().toISOString()
    };
    // 回答済みを計算で消さない
    if (prev.answer) {
      next.answer = prev.answer;
      next.status = prev.status || "answered";
    }
    store.issues[id] = next;
    return next;
  }

  function answerIssue(isDemo, issueId, answer) {
    const store = loadStore(isDemo);
    const iss = store.issues[issueId];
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
      if (ch === "no_paper" && iss.customerKey) {
        store.customers[iss.customerKey] = {
          ...(store.customers[iss.customerKey] || {}),
          overrideStatus: "no_paper_confirmed",
          note: iss.answer.note || ""
        };
      }
      if (ch === "excluded" && iss.customerKey && iss.kind === "no_template") {
        store.customers[iss.customerKey] = {
          ...(store.customers[iss.customerKey] || {}),
          overrideStatus: "excluded"
        };
      }
    } else iss.status = "answered";
    saveStore(isDemo, store);
    return iss;
  }

  function buildTicketRows(snapshot, filter) {
    const f = filter || {};
    const issues = Object.values((snapshot && snapshot.issues) || {});
    return issues.filter(iss => {
      if (!iss) return false;
      if (f.groupName && iss.groupName !== f.groupName) return false;
      if (f.customerName) {
        const q = String(f.customerName).trim();
        if (q && !String(iss.customerName || "").includes(q)) return false;
      }
      if (f.openOnly && (iss.status === "resolved" || iss.status === "excluded")) return false;
      return true;
    }).map(iss => {
      const desc = describeIssue(iss.kind, iss);
      return {
        issueId: iss.id,
        groupName: iss.groupName || "",
        customerName: iss.customerName || "",
        problem: iss.title || desc.title,
        why: iss.why || desc.why,
        ask: iss.ask || desc.ask,
        choices: (iss.choices || desc.choices || []).map(x => x.t || x).join(" / "),
        formalNameBlank: "",
        noteBlank: "",
        answeredBy: (iss.answer && iss.answer.by) || "",
        answeredAt: (iss.answer && iss.answer.at) || "",
        answerChoice: (iss.answer && iss.answer.choice) || "",
        nextAction: iss.nextOk || "回答を登録作業台／整合性画面に反映し、必要ならテンプレやエイリアスを更新してください。",
        status: iss.status || "open"
      };
    });
  }

  function ticketsToCsv(rows) {
    const header = [
      "確認ID", "グループ", "客先名", "問題", "なぜ問題か", "確認事項",
      "回答選択肢", "正式名称・補足", "確認者", "確認日", "回答", "回答後の対応", "状態"
    ];
    const lines = [header.join(",")];
    (rows || []).forEach(r => {
      const cells = [
        r.issueId, r.groupName, r.customerName, r.problem, r.why, r.ask,
        r.choices, r.formalNameBlank, r.answeredBy, r.answeredAt, r.answerChoice, r.nextAction, r.status
      ].map(v => `"${String(v ?? "").replace(/"/g, '""')}"`);
      lines.push(cells.join(","));
    });
    return "\uFEFF" + lines.join("\r\n");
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
    ticketsToCsv,
    issueId
  };
})(typeof window !== "undefined" ? window : globalThis);
