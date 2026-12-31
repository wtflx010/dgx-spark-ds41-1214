/* 节点状态页 — 节点实时状态与拓扑 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const token = new URLSearchParams(location.search).get("token")
    || localStorage.getItem("smallmodelsToken")
    || "";
  const REFRESH_INTERVAL = 5000;

  let timer = null;
  let running = false;
  let inFlight = false;
  let nodes = [];
  let topology = null;
  let topologyInFlight = false;
  let filter = { q: "", status: "all", sort: "default" };
  let confirmAction = null;
  let term = null;
  let termFit = null;
  let termSession = "";
  let termAbort = null;
  let termObserver = null;
  let termReconnectTimer = null;
  let termReconnectAttempts = 0;
  let termClosing = false;
  let termGeneration = 0;
  let termIp = "";
  let structureSignature = "";

  const SORT_FIELDS = {
    cpu: "cpu_percent",
    mem: "memory_percent",
    gpu: "gpu_percent",
    vram: "vram_percent",
  };

  async function api(path, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body) headers["Content-Type"] = "application/json";
    const response = await fetch(path, Object.assign({}, options, { headers }));
    if (!response.ok) {
      let payload = {};
      try { payload = await response.json(); } catch (_) { payload = {}; }
      const error = new Error(payload.message || `HTTP ${response.status}`);
      error.code = payload.code || `HTTP_${response.status}`;
      throw error;
    }
    return response.json();
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[char]));
  }

  function toast(message, tone = "info") {
    const el = $("toast");
    if (!el) return;
    el.textContent = message;
    el.className = `toast ${tone}`;
    el.hidden = false;
    setTimeout(() => { el.hidden = true; }, 4000);
  }

  function copyIp(ip, button) {
    const done = () => {
      if (!button) return;
      button.classList.add("is-copied");
      setTimeout(() => button.classList.remove("is-copied"), 1200);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(ip).then(done).catch(() => {});
      return;
    }
    try {
      const area = document.createElement("textarea");
      area.value = ip;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
      done();
    } catch (_) { /* 剪贴板不可用时静默降级 */ }
  }

  function tone(value, warn, danger) {
    if (value == null || !Number.isFinite(Number(value))) return "";
    if (Number(value) >= danger) return "danger";
    if (Number(value) >= warn) return "warning";
    return "success";
  }

  function pct(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    return `${Number(value).toFixed(1)}%`;
  }

  function bytesFromGb(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    return `${Number(value).toFixed(1)} GiB`;
  }

  function duration(seconds) {
    if (seconds == null || !Number.isFinite(Number(seconds))) return "—";
    const total = Math.max(0, Number(seconds));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    if (days) return `${days} 天 ${hours} 小时`;
    if (hours) return `${hours} 小时 ${minutes} 分钟`;
    return `${minutes} 分钟`;
  }

  function nodeKey(node) {
    return node.fetch_ip || node.ip || node.roce_ip || "";
  }

  function accel(node) {
    return String(node.accel_term || "GPU");
  }

  function accelTerm() {
    return nodes.some((node) => accel(node).toUpperCase() === "NPU") ? "NPU" : "GPU";
  }

  function sortedNodes() {
    const query = filter.q.trim().toLowerCase();
    let list = nodes.map((node, index) => ({ node, index }));
    if (filter.status === "online") list = list.filter(({ node }) => node.online);
    if (filter.status === "offline") list = list.filter(({ node }) => !node.online);
    if (query) {
      list = list.filter(({ node }) => [
        node.hostname,
        node.ip,
        node.fetch_ip,
        node.external_ip,
        node.gpu_name,
        node.arch,
        node.system_vendor,
      ].some((value) => String(value || "").toLowerCase().includes(query)));
    }
    const field = SORT_FIELDS[filter.sort];
    if (field) {
      list = list.slice().sort((a, b) => {
        if (!!a.node.online !== !!b.node.online) return a.node.online ? -1 : 1;
        return (Number(b.node[field]) || 0) - (Number(a.node[field]) || 0);
      });
    }
    return list;
  }

  function syncStaticTerm() {
    const search = $("ns-q");
    const term = accelTerm();
    if (search) search.placeholder = `搜索节点名称 / IP / ${term}`;
    const sortGpu = $("ns-sort-gpu");
    if (sortGpu) sortGpu.textContent = `按 ${term} 使用率排序`;
  }

  function setUpdatedAt() {
    const stamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    $("ns-updated-at").textContent = `更新于 ${stamp}`;
  }

  function emptyState(kind, message) {
    const icon = kind === "search"
      ? '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M16 16l5 5"/></svg>'
      : '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/></svg>';
    return `<div class="ns-empty">${icon}<div>${message}</div></div>`;
  }

  function renderStats() {
    const total = nodes.length;
    const enabledNodes = nodes.filter((node) => node.enabled !== false);
    const enabledTotal = enabledNodes.length;
    const disabled = total - enabledTotal;
    const online = enabledNodes.filter((node) => node.online).length;
    const heads = nodes.filter((node) => node.is_head).length;
    const avg = (field) => {
      const values = enabledNodes.filter((node) => node.online).map((node) => Number(node[field])).filter(Number.isFinite);
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    };
    const peak = (field) => enabledNodes.filter((node) => node.online && Number.isFinite(Number(node[field])))
      .sort((a, b) => Number(b[field]) - Number(a[field]))[0] || null;
    const gpuAvg = avg("gpu_percent");
    const vramAvg = avg("vram_percent");
    const memAvg = avg("memory_percent");
    const gpuPeak = peak("gpu_percent");
    const vramPeak = peak("vram_percent");
    const memPeak = peak("memory_percent");
    $("ns-total").textContent = String(total);
    $("ns-total-sub").textContent = `Head ${heads} · Worker ${total - heads}${disabled ? ` · 停用 ${disabled}` : ""}`;
    $("ns-online").textContent = String(online);
    $("ns-online").className = `stat-value ${online ? "success" : "danger"}`;
    $("ns-online-sub").textContent = `在线率 ${enabledTotal ? ((online / enabledTotal) * 100).toFixed(0) : 0}%`;
    $("ns-online-bar").style.width = `${enabledTotal ? (online / enabledTotal) * 100 : 0}%`;
    const iconTone = (value) => (value == null ? "" : (value >= 85 ? "is-bad" : (value >= 60 ? "is-warn" : "is-ok")));
    const setIcon = (id, toneClass) => {
      const el = $(id);
      if (el) el.className = `ns-stat-icon${toneClass ? ` ${toneClass}` : ""}`;
    };
    setIcon("ns-total-icon", "");
    setIcon("ns-online-icon", enabledTotal ? (online === enabledTotal ? "is-ok" : "is-warn") : "is-bad");
    setIcon("ns-gpu-icon", iconTone(gpuAvg));
    setIcon("ns-vram-icon", iconTone(vramAvg));
    setIcon("ns-mem-icon", iconTone(memAvg));
    const setValueTone = (id, value) => {
      const el = $(id);
      if (!el) return;
      const level = value == null ? "" : (value >= 85 ? "danger" : (value >= 60 ? "warning" : "success"));
      el.className = `stat-value${level ? ` ${level}` : ""}`;
    };
    setValueTone("ns-gpu-avg", gpuAvg);
    setValueTone("ns-vram-avg", vramAvg);
    setValueTone("ns-mem-avg", memAvg);
    $("ns-gpu-avg").textContent = pct(gpuAvg);
    $("ns-gpu-avg-sub").textContent = gpuPeak ? `峰值 ${pct(gpuPeak.gpu_percent)}（${gpuPeak.hostname}）` : "暂无在线节点";
    $("ns-vram-avg").textContent = pct(vramAvg);
    $("ns-vram-avg-sub").textContent = vramPeak ? `峰值 ${pct(vramPeak.vram_percent)}（${vramPeak.hostname}）` : "暂无在线节点";
    $("ns-mem-avg").textContent = pct(memAvg);
    $("ns-mem-avg-sub").textContent = memPeak ? `峰值 ${pct(memPeak.memory_percent)}（${memPeak.hostname}）` : "暂无在线节点";
  }

  function metric(label, value, percent, extra, online = true, isTemp = false, key = "") {
    const numeric = Number(percent);
    const has = online && Number.isFinite(numeric);
    const level = has
      ? (isTemp ? (numeric >= 80 ? "danger" : (numeric >= 60 ? "warning" : "success")) : tone(numeric, 70, 88))
      : "";
    const text = has ? (isTemp ? `${numeric.toFixed(1)}°C` : value) : "-";
    return `<div class="ns-metric${has ? "" : " is-empty"}" data-m="${key}">
      <div class="ns-metric-top"><span class="ns-metric-label">${label}</span>
      <span class="ns-metric-val ${level}">${text}</span></div>
      <div class="ns-bar"><div class="ns-bar-fill ${level}" style="width:${has ? Math.max(0, Math.min(100, numeric)) : 0}%"></div></div>
      <div class="ns-metric-extra">${has ? (extra || "") : ""}</div>
    </div>`;
  }

  function cardMetrics(node) {
    return [
      metric("CPU", pct(node.cpu_percent), node.cpu_percent,
        node.cpu_freq_mhz != null
          ? `${Math.round(Number(node.cpu_freq_mhz) || 0)} / ${Math.round(Number(node.cpu_freq_limit_mhz) || 0)} MHz`
          : "", node.online, false, "cpu"),
      metric("内存", pct(node.memory_percent), node.memory_percent,
        `${bytesFromGb(node.memory_used_gb)} / ${bytesFromGb(node.memory_total_gb)}`, node.online, false, "mem"),
      metric(accel(node), pct(node.gpu_percent), node.gpu_percent,
        node.gpu_freq_mhz != null
          ? `${Math.round(Number(node.gpu_freq_mhz) || 0)} / ${Math.round(Number(node.gpu_freq_max_mhz) || 0)} MHz`
          : "", node.online, false, "gpu"),
      metric("显存", pct(node.vram_percent), node.vram_percent,
        `${bytesFromGb((Number(node.vram_used_mb) || 0) / 1024)} / ${bytesFromGb((Number(node.vram_total_mb) || 0) / 1024)}`, node.online, false, "vram"),
      metric("温度", pct(node.gpu_temperature), node.gpu_temperature,
        node.temperatures?.board_max != null ? `板级最高 ${Number(node.temperatures.board_max).toFixed(1)}°C` : "",
        node.online, true, "temp"),
      metric("磁盘", pct(node.disk_percent), node.disk_percent,
        `${bytesFromGb(node.disk_used_gb)} / ${bytesFromGb(node.disk_total_gb)}`, node.online, false, "disk"),
    ].join("");
  }

  function cardMeta(node) {
    if (node.enabled === false) return '<span class="ns-meta-item">节点已停用，不参与采集与调度</span>';
    if (!node.online) return '<span class="ns-meta-item">节点未上报状态</span>';
    const parts = [];
    if (node.uptime_seconds) parts.push(`已运行 ${duration(node.uptime_seconds)}`);
    const containers = node.running_containers != null
      ? Number(node.running_containers)
      : (Array.isArray(node.containers) ? node.containers.length : null);
    if (containers != null) parts.push(`容器 ${containers}`);
    if (node.agent_version) parts.push(`Agent ${escapeHtml(node.agent_version)}`);
    return parts.map((part) => `<span class="ns-meta-item">${part}</span>`).join("");
  }

  function nodeCard(node, index) {
    const key = node.fetch_ip || node.ip || "-";
    const disabled = node.enabled === false;
    return `<article class="ns-card ${node.online ? "is-online" : "is-offline"}${disabled ? " is-disabled" : ""}" data-index="${index}">
      <div class="ns-card-head">
        <span class="ns-dot"></span>
        <div class="ns-card-title">
          <span class="ns-card-name">${escapeHtml(node.hostname || key)}</span>
          <span class="ns-card-sub">
            ${escapeHtml([node.system_vendor, node.arch, node.gpu_name].filter(Boolean).join(" · "))} ·
            <button class="ns-ip" type="button" data-copy="${escapeHtml(key)}" title="点击复制">${escapeHtml(key)}</button>
          </span>
        </div>
        <div class="ns-card-tags">
          <span class="ns-tag ${node.is_head ? "is-head" : ""}">${node.is_head ? "head" : "worker"}</span>
          <span class="ns-tag ${disabled ? "is-disabled" : node.online ? "is-online" : "is-offline"}">${disabled ? "已停用" : node.online ? "在线" : "离线"}</span>
        </div>
      </div>
      <div class="ns-metrics">${cardMetrics(node)}</div>
      <div class="ns-card-meta">${cardMeta(node)}</div>
      <div class="ns-card-actions">
        ${node.online ? `
          <button class="btn btn-sm btn-secondary" type="button" data-action="detail"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>详情</button>
          <button class="btn btn-sm btn-primary" type="button" data-action="terminal"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 7 5 5-5 5M13 17h6"/></svg>终端</button>
          <span class="ns-actions-spacer"></span>
          <button class="btn btn-sm btn-ghost ns-act-warn" type="button" data-action="reboot"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/></svg>重启</button>
          <button class="btn btn-sm btn-ghost ns-act-danger" type="button" data-action="shutdown"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>关机</button>
        ` : disabled
          ? '<span class="ns-off-hint"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 21h20L12 3z"/><path d="M12 9v5M12 17h.01"/></svg>已停用，重新启用后恢复采集</span>'
          : '<span class="ns-off-hint"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 21h20L12 3z"/><path d="M12 9v5M12 17h.01"/></svg>节点未上报状态，请检查节点电源与 Agent 服务</span>'}
      </div>
    </article>`;
  }

  function renderNodes() {
    const box = $("ns-cards");
    const list = sortedNodes();
    if (!nodes.length) {
      structureSignature = "";
      box.innerHTML = emptyState("server", "暂无节点数据");
      return;
    }
    if (!list.length) {
      structureSignature = "";
      box.innerHTML = emptyState("search", "没有匹配的节点");
      return;
    }
    const signature = [
      filter.q, filter.status, filter.sort,
      list.map(({ node, index }) => [
        index, node.hostname, node.fetch_ip || node.ip, node.online ? 1 : 0,
        node.enabled === false ? 1 : 0,
        node.is_head ? 1 : 0, node.gpu_name,
      ].join("|")).join(","),
    ].join("#");
    if (signature !== structureSignature || !box.querySelector(".ns-card:not(.ns-skeleton)")) {
      structureSignature = signature;
      box.innerHTML = list.map(({ node, index }) => nodeCard(node, index)).join("");
      return;
    }
    list.forEach(({ node, index }) => {
      const card = box.querySelector(`.ns-card[data-index="${index}"]`);
      if (!card) return;
      const metrics = card.querySelector(".ns-metrics");
      if (metrics) metrics.innerHTML = cardMetrics(node);
      const meta = card.querySelector(".ns-card-meta");
      if (meta) meta.innerHTML = cardMeta(node);
    });
  }

  function renderTopology() {
    const box = $("ns-topology");
    const hint = $("ns-topology-hint");
    if (!topology || !Array.isArray(topology.nodes) || !topology.nodes.length) {
      box.innerHTML = '<div class="nt-loading">暂无拓扑数据</div>';
      hint.textContent = "";
      return;
    }
    const stamp = topology.generated_at
      ? new Date(Number(topology.generated_at) * 1000).toLocaleTimeString("zh-CN", { hour12: false })
      : "";
    hint.textContent = (stamp ? `探测于 ${stamp}` : "")
      + (topology.warning ? ` · ${topology.warning}` : "");
    box.innerHTML = window.NTTopology
      ? window.NTTopology.render(topology)
      : '<div class="nt-loading">拓扑模块未加载</div>';
  }

  function section(title, body) {
    return body ? `<section class="ns-section"><h3 class="ns-section-title">${title}</h3>${body}</section>` : "";
  }

  function kv(label, value) {
    if (value == null || value === "") return "";
    return `<div class="ns-kv"><span class="ns-kv-label">${label}</span><span class="ns-kv-val">${escapeHtml(value)}</span></div>`;
  }

  function sensorTable(headers, rows) {
    if (!rows.length) return "";
    return `<table class="ns-sensor-table"><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }

  function openDetail(node) {
    const title = $("ns-detail-title");
    const body = $("ns-detail-body");
    title.textContent = `节点详情 - ${node.hostname || node.ip}`;
    const temps = node.temperatures || {};
    const cpuTemp = (temps.acpi || []).slice(-1)[0]?.temp;
    const gpuDetails = Array.isArray(node.gpu_details) ? node.gpu_details : [];
    const hwmon = Array.isArray(node.hwmon_sensors) ? node.hwmon_sensors : [];
    const nvme = Array.isArray(node.nvme) ? node.nvme : [];
    const ifaces = Array.isArray(node.net_interfaces) ? node.net_interfaces : [];
    const inventory = node.inventory || {};
    const containers = Array.isArray(node.containers) ? node.containers : [];
    const modules = Array.isArray(inventory.memory_modules) ? inventory.memory_modules : [];
    const psus = Array.isArray(inventory.power_supplies) ? inventory.power_supplies : [];
    const hero = [
      ["CPU", pct(node.cpu_percent), Number(node.cpu_percent), 70, 88],
      ["内存", pct(node.memory_percent), Number(node.memory_percent), 80, 92],
      [accel(node), pct(node.gpu_percent), Number(node.gpu_percent), 70, 88],
      ["显存", pct(node.vram_percent), Number(node.vram_percent), 80, 92],
    ].map(([label, value, valueNumber, warn, danger]) => {
      const level = tone(valueNumber, warn, danger);
      return `<div class="ns-hero ${level === "danger" ? "is-hot" : level === "warning" ? "is-warm" : "is-good"}">
        <span class="ns-hero-label">${label}</span><span class="ns-hero-value">${value}</span></div>`;
    }).join("");
    const info = [
      kv("主机名", node.hostname), kv("管理 IP", node.external_ip || node.ip),
      kv("系统", [node.system_vendor, node.arch].filter(Boolean).join(" / ")),
      kv("平台", node.platform_label), kv("序列号", node.serial),
      kv("Agent", node.agent_version), kv("运行时长", duration(node.uptime_seconds)),
    ].join("");
    const resource = [
      metric("CPU", pct(node.cpu_percent), node.cpu_percent, `${Math.round(Number(node.cpu_freq_mhz) || 0)} / ${Math.round(Number(node.cpu_freq_limit_mhz) || 0)} MHz`),
      metric("内存", pct(node.memory_percent), node.memory_percent, `${bytesFromGb(node.memory_used_gb)} / ${bytesFromGb(node.memory_total_gb)}`),
      metric("显存", pct(node.vram_percent), node.vram_percent, `${bytesFromGb((Number(node.vram_used_mb) || 0) / 1024)} / ${bytesFromGb((Number(node.vram_total_mb) || 0) / 1024)}`),
      metric("磁盘", pct(node.disk_percent), node.disk_percent, `${bytesFromGb(node.disk_used_gb)} / ${bytesFromGb(node.disk_total_gb)}`),
    ].join("");
    const power = [
      kv("整机功耗", node.system_power_w != null ? `${Number(node.system_power_w).toFixed(1)} W` : ""),
      kv("GPU 功耗", node.gpu_power_w != null ? `${Number(node.gpu_power_w).toFixed(1)} W` : ""),
      kv("电源来源", node.system_power_source),
    ].join("");
    const gpu = gpuDetails.length ? `<div class="ns-chip-grid">${gpuDetails.map((gpu) => `<div class="ns-chip">
      <div class="ns-chip-label">${accel(node)}${gpu.index}</div>
      <div class="ns-chip-value">${pct(gpu.gpu_util)} · ${gpu.temp != null ? `${Number(gpu.temp).toFixed(0)}°C` : "—"} · ${gpu.power_w != null ? `${Number(gpu.power_w).toFixed(0)}W` : "—"}</div>
      <div class="ns-chip-label">${escapeHtml(gpu.name || "")}</div></div>`).join("")}</div>` : "";
    const tempRows = [];
    if (cpuTemp != null) tempRows.push(["CPU", `${Number(cpuTemp).toFixed(1)}°C`, "acpi"]);
    (node.board_temps || []).forEach((item) => tempRows.push([item.label || "板级", `${Number(item.temp).toFixed(1)}°C`, item.chip || ""]));
    const hwmonRows = hwmon.map((item) => [item.chip, item.label || item.kind, `${Number(item.value).toFixed(1)}${item.unit || ""}`]);
    const ecc = node.memory_ecc ? `<div class="ns-chip-grid">${Object.entries(node.memory_ecc).map(([key, value]) => `<div class="ns-chip"><div class="ns-chip-label">${escapeHtml(key)}</div><div class="ns-chip-value">${escapeHtml(String(value))}</div></div>`).join("")}</div>` : "";
    const nvmeRows = nvme.map((item) => [item.device, item.model, item.temp != null ? `${item.temp}°C` : "", item.used_percent != null ? `${item.used_percent}%` : ""]);
    const net = ifaces.map((item) => {
      const ips = [].concat(item.ipv4 || [], item.ipv6 || []);
      return `<div class="ns-net-row"><div class="ns-net-line"><strong>${escapeHtml(item.name)}</strong>
        <span>${item.state === "up" ? "已连接" : "未连接"}</span></div>
        <div class="ns-net-meta"><span>速率 ${item.speed_mbps ? `${Number(item.speed_mbps) / 1000} Gb/s` : "-"}</span><span>MTU ${item.mtu ?? "-"}</span><span>${escapeHtml(item.mac || "")}</span></div>
        <div class="ns-net-ips">${ips.map((ip) => `<code>${escapeHtml(ip)}</code>`).join("") || "<span>无 IP</span>"}</div></div>`;
    }).join("");
    const inventoryHtml = [
      kv("厂商", inventory.system_vendor || node.system_vendor),
      kv("型号", inventory.product_name || node.product_name),
      kv("BIOS", [inventory.bios_version, inventory.bios_date].filter(Boolean).join(" / ")),
      kv("内存条数", modules.length ? String(modules.length) : ""),
    ].join("");
    const moduleRows = modules.map((item) => [item.locator, item.size, item.type, item.speed, item.manufacturer, item.part_number]);
    const psuHtml = psus.map((item) => kv("电源", [item.name, item.manufacturer, item.max_power].filter(Boolean).join(" / "))).join("");
    const containersHtml = containers.length ? containers.map((item) => `<div class="ns-kv"><span class="ns-kv-val">${escapeHtml(item.name)}</span><span class="ns-kv-label">${escapeHtml(item.image || "")}</span></div>`).join("") : '<div class="ns-empty" style="padding:10px">没有运行中的容器</div>';
    const canGraphical = node.caps?.graphical;
    const canFirmware = node.caps?.firmware;
    const mgmt = `<div class="ns-kv"><span class="ns-kv-label">图形化功能</span><span class="ns-kv-val" id="ns-graphical-status">${canGraphical ? "查询中…" : "该平台不支持"}</span></div>
      ${canGraphical ? `<div style="margin-top:8px"><button class="btn btn-sm btn-primary" id="ns-graphical-toggle" type="button">切换图形化功能</button>
      ${canFirmware ? '<button class="btn btn-sm btn-warning" id="ns-firmware-btn" type="button">固件包升级</button>' : ""}</div>` : ""}`;
    body.innerHTML = `<div class="ns-wrap">
      <div class="ns-detail-hero">${hero}</div>
      ${section("基本信息", `<div class="ns-kv-grid">${info}</div>`)}
      ${section("资源使用", `<div class="ns-metrics">${resource}</div>`)}
      ${section("功耗", `<div class="ns-kv-grid">${power}</div>`)}
      ${section(accel(node), gpu)}
      ${section("温度", `${tempRows.length ? sensorTable(["来源", "温度", "传感器"], tempRows) : ""}${hwmonRows.length ? `<div style="margin-top:8px">${sensorTable(["芯片", "标签", "读数"], hwmonRows)}</div>` : ""}`)}
      ${section("内存 ECC", ecc)}
      ${section("NVMe", nvmeRows.length ? sensorTable(["设备", "型号", "温度", "已用"], nvmeRows) : "")}
      ${section("网络接口", net)}
      ${section("硬件清单", `${inventoryHtml ? `<div class="ns-kv-grid">${inventoryHtml}${psuHtml}</div>` : ""}${moduleRows.length ? sensorTable(["插槽", "容量", "类型", "速率", "厂商", "型号"], moduleRows) : ""}`)}
      ${section("运行中的容器", containersHtml)}
      ${section("系统管理", mgmt)}
    </div>`;
    $("ns-detail-dialog").showModal();
    if (canGraphical) {
      const ip = nodeKey(node);
      api(`/api/nodes/graphical?ip=${encodeURIComponent(ip)}`).then((payload) => {
        const status = $("ns-graphical-status");
        const button = $("ns-graphical-toggle");
        const data = payload.data || {};
        if (!data.gb10) {
          if (status) status.textContent = "不支持（仅 GB10 设备）";
          if (button) button.disabled = true;
          return;
        }
        if (status) status.textContent = data.enabled ? "已开启（图形界面）" : "已关闭（命令行）";
        if (button) {
          button.dataset.on = data.enabled ? "1" : "0";
          button.textContent = data.enabled ? "关闭图形化功能" : "开启图形化功能";
          button.className = `btn btn-sm ${data.enabled ? "btn-danger" : "btn-primary"}`;
        }
      }).catch(() => {
        const status = $("ns-graphical-status");
        if (status) status.textContent = "查询失败";
      });
      $("ns-graphical-toggle")?.addEventListener("click", () => {
        const button = $("ns-graphical-toggle");
        const on = button?.dataset.on === "1";
        ask(`确定要${on ? "关闭" : "开启"}节点 ${escapeHtml(node.hostname || ip)} 的图形化功能吗？`, async () => {
          await api("/api/nodes/graphical", {
            method: "POST",
            body: JSON.stringify({ ip, action: on ? "off" : "on" }),
          });
          toast("操作成功", "success");
          $("ns-detail-dialog").close();
          openDetail(node);
        });
      });
      $("ns-firmware-btn")?.addEventListener("click", () => upgradeFirmware(node));
    }
  }

  function ask(message, action, danger = false, title = "确认操作", confirmText = "确认") {
    $("ns-confirm-title").textContent = title;
    $("ns-confirm-body").innerHTML = `<div style="line-height:1.75">${message}</div>`;
    $("ns-confirm-cancel").hidden = false;
    const ok = $("ns-confirm-ok");
    ok.className = `btn ${danger ? "btn-danger" : "btn-primary"}`;
    ok.textContent = confirmText;
    ok.disabled = false;
    ok.hidden = false;
    confirmAction = action;
    $("ns-confirm-dialog").showModal();
  }

  function notice(title, message, confirmText = "知道了") {
    $("ns-confirm-title").textContent = title;
    $("ns-confirm-body").innerHTML = `<div style="line-height:1.75">${message}</div>`;
    $("ns-confirm-cancel").hidden = true;
    const ok = $("ns-confirm-ok");
    ok.className = "btn btn-primary";
    ok.textContent = confirmText;
    ok.disabled = !confirmText;
    ok.hidden = !confirmText;
    confirmAction = confirmText ? () => $("ns-confirm-dialog").close() : null;
    if (!$("ns-confirm-dialog").open) $("ns-confirm-dialog").showModal();
  }

  async function rebootNode(node) {
    ask(`确定要重启节点 <strong>${escapeHtml(node.hostname || nodeKey(node))}</strong> 吗？`, async () => {
      await api("/api/nodes/reboot", {
        method: "POST",
        headers: { "X-Confirm": "true" },
        body: JSON.stringify({ ip: nodeKey(node) }),
      });
      toast("重启命令已下发", "success");
    });
  }

  async function shutdownNode(node) {
    ask(`确定要关机节点 <strong>${escapeHtml(node.hostname || nodeKey(node))}</strong> 吗？`, async () => {
      await api("/api/nodes/shutdown", {
        method: "POST",
        headers: { "X-Confirm": "true" },
        body: JSON.stringify({ ip: nodeKey(node) }),
      });
      toast("关机命令已下发", "success");
    }, true);
  }

  async function rebootAll() {
    const count = nodes.length;
    ask(
      `确定要重启<strong>全部 ${count} 个节点</strong>吗？<br><br>`
      + "将<strong>先重启 worker 节点</strong>，<strong>最后重启 head 节点</strong>（node01，运行 AI 平台）。<br><br>"
      + "head 重启后<strong>本页面（平台）将短暂不可访问</strong>，约 1~3 分钟后自动恢复；<br>"
      + "各节点上运行中的推理服务（vLLM/SGLang/ComfyUI 等容器）会停止，需重新启动。",
      async () => {
        const button = $("ns-reboot-all");
        button.disabled = true;
        notice("正在下发重启指令", "正在向 worker 节点下发重启指令，最后重启 head 节点……<br><br>请勿刷新或关闭此页面。", "");
        try {
          const response = await api("/api/nodes/reboot", {
            method: "POST",
            headers: { "X-Confirm": "true" },
            body: "{}",
          });
          notice("重启指令已下发", escapeHtml(response.message || "已向全部节点下发重启命令"));
        } catch (_) {
          notice("操作失败", "下发重启命令失败或超时，请稍后重试并检查节点状态。");
        } finally {
          button.disabled = false;
        }
      },
      false,
      "全部节点一键重启",
      "确认全部重启",
    );
  }

  async function shutdownAll() {
    const count = nodes.length;
    ask(
      `确定要关闭<strong>全部 ${count} 个节点</strong>吗？<br><br>`
      + "将<strong>先关闭 worker 节点（node02）并确认它们已离线</strong>，<br>"
      + "确认关机执行完毕后，<strong>最后再关闭 head 节点（node01，运行 AI 平台的节点）</strong>。<br><br>"
      + "关机后整个集群离线，需逐台物理开机才能恢复。",
      async () => {
        const button = $("ns-shutdown-all");
        button.disabled = true;
        notice(
          "正在关机",
          "正在关闭 worker 节点（node02）并确认其离线状态……<br>全部确认后，将最后关闭 head 节点（node01）。<br><br>请勿刷新或关闭此页面，此过程可能需要 1~3 分钟。",
          "",
        );
        try {
          const response = await api("/api/nodes/shutdown", {
            method: "POST",
            headers: { "X-Confirm": "true" },
            body: "{}",
          });
          notice("关机结果", escapeHtml(response.message || "已下发关机命令"));
        } catch (_) {
          notice("操作失败", "下发关机命令失败或超时，请稍后重试并检查节点状态。");
        } finally {
          button.disabled = false;
        }
      },
      true,
      "双节点一键关机",
      "确认全部关机",
    );
  }

  async function upgradeFirmware(node) {
    const ip = nodeKey(node);
    let info;
    try {
      const payload = await api(`/api/nodes/firmware?ip=${encodeURIComponent(ip)}`);
      info = payload.data || {};
    } catch (_) {
      toast("读取节点固件信息失败", "warning");
      return;
    }
    if (!info.ok || info.model_supported === false || !info.eligible) {
      toast(info.error || "该节点不支持固件升级", "warning");
      return;
    }
    if (info.package_ready === false) {
      toast("YYDATA 未内置固件包", "warning");
      return;
    }
    const password = prompt("请输入节点管理员密码以执行固件升级");
    if (!password) return;
    ask(`确定要升级节点 <strong>${escapeHtml(node.hostname || ip)}</strong> 的 BIOS / EC / PD 固件吗？`, async () => {
      await api("/api/nodes/firmware-upgrade", {
        method: "POST",
        headers: { "X-Confirm": "true" },
        body: JSON.stringify({ ip, password, reboot: true }),
      });
      toast("固件升级任务已下发", "success");
    });
  }

  async function openTerminal(node) {
    const ip = nodeKey(node);
    termIp = ip;
    termClosing = false;
    termReconnectAttempts = 0;
    termGeneration += 1;
    $("ns-terminal-title").textContent = `SSH 终端 - ${node.hostname || ip}`;
    $("ns-terminal-status").textContent = "连接中…";
    $("ns-terminal-dialog").showModal();
    const body = $("ns-terminal-body");
    body.innerHTML = "";
    term = new window.Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: '"JetBrains Mono", "Consolas", monospace',
      theme: { background: "#0f172a", foreground: "#e2e8f0", cursor: "#38bdf8" },
    });
    termFit = new window.FitAddon.FitAddon();
    term.loadAddon(termFit);
    term.open(body);
    try { termFit.fit(); } catch (_) { /* ignore */ }
    termObserver = new ResizeObserver(() => {
      try { termFit.fit(); } catch (_) { /* ignore */ }
      resizeTerminal();
    });
    termObserver.observe(body);
    term.onData((data) => {
      if (!termSession) return;
      api(`/api/nodes/ssh-terminal/${termSession}/input`, {
        method: "POST", body: JSON.stringify({ data }),
      }).catch(() => {});
    });
    await startTerminalSession(ip);
  }

  async function startTerminalSession(ip) {
    const generation = ++termGeneration;
    try {
      const payload = await api("/api/nodes/ssh-terminal/open", {
        method: "POST", body: JSON.stringify({ ip }),
      });
      if (!term || generation !== termGeneration || termClosing) return;
      termSession = payload.data?.session_id || "";
      if (!termSession) throw new Error("未返回终端会话");
      termReconnectAttempts = 0;
      term.writeln(`\x1b[32m已连接到 ${ip}\x1b[0m`);
      $("ns-terminal-status").textContent = "已连接";
      $("ns-terminal-status").className = "ns-terminal-status connected";
      connectTerminalStream();
    } catch (error) {
      if (!term || generation !== termGeneration || termClosing) return;
      term.writeln(`\r\n\x1b[31m错误: ${error.message}\x1b[0m`);
      scheduleTerminalReconnect(true);
    }
  }

  function scheduleTerminalReconnect(reopen = false) {
    if (termClosing || !term || termReconnectTimer) return;
    if (termReconnectAttempts >= 8) {
      $("ns-terminal-status").textContent = "重连失败，请重新打开终端";
      $("ns-terminal-status").className = "ns-terminal-status error";
      return;
    }
    termReconnectAttempts += 1;
    const delay = Math.min(10000, 500 * 2 ** (termReconnectAttempts - 1));
    $("ns-terminal-status").textContent = `连接中断，${(delay / 1000).toFixed(1)} 秒后重连（${termReconnectAttempts}/8）`;
    $("ns-terminal-status").className = "ns-terminal-status reconnecting";
    term.writeln(`\r\n\x1b[33m[连接中断，${(delay / 1000).toFixed(1)} 秒后第 ${termReconnectAttempts} 次重连]\x1b[0m`);
    termReconnectTimer = setTimeout(async () => {
      termReconnectTimer = null;
      if (termClosing || !term) return;
      if (reopen || !termSession) {
        if (termSession) {
          api(`/api/nodes/ssh-terminal/${termSession}/close`, { method: "POST", body: "{}" }).catch(() => {});
          termSession = "";
        }
        await startTerminalSession(termIp);
      } else {
        connectTerminalStream();
      }
    }, delay);
  }

  function connectTerminalStream() {
    if (!term || !termSession) return;
    termReconnectTimer && clearTimeout(termReconnectTimer);
    termReconnectTimer = null;
    termAbort?.abort();
    const controller = new AbortController();
    termAbort = controller;
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    fetch(`/api/nodes/ssh-terminal/${termSession}/stream`, {
      headers,
      signal: controller.signal,
    }).then(async (response) => {
      if (response.status === 404 || response.status === 410) {
        termSession = "";
        throw new Error("终端会话已失效");
      }
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      if (!term) return;
      termReconnectAttempts = 0;
      $("ns-terminal-status").textContent = "已连接";
      $("ns-terminal-status").className = "ns-terminal-status connected";
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let closed = false;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() || "";
        for (const block of blocks) {
          let eventName = "message";
          const dataLines = [];
          block.split("\n").forEach((line) => {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          });
          if (eventName === "close") {
            closed = true;
            term?.writeln("\r\n\x1b[33m[终端会话已结束]\x1b[0m");
            $("ns-terminal-status").textContent = "已断开";
            $("ns-terminal-status").className = "ns-terminal-status error";
            continue;
          }
          if (!dataLines.length) continue;
          try {
            const message = JSON.parse(dataLines.join("\n"));
            if (message.type === "output" && message.data) {
              const binary = atob(message.data);
              const bytes = new Uint8Array(binary.length);
              for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
              term?.write(bytes);
            }
          } catch (_) { /* ignore */ }
        }
      }
      if (!closed && term) {
        scheduleTerminalReconnect();
      }
    }).catch((error) => {
      if (error.name === "AbortError") return;
      if (!term || termClosing) return;
      term?.writeln(`\r\n\x1b[31m[流连接失败: ${error.message}]\x1b[0m`);
      scheduleTerminalReconnect(!termSession);
    });
  }

  async function resizeTerminal() {
    if (!termSession || !term) return;
    api(`/api/nodes/ssh-terminal/${termSession}/resize`, {
      method: "POST", body: JSON.stringify({ cols: term.cols || 120, rows: term.rows || 40 }),
    }).catch(() => {});
  }

  async function closeTerminal() {
    termClosing = true;
    termGeneration += 1;
    if (termReconnectTimer) clearTimeout(termReconnectTimer);
    termReconnectTimer = null;
    termAbort?.abort();
    termAbort = null;
    termObserver?.disconnect();
    termObserver = null;
    term?.dispose();
    term = null;
    termFit = null;
    const session = termSession;
    termSession = "";
    if (session) {
      api(`/api/nodes/ssh-terminal/${session}/close`, { method: "POST", body: "{}" }).catch(() => {});
    }
  }

  async function refreshTopology(force = false) {
    if (topologyInFlight && !force) return;
    topologyInFlight = true;
    try {
      const payload = await api(`/api/nodes/topology${force ? "?refresh=1" : ""}`);
      topology = payload.data || null;
      renderTopology();
    } catch (error) {
      $("ns-topology").innerHTML = `<div class="ns-empty">${escapeHtml(error.message)}</div>`;
    } finally {
      topologyInFlight = false;
    }
  }

  async function refresh() {
    if (inFlight) return;
    inFlight = true;
    try {
      const payload = await api("/api/nodes/status");
      nodes = Array.isArray(payload.data) ? payload.data : [];
      syncStaticTerm();
      renderStats();
      renderNodes();
      setUpdatedAt();
      refreshTopology();
    } catch (error) {
      if (!nodes.length) {
        $("ns-cards").innerHTML = `<div class="ns-empty">${escapeHtml(error.message)}</div>`;
      }
    } finally {
      inFlight = false;
    }
  }

  function start() {
    stop();
    running = true;
    const loop = async () => {
      if (!running) return;
      if (!document.hidden) await refresh();
      if (running) timer = setTimeout(loop, REFRESH_INTERVAL);
    };
    loop();
  }

  function stop() {
    running = false;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  $("ns-refresh")?.addEventListener("click", refresh);
  $("ns-topology-refresh")?.addEventListener("click", () => refreshTopology(true));
  $("ns-reboot-all")?.addEventListener("click", rebootAll);
  $("ns-shutdown-all")?.addEventListener("click", shutdownAll);
  $("ns-q")?.addEventListener("input", (event) => {
    filter.q = event.target.value;
    structureSignature = "";
    renderNodes();
  });
  $("ns-status")?.addEventListener("change", (event) => {
    filter.status = event.target.value;
    structureSignature = "";
    renderNodes();
  });
  $("ns-sort")?.addEventListener("change", (event) => {
    filter.sort = event.target.value;
    structureSignature = "";
    renderNodes();
  });
  $("ns-cards")?.addEventListener("click", (event) => {
    const copy = event.target.closest("[data-copy]");
    if (copy) {
      copyIp(copy.dataset.copy, copy);
      return;
    }
    const button = event.target.closest("[data-action]");
    const card = event.target.closest(".ns-card");
    if (!button || !card) return;
    const node = nodes[Number(card.dataset.index)];
    if (!node) return;
    if (button.dataset.action === "detail") openDetail(node);
    if (button.dataset.action === "terminal") openTerminal(node);
    if (button.dataset.action === "reboot") rebootNode(node);
    if (button.dataset.action === "shutdown") shutdownNode(node);
  });
  $("ns-detail-close")?.addEventListener("click", () => $("ns-detail-dialog").close());
  $("ns-detail-ok")?.addEventListener("click", () => $("ns-detail-dialog").close());
  $("ns-confirm-close")?.addEventListener("click", () => $("ns-confirm-dialog").close());
  $("ns-confirm-cancel")?.addEventListener("click", () => $("ns-confirm-dialog").close());
  $("ns-confirm-ok")?.addEventListener("click", async () => {
    const action = confirmAction;
    $("ns-confirm-dialog").close();
    if (!action) return;
    try {
      await action();
      await refresh();
    } catch (error) {
      toast(error.message, "warning");
    }
  });
  $("ns-terminal-close")?.addEventListener("click", () => {
    $("ns-terminal-dialog").close();
    closeTerminal();
  });
  $("ns-terminal-dialog")?.addEventListener("close", closeTerminal);

  window.NodeStatus = { start, stop, refresh };
})();
