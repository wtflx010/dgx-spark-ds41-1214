(function () {
  const root = document.getElementById("ops-home");
  if (!root) return;
  const checksBox = document.getElementById("ops-health-checks");
  const badge = document.getElementById("ops-health-badge");
  const sub = document.getElementById("ops-health-sub");
  const refreshBtn = document.getElementById("ops-health-refresh");
  const repairAll = document.getElementById("ops-repair-all");
  const scenesBox = document.getElementById("ops-scenes");
  const sceneCurrent = document.getElementById("ops-scene-current");
  const sceneNote = document.getElementById("ops-scene-note");
  const settingsView = document.getElementById("settings-view");
  const settingsOverviewPanel = document.getElementById("settings-overview-panel");
  const fixLabels = { wal_checkpoint: "压缩 WAL", clear_stale_jobs: "把超时任务标记为失败" };
  const statusLabels = { ok: "正常", warn: "注意", critical: "故障" };
  let lastHealth = null;
  let sceneBusy = false;

  function escapeHtml(value) {
    return String(value == null ? "" : value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  }
  async function api(path, options) {
    const opts = options || {};
    const response = await fetch(path, { method: opts.method || "GET", headers: opts.body ? { "Content-Type": "application/json" } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined, cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message || payload.error || ("HTTP " + response.status));
    return payload.data;
  }
  function setBadge(overall) {
    badge.className = "ops-badge " + overall;
    badge.textContent = { ok: "健康", warn: "有注意项", critical: "有故障" }[overall] || overall;
  }
  function renderHealth(data) {
    lastHealth = data;
    setBadge(data.overall || "warn");
    const c = data.counts || {};
    sub.textContent = window.I18N
      ? window.I18N.tf("{0} 项正常 · {1} 项注意 · {2} 项故障 · 每 20 秒自动刷新", c.ok || 0, c.warn || 0, c.critical || 0)
      : (c.ok || 0) + " 项正常 · " + (c.warn || 0) + " 项注意 · " + (c.critical || 0) + " 项故障 · 每 20 秒自动刷新";
    checksBox.innerHTML = (data.checks || []).map(function (item) {
      const fix = item.fix ? '<button type="button" class="ops-check-fix" data-ops-fix="' + escapeHtml(item.fix) + '">' + escapeHtml(fixLabels[item.fix] || item.fix) + '</button>' : "";
      return '<div class="ops-check ' + escapeHtml(item.status) + '"><div class="ops-check-head"><i class="ops-check-dot"></i>' + escapeHtml(item.title) + '<span style="margin-left:auto;color:#8a9bae;font-weight:400">' + escapeHtml(statusLabels[item.status] || item.status) + '</span></div><div class="ops-check-summary">' + escapeHtml(item.summary) + '</div><div class="ops-check-detail">' + escapeHtml(item.detail || "") + '</div>' + fix + '</div>';
    }).join("");
    const autoFixes = (data.checks || []).filter(function (item) { return item.fix === "wal_checkpoint"; });
    repairAll.disabled = autoFixes.length === 0;
    repairAll.textContent = autoFixes.length ? "一键修复（" + autoFixes.length + "）" : "一键修复";
  }
  async function repair(action) {
    try {
      await api("/api/v1/ops/repair", { method: "POST", body: { action: action } });
      await loadHealth();
    } catch (error) {
      sub.textContent = "修复失败：" + error.message;
    }
  }
  async function loadHealth() {
    try {
      renderHealth(await api("/api/v1/ops/health"));
    } catch (error) {
      setBadge("critical");
      sub.textContent = "体检失败：" + error.message;
    }
  }
  function renderScenes(data) {
    const scenes = data.scenes || [];
    sceneCurrent.textContent = data.active_scene === "custom" ? "当前：自定义 / 手动" : "当前：" + ((scenes.find(function (s) { return s.id === data.active_scene; }) || {}).name || data.active_scene);
    scenesBox.innerHTML = scenes.map(function (scene) {
      return '<button type="button" class="ops-scene-btn' + (scene.active ? " active" : "") + '" data-ops-scene="' + escapeHtml(scene.id) + '" title="' + escapeHtml(scene.description) + '"' + (sceneBusy ? " disabled" : "") + '>' + escapeHtml(scene.name) + '</button>';
    }).join("");
  }
  async function loadScenes() {
    try { renderScenes(await api("/api/v1/ops/scenes")); } catch (error) { sceneNote.textContent = "读取场景失败：" + error.message; }
  }
  checksBox.addEventListener("click", function (event) {
    const button = event.target.closest("[data-ops-fix]");
    if (button) void repair(button.dataset.opsFix);
  });
  repairAll.addEventListener("click", async function () {
    for (const item of (lastHealth && lastHealth.checks) || []) if (item.fix === "wal_checkpoint") await repair(item.fix);
  });
  refreshBtn.addEventListener("click", function () { void loadHealth(); void loadScenes(); });
  scenesBox.addEventListener("click", async function (event) {
    const button = event.target.closest("[data-ops-scene]");
    if (!button || sceneBusy) return;
    sceneBusy = true;
    buttonsDisabled(true);
    try {
      const result = await api("/api/v1/ops/scenes/apply", { method: "POST", body: { id: button.dataset.opsScene } });
      sceneNote.textContent = result.message + "；空闲 " + result.idle_release + "。";
      await Promise.all([loadHealth(), loadScenes()]);
    } catch (error) {
      sceneNote.textContent = "切换失败：" + error.message;
    } finally {
      sceneBusy = false;
      buttonsDisabled(false);
    }
  });
  function buttonsDisabled(disabled) {
    scenesBox.querySelectorAll("[data-ops-scene]").forEach(function (button) { button.disabled = disabled; });
  }
  function opsVisible() {
    return !!settingsView && !settingsView.hidden && !!settingsOverviewPanel && !settingsOverviewPanel.hidden;
  }
  function refreshAll() { void loadHealth(); void loadScenes(); }
  window.addEventListener("hashchange", function () { if (opsVisible()) refreshAll(); });
  if (settingsView) new MutationObserver(function () { if (opsVisible()) refreshAll(); }).observe(settingsView, { attributes: true, attributeFilter: ["hidden"] });
  if (settingsOverviewPanel) new MutationObserver(function () { if (opsVisible()) refreshAll(); }).observe(settingsOverviewPanel, { attributes: true, attributeFilter: ["hidden"] });
  void loadHealth();
  void loadScenes();
  setInterval(function () { if (!document.hidden && opsVisible()) void loadHealth(); }, 20000);
})();
