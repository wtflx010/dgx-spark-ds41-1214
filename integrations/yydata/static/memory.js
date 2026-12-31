import { createConfirm, escapeHtml } from "./js/core.js?v=984d3b60e805";

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const token = new URLSearchParams(location.search).get("token")
    || localStorage.getItem("smallmodelsToken")
    || "";
  const confirmAction = createConfirm();

  const LAYERS = {
    core: { code: "L0", label: "核心档案", desc: "每次对话始终生效" },
    project: { code: "L1", label: "项目记忆", desc: "按项目/仓库加载" },
    experience: { code: "L2", label: "经验与 SOP", desc: "按问题检索、跨项目复用" },
    episode: { code: "L3", label: "情景记忆", desc: "最近发生了什么，可过期" },
  };
  const KINDS = {
    preference: "偏好", rule: "规则", fact: "事实", decision: "决定",
    procedure: "流程", episode: "情景",
  };
  const STATUSES = { active: "已生效", candidate: "待确认", archived: "已归档" };
  const LAYER_DOT = { core: "#1d4ed8", project: "#0b7f57", experience: "#c27a17", episode: "#6d4bd1" };
  const STATUS_DOT = { active: "#0b7f57", candidate: "#c27a17", archived: "#8a9bb1" };

  const state = {
    items: [], stats: null, tree: null, graph: null, treeIndex: new Map(),
    view: "map", folderId: "all", selectedId: null, editing: null,
    searchQuery: "", searchHitIds: null, searchScores: new Map(), searchSeq: 0,
    loading: false, loadQueued: false, bound: false, mapNeedsFit: true,
    searchTimer: 0, layoutSaveTimer: 0, toastTimer: 0,
    insight: null, evidenceItems: [], evidenceTotal: 0, evidenceSeq: 0, evidenceTimer: 0, evidenceDetail: null,
  };

  let treeCollapsed = new Set();
  try {
    const stored = JSON.parse(localStorage.getItem("yydata-memory-tree-collapsed") || "[]");
    if (Array.isArray(stored)) treeCollapsed = new Set(stored.filter((v) => typeof v === "string"));
  } catch (_) { /* ignore */ }

  function toast(message, tone = "info") {
    const element = $("toast");
    if (!element) return;
    element.textContent = message;
    element.className = `toast ${tone}`;
    element.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { element.hidden = true; }, 4200);
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body) headers["Content-Type"] = "application/json";
    const response = await fetch(path, { ...options, headers });
    if (!response.ok) {
      let payload = {};
      try { payload = await response.json(); } catch (_) { payload = {}; }
      throw new Error(payload.message || `HTTP ${response.status}`);
    }
    const payload = await response.json();
    return payload.data;
  }

  function fmtTime(ts) {
    if (!ts) return "—";
    const d = new Date(Number(ts) * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtDate(ts) {
    if (!ts) return "—";
    const d = new Date(Number(ts) * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function layerLabel(layer) {
    const meta = LAYERS[layer] || { code: "", label: layer };
    return `${meta.code} ${meta.label}`.trim();
  }
  function chipsHtml(item) {
    return `<span class="memory-chip layer-${item.layer}">${escapeHtml(layerLabel(item.layer))}</span>`
      + `<span class="memory-chip scope">${escapeHtml(item.scope || "global")}</span>`
      + `<span class="memory-chip kind">${escapeHtml(KINDS[item.kind] || item.kind || "记忆")}</span>`
      + `<span class="memory-chip status-${item.status}">${escapeHtml(STATUSES[item.status] || item.status)}</span>`;
  }
  function statusActions(item) {
    const btns = [];
    if (item.status === "candidate") btns.push(`<button type="button" class="primary" data-memory-action="activate">✓ 确认生效</button>`);
    if (item.status === "active") btns.push(`<button type="button" data-memory-action="archive">归档</button>`);
    if (item.status === "archived") btns.push(`<button type="button" data-memory-action="activate">恢复</button>`);
    btns.push(`<button type="button" data-memory-action="edit">编辑</button>`);
    btns.push(`<button type="button" class="danger" data-memory-action="delete">删除</button>`);
    return btns.join("");
  }

  // ── stats / directory / archive ─────────────────────────────────────
  function renderStats() {
    const box = $("memory-stats");
    if (!box) return;
    const s = state.stats;
    if (!s) { box.innerHTML = ""; return; }
    box.innerHTML = `<span class="mts-item"><b>${s.total || 0}</b> 条记忆</span>`
      + `<span class="mts-item mts-active"><b>${s.active || 0}</b> 已生效</span>`;
  }

  function rebuildTreeIndex() {
    const idx = new Map();
    const nodes = state.tree && Array.isArray(state.tree.nodes) ? state.tree.nodes : [];
    const all = nodes.find((node) => node.kind === "all") || { id: "all", label: "全部记忆", kind: "all", count: state.items.length };
    idx.set("all", { node: all, path: [all] });
    for (const node of nodes) {
      if (node.kind === "layer") {
        idx.set(node.id, { node, path: [all, node] });
        for (const child of node.children || []) {
          idx.set(child.id, { node: child, path: [all, node, child] });
        }
      } else if (node.kind === "status") {
        idx.set(node.id, { node, path: [all, node] });
      } else if (node.id !== "all") {
        idx.set(node.id, { node, path: [all, node] });
      }
    }
    state.treeIndex = idx;
    if (!idx.has(state.folderId)) state.folderId = "all";
  }

  function currentFolder() {
    return state.treeIndex.get(state.folderId)?.node || { id: "all", label: "全部记忆", kind: "all" };
  }
  function currentPath() {
    return state.treeIndex.get(state.folderId)?.path || [{ id: "all", label: "全部记忆" }];
  }

  function filteredItems() {
    const folder = currentFolder();
    const q = state.searchQuery.trim();
    const hits = state.searchHitIds;
    const list = state.items.filter((item) => {
      if (folder.layer && item.layer !== folder.layer) return false;
      if (folder.scope && item.scope !== folder.scope) return false;
      if (folder.status && item.status !== folder.status) return false;
      if (q) {
        if (hits) return hits.has(item.id);
        const hay = [item.statement, item.detail, item.scope, item.kind, item.source].filter(Boolean).join(" ").toLowerCase();
        return hay.includes(q.toLowerCase());
      }
      return true;
    });
    const out = list.slice();
    if (q && state.searchScores.size) {
      out.sort((a, b) => (state.searchScores.get(b.id) || 0) - (state.searchScores.get(a.id) || 0));
    } else {
      out.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
    }
    return out;
  }

  function ensureArchiveSelection() {
    const items = filteredItems();
    if (state.selectedId && items.some((item) => item.id === state.selectedId)) return;
    state.selectedId = items[0]?.id || null;
    mapState.selected = state.selectedId;
  }

  function renderBreadcrumb() {
    const box = $("memory-breadcrumb");
    if (box) {
      const path = currentPath();
      box.innerHTML = path.map((node, index) => {
        const last = index === path.length - 1;
        if (last) return `<span class="crumb-current">${escapeHtml(node.label)}</span>`;
        return `<button type="button" data-breadcrumb-id="${escapeHtml(node.id)}">${escapeHtml(node.label)}</button><span class="crumb-sep">›</span>`;
      }).join("");
    }
    const filter = $("memory-status-filter");
    if (filter) {
      filter.value = "active";
    }
  }

  function renderTree() {
    const box = $("memory-tree");
    if (!box) return;
    const nodes = state.tree?.nodes || [];
    if (!nodes.length) { box.innerHTML = "<div class=\"memory-empty\">目录读取中…</div>"; return; }
    const all = nodes.find((node) => node.kind === "all") || { id: "all", label: "全部记忆", count: state.items.length };
    const layers = nodes.filter((node) => node.kind === "layer");
    const statuses = nodes.filter((node) => node.kind === "status" && node.status === "active");
    const active = (id) => state.folderId === id ? " active" : "";
    let html = `<button type="button" class="memory-tree-item${active("all")}" data-tree-id="all">`
      + `<span class="mt-code">✦</span><span class="mt-label">全部记忆</span><span class="mt-count">${all.count ?? state.items.length}</span></button>`;
    for (const layer of layers) {
      const children = layer.children || [];
      const collapsed = treeCollapsed.has(layer.id);
      const meta = LAYERS[layer.layer] || { code: "" };
      html += `<div class="memory-tree-branch"><div class="memory-tree-row">`;
      if (children.length) {
        html += `<button type="button" class="memory-tree-toggle" data-tree-toggle="${escapeHtml(layer.id)}" aria-label="展开或折叠 ${escapeHtml(layer.label)}">${collapsed ? "▸" : "▾"}</button>`;
      } else {
        html += `<span class="memory-tree-toggle placeholder">▸</span>`;
      }
      html += `<button type="button" class="memory-tree-item${active(layer.id)}" data-tree-id="${escapeHtml(layer.id)}">`
        + `<span class="mt-code">${meta.code}</span><span class="mt-label">${escapeHtml(layer.label)}</span><span class="mt-count">${layer.count}</span></button></div>`;
      if (children.length && !collapsed) {
        html += `<div class="memory-tree-children">`;
        for (const child of children) {
          html += `<button type="button" class="memory-tree-item${active(child.id)}" data-tree-id="${escapeHtml(child.id)}">`
            + `<span class="mt-dot" style="background:${LAYER_DOT[child.layer] || "#1d4ed8"}"></span><span class="mt-label">${escapeHtml(child.label)}</span><span class="mt-count">${child.count}</span></button>`;
        }
        html += `</div>`;
      }
      html += `</div>`;
    }
    if (statuses.length) {
      html += `<div class="memory-tree-statuses"><div class="memory-tree-divider-label">状态</div>`;
      for (const status of statuses) {
        html += `<button type="button" class="memory-tree-item${active(status.id)}" data-tree-id="${escapeHtml(status.id)}">`
          + `<span class="mt-dot" style="background:${STATUS_DOT[status.status] || "#8a9bb1"}"></span><span class="mt-label">${escapeHtml(status.label)}</span><span class="mt-count">${status.count}</span></button>`;
      }
      html += `</div>`;
    }
    box.innerHTML = html;
  }

  function renderList() {
    const box = $("memory-list");
    if (!box) return;
    const items = filteredItems();
    const count = $("memory-count-line");
    if (!state.items.length) {
      if (count) count.textContent = "尚无记忆";
      box.innerHTML = `<div class="memory-empty"><b>还没有记忆。</b><br>点右上角「＋ 新增记忆」，写下第一条；也可以从 Harness 的 memory_checkpoint 提交候选。</div>`;
      return;
    }
    if (count) {
      count.textContent = state.searchQuery
        ? `搜索「${state.searchQuery}」· ${items.length} 条命中`
        : `${items.length} 条 · 共 ${state.items.length} 条`;
    }
    if (!items.length) {
      box.innerHTML = `<div class="memory-empty">这个目录下没有符合条件的记忆。<br>换一个目录，或清空搜索词。</div>`;
      return;
    }
    box.innerHTML = items.map((item) => {
      const detail = item.detail ? `<div class="memory-detail">${escapeHtml(item.detail)}</div>` : "";
      return `<article class="memory-item is-${item.status}${state.selectedId === item.id ? " is-selected" : ""}" data-id="${escapeHtml(item.id)}" role="button" tabindex="0">
        <div class="memory-item-main">
          <div class="memory-item-top">${chipsHtml(item)}</div>
          <div class="memory-statement">${escapeHtml(item.statement)}</div>
          ${detail}
          <div class="memory-meta"><span>更新 ${fmtTime(item.updated_at)}</span><span>使用 ${Number(item.used_count || 0)} 次</span></div>
        </div>
      </article>`;
    }).join("");
  }

  function relatedFor(item) {
    const edges = state.graph?.edges || [];
    const byId = new Map(state.items.map((entry) => [entry.id, entry]));
    const seen = new Set();
    const out = [];
    for (const edge of edges) {
      if (edge.source !== item.id && edge.target !== item.id) continue;
      const otherId = edge.source === item.id ? edge.target : edge.source;
      if (!otherId || seen.has(otherId) || otherId === item.id) continue;
      const other = byId.get(otherId);
      if (!other) continue;
      seen.add(otherId);
      out.push({ item: other, weight: Number(edge.weight || 0) });
    }
    out.sort((a, b) => b.weight - a.weight);
    return out.slice(0, 4);
  }

  function readerPlaceholder() {
    return `<div class="memory-reader-empty"><div class="mre-icon">✦</div><h3>选择一条记忆</h3><p>从左侧目录选择一条记忆，这里会展开完整内容、来源、使用记录和关联记忆。</p></div>`;
  }

  function renderReader() {
    const box = $("memory-reader");
    if (!box) return;
    const item = state.items.find((entry) => entry.id === state.selectedId);
    if (!item) { box.innerHTML = readerPlaceholder(); return; }
    const detail = item.detail
      ? `<div class="memory-reader-detail">${escapeHtml(item.detail)}</div>`
      : `<div class="memory-reader-detail is-empty">没有补充细节。</div>`;
    const source = item.source ? `<code>${escapeHtml(item.source)}</code>` : "—";
    const related = relatedFor(item);
    const relatedHtml = related.length
      ? `<div class="memory-reader-related"><h4>相关记忆</h4><div class="memory-related-list">${related.map((entry) => `<button type="button" data-related-id="${escapeHtml(entry.item.id)}"><span class="rel-dot" style="background:${LAYER_DOT[entry.item.layer] || "#1d4ed8"}"></span><span class="rel-text">${escapeHtml(entry.item.statement)}</span></button>`).join("")}</div></div>`
      : "";
    box.innerHTML = `<div class="memory-reader-inner">
      <div class="memory-reader-top">${chipsHtml(item)}</div>
      <h2 class="memory-reader-title">${escapeHtml(item.statement)}</h2>
      ${detail}
      <div class="memory-reader-actions">${statusActions(item)}<button type="button" data-memory-action="locate">在星图中定位</button></div>
      <dl class="memory-reader-meta">
        <div><dt>来源</dt><dd>${source}</dd></div>
        <div><dt>更新时间</dt><dd>${fmtTime(item.updated_at)}</dd></div>
        <div><dt>最近使用</dt><dd>${item.last_used_at ? fmtTime(item.last_used_at) : "从未"} · 共 ${Number(item.used_count || 0)} 次</dd></div>
        <div><dt>置信度</dt><dd>${escapeHtml(item.confidence || "user_stated")}</dd></div>
      </dl>
      ${relatedHtml}
    </div>`;
  }

  function renderAll() {
    renderStats();
    renderInsight();
    if (state.view === "archive") {
      ensureArchiveSelection();
      renderBreadcrumb();
      renderTree();
      renderList();
      renderReader();
    } else if (state.view === "map") {
      renderMemoryMap();
    } else {
      renderEvidence();
    }
  }

  function renderInsight() {
    const insight = state.insight;
    if (!insight) return;
    const input = $("memory-active-project");
    if (input && document.activeElement !== input) input.value = insight.active_project || "";
    const summary = $("memory-insight-summary");
    if (summary) {
      const checkpoints = Array.isArray(insight.checkpoints) ? insight.checkpoints : [];
      const last = checkpoints[0];
      const tf = (template, ...args) => (window.I18N ? window.I18N.tf(template, ...args) : template.replace(/\{(\d+)\}/g, (m, i) => (args[Number(i)] == null ? m : args[Number(i)])));
      let text = tf("待提炼 {0} 条", Number(insight.pending_checkpoints || 0));
      if (last) {
        const stateLabel = { done: "已完成", failed: "失败", processing: "提炼中", pending: "排队中" }[last.status] || last.status;
        text += tf(" · 最近一次：{0}", stateLabel);
        try {
          const lastResult = typeof last.result === "string" && last.result ? JSON.parse(last.result) : last.result;
          const conflictCount = lastResult && Array.isArray(lastResult.conflicts) ? lastResult.conflicts.length : 0;
          if (conflictCount) text += tf(" · 冲突 {0} 条待看", conflictCount);
        } catch (_) {}
      }
      summary.textContent = text;
    }
    const conflictBox = $("memory-conflict-list");
    if (conflictBox) {
      const conflictRows = [];
      for (const checkpoint of (Array.isArray(insight.checkpoints) ? insight.checkpoints : [])) {
        let parsed = null;
        try { parsed = typeof checkpoint.result === "string" && checkpoint.result ? JSON.parse(checkpoint.result) : checkpoint.result; } catch (_) {}
        if (parsed && Array.isArray(parsed.conflicts)) conflictRows.push(...parsed.conflicts);
      }
      conflictBox.hidden = !conflictRows.length;
      conflictBox.innerHTML = conflictRows.length
        ? conflictRows.slice(0, 5).map((c) => '<div class="mru-item mru-conflict"><b>可能冲突</b>：' + escapeHtml(c.candidate_statement || c.candidate_id || '') + '<br>↔ ' + escapeHtml(c.existing_statement || c.existing_id || '') + '<br><small>' + escapeHtml(c.reason || '') + '</small></div>').join('')
        : '';
    }
    const box = $("memory-recent-usage");
    if (box) {
      const rows = Array.isArray(insight.usage) ? insight.usage : [];
      box.innerHTML = rows.length
        ? rows.slice(0, 10).map((row) => `<div class="mru-item"><b>${escapeHtml(row.statement || "")}</b><br><small>${escapeHtml(row.query || "")} · ${fmtTime(row.used_at)}</small></div>`).join("")
        : `<div class="mru-empty">还没有记忆被回忆。</div>`;
    }
  }

  async function loadInsight() {
    try { state.insight = await api("/api/v1/memory/insight"); renderInsight(); } catch (_) {}
  }

  function renderEvidence() {
    const box = $("memory-evidence-list");
    if (!box) return;
    const detail = state.evidenceDetail;
    const detailHtml = detail
      ? `<article class="memory-evidence-detail"><div class="memory-evidence-detail-head"><div><h3>${escapeHtml(detail.title || "未命名笔记")}</h3><small>${escapeHtml(detail.rel_path || detail.path || "")}</small></div><div class="memory-evidence-detail-actions"><button type="button" class="memory-evidence-distill" data-evidence-distill="${escapeHtml(detail.id)}">交给 LLM 提炼</button><button type="button" class="memory-evidence-detail-close" data-evidence-close aria-label="关闭证据详情">×</button></div></div><pre>${escapeHtml(detail.body || detail.excerpt || "")}</pre></article>`
      : "";
    const detailHost = document.getElementById("memory-evidence-detail");
    if (detailHost) {
      detailHost.hidden = !detail;
      detailHost.innerHTML = detailHtml;
    }
    if (!state.evidenceItems.length) {
      const empty = state.evidenceTotal > 0
        ? "没有匹配的证据，换个关键词试试。"
        : "还没有证据。把 Obsidian Vault 路径贴到上面，点「导入 Vault」；这里只读原文，不会自动写入记忆。";
      box.innerHTML = `<div class="memory-empty memory-evidence-empty">${empty}</div>`;
      return;
    }
    box.innerHTML = state.evidenceItems.map((item) => `<button type="button" class="memory-evidence-item" data-evidence-id="${escapeHtml(item.id)}" title="${escapeHtml(item.path || "")}"><h3>${escapeHtml(item.title || "未命名笔记")}</h3><p>${escapeHtml(item.excerpt || "（无摘要）")}</p><small>${escapeHtml(item.rel_path || item.path || "")}</small></button>`).join("");
  }

  async function loadEvidence() {
    const seq = ++state.evidenceSeq;
    const q = ($("memory-evidence-search")?.value || "").trim();
    state.evidenceDetail = null;
    try {
      const data = await api("/api/v1/memory/evidence?q=" + encodeURIComponent(q) + "&limit=80");
      if (seq !== state.evidenceSeq) return;
      state.evidenceItems = Array.isArray(data.items) ? data.items : [];
      state.evidenceTotal = Number(data.total || 0);
      $("memory-evidence-count").textContent = state.evidenceTotal + " 条证据";
      $("memory-evidence-status").textContent = q
        ? "搜索「" + q + "」· 命中 " + state.evidenceItems.length
        : (state.evidenceTotal ? "当前显示 " + state.evidenceItems.length : "尚未导入");
      renderEvidence();
    } catch (error) {
      $("memory-evidence-status").textContent = "读取证据失败：" + error.message;
    }
  }

  function setFolder(id) {
    state.folderId = state.treeIndex.has(id) ? id : "all";
    state.selectedId = null;
    renderAll();
  }

  // ── search: Rust scores ids; the map highlights, archive lists hits ──
  function clearSearchState() {
    state.searchQuery = "";
    state.searchHitIds = null;
    state.searchScores = new Map();
    state.searchSeq += 1;
    clearTimeout(state.searchTimer);
    const input = $("memory-search");
    if (input) input.value = "";
  }

  async function runSearch(seq) {
    const query = state.searchQuery.trim();
    if (!query || seq !== state.searchSeq) return;
    try {
      const data = await api(`/api/v1/memory/search?q=${encodeURIComponent(query)}&limit=2000`);
      if (seq !== state.searchSeq) return;
      state.searchHitIds = new Set((data.hits || []).map((hit) => hit.id));
      state.searchScores = new Map((data.hits || []).map((hit) => [hit.id, Number(hit.score || 0)]));
      renderAll();
    } catch (error) {
      if (seq === state.searchSeq) toast(`搜索失败：${error.message}`, "error");
    }
  }

  function scheduleSearch(value) {
    state.searchQuery = String(value || "").trim();
    clearTimeout(state.searchTimer);
    state.searchSeq += 1;
    const seq = state.searchSeq;
    state.searchHitIds = null;
    state.searchScores = new Map();
    if (!state.searchQuery) { renderAll(); return; }
    renderAll(); // immediate local fallback, then Rust ranking replaces it
    state.searchTimer = setTimeout(() => { void runSearch(seq); }, 180);
  }

  // ── add/edit modal ─────────────────────────────────────────────────
  function resetMemoryForm() {
    const form = $("memory-form");
    if (form) form.reset();
    $("memory-layer").value = "core";
    $("memory-kind").value = "preference";
    $("memory-scope").value = "global";
    $("memory-candidate").checked = false;
    $("memory-candidate").disabled = false;
    $("memory-form-title").textContent = "新增记忆";
    $("memory-form-sub").textContent = "一句话记清楚；保存后进入记忆库。";
    $("memory-submit").textContent = "保存记忆";
  }
  function openNewMemory() {
    state.editing = null;
    resetMemoryForm();
    $("memory-form-modal").hidden = false;
    requestAnimationFrame(() => $("memory-statement").focus());
  }
  function openEditMemory(item) {
    state.editing = item.id;
    resetMemoryForm();
    $("memory-layer").value = item.layer;
    $("memory-kind").value = KINDS[item.kind] ? item.kind : "preference";
    $("memory-scope").value = item.scope || "global";
    $("memory-statement").value = item.statement || "";
    $("memory-detail").value = item.detail || "";
    $("memory-source").value = item.source || "";
    $("memory-candidate").disabled = true;
    $("memory-form-title").textContent = "编辑记忆";
    $("memory-form-sub").textContent = "保存后会更新这条记忆；状态用卡片上的确认/归档按钮切换。";
    $("memory-submit").textContent = "保存修改";
    $("memory-form-modal").hidden = false;
    requestAnimationFrame(() => $("memory-statement").focus());
  }
  function closeMemoryForm() {
    const modal = $("memory-form-modal");
    if (modal) modal.hidden = true;
    state.editing = null;
  }

  async function submitMemoryForm(event) {
    event.preventDefault();
    const statement = $("memory-statement").value.trim();
    if (!statement) { toast("请填写记忆内容", "error"); $("memory-statement").focus(); return; }
    const body = {
      layer: $("memory-layer").value,
      kind: $("memory-kind").value,
      scope: $("memory-scope").value.trim() || "global",
      statement,
      detail: $("memory-detail").value.trim(),
      source: $("memory-source").value.trim(),
    };
    if (!state.editing) body.status = $("memory-candidate").checked ? "candidate" : "active";
    try {
      if (state.editing) {
        await api(`/api/v1/memory/${encodeURIComponent(state.editing)}`, { method: "PUT", body: JSON.stringify(body) });
        toast("记忆已更新", "success");
        closeMemoryForm();
        await load();
      } else {
        const created = await api("/api/v1/memory", { method: "POST", body: JSON.stringify(body) });
        closeMemoryForm();
        state.folderId = "all";
        clearSearchState();
        setMemoryView("archive");
        state.selectedId = created?.id || null;
        toast(body.status === "candidate" ? "已放入待确认" : "记忆已保存并生效", "success");
        await load();
      }
    } catch (error) {
      toast(`保存失败：${error.message}`, "error");
    }
  }

  // ── memory actions ────────────────────────────────────────────────
  async function actionFor(action, item) {
    if (!item) return;
    if (action === "deselect") { selectMemory(null); return; }
    if (action === "edit") { openEditMemory(item); return; }
    if (action === "locate") {
      selectMemory(item.id);
      if (state.view !== "map") setMemoryView("map");
      focusMemoryOnMap(item.id);
      return;
    }
    if (action === "open-archive") {
      state.folderId = "all";
      clearSearchState();
      state.selectedId = item.id;
      setMemoryView("archive");
      return;
    }
    if (action === "delete") {
      const ok = await confirmAction(`确认删除这条记忆？\n\n${item.statement}`);
      if (!ok) return;
      try {
        await api(`/api/v1/memory/${encodeURIComponent(item.id)}`, { method: "DELETE", headers: { "X-Confirm": "true" } });
        if (state.selectedId === item.id) state.selectedId = null;
        if (mapState.selected === item.id) mapState.selected = null;
        state.editing = null;
        toast("记忆已删除", "success");
        await load();
      } catch (error) { toast(`删除失败：${error.message}`, "error"); }
      return;
    }
    const status = action === "activate" ? "active" : "archived";
    try {
      await api(`/api/v1/memory/${encodeURIComponent(item.id)}`, { method: "PUT", body: JSON.stringify({ status }) });
      toast(status === "active" ? "已确认生效" : "已归档", "success");
      await load();
    } catch (error) { toast(`操作失败：${error.message}`, "error"); }
  }

  function selectMemory(id) {
    state.selectedId = id || null;
    mapState.selected = state.selectedId;
    if (state.view === "map") renderMapSelected();
    else { renderList(); renderReader(); }
  }

  // ── Obsidian-style relationship graph: force simulation ─────────────
  const GRAPH_COLORS = { core: "#3b5ee8", project: "#0d8f6e", experience: "#c07a16", episode: "#7355d9" };
  const GRAPH_DEFAULTS = Object.freeze({
    repulsion: 12000, linkDistance: 95, linkStrength: 0.24,
    gravity: 0.02, nodeScale: 1, labelThreshold: 1.25,
  });
  const GRAPH_SCALE = 240;
  const mapState = {
    canvas: null, ctx: null, width: 0, height: 0, dpr: 1,
    nodes: [], edges: [], neighbors: new Map(),
    hover: null, selected: null, drag: null, pan: null,
    view: { x: 0, y: 0, k: 1 }, fitZoom: 0, raf: 0, time: 0,
    alpha: 0, dirtyLayout: false, settingsBound: false,
    params: { ...GRAPH_DEFAULTS },
  };
  try {
    const savedSettings = JSON.parse(localStorage.getItem("yydata-memory-graph-settings-v2") || "null");
    if (savedSettings && typeof savedSettings === "object") {
      for (const key of Object.keys(GRAPH_DEFAULTS)) {
        const value = Number(savedSettings[key]);
        if (Number.isFinite(value)) mapState.params[key] = value;
      }
    }
  } catch (_) { /* ignore */ }

  const GRAPH_SETTING_FIELDS = [
    { key: "repulsion", input: "memory-param-repulsion", output: "memory-param-repulsion-value", format: (v) => String(Math.round(v)) },
    { key: "linkDistance", input: "memory-param-link-distance", output: "memory-param-link-distance-value", format: (v) => String(Math.round(v)) },
    { key: "gravity", input: "memory-param-gravity", output: "memory-param-gravity-value", format: (v) => Number(v).toFixed(3) },
    { key: "nodeScale", input: "memory-param-node-scale", output: "memory-param-node-scale-value", format: (v) => Number(v).toFixed(2) },
    { key: "labelThreshold", input: "memory-param-label-threshold", output: "memory-param-label-threshold-value", format: (v) => Number(v).toFixed(2) },
  ];

  function hashString(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
  function fallbackSeed(item, index, count) {
    const angle = (hashString(item.id) / 4294967296) * Math.PI * 2;
    const radius = 70 + 96 * Math.sqrt((index + 0.5) / Math.max(1, count));
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  }
  function readMapPositions() {
    try {
      const parsed = JSON.parse(localStorage.getItem("yydata-memory-map-layout-v1") || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) { return {}; }
  }
  function saveMapPositionsLocally() {
    const out = {};
    for (const node of mapState.nodes) {
      out[node.item.id] = [Number((node.x / GRAPH_SCALE).toFixed(4)), Number((node.y / GRAPH_SCALE).toFixed(4))];
    }
    try { localStorage.setItem("yydata-memory-map-layout-v1", JSON.stringify(out)); } catch (_) {}
  }
  function queueSaveMapPositions() {
    saveMapPositionsLocally();
    clearTimeout(state.layoutSaveTimer);
    state.layoutSaveTimer = setTimeout(async () => {
      const positions = {};
      for (const node of mapState.nodes) positions[node.item.id] = [Number((node.x / GRAPH_SCALE).toFixed(4)), Number((node.y / GRAPH_SCALE).toFixed(4))];
      try { await api("/api/v1/memory/layout", { method: "PUT", body: JSON.stringify({ positions }) }); } catch (_) { /* local layout remains */ }
    }, 280);
  }

  function updateNodeRadii() {
    const scale = Math.max(0.6, Math.min(1.6, Number(mapState.params.nodeScale) || 1));
    for (const node of mapState.nodes) {
      const degree = Math.max(0, Number(node.degree || 0));
      const used = Math.log2(1 + Math.max(0, Number(node.item.used_count || 0)));
      node.r = Math.min(14 * scale, (3.4 + Math.sqrt(degree) * 1.75 + Math.min(1.2, used * 0.25)) * scale);
    }
  }

  function syncMapGraph() {
    const graphNodes = Array.isArray(state.graph?.nodes) ? state.graph.nodes : [];
    const graphEdges = Array.isArray(state.graph?.edges) ? state.graph.edges : [];
    const previous = new Map(mapState.nodes.map((node) => [node.item.id, node]));
    const saved = readMapPositions();
    let added = 0;
    const nodes = graphNodes.map((item, index) => {
      const old = previous.get(item.id);
      if (old) {
        old.item = item;
        old.degree = Number(item.degree || 0);
        return old;
      }
      let x, y;
      const sp = saved[item.id];
      if (Array.isArray(sp) && Number.isFinite(Number(sp[0])) && Number.isFinite(Number(sp[1]))) {
        x = Number(sp[0]) * GRAPH_SCALE; y = Number(sp[1]) * GRAPH_SCALE;
      } else if (state.graph?.layout_persisted && Number.isFinite(Number(item.x)) && Number.isFinite(Number(item.y))) {
        x = Number(item.x) * GRAPH_SCALE; y = Number(item.y) * GRAPH_SCALE;
      } else {
        const seed = fallbackSeed(item, index, graphNodes.length);
        x = seed.x; y = seed.y;
      }
      added += 1;
      return { item, x, y, vx: 0, vy: 0, fx: null, fy: null, r: 0, degree: Number(item.degree || 0), sx: 0, sy: 0 };
    });
    const idToIndex = new Map(nodes.map((node, index) => [node.item.id, index]));
    const edges = [];
    for (const edge of graphEdges) {
      const a = idToIndex.get(edge.source);
      const b = idToIndex.get(edge.target);
      if (a === undefined || b === undefined || a === b) continue;
      edges.push({ a, b, w: Number(edge.weight || 0.2), reason: edge.reason || "" });
    }
    mapState.nodes = nodes;
    mapState.edges = edges;
    mapState.neighbors = new Map(nodes.map((node) => [node.item.id, new Set()]));
    for (const edge of edges) {
      mapState.neighbors.get(nodes[edge.a].item.id)?.add(nodes[edge.b].item.id);
      mapState.neighbors.get(nodes[edge.b].item.id)?.add(nodes[edge.a].item.id);
    }
    updateNodeRadii();
    if (state.selectedId && idToIndex.has(state.selectedId)) mapState.selected = state.selectedId;
    else { mapState.selected = null; state.selectedId = null; }
    if (mapState.hover && !idToIndex.has(mapState.hover)) mapState.hover = null;
    if (added) {
      mapState.alpha = 1;
      for (let i = 0; i < 70; i++) forceStep();
      mapState.dirtyLayout = true;
    }
  }

  function mapCanvasSize() {
    const wrap = $("memory-map-wrap");
    if (!wrap) return false;
    const rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    mapState.width = Math.max(300, rect.width);
    mapState.height = Math.max(320, rect.height);
    mapState.dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (!mapState.canvas) mapState.canvas = $("memory-map");
    if (!mapState.canvas) return false;
    const pixelWidth = Math.max(1, Math.round(mapState.width * mapState.dpr));
    const pixelHeight = Math.max(1, Math.round(mapState.height * mapState.dpr));
    if (mapState.canvas.width !== pixelWidth) mapState.canvas.width = pixelWidth;
    if (mapState.canvas.height !== pixelHeight) mapState.canvas.height = pixelHeight;
    mapState.ctx = mapState.canvas.getContext("2d");
    if (!mapState.ctx) return false;
    mapState.ctx.setTransform(mapState.dpr, 0, 0, mapState.dpr, 0, 0);
    return true;
  }

  function mapTransform() {
    return { cx: mapState.width / 2, cy: mapState.height / 2, k: mapState.view.k };
  }
  function mapScreenOf(node) {
    const t = mapTransform();
    return [t.cx + mapState.view.x + node.x * t.k, t.cy + mapState.view.y + node.y * t.k];
  }
  function screenToWorld(clientX, clientY) {
    const rect = mapState.canvas.getBoundingClientRect();
    const t = mapTransform();
    return {
      x: (clientX - rect.left - t.cx - mapState.view.x) / t.k,
      y: (clientY - rect.top - t.cy - mapState.view.y) / t.k,
    };
  }
  function mapNodeAt(clientX, clientY) {
    if (!mapState.canvas) return null;
    const rect = mapState.canvas.getBoundingClientRect();
    const mx = clientX - rect.left, my = clientY - rect.top;
    let found = null, best = 1e9;
    for (const node of mapState.nodes) {
      const [sx, sy] = mapScreenOf(node);
      const dx = sx - mx, dy = sy - my;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= node.r + 7 && d < best) { best = d; found = node; }
    }
    return found;
  }
  function mapTooltip(node, clientX, clientY) {
    const tip = $("memory-map-tip");
    const wrap = $("memory-map-wrap");
    if (!tip || !wrap) return;
    if (!node) { tip.classList.remove("show"); return; }
    tip.innerHTML = `<b>${escapeHtml(node.item.statement)}</b>${escapeHtml((node.item.detail || "").slice(0, 140))}<small>${escapeHtml(layerLabel(node.item.layer))} · ${escapeHtml(node.item.scope || "global")} · ${escapeHtml(STATUSES[node.item.status] || node.item.status)}</small>`;
    tip.classList.add("show");
    const rr = wrap.getBoundingClientRect();
    let x = clientX - rr.left + 15, y = clientY - rr.top + 14;
    if (x + 290 > rr.width) x = Math.max(6, x - 310);
    if (y + 110 > rr.height) y = Math.max(6, y - 120);
    tip.style.left = x + "px"; tip.style.top = y + "px";
  }
  function mapSelectedHtml(item) {
    const detail = item.detail ? `<div class="mm-s-detail">${escapeHtml(item.detail)}</div>` : "";
    const actions = [statusActions(item), `<button type="button" data-memory-action="open-archive">在档案中打开</button>`].join("");
    return `<div class="mm-s-head">${chipsHtml(item)}<button type="button" class="mm-s-close" data-memory-action="deselect" aria-label="关闭详情">×</button></div>`
      + `<div class="mm-s-title">${escapeHtml(item.statement)}</div>${detail}`
      + `<div class="mm-s-meta">来源：${item.source ? escapeHtml(item.source) : "—"}<br>更新 ${fmtTime(item.updated_at)} · 使用 ${Number(item.used_count || 0)} 次</div>`
      + `<div class="mm-s-actions">${actions}</div>`;
  }
  function renderMapSelected() {
    const box = $("memory-map-selected");
    if (!box) return;
    const item = state.items.find((entry) => entry.id === mapState.selected);
    if (!item) { box.hidden = true; box.innerHTML = ""; return; }
    box.hidden = false;
    box.innerHTML = mapSelectedHtml(item);
  }

  function forceStep() {
    const nodes = mapState.nodes;
    const n = nodes.length;
    if (!n) return false;
    const p = mapState.params;
    const dragActive = Boolean(mapState.drag && mapState.drag.moved);
    if (dragActive) {
      mapState.alpha = Math.max(mapState.alpha, 0.26);
    } else {
      if (mapState.alpha <= 0.0015) { mapState.alpha = 0; return false; }
      mapState.alpha *= 0.965;
    }
    const alpha = mapState.alpha;
    const accX = new Float64Array(n), accY = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const u = nodes[i];
      accX[i] -= u.x * p.gravity * alpha;
      accY[i] -= u.y * p.gravity * alpha;
    }
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = nodes[j].x - nodes[i].x, dy = nodes[j].y - nodes[i].y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 100) d2 = 100;
        const dist = Math.sqrt(d2);
        const f = p.repulsion * alpha / d2;
        accX[i] -= (dx / dist) * f; accY[i] -= (dy / dist) * f;
        accX[j] += (dx / dist) * f; accY[j] += (dy / dist) * f;
        const minDist = (nodes[i].r || 5) + (nodes[j].r || 5) + 12;
        if (dist < minDist) {
          const push = ((minDist - dist) / dist) * 0.22 * alpha;
          accX[i] -= dx * push; accY[i] -= dy * push;
          accX[j] += dx * push; accY[j] += dy * push;
        }
      }
    }
    for (const edge of mapState.edges) {
      const a = nodes[edge.a], b = nodes[edge.b];
      if (!a || !b) continue;
      let dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const strength = p.linkStrength * (0.7 + edge.w * 1.2);
      const f = ((dist - p.linkDistance) * strength * alpha) / dist;
      accX[edge.a] += dx * f; accY[edge.a] += dy * f;
      accX[edge.b] -= dx * f; accY[edge.b] -= dy * f;
    }
    for (let i = 0; i < n; i++) {
      const u = nodes[i];
      if (u.fx !== null && u.fx !== undefined) {
        u.x = u.fx; u.y = u.fy; u.vx = 0; u.vy = 0;
        continue;
      }
      u.vx = (u.vx + accX[i]) * 0.82;
      u.vy = (u.vy + accY[i]) * 0.82;
      u.x += u.vx;
      u.y += u.vy;
    }
    return true;
  }

  function drawMemoryMap() {
    const ctx = mapState.ctx;
    if (!ctx || state.view !== "map") { mapState.raf = 0; return; }
    mapState.raf = requestAnimationFrame(drawMemoryMap);
    const t = performance.now() / 1000;
    mapState.time = t;
    const moving = forceStep();
    if (!moving && mapState.dirtyLayout) {
      mapState.dirtyLayout = false;
      queueSaveMapPositions();
    }
    const W = mapState.width, H = mapState.height;
    ctx.clearRect(0, 0, W, H);
    for (const node of mapState.nodes) {
      const [sx, sy] = mapScreenOf(node);
      node.sx = sx; node.sy = sy;
    }

    const hitSet = state.searchQuery && state.searchHitIds ? state.searchHitIds : null;
    const focusId = mapState.hover || mapState.selected || null;
    const neighbors = focusId ? mapState.neighbors.get(focusId) : null;

    for (const edge of mapState.edges) {
      const a = mapState.nodes[edge.a], b = mapState.nodes[edge.b];
      if (!a || !b) continue;
      const focusEdge = focusId && (a.item.id === focusId || b.item.id === focusId);
      if (focusId && !focusEdge) continue;
      const searchEdge = hitSet && (hitSet.has(a.item.id) || hitSet.has(b.item.id));
      let alpha = 0.18 + Math.min(0.15, edge.w * 0.45);
      if (focusEdge) alpha = 0.9;
      else if (hitSet) alpha = searchEdge ? 0.55 : 0.06;
      ctx.strokeStyle = `rgba(112,128,147,${alpha.toFixed(3)})`;
      if (focusEdge) ctx.strokeStyle = "rgba(58,98,197,.88)";
      ctx.lineWidth = focusEdge ? 1.7 : 0.75 + Math.min(0.75, edge.w * 2);
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
    }

    for (const node of mapState.nodes) {
      const sx = node.sx, sy = node.sy;
      const item = node.item;
      const focused = focusId === item.id;
      const inNeighborhood = !focusId || focused || (neighbors && neighbors.has(item.id));
      const matched = !hitSet || hitSet.has(item.id);
      if (!inNeighborhood || !matched) {
        ctx.save();
        ctx.globalAlpha = (item.status === "archived" ? 0.3 : 0.16);
        ctx.fillStyle = GRAPH_COLORS[item.layer] || "#3b5ee8";
        ctx.beginPath(); ctx.arc(sx, sy, node.r, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        continue;
      }
      ctx.save();
      ctx.globalAlpha = item.status === "archived" ? 0.48 : 1;
      ctx.beginPath(); ctx.arc(sx, sy, node.r, 0, Math.PI * 2);
      if (item.status === "candidate") {
        ctx.fillStyle = "#ffffff"; ctx.fill();
        ctx.globalAlpha = 0.66;
        ctx.strokeStyle = GRAPH_COLORS[item.layer] || "#3b5ee8";
        ctx.lineWidth = 1.3; ctx.setLineDash([]); ctx.stroke();
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = GRAPH_COLORS[item.layer] || "#3b5ee8"; ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,.95)"; ctx.lineWidth = 1.1; ctx.stroke();
      }
      if (focused) {
        ctx.strokeStyle = GRAPH_COLORS[item.layer] || "#3b5ee8";
        ctx.lineWidth = 1.7; ctx.globalAlpha = 0.9;
        ctx.beginPath(); ctx.arc(sx, sy, node.r + 3.2, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    }

    const fitZoom = Math.max(0.0001, Number(mapState.fitZoom) || mapState.view.k || 1);
    const labelZoom = mapState.view.k / fitZoom;
    const showAllLabels = labelZoom >= Number(mapState.params.labelThreshold || 1.25);
    const importantLabels = new Set();
    if (!showAllLabels) {
      for (const node of mapState.nodes) if (node.item.status === "active") importantLabels.add(node.item.id);
      mapState.nodes.slice().sort((a, b) => b.degree - a.degree).slice(0, 8).forEach((node) => importantLabels.add(node.item.id));
    }
    const labelNodes = [];
    for (const node of mapState.nodes) {
      const item = node.item;
      const focused = focusId === item.id;
      const inNeighborhood = !focusId || focused || (neighbors && neighbors.has(item.id));
      const matched = !hitSet || hitSet.has(item.id);
      if (!inNeighborhood || !matched) continue;
      const neighborLabel = focusId && inNeighborhood && !focused;
      if (!(focused || neighborLabel || showAllLabels || (hitSet && matched) || importantLabels.has(item.id))) continue;
      labelNodes.push(node);
    }
    labelNodes.sort((a, b) => {
      const score = (node) => (focusId === node.item.id ? 100000 : 0) + (node.item.status === "active" ? 1000 : 0) + node.degree;
      return score(b) - score(a);
    });
    ctx.textBaseline = "middle";
    ctx.font = "500 11.5px -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif";
    const placed = [];
    for (const node of labelNodes) {
      const rawStatement = String(node.item.statement || "").replace(/\s+/g, " ").trim();
      const text = rawStatement.length > 20 ? rawStatement.slice(0, 19) + "…" : rawStatement;
      const tw = ctx.measureText(text).width;
      let align = "left";
      let lx = node.sx + node.r + 5;
      if (lx + tw > W - 8) { align = "right"; lx = node.sx - node.r - 5; }
      const bx = align === "left" ? [lx - 2, node.sy - 8, tw + 4, 16] : [lx - tw - 2, node.sy - 8, tw + 4, 16];
      const focused = focusId === node.item.id;
      if (!focused && placed.some((p) => bx[0] < p[0] + p[2] && bx[0] + bx[2] > p[0] && bx[1] < p[1] + p[3] && bx[1] + bx[3] > p[1])) continue;
      placed.push(bx);
      ctx.textAlign = align;
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = "rgba(252,253,254,.94)";
      ctx.strokeText(text, lx, node.sy);
      ctx.fillStyle = focused ? "#1d4ed8" : (node.item.status === "active" ? "#42536a" : "#68788d");
      ctx.fillText(text, lx, node.sy);
    }
  }

  function renderMemoryMap() {
    if (state.view !== "map") return;
    const wrap = $("memory-map-wrap");
    if (!wrap) return;
    const count = $("memory-map-count");
    if (count) count.textContent = String(state.items.length);
    const empty = $("memory-map-empty");
    if (empty) {
      if (!state.items.length) {
        empty.hidden = false;
        empty.innerHTML = `<b>记忆星图还是空的</b><span>点右上角「＋ 新增记忆」，第一颗星会出现在这里。</span>`;
      } else empty.hidden = true;
    }
    if (!mapState.ctx) {
      if (!mapCanvasSize()) return;
      bindMapCanvas();
    } else {
      mapCanvasSize();
    }
    syncMapGraph();
    syncGraphSettingsUI();
    renderMapSelected();
    if (!mapState.raf) mapState.raf = requestAnimationFrame(drawMemoryMap);
  }

  function stopMemoryMap() {
    if (mapState.raf) cancelAnimationFrame(mapState.raf);
    mapState.raf = 0;
    mapState.hover = null;
    mapState.drag = null;
    mapState.pan = null;
    for (const node of mapState.nodes) { node.fx = null; node.fy = null; }
    const tip = $("memory-map-tip");
    if (tip) tip.classList.remove("show");
  }

  function zoomMapAt(mx, my, factor) {
    if (!mapState.width || !mapState.height) return;
    const oldK = mapState.view.k;
    const nextK = Math.max(0.2, Math.min(4.5, oldK * factor));
    if (Math.abs(nextK - oldK) < 0.0001) return;
    const cx = mapState.width / 2, cy = mapState.height / 2;
    const wx = (mx - cx - mapState.view.x) / oldK;
    const wy = (my - cy - mapState.view.y) / oldK;
    mapState.view.k = nextK;
    mapState.view.x = mx - cx - wx * nextK;
    mapState.view.y = my - cy - wy * nextK;
  }
  function zoomMapBy(factor) { zoomMapAt(mapState.width / 2, mapState.height / 2, factor); }
  function fitMemoryMap() {
    const nodes = mapState.nodes;
    if (!nodes.length || !mapState.width) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const node of nodes) {
      minX = Math.min(minX, node.x); maxX = Math.max(maxX, node.x);
      minY = Math.min(minY, node.y); maxY = Math.max(maxY, node.y);
    }
    const spanX = Math.max(maxX - minX, 55);
    const spanY = Math.max(maxY - minY, 55);
    const k = Math.max(0.18, Math.min(3.0, Math.min((mapState.width - 92) / spanX, (mapState.height - 84) / spanY)));
    mapState.view.k = k;
    mapState.fitZoom = k;
    mapState.view.x = -((minX + maxX) / 2) * k;
    mapState.view.y = -((minY + maxY) / 2) * k;
  }
  function focusMemoryOnMap(id) {
    const node = mapState.nodes.find((entry) => entry.item.id === id);
    if (!node) return;
    mapState.view.k = Math.max(mapState.view.k, 1.0);
    mapState.view.x = -node.x * mapState.view.k;
    mapState.view.y = -node.y * mapState.view.k;
    mapState.selected = id;
    renderMapSelected();
  }
  function resetForceLayout() {
    const count = mapState.nodes.length;
    mapState.nodes.forEach((node, index) => {
      const seed = fallbackSeed(node.item, index, count);
      node.x = seed.x; node.y = seed.y; node.vx = 0; node.vy = 0;
      node.fx = null; node.fy = null;
    });
    mapState.alpha = 1;
    mapState.dirtyLayout = true;
    mapState.hover = null;
    mapState.selected = null;
    state.selectedId = null;
    renderMapSelected();
    fitMemoryMap();
  }
  function mapControl(action) {
    if (action === "fit") fitMemoryMap();
    else if (action === "zoom-in") zoomMapBy(1.22);
    else if (action === "zoom-out") zoomMapBy(1 / 1.22);
    else if (action === "settings") toggleGraphSettings();
  }
  function maybeFitOnMap() {
    if (state.view === "map" && state.mapNeedsFit && mapState.nodes.length && mapState.width) {
      fitMemoryMap();
      state.mapNeedsFit = false;
    }
  }

  function syncGraphSettingsUI() {
    for (const field of GRAPH_SETTING_FIELDS) {
      const input = $(field.input), output = $(field.output);
      if (input) input.value = String(mapState.params[field.key]);
      if (output) output.textContent = field.format(mapState.params[field.key]);
    }
  }
  function saveGraphSettings() {
    try { localStorage.setItem("yydata-memory-graph-settings-v2", JSON.stringify(mapState.params)); } catch (_) {}
  }
  function setGraphSettingsOpen(open) {
    const panel = $("memory-graph-settings");
    const toggle = $("memory-graph-settings-toggle");
    if (!panel) return;
    panel.hidden = !open;
    if (toggle) { toggle.setAttribute("aria-expanded", open ? "true" : "false"); toggle.classList.toggle("active", open); }
    if (open) { selectMemory(null); syncGraphSettingsUI(); }
  }
  function toggleGraphSettings() { setGraphSettingsOpen($("memory-graph-settings")?.hidden ?? false); }
  function closeGraphSettings() { setGraphSettingsOpen(false); }
  function bindGraphSettings() {
    if (mapState.settingsBound) return;
    mapState.settingsBound = true;
    for (const field of GRAPH_SETTING_FIELDS) {
      const input = $(field.input);
      if (!input) continue;
      input.addEventListener("input", () => {
        let value = Number(input.value);
        if (!Number.isFinite(value)) return;
        if (field.key === "repulsion") value = Math.max(2000, Math.min(20000, value));
        if (field.key === "linkDistance") value = Math.max(55, Math.min(180, value));
        if (field.key === "gravity") value = Math.max(0, Math.min(0.06, value));
        if (field.key === "nodeScale") value = Math.max(0.6, Math.min(1.6, value));
        if (field.key === "labelThreshold") value = Math.max(0.4, Math.min(2.5, value));
        mapState.params[field.key] = value;
        const output = $(field.output);
        if (output) output.textContent = field.format(value);
        saveGraphSettings();
        if (field.key === "nodeScale") updateNodeRadii();
        mapState.alpha = Math.max(mapState.alpha, 0.32);
      });
    }
    $("memory-graph-settings-close")?.addEventListener("click", closeGraphSettings);
    $("memory-graph-reset-layout")?.addEventListener("click", resetForceLayout);
    $("memory-graph-reset-settings")?.addEventListener("click", () => {
      mapState.params = { ...GRAPH_DEFAULTS };
      saveGraphSettings();
      syncGraphSettingsUI();
      updateNodeRadii();
      mapState.alpha = Math.max(mapState.alpha, 0.32);
    });
  }

  function bindMapCanvas() {
    const canvas = mapState.canvas;
    if (!canvas || canvas.dataset.mapBound) return;
    canvas.dataset.mapBound = "1";
    bindGraphSettings();
    canvas.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const node = mapNodeAt(event.clientX, event.clientY);
      if (node) {
        const world = screenToWorld(event.clientX, event.clientY);
        mapState.drag = { node, offsetX: node.x - world.x, offsetY: node.y - world.y, x: event.clientX, y: event.clientY, moved: false, pointerId: event.pointerId };
        node.fx = node.x; node.fy = node.y;
      } else {
        mapState.pan = { x: event.clientX, y: event.clientY, ox: mapState.view.x, oy: mapState.view.y, moved: false, pointerId: event.pointerId };
      }
      try { canvas.setPointerCapture(event.pointerId); } catch (_) {}
      canvas.classList.add("grabbing");
      mapState.hover = node ? node.item.id : null;
      mapTooltip(null);
      if (event.cancelable) event.preventDefault();
    });
    canvas.addEventListener("pointermove", (event) => {
      const active = mapState.drag || mapState.pan;
      if (active && event.pointerId !== active.pointerId) return;
      let p = event;
      if (typeof event.getCoalescedEvents === "function") {
        const samples = event.getCoalescedEvents();
        if (samples && samples.length) p = samples[samples.length - 1];
      }
      if (mapState.drag) {
        const d = mapState.drag;
        if (!d.moved && Math.abs(p.clientX - d.x) + Math.abs(p.clientY - d.y) > 3) d.moved = true;
        if (d.moved) {
          const world = screenToWorld(p.clientX, p.clientY);
          const nextX = world.x + d.offsetX, nextY = world.y + d.offsetY;
          d.node.fx = nextX; d.node.fy = nextY;
          d.node.x = nextX; d.node.y = nextY;
          d.node.vx = 0; d.node.vy = 0;
          mapState.alpha = Math.max(mapState.alpha, 0.26);
          mapState.hover = d.node.item.id;
          $("memory-map-tip").classList.remove("show");
        }
        if (event.cancelable) event.preventDefault();
        return;
      }
      if (mapState.pan) {
        const d = mapState.pan;
        if (Math.abs(p.clientX - d.x) + Math.abs(p.clientY - d.y) > 3) d.moved = true;
        if (d.moved) {
          mapState.view.x = d.ox + p.clientX - d.x;
          mapState.view.y = d.oy + p.clientY - d.y;
          $("memory-map-tip").classList.remove("show");
        }
        if (event.cancelable) event.preventDefault();
        return;
      }
      const node = mapNodeAt(p.clientX, p.clientY);
      mapState.hover = node ? node.item.id : null;
      mapTooltip(node, p.clientX, p.clientY);
      canvas.style.cursor = node ? "pointer" : "grab";
    }, { passive: false });
    function endDrag(event) {
      if (mapState.drag) {
        const d = mapState.drag;
        mapState.drag = null;
        d.node.fx = null; d.node.fy = null;
        mapState.alpha = Math.max(mapState.alpha, d.moved ? 0.28 : 0.12);
        if (d.moved) {
          mapState.dirtyLayout = true;
        } else {
          selectMemory(d.node.item.id);
        }
      } else if (mapState.pan) {
        const p = mapState.pan;
        mapState.pan = null;
        if (!p.moved) selectMemory(null);
      }
      canvas.classList.remove("grabbing");
      if (event) canvas.style.cursor = "grab";
    }
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("lostpointercapture", () => { if (mapState.drag || mapState.pan) endDrag(); });
    canvas.addEventListener("pointerleave", () => { if (!mapState.drag && !mapState.pan) { mapState.hover = null; mapTooltip(null); } });
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoomMapAt(event.clientX - rect.left, event.clientY - rect.top, Math.exp(-event.deltaY * 0.0011));
    }, { passive: false });
    canvas.addEventListener("dblclick", () => { fitMemoryMap(); });
  }

  function setMemoryView(view) {
    const next = ["map", "archive", "evidence"].includes(view) ? view : "map";
    state.view = next;
    document.querySelectorAll("[data-memory-view]").forEach((button) => {
      const active = button.dataset.memoryView === next;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    const screen = $("memory-screen");
    if (screen) screen.dataset.memoryMode = next;
    $("memory-map-stage").hidden = next !== "map";
    $("memory-archive-stage").hidden = next !== "archive";
    $("memory-evidence-stage").hidden = next !== "evidence";
    if (next === "map") {
      mapState.selected = state.selectedId;
      renderAll();
      maybeFitOnMap();
    } else {
      stopMemoryMap();
      closeGraphSettings();
      if (next === "archive") renderAll();
      else { renderInsight(); void loadEvidence(); }
    }
  }

  async function load() {
    if (state.loading) { state.loadQueued = true; return; }
    state.loading = true;
    try {
      const [graph, tree, insight] = await Promise.all([
        api("/api/v1/memory/graph"),
        api("/api/v1/memory/tree"),
        api("/api/v1/memory/insight"),
      ]);
      state.graph = graph;
      state.items = Array.isArray(graph.nodes) ? graph.nodes : [];
      state.stats = graph.stats || null;
      state.tree = tree;
      state.insight = insight;
      rebuildTreeIndex();
      if (state.selectedId && !state.items.some((item) => item.id === state.selectedId)) state.selectedId = null;
      renderAll();
      maybeFitOnMap();
      if (state.view === "evidence") void loadEvidence();
      if (state.searchQuery) {
        state.searchSeq += 1;
        const seq = state.searchSeq;
        state.searchHitIds = null;
        state.searchScores = new Map();
        void runSearch(seq);
      }
    } catch (error) {
      const empty = $("memory-map-empty");
      if (empty) { empty.hidden = false; empty.innerHTML = `<b>读取记忆失败</b><span>${escapeHtml(error.message)}</span>`; }
      toast(`读取记忆失败：${error.message}`, "error");
    } finally {
      state.loading = false;
      if (state.loadQueued) {
        state.loadQueued = false;
        void load();
      }
    }
  }

  function bind() {
    if (state.bound) return;
    state.bound = true;
    $("memory-refresh").addEventListener("click", () => load());
    $("memory-add").addEventListener("click", openNewMemory);
    $("memory-form").addEventListener("submit", submitMemoryForm);
    $("memory-cancel-edit").addEventListener("click", closeMemoryForm);
    $("memory-form-close").addEventListener("click", closeMemoryForm);
    $("memory-form-modal").addEventListener("click", (event) => {
      if (event.target === $("memory-form-modal")) closeMemoryForm();
    });
    document.querySelectorAll("[data-memory-view]").forEach((button) => {
      button.addEventListener("click", () => setMemoryView(button.dataset.memoryView));
    });

    $("memory-search").addEventListener("input", (event) => scheduleSearch(event.target.value));
    $("memory-search").addEventListener("keydown", (event) => {
      if (event.key === "Enter" && state.view === "map" && state.searchQuery) {
        event.preventDefault();
        setMemoryView("archive");
      }
    });

    $("memory-status-filter").addEventListener("change", (event) => {
      const value = event.target.value;
      setFolder(value === "all" ? "all" : `status:${value}`);
    });

    $("memory-tree").addEventListener("click", (event) => {
      const toggle = event.target.closest("[data-tree-toggle]");
      if (toggle) {
        const id = toggle.dataset.treeToggle;
        if (treeCollapsed.has(id)) treeCollapsed.delete(id); else treeCollapsed.add(id);
        try { localStorage.setItem("yydata-memory-tree-collapsed", JSON.stringify([...treeCollapsed])); } catch (_) {}
        renderTree();
        return;
      }
      const button = event.target.closest("[data-tree-id]");
      if (button) setFolder(button.dataset.treeId);
    });
    $("memory-breadcrumb").addEventListener("click", (event) => {
      const button = event.target.closest("[data-breadcrumb-id]");
      if (button) setFolder(button.dataset.breadcrumbId);
    });
    $("memory-list").addEventListener("click", (event) => {
      const card = event.target.closest(".memory-item[data-id]");
      if (card) selectMemory(card.dataset.id);
    });
    $("memory-list").addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const card = event.target.closest(".memory-item[data-id]");
      if (!card) return;
      event.preventDefault();
      selectMemory(card.dataset.id);
    });
    $("memory-reader").addEventListener("click", (event) => {
      const button = event.target.closest("[data-memory-action]");
      if (button) {
        const item = state.items.find((entry) => entry.id === state.selectedId);
        if (item) actionFor(button.dataset.memoryAction, item);
        return;
      }
      const related = event.target.closest("[data-related-id]");
      if (related) {
        state.folderId = "all";
        clearSearchState();
        state.selectedId = related.dataset.relatedId;
        state.searchSeq += 1;
        renderAll();
      }
    });
    $("memory-map-selected").addEventListener("click", (event) => {
      const button = event.target.closest("[data-memory-action]");
      if (!button) return;
      const item = state.items.find((entry) => entry.id === mapState.selected);
      if (item) actionFor(button.dataset.memoryAction, item);
    });
    document.querySelectorAll("[data-map-control]").forEach((button) => {
      button.addEventListener("click", () => mapControl(button.dataset.mapControl));
    });
    $("memory-preview-run").addEventListener("click", async () => {
      const query = $("memory-preview-query").value.trim();
      if (!query) { toast("先输入一个要预览的问题", "info"); return; }
      const out = $("memory-preview-output");
      out.hidden = false;
      out.textContent = "读取中…";
      try {
        const data = await api(`/api/v1/memory/context?q=${encodeURIComponent(query)}`);
        out.textContent = data.context || "（没有命中任何已生效且未过期的记忆）";
      } catch (error) {
        out.textContent = `预览失败：${error.message}`;
      }
    });
    $("memory-active-project-save").addEventListener("click", async () => {
      const value = $("memory-active-project").value.trim();
      try {
        await api("/api/v1/memory/project", { method: "PUT", body: JSON.stringify({ project: value }) });
        toast(value ? "已绑定当前项目：" + value : "已清除项目绑定", "success");
        await loadInsight();
      } catch (error) {
        toast("项目绑定失败：" + error.message, "error");
      }
    });
    $("memory-active-project").addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); $("memory-active-project-save").click(); }
    });
    $("memory-evidence-import").addEventListener("click", async () => {
      const path = $("memory-evidence-path").value.trim();
      if (!path) { toast("先填入 Obsidian Vault 的路径", "info"); return; }
      const button = $("memory-evidence-import");
      button.disabled = true;
      $("memory-evidence-status").textContent = "正在扫描并导入...";
      try {
        const data = await api("/api/v1/memory/evidence/import", { method: "POST", body: JSON.stringify({ path }) });
        try { localStorage.setItem("yydata-memory-evidence-vault", path); } catch (_) {}
        toast("已导入 " + data.imported + " / " + data.scanned + " 条笔记", "success");
        await loadEvidence();
        await loadInsight();
      } catch (error) {
        $("memory-evidence-status").textContent = "导入失败：" + error.message;
        toast("导入 Vault 失败：" + error.message, "error");
      } finally {
        button.disabled = false;
      }
    });
    $("memory-evidence-search").addEventListener("input", () => {
      clearTimeout(state.evidenceTimer);
      state.evidenceTimer = setTimeout(loadEvidence, 180);
    });
    $("memory-evidence-stage").addEventListener("click", async (event) => {
      const distill = event.target.closest("[data-evidence-distill]");
      if (distill) {
        try {
          await api("/api/v1/memory/evidence/" + encodeURIComponent(distill.dataset.evidenceDistill) + "/distill", { method: "POST", body: "{}" });
          toast("已送入自动提炼队列，稍后在「记忆回执」查看候选", "success");
          await loadInsight();
        } catch (error) {
          toast("送入提炼队列失败：" + error.message, "error");
        }
        return;
      }
      if (event.target.closest("[data-evidence-close]")) { state.evidenceDetail = null; renderEvidence(); return; }
      const card = event.target.closest("[data-evidence-id]");
      if (!card) return;
      try {
        const detail = await api("/api/v1/memory/evidence/" + encodeURIComponent(card.dataset.evidenceId));
        state.evidenceDetail = detail;
        renderEvidence();
        $("memory-evidence-list").scrollTop = 0;
      } catch (error) {
        toast("读取证据失败：" + error.message, "error");
      }
    });
    try {
      const pathInput = $("memory-evidence-path");
      if (pathInput && !pathInput.value) pathInput.value = localStorage.getItem("yydata-memory-evidence-vault") || "";
    } catch (_) {}
    $("memory-evidence-refresh").addEventListener("click", () => loadEvidence());
    window.addEventListener("resize", () => {
      if (state.view !== "map" || !$("memory-view") || $("memory-view").hidden) return;
      mapCanvasSize();
      if (!mapState.raf) mapState.raf = requestAnimationFrame(drawMemoryMap);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.view === "evidence" && state.evidenceDetail) { state.evidenceDetail = null; renderEvidence(); return; }
      if (event.key === "Escape" && !$("memory-form-modal").hidden) closeMemoryForm();
      if ((event.metaKey || event.ctrlKey) && (event.key === "k" || event.key === "K")) {
        if ($("memory-view") && !$("memory-view").hidden) {
          event.preventDefault();
          $("memory-search").focus();
          $("memory-search").select();
        }
      }
    });
  }

  window.MemoryCenter = {
    start() {
      bind();
      closeMemoryForm();
      clearSearchState();
      state.folderId = "all";
      state.selectedId = null;
      state.searchHitIds = null;
      state.searchScores = new Map();
      state.mapNeedsFit = true;
      setMemoryView("map");
      void load();
    },
    stop() {
      stopMemoryMap();
      closeGraphSettings();
      closeMemoryForm();
    },
  };
})();
