(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const token = new URLSearchParams(location.search).get("token")
    || localStorage.getItem("smallmodelsToken")
    || "";
  const state = {
    filter: "candidate",
    query: "",
    sort: "mem",
    rows: [],
    selected: new Map(),
    detail: null,
    timer: null,
    requestId: 0,
    writeEnabled: true,
    jobTimer: null,
    limit: 200,
  };

  const CATEGORY = {
    auto_safe: "高置信",
    review: "待确认",
    managed: "受管",
    protected: "受保护",
    excluded: "已排除",
    normal: "正常",
  };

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

  function fmtMb(value) {
    const number = Number(value) || 0;
    if (number >= 1024) return `${(number / 1024).toFixed(2)} GB`;
    return `${number.toFixed(number >= 100 ? 0 : 1)} MB`;
  }

  function fmtAge(seconds) {
    const value = Math.max(0, Number(seconds) || 0);
    if (value < 60) return `${value} 秒`;
    if (value < 3600) return `${Math.floor(value / 60)} 分钟`;
    if (value < 86400) return `${Math.floor(value / 3600)} 小时`;
    return `${Math.floor(value / 86400)} 天`;
  }

  function debounce(fn, wait = 160) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  }

  function setWriteState() {
    const badge = $("guard-write-state");
    if (!badge) return;
    badge.textContent = state.writeEnabled ? "可清理" : "只读模式";
    badge.className = `badge guard-write-state ${state.writeEnabled ? "installed" : ""}`;
    $("guard-clean-selected").disabled = !state.writeEnabled;
    $("guard-select-safe").disabled = !state.writeEnabled;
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
    const payload = await api("/api/v1/processes/summary");
    const data = payload.data || {};
    renderScanState(data);
    $("guard-cpu").textContent = `${data.cpu_pct ?? 0}%`;
    $("guard-cpu-sub").textContent = `系统负载 · ${data.cpu_label || "低"}`;
    $("guard-mem").textContent = `${data.mem_pct ?? 0}%`;
    if (data.mem_source === "rss") {
      $("guard-mem-sub").textContent = `用户进程 RSS ${fmtMb(data.total_rss_mb || 0)}`;
    } else {
      $("guard-mem-sub").textContent =
        `已用 ${fmtMb(data.mem_used_mb || 0)} / ${fmtMb(data.mem_total_mb || 0)}`;
    }
    $("guard-candidates").textContent = String(data.candidate_count || 0);
    $("guard-candidates-sub").textContent = `其中高置信 ${data.auto_safe_count || 0}`;
    $("guard-free").textContent = fmtMb(data.estimated_free_mb || 0);
    $("guard-free-sub").textContent = "仅高置信候选";
  }

  function renderScanState(meta = {}) {
    const banner = $("guard-scan-state");
    if (!banner) return;
    const error = String(meta.scan_error || "").trim();
    if (!error) {
      banner.hidden = true;
      banner.textContent = "";
      return;
    }
    const lastSuccess = Number(meta.last_success_at || 0);
    const suffix = meta.scan_stale && lastSuccess
      ? `，以下为 ${new Date(lastSuccess * 1000).toLocaleTimeString("zh-CN", { hour12: false })} 的成功快照`
      : "";
    banner.textContent = `进程扫描异常${suffix}：${error}`;
    banner.hidden = false;
  }

  function riskBadges(row) {
    const labels = {
      tty_attached: "终端连接",
      has_children: "有子进程",
      listening_port: `端口 ${(row.ports || []).join("/")}`,
      recent_start: "刚启动",
      high_cpu: "CPU 高",
      high_mem: "内存高",
      launchd: "launchd",
      gui_helper: "应用辅助",
      unknown_command: "未知命令",
    };
    return (row.risk_flags || [])
      .filter((flag) => flag !== "unknown_command")
      .slice(0, 3)
      .map((flag) => `<span>${escapeHtml(labels[flag] || flag)}</span>`)
      .join("");
  }

  function renderRows() {
    const list = $("guard-list");
    if (!state.rows.length) {
      list.innerHTML = `<p class="empty">当前筛选下没有进程</p>`;
      return;
    }
    list.innerHTML = state.rows.map((row) => {
      const selected = state.selected.has(row.pid);
      const canSelect = ["auto_safe", "review"].includes(row.category) && state.writeEnabled;
      const action = row.category === "auto_safe"
        ? `<button class="btn btn-primary btn-xs" data-guard-clean="${row.pid}" type="button">清理</button>`
        : row.category === "review"
          ? `<button class="btn btn-secondary btn-xs" data-guard-clean="${row.pid}" type="button">确认清理</button>`
          : "";
      return `<article class="guard-row${selected ? " is-selected" : ""}" data-guard-row="${row.pid}">
        <div class="guard-row-main">
          <input type="checkbox" data-guard-select="${row.pid}" ${selected ? "checked" : ""} ${canSelect ? "" : "disabled"} aria-label="选择 ${escapeHtml(row.name)}">
          <div class="guard-row-copy">
            <div class="guard-row-name">
              <span>${escapeHtml(row.name)}</span>
              <span class="guard-badge ${escapeHtml(row.category)}">${escapeHtml(CATEGORY[row.category] || row.category)}</span>
              <span class="guard-row-pid">PID ${row.pid}</span>
            </div>
            <div class="guard-row-command" title="${escapeHtml(row.args)}">${escapeHtml(row.args)}</div>
          </div>
        </div>
        <div class="guard-metric" data-label="CPU"><strong>${row.cpu_pct.toFixed(1)}%</strong></div>
        <div class="guard-metric" data-label="内存"><strong>${fmtMb(row.rss_mb)}</strong></div>
        <div class="guard-metric" data-label="运行"><strong>${fmtAge(row.age_s)}</strong></div>
        <div class="guard-reason">
          <span class="guard-reason-text">${escapeHtml(row.reason)}</span>
          <span class="guard-evidence">${riskBadges(row)}</span>
        </div>
        <div class="guard-actions">
          ${action}
          <button class="btn btn-secondary btn-xs" data-guard-detail="${row.pid}" type="button">详情</button>
        </div>
      </article>`;
    }).join("");
  }

  function renderSelection() {
    const bar = $("guard-selection");
    const count = state.selected.size;
    bar.hidden = count === 0;
    $("guard-selected-count").textContent = String(count);
    const mb = [...state.selected.values()].reduce((sum, row) => sum + row.rss_mb, 0);
    $("guard-selected-mb").textContent = fmtMb(mb);
  }

  async function loadList() {
    const requestId = ++state.requestId;
    try {
      const query = new URLSearchParams({
        filter: state.filter,
        sort: state.sort,
        q: state.query,
        limit: String(state.limit),
      });
      const payload = await api(`/api/v1/processes?${query}`);
      if (requestId !== state.requestId) return true;
      state.rows = payload.data || [];
      const meta = payload.meta || {};
      renderScanState(meta);
      const visible = new Set(state.rows.map((row) => row.pid));
      for (const pid of [...state.selected.keys()]) {
        if (!visible.has(pid)) state.selected.delete(pid);
      }
      for (const row of state.rows) {
        if (state.selected.has(row.pid)) state.selected.set(row.pid, row);
      }
      renderRows();
      renderSelection();
      const total = Number(meta.total || 0);
      const classified = Number(meta.classified_count || 0);
      const shown = Number(meta.offset || 0) + state.rows.length;
      $("guard-coverage").textContent = total
        ? `已分类 ${classified} 个进程 · 当前显示 ${shown} / ${total}`
        : "当前筛选下没有进程";
      const loadMore = $("guard-load-more");
      loadMore.hidden = !meta.has_more;
      loadMore.textContent = meta.has_more
        ? `显示更多进程（${shown} / ${total}）`
        : "已显示全部进程";
      return true;
    } catch (error) {
      if (requestId !== state.requestId) return true;
      $("guard-list").innerHTML = `<p class="empty">扫描失败：${escapeHtml(error.message)}</p>`;
      $("guard-coverage").textContent = "";
      $("guard-load-more").hidden = true;
      renderScanState({ scan_error: error.message });
      return false;
    }
  }

  async function refresh() {
    if (document.hidden) return true;
    const [, listOk] = await Promise.all([
      loadSummary().then(() => true).catch(() => false),
      loadList(),
    ]);
    return listOk;
  }

  function start() {
    stop();
    loadWriteState();
    refresh();
    state.timer = setInterval(refresh, 3000);
  }

  function stop() {
    if (state.timer) clearInterval(state.timer);
    if (state.jobTimer) clearInterval(state.jobTimer);
    state.timer = null;
    state.jobTimer = null;
  }

  function toggleSelect(pid, checked) {
    const row = state.rows.find((item) => item.pid === pid);
    if (!row || !["auto_safe", "review"].includes(row.category)) return;
    if (checked) state.selected.set(pid, row);
    else state.selected.delete(pid);
    const element = document.querySelector(`[data-guard-row="${pid}"]`);
    element?.classList.toggle("is-selected", checked);
    renderSelection();
  }

  function openDetail(pid, trigger) {
    const row = state.rows.find((item) => item.pid === pid);
    if (!row) return;
    state.detail = row;
    $("guard-detail-title").textContent = `${row.name} · PID ${row.pid}`;
    $("guard-detail-badge").innerHTML = `<span class="guard-badge ${escapeHtml(row.category)}">${escapeHtml(CATEGORY[row.category] || row.category)}</span>`;
    $("guard-detail-body").innerHTML = `
      <div class="guard-detail-block"><h3>判定</h3><p>${escapeHtml(row.reason)}</p></div>
      <div class="guard-detail-block"><h3>证据</h3><div class="guard-detail-list">${(row.evidence || []).map((item) => `<span>${escapeHtml(item)}</span>`).join("") || "<span>暂无额外证据</span>"}</div></div>
      <div class="guard-detail-block"><h3>命令</h3><code>${escapeHtml(row.args)}</code></div>
      <div class="guard-detail-block"><h3>资源</h3><div class="guard-detail-list"><span>CPU <b>${row.cpu_pct.toFixed(1)}%</b></span><span>内存 <b>${fmtMb(row.rss_mb)}</b></span><span>运行 <b>${fmtAge(row.age_s)}</b></span></div></div>
      <div class="guard-detail-block"><h3>身份</h3><div class="guard-detail-list"><span>PID <b>${row.pid}</b></span><span>父进程 <b>${row.ppid}</b></span><span>用户 <b>${row.uid}</b></span></div></div>
      <div class="guard-detail-block"><h3>工作目录</h3><code>${escapeHtml(row.cwd || "—")}${row.cwd_exists ? "" : "（已删除）"}</code></div>
      <div class="guard-detail-block"><h3>父进程链</h3><div class="guard-detail-list">${(row.ancestors || []).map((item) => `<span>${item.pid} · ${escapeHtml(item.name)}</span>`).join("") || "<span>无</span>"}</div></div>
      <div class="guard-detail-block"><h3>子进程</h3><div class="guard-detail-list">${(row.children || []).map((item) => `<span>${item.pid} · ${escapeHtml(item.name)} · ${fmtMb(item.rss_mb)}</span>`).join("") || "<span>无</span>"}</div></div>`;
    $("guard-drawer").classList.add("open");
    $("guard-drawer").setAttribute("aria-hidden", "false");
    window.FocusTrap?.activate($("guard-drawer"), closeDetail, trigger);
    $("guard-copy-command").disabled = false;
    $("guard-exclude").disabled = !state.writeEnabled;
  }

  async function openDetailFresh(pid, button) {
    const original = button?.textContent;
    if (button) {
      button.disabled = true;
      button.textContent = "读取中…";
    }
    try {
      const payload = await api(`/api/v1/processes/${pid}`);
      const row = payload.data;
      if (!row) {
        toast("进程已退出，列表已刷新", "info");
        refresh();
        return;
      }
      const index = state.rows.findIndex((item) => item.pid === pid);
      if (index >= 0) state.rows[index] = row;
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
    window.FocusTrap?.deactivate($("guard-drawer"));
    $("guard-drawer").classList.remove("open");
    $("guard-drawer").setAttribute("aria-hidden", "true");
  }

  function openConfirm(rows, forceReview) {
    if (!rows.length) return;
    const total = rows.reduce((sum, row) => sum + row.rss_mb, 0);
    $("guard-confirm-body").innerHTML = `
      <p class="muted">将结束 ${rows.length} 个进程，预计释放 ${fmtMb(total)}。默认只发送 SIGTERM。</p>
      <div class="guard-confirm-list">${rows.map((row) => `<div class="guard-confirm-item"><span>${escapeHtml(row.name)} · PID ${row.pid}</span><b>${fmtMb(row.rss_mb)}</b></div>`).join("")}</div>
      ${forceReview ? '<p class="muted">包含待确认候选，结束前会重新校验 PID 身份。</p>' : ""}`;
    $("guard-confirm").dataset.pids = rows.map((row) => row.pid).join(",");
    $("guard-confirm").dataset.force = forceReview || rows.some((row) => row.category === "review") ? "1" : "0";
    $("guard-include-children").checked = rows.some((row) => (row.children || []).length);
    $("guard-force-kill").checked = false;
    $("guard-confirm").showModal();
  }

  function openConfirmFor(pid) {
    const row = state.rows.find((item) => item.pid === pid);
    if (!row) return;
    if (row.category === "review") {
      openConfirm([row], true);
      return;
    }
    if (row.category === "auto_safe") openConfirm([row], false);
  }

  async function startCleanup() {
    const pids = ($("guard-confirm").dataset.pids || "")
      .split(",")
      .filter(Boolean)
      .map(Number);
    if (!pids.length) return;
    const force = $("guard-force-kill").checked;
    const includeChildren = $("guard-include-children").checked;
    const button = $("guard-confirm-ok");
    button.disabled = true;
    button.textContent = "清理中…";
    try {
      const payload = await api("/api/v1/processes/cleanup", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Confirm": "true",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          pids,
          mode: force ? "kill" : "term",
          include_children: includeChildren,
          force: $("guard-confirm").dataset.force === "1",
        }),
      });
      $("guard-confirm").close();
      state.selected.clear();
      renderSelection();
      pollJob(payload.data.id);
    } catch (error) {
      const detail = Array.isArray(error.detail)
        ? error.detail.map((item) => `${item.pid}：${item.reason}`).join("；")
        : error.message;
      toast(`清理未开始：${detail}`, "error");
    } finally {
      button.disabled = false;
      button.textContent = "开始清理";
    }
  }

  function pollJob(jobId) {
    if (state.jobTimer) clearInterval(state.jobTimer);
    $("guard-result-dialog").showModal();
    $("guard-result-body").innerHTML = '<p class="empty">正在清理并重新扫描…</p>';
    const tick = async () => {
      try {
        const payload = await api(`/api/v1/processes/cleanup/${jobId}`);
        const job = payload.data;
        if (["queued", "running"].includes(job.state)) {
          $("guard-result-body").innerHTML = `<p class="empty">${job.state === "queued" ? "排队中" : "正在清理"}…</p>`;
          return;
        }
        clearInterval(state.jobTimer);
        state.jobTimer = null;
        const title = job.state === "succeeded" ? "清理完成" : job.state === "partial" ? "部分完成" : "清理失败";
        $("guard-result-body").innerHTML = `
          <p><strong>${title}</strong> · 实际释放 ${fmtMb(job.freed_mb || 0)}</p>
          <div>${(job.items || []).map((item) => `<div class="guard-result-row"><span>${escapeHtml(item.name)} · PID ${item.pid}</span><b>${escapeHtml(item.detail || item.result)}</b></div>`).join("")}</div>`;
        refresh();
      } catch (error) {
        clearInterval(state.jobTimer);
        state.jobTimer = null;
        $("guard-result-body").innerHTML = `<p class="empty">读取结果失败：${escapeHtml(error.message)}</p>`;
      }
    };
    tick();
    state.jobTimer = setInterval(tick, 500);
  }

  $("guard-scan").addEventListener("click", () => {
    const button = $("guard-scan");
    const icon = button.querySelector(".icon");
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    icon?.classList.add("guard-spin");
    button.lastChild.textContent = " 扫描中…";
    refresh()
      .then((ok) => toast(
        ok ? "扫描完成" : "扫描失败，请稍后重试",
        ok ? "success" : "error",
      ))
      .catch((error) => toast(`扫描失败：${error.message}`, "error"))
      .finally(() => {
        button.disabled = false;
        button.removeAttribute("aria-busy");
        icon?.classList.remove("guard-spin");
        button.lastChild.textContent = " 重新扫描";
      });
  });

  const search = $("guard-search");
  const runSearch = debounce(() => {
    state.query = search.value.trim();
    state.limit = 200;
    $("guard-search-clear").hidden = !state.query;
    loadList();
  });
  search.addEventListener("input", runSearch);
  $("guard-search-clear").addEventListener("click", () => {
    search.value = "";
    state.query = "";
    state.limit = 200;
    $("guard-search-clear").hidden = true;
    loadList();
    toast("已清除搜索", "info");
    search.focus();
  });

  $("guard-filters").addEventListener("click", (event) => {
    const button = event.target.closest("[data-guard-filter]");
    if (!button) return;
    state.filter = button.dataset.guardFilter;
    state.limit = 200;
    document.querySelectorAll("[data-guard-filter]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
    toast(`已筛选：${button.textContent.trim()}`, "info");
    loadList();
  });

  $("guard-sort").addEventListener("change", (event) => {
    state.sort = event.target.value;
    state.limit = 200;
    toast(`已${event.target.options[event.target.selectedIndex].textContent}`, "info");
    loadList();
  });

  $("guard-load-more").addEventListener("click", async () => {
    const button = $("guard-load-more");
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "加载中…";
    state.limit = Math.min(1000, state.limit + 200);
    try {
      await loadList();
    } finally {
      button.disabled = false;
    }
  });

  $("guard-list").addEventListener("change", (event) => {
    const input = event.target.closest("[data-guard-select]");
    if (!input) return;
    toggleSelect(Number(input.dataset.guardSelect), input.checked);
  });

  $("guard-list").addEventListener("click", (event) => {
    const detail = event.target.closest("[data-guard-detail]");
    if (detail) {
      openDetailFresh(Number(detail.dataset.guardDetail), detail);
      return;
    }
    const clean = event.target.closest("[data-guard-clean]");
    if (clean) openConfirmFor(Number(clean.dataset.guardClean));
  });

  $("guard-select-safe").addEventListener("click", () => {
    if (!state.writeEnabled) {
      toast("平台处于只读模式", "info");
      return;
    }
    const candidates = state.rows.filter((row) =>
      ["auto_safe", "review"].includes(row.category),
    );
    if (!candidates.length) {
      toast("当前筛选下没有候选", "info");
      return;
    }
    candidates.forEach((row) => {
      state.selected.set(row.pid, row);
    });
    toast(
      candidates.length ? `已选择 ${candidates.length} 个候选` : "当前没有可选择的候选",
      "info",
    );
    renderRows();
    renderSelection();
  });

  $("guard-clear-selection").addEventListener("click", () => {
    state.selected.clear();
    renderRows();
    renderSelection();
    toast("已清空选择", "info");
  });

  $("guard-clean-selected").addEventListener("click", () => {
    if (!state.selected.size) {
      toast("请先选择候选进程", "info");
      return;
    }
    const rows = [...state.selected.values()];
    openConfirm(rows, rows.some((row) => row.category === "review"));
  });

  $("guard-confirm-cancel").addEventListener("click", () => $("guard-confirm").close());
  $("guard-confirm-close").addEventListener("click", () => $("guard-confirm").close());
  $("guard-confirm-ok").addEventListener("click", startCleanup);
  $("guard-detail-close").addEventListener("click", closeDetail);
  $("guard-result-close").addEventListener("click", () => $("guard-result-dialog").close());
  $("guard-result-ok").addEventListener("click", () => $("guard-result-dialog").close());

  $("guard-copy-command").addEventListener("click", async () => {
    if (!state.detail) return;
    const button = $("guard-copy-command");
    const original = button.textContent;
    button.disabled = true;
    const command = state.detail.kill_command || `kill -TERM ${state.detail.pid}`;
    try {
      await navigator.clipboard.writeText(command);
      toast("清理命令已复制", "success");
      button.textContent = "已复制";
      setTimeout(() => { button.textContent = original; }, 1400);
    } catch (_) {
      toast(command, "info");
    } finally {
      button.disabled = false;
    }
  });

  $("guard-exclude").addEventListener("click", async () => {
    if (!state.detail) return;
    const button = $("guard-exclude");
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "标记中…";
    try {
      await api(`/api/v1/processes/${state.detail.pid}/exclude`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Confirm": "true" },
        body: JSON.stringify({ reason: "手动标记误判" }),
      });
      toast("已加入排除规则", "success");
      closeDetail();
      refresh();
    } catch (error) {
      toast(`标记失败：${error.message}`, "error");
    } finally {
      button.disabled = !state.writeEnabled;
      button.textContent = original;
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    closeDetail();
    if ($("guard-confirm").open) $("guard-confirm").close();
    if ($("guard-result-dialog").open) $("guard-result-dialog").close();
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && location.hash === "#guard") refresh();
  });

  window.Guard = { start, stop, refresh };
})();
