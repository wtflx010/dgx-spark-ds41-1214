(function () {
  const root = document.getElementById("deepseek-memory-receipt");
  if (!root) return;
  const toggle = document.getElementById("deepseek-memory-receipt-toggle");
  const count = document.getElementById("deepseek-memory-receipt-count");
  const panel = document.getElementById("deepseek-memory-receipt-panel");
  const view = document.getElementById("deepseek-view");
  let opened = false;
  let lastSignature = "";

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  }
  function fmtTime(seconds) {
    try { return new Date(Number(seconds) * 1000).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }); }
    catch (_) { return ""; }
  }
  function groupRows(rows) {
    const groups = [];
    for (const row of rows) {
      let group = groups[groups.length - 1];
      if (!group || Math.abs(Number(group.time) - Number(row.used_at)) > 1.5) {
        group = { time: Number(row.used_at) || 0, query: row.query || "", items: [] };
        groups.push(group);
      }
      if (group.items.length < 8) group.items.push(row);
    }
    return groups;
  }
  function render(rows) {
    const groups = groupRows(rows || []);
    if (!groups.length) { root.hidden = true; return; }
    root.hidden = false;
    const latest = groups[0];
    count.textContent = String(latest.items.length);
    const signature = JSON.stringify(groups.slice(0, 4).map((g) => [g.time, g.query, g.items.map((x) => x.item_id)]));
    if (signature === lastSignature) return;
    lastSignature = signature;
    let html = '<div class="dmr-title">对话注入的记忆</div><div class="dmr-note">只统计最近由记忆检索写入使用的条目。</div>';
    for (const group of groups.slice(0, 4)) {
      const query = String(group.query || "").trim().slice(0, 72) || "（无查询记录）";
      html += '<section class="dmr-group"><div class="dmr-group-head"><span>' + escapeHtml(fmtTime(group.time)) + '</span><b>' + group.items.length + ' 条 · ' + escapeHtml(query) + '</b></div>';
      for (const item of group.items.slice(0, 5)) {
        html += '<div class="dmr-item"><span class="dmr-dot dmr-' + escapeHtml(item.layer || "") + '"></span><span>' + escapeHtml(item.statement || "") + '</span></div>';
      }
      html += '</section>';
    }
    html += '<a class="dmr-link" href="#memory">在记忆中心查看全部 →</a>';
    panel.innerHTML = html;
  }
  async function refresh() {
    if (!view || view.hidden) return;
    try {
      const response = await fetch("/api/v1/memory/usage?limit=40", { cache: "no-store" });
      if (!response.ok) return;
      const payload = await response.json();
      render(payload && payload.data && payload.data.items ? payload.data.items : []);
    } catch (_) { /* keep last receipt */ }
  }
  toggle.addEventListener("click", () => {
    opened = !opened;
    panel.hidden = !opened;
    root.classList.toggle("open", opened);
    toggle.setAttribute("aria-expanded", opened ? "true" : "false");
    if (opened) void refresh();
  });
  document.getElementById("deepseek-frame")?.addEventListener("load", () => setTimeout(refresh, 700));
  window.addEventListener("hashchange", () => setTimeout(refresh, 200));
  setInterval(refresh, 2500);
  setTimeout(refresh, 500);
})();
