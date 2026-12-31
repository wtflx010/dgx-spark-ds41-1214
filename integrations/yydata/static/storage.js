(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const token = new URLSearchParams(location.search).get("token")
    || localStorage.getItem("smallmodelsToken")
    || "";
  const state = {
    tab: "clean",
    filter: "candidate",
    sort: "size",
    query: "",
    rows: [],
    selected: new Map(),
    scanId: "",
    detail: null,
    timer: null,
    jobTimer: null,
    requestId: 0,
    writeEnabled: true,
    autoScanned: false,
    limit: 200,
  };

  const CATEGORY = { safe: "高置信", review: "待确认", large: "大文件" };

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(path, { ...options, headers });
    if (!response.ok) {
      let payload = {};
      try {
        payload = await response.json();
      } catch (_) {
        payload = {};
      }
      const error = new Error(payload.message || `HTTP ${response.status}`);
      error.code = payload.code || `HTTP_${response.status}`;
      error.detail = payload.detail;
      throw error;
    }
    return response.json();
  }

  let toastTimer = null;
  function toast(message, tone = "info") {
    const element = $("toast");
    if (!element) return;
    element.textContent = message;
    element.className = `toast ${tone}`;
    element.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      element.hidden = true;
    }, 4200);
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[char]));
  }

  function fmtBytes(value) {
    const number = Number(value) || 0;
    if (number >= 1024 ** 3) return `${(number / 1024 ** 3).toFixed(2)} GB`;
    if (number >= 1024 ** 2) return `${(number / 1024 ** 2).toFixed(1)} MB`;
    if (number >= 1024) return `${(number / 1024).toFixed(0)} KB`;
    return `${number} B`;
  }

  function fmtAge(days) {
    const value = Number(days) || 0;
    if (value >= 365) return `${(value / 365).toFixed(1)} 年`;
    if (value >= 30) return `${Math.floor(value / 30)} 个月`;
    return `${Math.max(1, Math.round(value))} 天`;
  }

  function debounce(fn, wait = 180) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  }

  function setWriteState() {
    const badge = $("storage-write-state");
    if (!badge) return;
    badge.textContent = state.writeEnabled ? "可清理" : "只读模式";
    badge.className = `badge storage-write-state ${state.writeEnabled ? "installed" : ""}`;
    $("storage-clean-selected").disabled = !state.writeEnabled;
    $("storage-exclusion-add").disabled = !state.writeEnabled;
    $("storage-select-safe").disabled = !state.writeEnabled;
  }

  async function loadWriteState() {
    try {
      const payload = await api("/api/v1/settings");
      state.writeEnabled = payload.data?.control_enabled !== false;
    } catch (_) {
      state.writeEnabled = false;
    }
    setWriteState();
  }

  async function loadSummary() {
    const payload = await api("/api/v1/storage/summary");
    const data = payload.data || {};
    state.scanId = data.latest_scan?.id || "";
    $("storage-disk-free").textContent = fmtBytes(data.disk_free_bytes);
    $("storage-disk-sub").textContent = `已用 ${data.disk_used_pct ?? 0}% · 共 ${fmtBytes(data.disk_total_bytes)}`;
    $("storage-safe-size").textContent = fmtBytes(data.safe_bytes);
    $("storage-safe-sub").textContent = `${data.safe_count || 0} 个高置信候选`;
    $("storage-review-size").textContent = fmtBytes(data.review_bytes);
    $("storage-review-sub").textContent = `${data.review_count || 0} 个待确认`;
    $("storage-large-size").textContent = fmtBytes(data.large_bytes);
    $("storage-large-sub").textContent = `${data.large_count || 0} 个大文件`;
    $("storage-quarantine-size").textContent = fmtBytes(data.quarantine_bytes);
    $("storage-quarantine-sub").textContent = `${data.quarantine_count || 0} 项 · 保留 7 天`;
    if (!data.latest_scan && !state.autoScanned) {
      state.autoScanned = true;
      startScan();
    }
  }

  function renderSelection() {
    const bar = $("storage-selection");
    const count = state.selected.size;
    bar.hidden = count === 0;
    $("storage-selected-count").textContent = String(count);
    const bytes = [...state.selected.values()].reduce(
      (sum, row) => sum + row.allocated_bytes, 0,
    );
    $("storage-selected-size").textContent = fmtBytes(bytes);
  }

  function renderRows() {
    const list = $("storage-list");
    if (!state.rows.length) {
      list.innerHTML = `<p class="empty">${state.scanId ? "当前筛选下没有候选" : "还没有扫描结果，点击右上角开始扫描"}</p>`;
      return;
    }
    list.innerHTML = state.rows.map((row) => {
      const selected = state.selected.has(row.id);
      const canSelect = state.writeEnabled;
      const name = row.path.split("/").pop() || row.path;
      return `<article class="storage-row${selected ? " is-selected" : ""}" data-storage-row="${row.id}">
        <div class="storage-row-main">
          <input type="checkbox" data-storage-select="${row.id}" ${selected ? "checked" : ""} ${canSelect ? "" : "disabled"} aria-label="选择 ${escapeHtml(name)}">
          <div class="storage-row-copy">
            <div class="storage-row-name">
              <span>${escapeHtml(name)}</span>
              <span class="storage-badge ${escapeHtml(row.category)}">${escapeHtml(CATEGORY[row.category] || row.category)}</span>
            </div>
            <div class="storage-row-path" title="${escapeHtml(row.path)}">${escapeHtml(row.path)}</div>
          </div>
        </div>
        <div class="storage-metric"><strong>${fmtBytes(row.allocated_bytes)}</strong></div>
        <div class="storage-metric">${fmtAge(row.age_days)}</div>
        <div class="storage-reason">
          <span>${escapeHtml(row.reason)}</span>
          <span class="storage-evidence">${(row.evidence || []).slice(0, 2).map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</span>
        </div>
        <div class="storage-actions">
          <button class="btn btn-secondary btn-xs" data-storage-clean="${row.id}" type="button" ${state.writeEnabled ? "" : "disabled"}>清理</button>
          <button class="btn btn-secondary btn-xs" data-storage-detail="${row.id}" type="button">详情</button>
        </div>
      </article>`;
    }).join("");
  }

  async function loadList() {
    const requestId = ++state.requestId;
    if (state.tab === "large") state.filter = "large";
    try {
      const query = new URLSearchParams({
        scan_id: state.scanId,
        category: state.tab === "large" ? "large" : state.filter,
        sort: state.sort,
        q: state.query,
        limit: String(state.limit),
      });
      const payload = await api(`/api/v1/storage/candidates?${query}`);
      if (requestId !== state.requestId) return true;
      state.rows = payload.data || [];
      const visible = new Set(state.rows.map((row) => row.id));
      for (const id of [...state.selected.keys()]) {
        if (!visible.has(id)) state.selected.delete(id);
      }
      renderRows();
      renderSelection();
      const meta = payload.meta || {};
      const loadMore = $("storage-load-more");
      if (loadMore) {
        const total = Number(meta.total || state.rows.length);
        loadMore.hidden = !meta.has_more;
        loadMore.textContent = meta.has_more
          ? `显示更多候选（${state.rows.length} / ${total}）`
          : "已显示全部候选";
      }
      return true;
    } catch (error) {
      if (requestId !== state.requestId) return true;
      $("storage-list").innerHTML = `<p class="empty">读取失败：${escapeHtml(error.message)}</p>`;
      return false;
    }
  }

  async function refresh() {
    await Promise.all([
      loadSummary().catch(() => {}),
      state.tab === "clean" || state.tab === "large" ? loadList() : Promise.resolve(),
    ]);
  }

  async function pollScan(jobId) {
    if (state.jobTimer) clearInterval(state.jobTimer);
    $("storage-progress").hidden = false;
    $("storage-progress-text").textContent = "正在扫描…";
    const tick = async () => {
      try {
        const payload = await api(`/api/v1/storage/scan/${jobId}`);
        const job = payload.data;
        $("storage-progress-text").textContent =
          `已扫描 ${job.entries_scanned || 0} 项 · 发现 ${job.candidate_count || 0} 个候选`;
        if (["queued", "running"].includes(job.state)) return;
        clearInterval(state.jobTimer);
        state.jobTimer = null;
        $("storage-progress").hidden = true;
        if (job.state === "succeeded") {
          toast(job.truncated ? "扫描完成，结果已截断" : "扫描完成", "success");
        } else if (job.state === "cancelled") {
          toast("扫描已取消", "info");
        } else {
          toast(`扫描失败：${job.error || "未知错误"}`, "error");
        }
        state.limit = 200;
        state.scanId = job.id;
        await refresh();
      } catch (error) {
        clearInterval(state.jobTimer);
        state.jobTimer = null;
        $("storage-progress").hidden = true;
        toast(`读取扫描状态失败：${error.message}`, "error");
      }
    };
    tick();
    state.jobTimer = setInterval(tick, 600);
  }

  async function startScan() {
    const button = $("storage-scan");
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.querySelector(".icon")?.classList.add("storage-rotate");
    button.lastChild.textContent = " 扫描中…";
    try {
      const payload = await api("/api/v1/storage/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      toast("已开始扫描空间", "info");
      pollScan(payload.data.id);
    } catch (error) {
      toast(`扫描未开始：${error.message}`, "error");
    } finally {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.querySelector(".icon")?.classList.remove("storage-rotate");
      button.lastChild.textContent = " 扫描空间";
    }
  }

  function openDetail(pid, trigger) {
    const row = state.rows.find((item) => item.id === pid);
    if (!row) return;
    state.detail = row;
    $("storage-detail-title").textContent = row.path.split("/").pop() || row.path;
    $("storage-detail-badge").innerHTML = `<span class="storage-badge ${escapeHtml(row.category)}">${escapeHtml(CATEGORY[row.category] || row.category)}</span>`;
    $("storage-detail-body").innerHTML = `
      <div class="storage-detail-block"><h3>路径</h3><code>${escapeHtml(row.path)}</code></div>
      <div class="storage-detail-block"><h3>判定</h3><p>${escapeHtml(row.reason)}</p></div>
      <div class="storage-detail-block"><h3>证据</h3><div class="storage-detail-list">${(row.evidence || []).map((item) => `<span>${escapeHtml(item)}</span>`).join("") || "<span>暂无额外证据</span>"}</div></div>
      <div class="storage-detail-block"><h3>占用</h3><div class="storage-detail-list"><span>名义大小 <b>${fmtBytes(row.size_bytes)}</b></span><span>实际占用 <b>${fmtBytes(row.allocated_bytes)}</b></span><span>闲置 <b>${fmtAge(row.age_days)}</b></span></div></div>
      <div class="storage-detail-block"><h3>属性</h3><div class="storage-detail-list"><span>${escapeHtml(row.kind)}</span><span>所有者 <b>${escapeHtml(row.owner)}</b></span><span>硬链接 <b>${row.nlink}</b></span><span>规则 <b>${escapeHtml(row.rule_id)}</b></span></div></div>`;
    $("storage-clean-one").disabled = !state.writeEnabled;
    $("storage-exclude").disabled = !state.writeEnabled;
    $("storage-drawer").classList.add("open");
    $("storage-drawer").setAttribute("aria-hidden", "false");
    window.FocusTrap?.activate($("storage-drawer"), closeDetail, trigger);
  }

  async function openDetailFresh(pid, button) {
    const original = button?.textContent;
    if (button) {
      button.disabled = true;
      button.textContent = "读取中…";
    }
    try {
      const payload = await api(`/api/v1/storage/candidates/${pid}`);
      if (!payload.data) {
        toast("候选已不存在，列表已刷新", "info");
        loadList();
        return;
      }
      const index = state.rows.findIndex((item) => item.id === pid);
      if (index >= 0) state.rows[index] = payload.data;
      openDetail(pid, button);
    } catch (error) {
      toast(`读取详情失败：${error.message}`, "error");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = original || "详情";
      }
    }
  }

  function closeDetail() {
    window.FocusTrap?.deactivate($("storage-drawer"));
    $("storage-drawer").classList.remove("open");
    $("storage-drawer").setAttribute("aria-hidden", "true");
  }

  function openConfirm(rows) {
    if (!rows.length) return;
    const bytes = rows.reduce((sum, row) => sum + row.allocated_bytes, 0);
    $("storage-confirm-body").innerHTML = `
      <p class="muted">将处理 ${rows.length} 个候选，预计释放 ${fmtBytes(bytes)}。默认先移入隔离区。</p>
      <div>${rows.slice(0, 8).map((row) => `<div class="storage-confirm-item"><span>${escapeHtml(row.path.split("/").pop() || row.path)}</span><b>${fmtBytes(row.allocated_bytes)}</b></div>`).join("")}</div>
      ${rows.length > 8 ? `<p class="muted">另有 ${rows.length - 8} 项</p>` : ""}`;
    $("storage-confirm").dataset.ids = rows.map((row) => row.id).join(",");
    $("storage-clean-mode").value = "quarantine";
    $("storage-confirm").showModal();
  }

  async function startCleanup() {
    const ids = ($("storage-confirm").dataset.ids || "")
      .split(",")
      .filter(Boolean)
      .map(Number);
    if (!ids.length) return;
    const button = $("storage-confirm-ok");
    button.disabled = true;
    button.textContent = "清理中…";
    try {
      const payload = await api("/api/v1/storage/cleanup", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Confirm": "true",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          candidate_ids: ids,
          mode: $("storage-clean-mode").value,
        }),
      });
      $("storage-confirm").close();
      closeDetail();
      state.selected.clear();
      renderSelection();
      pollCleanup(payload.data.id);
    } catch (error) {
      const detail = Array.isArray(error.detail)
        ? error.detail.map((item) => item.reason).join("；")
        : error.message;
      toast(`清理未开始：${detail}`, "error");
    } finally {
      button.disabled = false;
      button.textContent = "开始清理";
    }
  }

  function pollCleanup(jobId) {
    if (state.jobTimer) clearInterval(state.jobTimer);
    $("storage-result-dialog").showModal();
    $("storage-result-body").innerHTML = '<p class="empty">正在清理并刷新结果…</p>';
    const tick = async () => {
      try {
        const payload = await api(`/api/v1/storage/cleanup/${jobId}`);
        const job = payload.data;
        if (["queued", "running"].includes(job.state)) {
          $("storage-result-body").innerHTML = `<p class="empty">${job.state === "queued" ? "排队中" : "正在清理"}…</p>`;
          return;
        }
        clearInterval(state.jobTimer);
        state.jobTimer = null;
        const title = job.state === "succeeded" ? "清理完成" : job.state === "partial" ? "部分完成" : "清理失败";
        $("storage-result-body").innerHTML = `
          <p><strong>${title}</strong> · ${job.mode === "delete" ? `释放 ${fmtBytes(job.freed_bytes || 0)}` : "已移入隔离区"}</p>
          <div>${(job.items || []).map((item) => `<div class="storage-result-row"><span>${escapeHtml(item.path.split("/").pop() || item.path)}</span><b>${escapeHtml(item.detail || item.result)}</b></div>`).join("")}</div>`;
        await refresh();
      } catch (error) {
        clearInterval(state.jobTimer);
        state.jobTimer = null;
        $("storage-result-body").innerHTML = `<p class="empty">读取结果失败：${escapeHtml(error.message)}</p>`;
      }
    };
    tick();
    state.jobTimer = setInterval(tick, 500);
  }

  async function loadQuarantine() {
    const box = $("storage-quarantine-list");
    try {
      const payload = await api("/api/v1/storage/quarantine");
      const rows = payload.data || [];
      if (!rows.length) {
        box.innerHTML = '<p class="empty">隔离区为空</p>';
        return;
      }
      const groups = new Map();
      for (const row of rows) {
        if (!groups.has(row.job_id)) groups.set(row.job_id, []);
        groups.get(row.job_id).push(row);
      }
      box.innerHTML = [...groups.entries()].map(([jobId, items]) => {
        const bytes = items.reduce((sum, item) => sum + item.size_bytes, 0);
        const expires = new Date(items[0].expires_at * 1000).toLocaleString();
        return `<div class="storage-quarantine-row">
          <div><strong>${items.length} 项 · ${fmtBytes(bytes)}</strong><p>${escapeHtml(items[0].original_path)} · 到期 ${escapeHtml(expires)}</p></div>
          <div class="storage-actions">
            <button class="btn btn-secondary btn-xs" data-storage-restore="${escapeHtml(jobId)}" type="button" ${state.writeEnabled ? "" : "disabled"}>恢复</button>
            <button class="btn btn-secondary btn-xs" data-storage-purge="${escapeHtml(jobId)}" type="button" ${state.writeEnabled ? "" : "disabled"}>永久删除</button>
          </div>
        </div>`;
      }).join("");
    } catch (error) {
      box.innerHTML = `<p class="empty">读取隔离区失败：${escapeHtml(error.message)}</p>`;
    }
  }

  async function loadExclusions() {
    const box = $("storage-exclusion-list");
    try {
      const payload = await api("/api/v1/storage/exclusions");
      const rows = payload.data || [];
      box.innerHTML = rows.length
        ? rows.map((row) => `<div class="storage-exclusion-row"><div><strong>${escapeHtml(row.pattern)}</strong><p>${escapeHtml(row.reason)}</p></div><button class="btn btn-secondary btn-xs" data-storage-exclusion-delete="${row.id}" type="button" ${state.writeEnabled ? "" : "disabled"}>删除</button></div>`).join("")
        : '<p class="empty">暂无排除规则</p>';
    } catch (error) {
      box.innerHTML = `<p class="empty">读取排除规则失败：${escapeHtml(error.message)}</p>`;
    }
  }

  function setTab(tab) {
    state.tab = tab;
    state.limit = 200;
    if (tab === "clean" && state.filter === "large") {
      state.filter = "candidate";
      document.querySelectorAll("[data-storage-filter]").forEach((item) => {
        item.classList.toggle("active", item.dataset.storageFilter === "candidate");
      });
    }
    document.querySelectorAll("[data-storage-tab]").forEach((button) => {
      button.classList.toggle("active", button.dataset.storageTab === tab);
    });
    const listMode = tab === "clean" || tab === "large";
    $("storage-list-tools").hidden = !listMode;
    $("storage-filters").hidden = tab !== "clean";
    $("storage-list").hidden = !listMode;
    document.querySelector(".storage-list-head").hidden = !listMode;
    $("storage-selection").hidden = !listMode || state.selected.size === 0;
    $("storage-load-more").hidden = !listMode;
    $("storage-quarantine-panel").hidden = tab !== "quarantine";
    $("storage-exclusions-panel").hidden = tab !== "exclusions";
    if (tab === "quarantine") loadQuarantine();
    if (tab === "exclusions") loadExclusions();
    if (listMode) loadList();
    toast(`已切换至 ${{ clean: "智能清理", large: "大文件", quarantine: "隔离区", exclusions: "排除规则" }[tab]}`, "info");
  }

  function start() {
    stop();
    loadWriteState();
    loadSummary().then(() => {
      if (state.tab === "clean" || state.tab === "large") loadList();
    }).catch((error) => toast(`读取空间信息失败：${error.message}`, "error"));
  }

  function stop() {
    if (state.timer) clearInterval(state.timer);
    if (state.jobTimer) clearInterval(state.jobTimer);
    state.timer = null;
    state.jobTimer = null;
  }

  $("storage-scan").addEventListener("click", startScan);
  $("storage-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-storage-tab]");
    if (button) setTab(button.dataset.storageTab);
  });
  $("storage-filters").addEventListener("click", (event) => {
    const button = event.target.closest("[data-storage-filter]");
    if (!button) return;
    state.filter = button.dataset.storageFilter;
    state.limit = 200;
    document.querySelectorAll("[data-storage-filter]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
    toast(`已筛选：${button.textContent.trim()}`, "info");
    loadList();
  });
  $("storage-sort").addEventListener("change", (event) => {
    state.sort = event.target.value;
    state.limit = 200;
    toast(`已${event.target.options[event.target.selectedIndex].textContent}`, "info");
    loadList();
  });
  const search = $("storage-search");
  const runSearch = debounce(() => {
    state.query = search.value.trim();
    state.limit = 200;
    $("storage-search-clear").hidden = !state.query;
    loadList();
  });
  search.addEventListener("input", runSearch);
  $("storage-search-clear").addEventListener("click", () => {
    search.value = "";
    state.query = "";
    state.limit = 200;
    $("storage-search-clear").hidden = true;
    loadList();
    toast("已清除搜索", "info");
    search.focus();
  });
  $("storage-list").addEventListener("change", (event) => {
    const input = event.target.closest("[data-storage-select]");
    if (!input) return;
    const row = state.rows.find((item) => item.id === Number(input.dataset.storageSelect));
    if (!row) return;
    if (input.checked) state.selected.set(row.id, row);
    else state.selected.delete(row.id);
    input.closest(".storage-row")?.classList.toggle("is-selected", input.checked);
    renderSelection();
  });
  $("storage-list").addEventListener("click", (event) => {
    const detail = event.target.closest("[data-storage-detail]");
    if (detail) {
      openDetailFresh(Number(detail.dataset.storageDetail), detail);
      return;
    }
    const clean = event.target.closest("[data-storage-clean]");
    if (clean) {
      const row = state.rows.find((item) => item.id === Number(clean.dataset.storageClean));
      if (row) openConfirm([row]);
    }
  });
  $("storage-select-safe").addEventListener("click", () => {
    if (!state.writeEnabled) {
      toast("平台处于只读模式", "info");
      return;
    }
    const rows = state.rows.filter((row) => row.category === "safe");
    rows.forEach((row) => state.selected.set(row.id, row));
    toast(rows.length ? `已选择 ${rows.length} 个高置信候选` : "当前没有高置信候选", "info");
    renderRows();
    renderSelection();
  });
  $("storage-load-more").addEventListener("click", async () => {
    const button = $("storage-load-more");
    if (button.disabled) return;
    button.disabled = true;
    state.limit = Math.min(1000, state.limit + 200);
    try {
      await loadList();
    } finally {
      button.disabled = false;
    }
  });
  $("storage-clear-selection").addEventListener("click", () => {
    state.selected.clear();
    renderRows();
    renderSelection();
    toast("已清空选择", "info");
  });
  $("storage-clean-selected").addEventListener("click", () => {
    if (!state.selected.size) {
      toast("请先选择候选", "info");
      return;
    }
    openConfirm([...state.selected.values()]);
  });
  $("storage-detail-close").addEventListener("click", closeDetail);
  $("storage-clean-one").addEventListener("click", () => {
    if (state.detail) openConfirm([state.detail]);
  });
  $("storage-copy-path").addEventListener("click", async () => {
    if (!state.detail) return;
    try {
      await navigator.clipboard.writeText(state.detail.path);
      toast("路径已复制", "success");
    } catch (_) {
      toast(state.detail.path, "info");
    }
  });
  $("storage-exclude").addEventListener("click", async () => {
    if (!state.detail) return;
    try {
      const response = await api("/api/v1/storage/exclusions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Confirm": "true" },
        body: JSON.stringify({ pattern: state.detail.path, reason: "手动排除" }),
      });
      toast("已加入排除规则", "success");
      closeDetail();
      if (response.data?.scan?.id) pollScan(response.data.scan.id);
      else loadList();
    } catch (error) {
      toast(`排除失败：${error.message}`, "error");
    }
  });
  $("storage-confirm-cancel").addEventListener("click", () => $("storage-confirm").close());
  $("storage-confirm-close").addEventListener("click", () => $("storage-confirm").close());
  $("storage-confirm-ok").addEventListener("click", startCleanup);
  $("storage-result-close").addEventListener("click", () => $("storage-result-dialog").close());
  $("storage-result-ok").addEventListener("click", () => $("storage-result-dialog").close());
  $("storage-quarantine-panel").addEventListener("click", async (event) => {
    const restore = event.target.closest("[data-storage-restore]");
    const purge = event.target.closest("[data-storage-purge]");
    if (!restore && !purge) return;
    const button = restore || purge;
    const action = restore ? "restore" : "purge";
    if (purge && !(await window.appConfirm?.("永久删除这批隔离文件？删除后不可恢复。"))) {
      toast("已取消：永久删除", "info");
      return;
    }
    button.disabled = true;
    try {
      const jobId = button.dataset[restore ? "storageRestore" : "storagePurge"];
      const endpoint = action === "restore"
        ? `/api/v1/storage/cleanup/${jobId}/restore`
        : `/api/v1/storage/cleanup/${jobId}/purge`;
      await api(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Confirm": "true" },
        body: "{}",
      });
      toast(action === "restore" ? "已恢复" : "已永久删除", "success");
      await Promise.all([loadQuarantine(), loadSummary()]);
    } catch (error) {
      toast(`操作失败：${error.message}`, "error");
    } finally {
      button.disabled = !state.writeEnabled;
    }
  });
  $("storage-exclusion-add").addEventListener("click", async () => {
    const pattern = $("storage-exclusion-pattern").value.trim();
    if (!pattern) {
      toast("请输入排除路径", "error");
      return;
    }
    try {
      const response = await api("/api/v1/storage/exclusions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Confirm": "true" },
        body: JSON.stringify({
          pattern,
          reason: $("storage-exclusion-reason").value.trim(),
        }),
      });
      $("storage-exclusion-pattern").value = "";
      $("storage-exclusion-reason").value = "";
      toast("排除规则已添加", "success");
      loadExclusions();
      if (response.data?.scan?.id) pollScan(response.data.scan.id);
    } catch (error) {
      toast(`添加失败：${error.message}`, "error");
    }
  });
  $("storage-exclusion-list").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-storage-exclusion-delete]");
    if (!button) return;
    button.disabled = true;
    try {
      const payload = await api(`/api/v1/storage/exclusions/${button.dataset.storageExclusionDelete}`, {
        method: "DELETE",
        headers: { "X-Confirm": "true" },
      });
      toast("排除规则已删除，正在重新扫描", "success");
      loadExclusions();
      if (payload.data?.scan?.id) pollScan(payload.data.scan.id);
    } catch (error) {
      toast(`删除失败：${error.message}`, "error");
    } finally {
      button.disabled = !state.writeEnabled;
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    closeDetail();
    if ($("storage-confirm").open) $("storage-confirm").close();
    if ($("storage-result-dialog").open) $("storage-result-dialog").close();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && location.hash === "#storage") refresh();
  });

  window.StorageGuard = { start, stop, refresh };
})();
