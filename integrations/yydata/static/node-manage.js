/* 节点纳管 — 节点发现、纳管、Agent 与连通性管理 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const token = new URLSearchParams(location.search).get("token")
    || localStorage.getItem("smallmodelsToken")
    || "";

  const state = {
    running: false,
    loading: false,
    nodes: [],
    me: null,
    expectedAgentVersion: "",
    systemVersion: "",
    timer: null,
    scan: null,
    modal: null,
    lastScanPrefixes: "",
    lastScanUser: "root",
    lastScanPassword: "",
  };

  const AGENT_TYPES = [
    { value: "gb10", label: "NVIDIA GB10 (DGX Spark)" },
    { value: "x86", label: "x86 服务器 + NVIDIA 显卡" },
    { value: "apple", label: "Apple Silicon (macOS)" },
    { value: "ascend", label: "华为 ARM + Ascend NPU" },
  ];
  const AGENT_SHORT = {
    gb10: "GB10 / DGX Spark",
    x86: "x86 + NVIDIA",
    apple: "Apple Silicon",
    ascend: "ARM + Ascend",
  };
  const COMM_NETS = [
    { value: "external", label: "外部 / 管理网 IP", short: "外部IP", tag: "status-info" },
    { value: "roce", label: "RoCE 内网", short: "RoCE", tag: "status-warning" },
    { value: "loopback", label: "环回地址", short: "环回地址", tag: "status-info" },
  ];

  const ICONS = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M16 16l5 5"/>',
    download: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/><path d="M7 11l5 5 5-5"/><path d="M12 4v12"/>',
    server: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/>',
    network: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.5 6h7M7 8.2l4 7.4M17 8.2l-4 7.4"/>',
    shield: '<path d="M12 3 5 6v5c0 4.4 2.9 8.2 7 10 4.1-1.8 7-5.6 7-10V6z"/><path d="M9 12l2 2 4-4"/>',
    alert: '<path d="M12 3 2 21h20L12 3z"/><path d="M12 9v5M12 17h.01"/>',
    circleX: '<circle cx="12" cy="12" r="9"/><path d="M10 10l4 4m0-4-4 4"/>',
    circleCheck: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
    pulse: '<path d="M3 12h4.5l1.5-6 4 12 2-9 1.5 3H21"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
    pencil: '<path d="M4 20h4l10.5-10.5a2.83 2.83 0 1 0-4-4L4 16v4"/><path d="M13.5 6.5l4 4"/>',
    check: '<path d="M5 12l5 5L20 7"/>',
    hourglass: '<path d="M6.5 7h11M6.5 17h11"/><path d="M6 20v-2a6 6 0 1 1 12 0v2a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1"/><path d="M6 4v2a6 6 0 1 0 12 0V4a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1"/>',
    key: '<path d="M16.6 3.8l3.6 3.6a2.9 2.9 0 0 1 0 4.1l-2.6 2.6a2.9 2.9 0 0 1-4.1 0l-.3-.3-6.6 6.6a2 2 0 0 1-1.2.6H4a1 1 0 0 1-1-1v-1.2a2 2 0 0 1 .6-1.4l6.6-6.6-.3-.3a2.9 2.9 0 0 1 0-4.1l2.6-2.6a2.9 2.9 0 0 1 4.1 0"/><path d="M15 9h.01"/>',
    route: '<circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/><path d="M7 19h5.5a3.5 3.5 0 0 0 0-7h-8a3.5 3.5 0 0 1 0-7H13"/>',
    package: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
    badge: '<rect x="5" y="4" width="14" height="16" rx="2"/><circle cx="10" cy="11" r="1.5"/><path d="M7.5 16a4 4 0 0 1 5 0M15 9h2M15 12h2"/>',
  };

  function icon(name, className = "") {
    return `<svg class="nm-icon ${className}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ""}</svg>`;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[char]));
  }

  function showMessage(message, tone = "info") {
    if (window.showToast) {
      window.showToast(message, tone);
      return;
    }
    const el = $("toast");
    if (!el) return;
    el.textContent = message;
    el.className = `toast ${tone}`;
    el.hidden = false;
    setTimeout(() => { el.hidden = true; }, 4200);
  }

  async function api(path, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    const response = await fetch(path, Object.assign({}, options, { headers }));
    let payload = {};
    try { payload = await response.json(); } catch (_) { payload = {}; }
    if (!response.ok) {
      const error = new Error(payload.message || `HTTP ${response.status}`);
      error.code = payload.code || `HTTP_${response.status}`;
      throw error;
    }
    return payload;
  }

  function canAdmin() {
    return !!state.me?.capabilities?.admin;
  }

  function commNetValue(value) {
    const text = String(value || "external").toLowerCase();
    return COMM_NETS.some((item) => item.value === text) ? text : "external";
  }

  function commNetInfo(value) {
    return COMM_NETS.find((item) => item.value === commNetValue(value)) || COMM_NETS[0];
  }

  function commNetIp(node) {
    const net = commNetValue(node.comm_net);
    if (net === "loopback") return "127.0.0.1";
    if (net === "roce") return node.roce_ip || node.external_ip || "";
    return node.external_ip || node.roce_ip || "";
  }

  function closeModal() {
    state.modal?.remove();
    state.modal = null;
  }

  function openModal({
    title,
    content,
    confirmText = "确认",
    cancelText = "取消",
    showCancel = true,
    wide = false,
    onConfirm = null,
    onCancel = null,
  }) {
    closeModal();
    const scrim = document.createElement("div");
    scrim.className = "nm-modal-scrim";
    scrim.innerHTML = `
      <div class="nm-modal ${wide ? "is-wide" : ""}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="nm-modal-head">
          <h3>${escapeHtml(title)}</h3>
          <button class="nm-modal-close" type="button" aria-label="关闭">×</button>
        </div>
        <div class="nm-modal-body">${content}</div>
        <div class="nm-modal-foot">
          ${showCancel ? `<button class="btn btn-secondary" data-modal-cancel type="button">${escapeHtml(cancelText)}</button>` : ""}
          ${confirmText ? `<button class="btn btn-primary" data-modal-confirm type="button">${escapeHtml(confirmText)}</button>` : ""}
        </div>
      </div>`;
    document.body.appendChild(scrim);
    state.modal = scrim;
    const close = () => { closeModal(); onCancel?.(); };
    scrim.querySelector(".nm-modal-close").addEventListener("click", close);
    scrim.querySelector("[data-modal-cancel]")?.addEventListener("click", close);
    scrim.addEventListener("click", (event) => {
      if (event.target === scrim) close();
    });
    const confirm = scrim.querySelector("[data-modal-confirm]");
    confirm?.addEventListener("click", async () => {
      if (!onConfirm) return;
      confirm.disabled = true;
      try {
        await onConfirm();
      } finally {
        confirm.disabled = false;
      }
    });
    scrim.querySelector("input,select,button")?.focus();
    return scrim;
  }

  function agentTypeLabel(value) {
    return AGENT_TYPES.find((item) => item.value === (value || "gb10"))?.label || value || "gb10";
  }

  function agentTypeShort(value) {
    return AGENT_SHORT[value || "gb10"] || value || "gb10";
  }

  function renderPage() {
    const page = $("cn-page");
    if (!page) return;
    page.innerHTML = `
      <div class="cn-page-head">
        <div class="cn-page-head-main">
          <h2 class="cn-page-title">节点纳管</h2>
          <p class="cn-page-sub">管理集群节点。平台与节点之间一律通过管理网 IP + root 证书免密通信（不使用 RoCE）；RoCE 地址仅用于节点间内部数据面（NCCL / 权重同步）。</p>
        </div>
        <div class="cn-toolbar">
          <button class="btn btn-secondary" id="cn-scan" type="button">${icon("search")}扫描发现新节点</button>
          <button class="btn btn-secondary" id="cn-install-all" type="button" ${canAdmin() ? "" : "hidden"}>${icon("download")}安装 / 升级 Agent</button>
          <button class="btn btn-primary" id="cn-add" type="button">${icon("server")}手动添加节点</button>
        </div>
      </div>
      <div class="cn-stats" id="cn-stats"></div>
      <section class="cn-card">
        <div class="cn-list-head">
          <span class="cn-list-title">${icon("server")}已纳管节点<span class="cn-title-sub" id="cn-agent-expected"></span></span>
          <div class="cn-list-tools">
            <span class="cn-stale" id="cn-stale" hidden title="平台暂不可用，当前展示本地缓存"></span>
            <span class="cn-refresh-tip" id="cn-updated-at"></span>
            <button class="cn-icon-btn" id="cn-refresh" type="button" title="刷新" aria-label="刷新">${icon("refresh")}</button>
          </div>
        </div>
        <div class="cn-list-body"><div class="cn-cards" id="cn-cards"><div class="cn-empty">加载中…</div></div></div>
      </section>`;
    $("cn-scan").addEventListener("click", openScan);
    $("cn-add").addEventListener("click", () => openNodeEditor());
    $("cn-install-all").addEventListener("click", installAllNeeded);
    $("cn-refresh").addEventListener("click", refresh);
    $("cn-cards").addEventListener("click", (event) => {
      const copy = event.target.closest("[data-copy]");
      if (copy) {
        const text = copy.dataset.copy || "";
        navigator.clipboard?.writeText(text).then(
          () => showMessage(`已复制 ${text}`),
          () => showMessage(text),
        );
      }
    });
  }

  function renderStats(nodes) {
    const box = $("cn-stats");
    if (!box) return;
    const total = nodes.length;
    const online = nodes.filter((node) => node._live).length;
    const offline = total - online;
    const heads = nodes.filter((node) => node.is_head === 1 || node.role === "head").length;
    const noKey = nodes.filter((node) => !node.ssh_key_ok).length;
    const rate = total ? Math.round(online * 100 / total) : 0;
    box.innerHTML = `
      <article class="cn-stat-card">
        <div class="cn-stat-title">已纳管节点</div>
        <div class="cn-stat-value">${total}</div>
        <div class="cn-stat-sub">Head ${heads} · Worker ${total - heads}</div>
      </article>
      <article class="cn-stat-card ${online ? "is-success" : ""}">
        <div class="cn-stat-title">在线节点</div>
        <div class="cn-stat-value ${online ? "is-success" : ""}">${online}</div>
        <div class="cn-stat-sub">在线率 ${rate}%</div>
      </article>
      <article class="cn-stat-card ${offline ? "is-danger" : ""}">
        <div class="cn-stat-title">离线节点</div>
        <div class="cn-stat-value ${offline ? "is-danger" : ""}">${offline}</div>
        <div class="cn-stat-sub">node_agent（:9100）可达性</div>
      </article>
      <article class="cn-stat-card ${noKey ? "is-warning" : ""}">
        <div class="cn-stat-title">证书免密未就绪</div>
        <div class="cn-stat-value ${noKey ? "is-warning" : ""}">${noKey}</div>
        <div class="cn-stat-sub">${noKey ? "相关节点无法执行 SSH 操作，可点「重置免密」" : "全部节点已启用 root 证书免密"}</div>
      </article>`;
  }

  function agentInstallNeeded(node) {
    if (!node._live) return "install";
    const version = node._live.agent_version || "";
    if (!version) return "upgrade";
    if (state.expectedAgentVersion && version !== state.expectedAgentVersion) return "upgrade";
    return null;
  }

  function nodeCard(node) {
    const live = !!node._live;
    const isHead = node.is_head === 1 || node.role === "head";
    const netInfo = commNetInfo(node.comm_net);
    const effIp = node._comm_ip || "";
    const keyOk = !!node.ssh_key_ok;
    const ip = (value) => value
      ? `<code class="cn-ip" data-copy="${escapeHtml(value)}" title="点击复制">${escapeHtml(value)}</code>`
      : `<span class="cn-muted">-</span>`;
    const field = (label, value) => `<div class="cn-field"><span class="cn-field-label">${label}</span><span class="cn-field-val">${value}</span></div>`;
    const wide = (label, value) => `<div class="cn-field cn-field-wide"><span class="cn-field-label">${label}</span><span class="cn-field-val">${value}</span></div>`;
    const liveSub = `${live ? "在线" : "离线"}${live && node._live.running_containers != null ? ` · 容器 ${node._live.running_containers}` : ""}`;
    const altComm = node.external_ip && node.external_ip !== effIp
      ? ` <span class="cn-muted">管理网 ${escapeHtml(node.external_ip)}</span>`
      : "";
    const keyPill = keyOk
      ? `<span class="cn-pill is-ok" title="${escapeHtml(node.ssh_key_at || "")}">${icon("shield")}root 证书免密</span>`
      : `<span class="cn-pill is-bad">${icon("alert")}免密未就绪</span>`;
    const version = (node._live && node._live.agent_version) || "";
    let agentPill;
    if (!live) {
      agentPill = `<span class="cn-pill is-bad">${icon("circleX")}未安装 / 未运行</span>`;
    } else if (!version) {
      agentPill = `<span class="cn-pill is-warn">${icon("alert")}已安装 · 版本未知</span>`;
    } else if (state.expectedAgentVersion && version !== state.expectedAgentVersion) {
      agentPill = `<span class="cn-pill is-warn">${icon("alert")}${escapeHtml(version)} · 需升级到 ${escapeHtml(state.expectedAgentVersion)}</span>`;
    } else {
      agentPill = `<span class="cn-pill is-ok">${icon("circleCheck")}已安装 ${escapeHtml(version)}</span>`;
    }
    const needed = agentInstallNeeded(node);
    const actionLabel = needed === "install" ? "安装 Agent" : "升级 Agent";
    return `
      <article class="cn-node-card ${live ? "is-online" : "is-offline"}${node.enabled ? "" : " is-disabled"}">
        <div class="cn-card-head">
          <span class="cn-dot"></span>
          <div class="cn-card-title">
            <span class="cn-card-name">${escapeHtml(node.name || node.roce_ip || node.external_ip || "-")}</span>
            <span class="cn-card-sub">${liveSub}</span>
          </div>
          <div class="cn-card-tags">
            <span class="status-tag ${isHead ? "status-running" : "status-info"}">${isHead ? "head" : "worker"}</span>
            ${node.enabled ? "" : '<span class="status-tag status-stop">已停用</span>'}
          </div>
        </div>
        <div class="cn-grid">
          ${wide("通信地址", `<span class="status-tag ${netInfo.tag}">${netInfo.short}</span> ${ip(effIp)}${altComm}`)}
          ${field("平台类型", `<span title="${escapeHtml(agentTypeLabel(node.agent_type))}">${escapeHtml(agentTypeShort(node.agent_type))}</span>`)}
          ${field("认证方式", keyPill)}
          ${field("RoCE 地址（集群内部）", ip(node.roce_ip))}
          ${field("RoCE 网卡", node.roce_nic ? `<code class="cn-ip is-plain">${escapeHtml(node.roce_nic)}</code>` : '<span class="cn-muted">未指定</span>')}
          ${field("Node Agent", agentPill)}
          ${field("创建时间", `<span class="cn-muted">${escapeHtml(node.created_at || "-")}</span>`)}
        </div>
        <div class="cn-card-actions">
          <button class="cn-icon-btn" title="测试连通" aria-label="测试连通" data-action="test" data-id="${node.id}">${icon("pulse")}</button>
          ${canAdmin() && needed ? `<button class="cn-icon-btn is-primary" title="${actionLabel}" aria-label="${actionLabel}" data-action="install" data-id="${node.id}">${icon("download")}</button>` : ""}
          ${canAdmin() && !keyOk ? `<button class="cn-icon-btn is-primary" title="重置免密" aria-label="重置免密" data-action="reset" data-id="${node.id}">${icon("shield")}</button>` : ""}
          ${canAdmin() ? `<button class="cn-icon-btn" title="高级选项" aria-label="高级选项" data-action="advanced" data-id="${node.id}">${icon("settings")}</button>` : ""}
          <span class="cn-actions-tail">
            <button class="cn-icon-btn is-primary" title="编辑" aria-label="编辑" data-action="edit" data-id="${node.id}">${icon("pencil")}</button>
            <button class="cn-icon-btn is-danger" title="删除" aria-label="删除" data-action="delete" data-id="${node.id}">${icon("circleX")}</button>
          </span>
        </div>
      </article>`;
  }

  async function refresh() {
    if (state.loading || document.hidden) return;
    state.loading = true;
    try {
      const [listPayload, statusPayload] = await Promise.all([
        api("/api/cluster/nodes"),
        api("/api/nodes/status").catch(() => ({ data: [] })),
      ]);
      const nodes = Array.isArray(listPayload.data) ? listPayload.data : [];
      state.expectedAgentVersion = listPayload.meta?.agent_version || state.expectedAgentVersion || "";
      state.systemVersion = listPayload.meta?.system_version || state.systemVersion || "";
      const stale = $("cn-stale");
      if (stale) {
        stale.hidden = !listPayload.meta?.stale;
        stale.textContent = listPayload.meta?.stale ? "缓存" : "";
        stale.title = listPayload.message || "平台暂不可用，当前展示本地缓存";
      }
      const expected = $("cn-agent-expected");
      if (expected) {
        expected.textContent = state.expectedAgentVersion
          ? `系统 v${state.systemVersion || "-"} · 期望 Agent ${state.expectedAgentVersion}`
          : "";
      }
      const liveMap = {};
      (statusPayload.data || []).forEach((row) => {
        const key = row.fetch_ip || row.ip;
        if (key) liveMap[key] = row;
      });
      nodes.forEach((node) => {
        node._comm_ip = commNetIp(node);
        const live = liveMap[node._comm_ip] || liveMap[node.roce_ip] || null;
        node._live = live && live.online !== false ? live : null;
      });
      state.nodes = nodes;
      renderStats(nodes);
      const wrap = $("cn-cards");
      if (wrap) {
        wrap.innerHTML = nodes.length
          ? nodes.map(nodeCard).join("")
          : '<div class="cn-empty">暂无节点，点击「扫描发现新节点」或「手动添加」</div>';
        wrap.querySelectorAll("[data-action]").forEach((button) => {
          button.addEventListener("click", () => {
            const node = state.nodes.find((item) => String(item.id) === button.dataset.id);
            if (!node) return;
            const action = button.dataset.action;
            if (action === "test") testNode(node);
            if (action === "install") installNodeExtras([node.id], { agent: true });
            if (action === "reset") openResetKey(node);
            if (action === "advanced") openAdvanced(node);
            if (action === "edit") openNodeEditor(node);
            if (action === "delete") deleteNode(node);
          });
        });
      }
      const tip = $("cn-updated-at");
      if (tip) tip.textContent = `更新于 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
    } catch (error) {
      const wrap = $("cn-cards");
      if (wrap) wrap.innerHTML = `<div class="cn-empty">${escapeHtml(error.message)}</div>`;
    } finally {
      state.loading = false;
    }
  }

  function formField(label, id, value, { type = "text", placeholder = "", span = false, required = false } = {}) {
    return `<div class="nm-group ${span ? "nm-span2" : ""}">
      <label for="${id}" class="${required ? "nm-required" : ""}">${label}</label>
      <input class="nm-input" id="${id}" type="${type}" value="${escapeHtml(value || "")}" placeholder="${escapeHtml(placeholder)}">
    </div>`;
  }

  function selectField(label, id, options, value, { span = false, hint = "" } = {}) {
    return `<div class="nm-group ${span ? "nm-span2" : ""}">
      <label for="${id}">${label}</label>
      <select class="nm-select" id="${id}">
        ${options.map((item) => `<option value="${escapeHtml(item.value)}" ${item.value === value ? "selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}
      </select>
      ${hint ? `<div class="nm-hint">${escapeHtml(hint)}</div>` : ""}
    </div>`;
  }

  function openNodeEditor(node = null) {
    const editing = !!node;
    const content = `<div class="nm-hero">
        <div class="nm-hero-avatar">${icon("network")}</div>
        <div>
          <div class="nm-hero-title">${editing ? "编辑节点" : "添加节点"}</div>
          <div class="nm-hero-sub">RoCE 地址为节点间内部通信；远程登录地址（管理网 IP）仅用于首次 SSH 配置 RoCE 网络。</div>
        </div>
      </div>
      <div class="nm-grid">
        ${formField("节点名称（可选）", "cn-name", node?.name || "", { placeholder: "如 spark-4fad" })}
        ${selectField("角色", "cn-role", [{ value: "worker", label: "worker" }, { value: "head", label: "head" }], node?.role || "worker")}
        ${selectField("平台类型", "cn-agent-type", AGENT_TYPES, node?.agent_type || "gb10", { hint: "决定该节点部署哪种 node-agent，请与节点实际硬件一致" })}
        ${formField("RoCE 地址（节点间内部通信）", "cn-roce-ip", node?.roce_ip || "", { placeholder: "如 10.12.12.21", required: true })}
        ${formField("远程登录地址（SSH 登录用，管理网 IP）", "cn-external-ip", node?.external_ip || "", { placeholder: "如 192.0.2.20", span: true })}
        ${selectField("平台 ↔ 节点通讯网络", "cn-comm-net", COMM_NETS, commNetValue(node?.comm_net), { span: true, hint: "Agent 通信（:9100）与 SSH 都使用该网络。平台与节点之间默认走外部 / 管理网 IP。" })}
        ${formField("SSH 用户名", "cn-ssh-user", node?.ssh_user || "root")}
        ${formField("SSH 密码（一次性，可选）", "cn-ssh-password", "", { type: "password", placeholder: node?.ssh_key_ok ? "证书免密已就绪，可留空" : "如需重置免密请输入" })}
        <div class="nm-group nm-span2 nm-hint">平台与节点统一使用 root 证书免密登录，不再保存节点密码。此处密码仅当免密未就绪时填写，保存后立即下发证书并丢弃。</div>
        ${formField("RoCE 网卡名（可选）", "cn-roce-nic", node?.roce_nic || "", { placeholder: "如 enp1s0f1np1", span: true })}
        <div class="nm-group nm-span2">
          <label class="nm-check"><input type="checkbox" id="cn-install-agent" ${editing ? "" : "checked"}> <span>保存后自动安装 / 升级 node-agent（需证书免密已就绪；未就绪时请填写上面的「一次性密码」）</span></label>
          <label class="nm-check"><input type="checkbox" id="cn-install-modelscope" ${editing ? "" : "checked"}> <span>保存后自动安装 modelscope（平台先备好安装包再离线下发；节点无需外网）</span></label>
        </div>
      </div>`;
    openModal({
      title: editing ? "编辑节点" : "添加节点",
      content,
      confirmText: "保存",
      onConfirm: async () => {
        const body = {
          name: $("cn-name").value.trim(),
          role: $("cn-role").value,
          roce_ip: $("cn-roce-ip").value.trim(),
          external_ip: $("cn-external-ip").value.trim(),
          ssh_user: $("cn-ssh-user").value.trim() || "root",
          agent_type: $("cn-agent-type").value,
          comm_net: $("cn-comm-net").value,
          roce_nic: $("cn-roce-nic").value.trim(),
        };
        const password = $("cn-ssh-password").value;
        if (password) body.ssh_password = password;
        if (!body.roce_ip && !body.external_ip) {
          showMessage("RoCE 地址与远程登录地址至少填写一个", "warning");
          return;
        }
        try {
          const payload = await api(editing ? `/api/cluster/nodes/${node.id}` : "/api/cluster/nodes", {
            method: editing ? "PUT" : "POST",
            body: JSON.stringify(body),
          });
          const targetId = editing ? node.id : payload.data?.id;
          const wantAgent = $("cn-install-agent")?.checked;
          const wantModelscope = $("cn-install-modelscope")?.checked;
          closeModal();
          showMessage(payload.message || "已保存");
          await refresh();
          if (targetId && (wantAgent || wantModelscope)) {
            installNodeExtras([targetId], { agent: wantAgent, modelscope: wantModelscope });
          }
        } catch (error) {
          showMessage(`保存失败：${error.message}`, "error");
        }
      },
    });
  }

  async function deleteNode(node) {
    const label = node.name || node.roce_ip || node.external_ip;
    openModal({
      title: "删除节点",
      content: `<p>确定要删除节点 <strong>${escapeHtml(label)}</strong>（${escapeHtml(node.roce_ip || node.external_ip)}）吗？</p><p class="nm-hint">删除后该节点将不再被监控与调度。</p>`,
      confirmText: "确认删除",
      onConfirm: async () => {
        try {
          const payload = await api(`/api/cluster/nodes/${node.id}`, {
            method: "DELETE",
            headers: { "X-Confirm": "true" },
          });
          closeModal();
          showMessage(payload.message || "节点已删除");
          refresh();
        } catch (error) {
          showMessage(`删除失败：${error.message}`, "error");
        }
      },
    });
  }

  async function testNode(node) {
    openModal({
      title: "测试连通性",
      content: `<div class="nm-running">${icon("hourglass")}<div><div class="nm-running-title">正在测试节点连通性（node_agent + SSH）…</div><div class="nm-running-target">${escapeHtml(node.name || commNetIp(node))}</div></div></div>`,
      showCancel: false,
      confirmText: "",
    });
    try {
      const payload = await api(`/api/cluster/nodes/${node.id}/test`, { method: "POST", body: "{}" });
      const data = payload.data || {};
      const agentOk = !!data.agent?.ok;
      const sshOk = !!data.ssh?.ok;
      const info = data.agent?.info || {};
      const net = data.networks || null;
      const updated = data.updated || [];
      const content = `
        <div class="nm-test-row">
          <div class="nm-test-head"><span class="nm-test-name">${icon("server")}node_agent</span><span class="status-tag ${agentOk ? "status-running" : "status-error"}">${agentOk ? "在线" : "离线"}</span></div>
          ${agentOk ? `<div class="nm-test-sub">主机名 ${escapeHtml(info.hostname || "-")} · 外部 IP ${escapeHtml(info.external_ip || "-")} · GPU ${escapeHtml(info.gpu_name || "-")}</div>` : ""}
          ${agentOk && info.platform ? `<div class="nm-test-sub">agent 自报平台：${escapeHtml(info.platform_label || info.platform)}</div>` : ""}
          ${agentOk && info.agent_version ? `<div class="nm-test-sub">Node Agent 版本：${escapeHtml(info.agent_version)}</div>` : ""}
          ${data.agent?.target ? `<div class="nm-test-sub">探测地址：${escapeHtml(data.agent.target)}</div>` : ""}
        </div>
        <div class="nm-test-row">
          <div class="nm-test-head"><span class="nm-test-name">${icon("key")}SSH 登录</span><span class="status-tag ${sshOk ? "status-running" : "status-error"}">${sshOk ? "成功" : "失败"}</span></div>
          ${data.ssh?.target ? `<div class="nm-test-sub">目标地址：${escapeHtml(data.ssh.target)}</div>` : ""}
          ${!sshOk && data.ssh?.error ? `<div class="nm-test-sub nm-test-err">${escapeHtml(data.ssh.error)}</div>` : ""}
        </div>
        ${net ? `<div class="nm-test-row">
          <div class="nm-test-head"><span class="nm-test-name">${icon("network")}网络识别</span><span class="status-tag ${net.roce_ip ? "status-running" : "status-warning"}">${net.roce_ip ? "RoCE" : "未检测到 RoCE"}</span></div>
          <div class="nm-test-sub">RoCE 地址：${escapeHtml(net.roce_ip || "-")}（网卡 ${escapeHtml(net.roce_nic || "-")}）</div>
          <div class="nm-test-sub">管理网 / 有线：${escapeHtml(net.external_ip || "-")}</div>
          ${net.rdma_ifaces?.length ? `<div class="nm-test-sub">RDMA 网卡：${net.rdma_ifaces.map(escapeHtml).join(", ")}</div>` : ""}
        </div>` : ""}
        ${updated.length ? `<div class="nm-test-row"><div class="nm-test-sub">已按实际网卡自动纠正节点字段：${updated.map(escapeHtml).join("、")}</div></div>` : ""}`;
      openModal({
        title: "连通性测试结果",
        content,
        showCancel: false,
        confirmText: "关闭",
        onConfirm: async () => {
          closeModal();
          if (updated.length) refresh();
        },
      });
    } catch (error) {
      openModal({
        title: "测试失败",
        content: `<p>${escapeHtml(error.message)}</p>`,
        showCancel: false,
        confirmText: "关闭",
        onConfirm: closeModal,
      });
    }
  }

  function openResetKey(node) {
    const keyOk = !!node.ssh_key_ok;
    const who = node.name || node.roce_ip || node.external_ip;
    openModal({
      title: keyOk ? "重新下发证书" : "重置免密",
      content: `<p class="nm-hint">${keyOk ? "将重新把平台证书写入该节点 root，并实测免密登录。密码可留空。" : "该节点证书免密未就绪。请输入一次性账号密码（仅本次使用，平台不会保存），平台将用它登录并在节点上写入公钥。"}</p>
        <div class="nm-grid">
          ${formField("SSH 用户名", "cn-reset-user", node.ssh_user || "root")}
          ${formField("SSH 密码（一次性，不保存）", "cn-reset-pwd", "", { type: "password", placeholder: keyOk ? "可留空（证书已可用）" : "请输入该节点的账号密码" })}
        </div>`,
      confirmText: "开始",
      onConfirm: async () => {
        const user = $("cn-reset-user").value.trim() || "root";
        const password = $("cn-reset-pwd").value;
        if (!keyOk && !password) {
          showMessage("请输入一次性账号密码", "warning");
          return;
        }
        openModal({
          title: "正在下发证书",
          content: `<div class="nm-running">${icon("hourglass")}<div><div class="nm-running-title">正在把平台证书写入该节点 root 并实测免密登录…</div><div class="nm-running-target">${escapeHtml(who)}</div></div></div>`,
          showCancel: false,
          confirmText: "",
        });
        try {
          const payload = await api(`/api/cluster/nodes/${node.id}/reset-key`, {
            method: "POST",
            body: JSON.stringify({ ssh_user: user, ssh_password: password }),
          });
          const data = payload.data || {};
          openModal({
            title: data.ok ? "免密已就绪" : "重置失败",
            content: `<p>${data.ok ? "✅" : "⚠️"} ${escapeHtml(data.detail || "")}</p>`,
            showCancel: false,
            confirmText: "关闭",
            onConfirm: () => { closeModal(); refresh(); },
          });
        } catch (error) {
          openModal({
            title: "重置失败",
            content: `<p>${escapeHtml(error.message)}</p>`,
            showCancel: false,
            confirmText: "关闭",
            onConfirm: closeModal,
          });
        }
      },
    });
  }

  function openAdvanced(node) {
    const who = node.name || node.roce_ip || node.external_ip;
    const isRoot = node.ssh_user === "root";
    const option = (action, iconName, label, sub, disabled = false) => `
      <button class="nm-adv-opt" ${disabled ? "disabled" : ""} data-adv="${action}">
        ${icon(iconName)}
        <span class="nm-adv-main"><span>${escapeHtml(label)}</span>${sub ? `<span class="nm-adv-sub">${escapeHtml(sub)}</span>` : ""}</span>
      </button>`;
    openModal({
      title: `高级选项 · ${who}`,
      content: `<div class="nm-adv">
        ${option("rename", "badge", "修改主机名", "同步修改远端 /etc/hostname 与 /etc/hosts")}
        ${option("roce", "route", "配置 RoCE", "写入 RoCE IP、选择 RDMA 网卡")}
        ${option("modelscope", "package", "安装 modelscope", "平台离线备包后下发（节点无需外网）")}
        ${option("mountdeps", "download", "安装节点依赖", "cifs-utils / nfs-common / rclone + nfs-kernel-server")}
        ${option("rekey", "shield", "重新下发免密证书", "把平台证书重新写入该节点 root 并实测")}
        ${option("root", "server", isRoot ? "已是 root 登录" : "切换为 root 登录", isRoot ? "" : "用登记用户提权一次，之后统一以 root 登录", isRoot)}
      </div>`,
      showCancel: false,
      confirmText: "取消",
      onConfirm: closeModal,
    });
    state.modal.querySelectorAll("[data-adv]").forEach((button) => {
      button.addEventListener("click", () => {
        const action = button.dataset.adv;
        closeModal();
        if (action === "rename") openRename(node);
        if (action === "roce") openRoce(node);
        if (action === "modelscope") installNodeExtras([node.id], { modelscope: true });
        if (action === "mountdeps") openMountDeps(node);
        if (action === "rekey" || action === "root") openResetKey(node);
      });
    });
  }

  function openRename(node) {
    openModal({
      title: "修改主机名",
      content: `<div class="nm-group"><label for="cn-rename">新主机名</label><input class="nm-input" id="cn-rename" value="${escapeHtml(node.name || "")}" placeholder="例如：node01"><div class="nm-hint">将同步修改节点上的 /etc/hostname 与 /etc/hosts，并更新平台记录</div></div>`,
      confirmText: "确认修改",
      onConfirm: async () => {
        const hostname = $("cn-rename").value.trim();
        if (!hostname) {
          showMessage("请输入主机名", "warning");
          return;
        }
        try {
          const payload = await api(`/api/cluster/nodes/${node.id}/hostname`, {
            method: "POST",
            body: JSON.stringify({ hostname }),
          });
          closeModal();
          showMessage(payload.message || "修改成功");
          refresh();
        } catch (error) {
          openModal({
            title: "修改失败",
            content: `<pre class="nm-pre">${escapeHtml(error.message)}</pre>`,
            showCancel: false,
            confirmText: "关闭",
            onConfirm: closeModal,
          });
        }
      },
    });
  }

  function fmtSpeed(value) {
    if (!value) return "-";
    return value >= 1000 ? `${value / 1000} Gb/s` : `${value} Mb/s`;
  }

  function nicStatusText(nic) {
    if (!nic) return "";
    const parts = [`连接：${nic.carrier === true || nic.state === "up" ? "已连接" : "未连接"}`, `速率：${fmtSpeed(nic.speed_mbps)}`];
    if (nic.state) parts.push(`链路：${nic.state}`);
    if (nic.is_rdma) parts.push(`RDMA：${[nic.rdma_state, nic.rdma_physical].filter(Boolean).join(" / ") || "✔"}`);
    if (nic.driver) parts.push(`驱动：${nic.driver}`);
    return parts.join(" · ");
  }

  async function openRoce(node) {
    openModal({
      title: `配置 RoCE 网络 - ${node.name || node.roce_ip || node.external_ip}`,
      content: `<div class="nm-hero"><div class="nm-hero-avatar">${icon("route")}</div><div><div class="nm-hero-title">${escapeHtml(node.name || node.roce_ip || node.external_ip)}</div><div class="nm-hero-sub">通过 SSH 登录 ${escapeHtml(node.ssh_user || "root")}@${escapeHtml(node.external_ip || node.roce_ip)} 配置 RoCE 网络。</div></div></div>
        <div class="nm-grid">
          ${formField("RoCE 地址（节点间通信 IP）", "cr-roce-ip", node.roce_ip || "", { placeholder: "如 10.12.12.21" })}
          <div class="nm-group"><label for="cr-prefix">子网前缀</label><input class="nm-input" id="cr-prefix" type="number" min="1" max="32" value="24"></div>
          <div class="nm-group nm-span2"><label for="cr-roce-nic">RoCE 网口（自动探测）</label><select class="nm-select" id="cr-roce-nic"><option value="">正在探测节点网卡…</option></select><div class="nm-hint" id="cr-nic-status">正在探测节点网卡（由节点 Agent 上报）…</div></div>
        </div>`,
      confirmText: "开始配置",
      onConfirm: async () => {
        const body = {
          roce_ip: $("cr-roce-ip").value.trim(),
          roce_nic: $("cr-roce-nic").value,
          prefix: parseInt($("cr-prefix").value || "24", 10),
        };
        if (!body.roce_ip) {
          showMessage("RoCE 地址不能为空", "warning");
          return;
        }
        openModal({
          title: "配置中",
          content: `<div class="nm-running">${icon("hourglass")}<div><div class="nm-running-title">正在通过 SSH 配置 RoCE 网络…</div><div class="nm-running-target">${escapeHtml(node.name || node.roce_ip)}</div></div></div>`,
          showCancel: false,
          confirmText: "",
        });
        try {
          const payload = await api(`/api/cluster/nodes/${node.id}/configure-roce`, {
            method: "POST",
            body: JSON.stringify(body),
          });
          openModal({
            title: "配置成功",
            content: `<p>${escapeHtml(payload.message || "RoCE 配置成功")}</p><pre class="nm-pre">${escapeHtml(payload.data?.output || "")}</pre>`,
            showCancel: false,
            confirmText: "关闭",
            onConfirm: () => { closeModal(); refresh(); },
          });
        } catch (error) {
          openModal({
            title: "配置失败",
            content: `<p class="nm-test-err">${escapeHtml(error.message)}</p>`,
            showCancel: false,
            confirmText: "关闭",
            onConfirm: closeModal,
          });
        }
      },
    });
    try {
      const payload = await api(`/api/cluster/nodes/${node.id}/nics`);
      const select = $("cr-roce-nic");
      const status = $("cr-nic-status");
      if (!select) return;
      const nics = payload.data?.nics || [];
      const auto = '<option value="">自动探测（不指定）</option>';
      select.innerHTML = nics.map((nic) => `<option value="${escapeHtml(nic.name)}">${escapeHtml(nic.name)}${nic.ipv4?.length ? ` · ${escapeHtml(nic.ipv4.join("/"))}` : ""}${nic.is_roce ? " · RoCE" : nic.is_rdma ? " · RDMA" : ""}</option>`).join("") + auto;
      const pick = nics.find((nic) => nic.is_roce && (nic.carrier || nic.state === "up"))
        || nics.find((nic) => nic.is_rdma)
        || {};
      if (node.roce_nic && nics.some((nic) => nic.name === node.roce_nic)) select.value = node.roce_nic;
      else if (pick.name) select.value = pick.name;
      const render = () => {
        const nic = nics.find((item) => item.name === select.value);
        if (status) status.textContent = nic ? nicStatusText(nic) : "留空则由平台自动探测可用的 RoCE 网卡。";
      };
      select.addEventListener("change", render);
      render();
    } catch (error) {
      const status = $("cr-nic-status");
      if (status) status.textContent = `网卡探测失败：${error.message}`;
    }
  }

  async function openMountDeps(node) {
    let items = [];
    try {
      const payload = await api("/api/cluster/nodes/mount-deps");
      items = payload.data?.items || [];
    } catch (error) {
      showMessage(`读取可安装项失败：${error.message}`, "error");
      return;
    }
    if (!items.length) {
      showMessage("平台未备好节点依赖离线包", "warning");
      return;
    }
    const content = items.map((item) => `<label class="nm-check-row"><input type="checkbox" value="${escapeHtml(item.key)}" ${item.ready ? "checked" : "disabled"}><span><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.desc)} · ${Math.max(1, Math.round((item.size || 0) / 1024))} KB</small></span></label>`).join("");
    openModal({
      title: `安装节点依赖 · ${node.name || node.roce_ip}`,
      content,
      confirmText: "开始安装",
      onConfirm: async () => {
        const packages = [...state.modal.querySelectorAll("input:checked")].map((item) => item.value);
        if (!packages.length) {
          showMessage("请至少选择一个安装项", "warning");
          return;
        }
        openModal({
          title: "正在安装",
          content: `<div class="nm-running">${icon("hourglass")}<div><div class="nm-running-title">正在向该节点下发并安装所选依赖…</div></div></div>`,
          showCancel: false,
          confirmText: "",
        });
        try {
          const payload = await api(`/api/cluster/nodes/${node.id}/install-packages`, {
            method: "POST",
            body: JSON.stringify({ packages }),
          });
          const data = payload.data || {};
          openModal({
            title: data.ok ? "安装结果" : "安装失败",
            content: renderInstallResults([{ name: node.name || node.roce_ip, ok: data.ok, steps: data.steps, error: data.error }]),
            showCancel: false,
            confirmText: "关闭",
            onConfirm: closeModal,
          });
        } catch (error) {
          openModal({ title: "安装失败", content: `<p>${escapeHtml(error.message)}</p>`, showCancel: false, confirmText: "关闭", onConfirm: closeModal });
        }
      },
    });
  }

  function renderInstallResults(results) {
    if (!results?.length) return "";
    return `<div class="nm-install-list">${results.map((row) => `
      <div class="nm-install-node ${row.ok ? "is-ok" : "is-bad"}">
        <div class="nm-install-head"><span class="nm-install-name">${escapeHtml(row.name || row.ip || "")}</span><span class="status-tag ${row.ok ? "status-running" : "status-error"}">${row.ok ? escapeHtml(row.agent_version || row.version || "成功") : "失败"}</span></div>
        ${(row.steps || []).map((step) => `<div class="nm-install-step ${step.ok ? "" : "is-bad"}">${step.ok ? "✓" : "✗"} ${escapeHtml(step.name)}${step.detail ? `<span class="nm-install-detail">${escapeHtml(step.detail)}</span>` : ""}</div>`).join("")}
        ${row.error ? `<div class="nm-install-msg is-err">${escapeHtml(row.error)}</div>` : ""}
        ${row.warning ? `<div class="nm-install-msg is-warn">${escapeHtml(row.warning)}</div>` : ""}
      </div>`).join("")}</div>`;
  }

  function runningHtml(title, target) {
    return `<div class="nm-running">${icon("hourglass")}<div><div class="nm-running-title">${escapeHtml(title)}</div>${target ? `<div class="nm-running-target">${escapeHtml(target)}</div>` : ""}</div></div>`;
  }

  async function installNodeExtras(ids, { agent = false, modelscope = false } = {}) {
    const list = (ids || []).filter((id) => id != null);
    if (!list.length || (!agent && !modelscope)) return;
    const kinds = [];
    if (agent) kinds.push("node-agent");
    if (modelscope) kinds.push("modelscope");
    openModal({
      title: "正在安装",
      content: runningHtml(`正在为 ${list.length} 个节点安装：${kinds.join(" + ")}，请稍候…`),
      showCancel: false,
      confirmText: "",
    });
    const merged = new Map();
    const merge = (row) => {
      const key = row.id ?? row.ip ?? row.name;
      const current = merged.get(key);
      if (!current) {
        merged.set(key, Object.assign({}, row));
        return;
      }
      current.ok = !!current.ok && !!row.ok;
      current.steps = (current.steps || []).concat(row.steps || []);
      current.error = [current.error, row.error].filter(Boolean).join("\n");
      current.warning = [current.warning, row.warning].filter(Boolean).join(" ");
      if (row.agent_version) current.agent_version = row.agent_version;
    };
    try {
      if (agent) {
        const payload = await api("/api/cluster/nodes/install-agent", {
          method: "POST",
          body: JSON.stringify({ ids: list }),
        });
        (payload.data?.results || []).forEach(merge);
      }
      if (modelscope) {
        const payload = await api("/api/cluster/nodes/install-modelscope", {
          method: "POST",
          body: JSON.stringify({ ids: list }),
        });
        (payload.data?.results || []).forEach(merge);
      }
      const results = [...merged.values()];
      openModal({
        title: `安装结果（成功 ${results.filter((row) => row.ok).length} / ${results.length}）`,
        content: renderInstallResults(results),
        showCancel: false,
        confirmText: "关闭",
        onConfirm: () => { closeModal(); refresh(); },
      });
    } catch (error) {
      openModal({ title: "安装失败", content: `<p>${escapeHtml(error.message)}</p>`, showCancel: false, confirmText: "关闭", onConfirm: closeModal });
    }
  }

  function installAllNeeded() {
    const ids = state.nodes.filter((node) => agentInstallNeeded(node)).map((node) => node.id);
    if (!ids.length) {
      showMessage("所有节点的 Agent 均为最新，无需安装");
      return;
    }
    installNodeExtras(ids, { agent: true });
  }

  function normalizeScanInput(input) {
    const parts = String(input || "").split(/[,\s;，、]+/).filter(Boolean);
    const list = [];
    for (const raw of parts) {
      let value = raw;
      if (value.endsWith("*")) value = `${value.slice(0, -1)}0/24`;
      else if (value.endsWith(".")) value = `${value}0/24`;
      else if (!value.includes("/")) value = `${value}/24`;
      const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value);
      if (!match) return { error: `网段格式不正确：${raw}（示例 10.12.12.0/24）` };
      const octets = [1, 2, 3, 4].map((index) => parseInt(match[index], 10));
      const prefix = parseInt(match[5], 10);
      if (octets.some((part) => part > 255) || prefix < 24 || prefix > 32) {
        return { error: `网段不合法（仅支持 /24 及更小范围）：${raw}` };
      }
      const normalized = prefix === 24 ? `${octets[0]}.${octets[1]}.${octets[2]}.0/24` : value;
      if (!list.includes(normalized)) list.push(normalized);
    }
    if (list.length > 8) return { error: "最多扫描 8 个网段" };
    return { list };
  }

  function currentScanList() {
    const input = $("cn-scan-prefix");
    return input ? input.value.split(/[,\s;，、]+/).filter(Boolean) : [];
  }

  async function openScan() {
    openModal({
      title: "扫描发现新节点",
      wide: true,
      content: `<div class="nm-hero"><div class="nm-hero-avatar">${icon("search")}</div><div><div class="nm-hero-title">扫描发现新节点</div><div class="nm-hero-sub">新节点尚未安装 node_agent，平台通过 SSH 端口发现它们。留空网段则自动探测本机 RoCE/内网网段。</div></div></div>
        <div class="nm-grid">
          <div class="nm-group nm-span2"><label for="cn-scan-prefix">要扫描的网段（可填多个）</label><input class="nm-input" id="cn-scan-prefix" value="${escapeHtml(state.lastScanPrefixes)}" placeholder="如 10.12.12.0/24"><div class="nm-hint">多个网段用逗号或空格分隔；支持 10.12.12.* / 10.12.12. 简写；仅支持 /24 及更小范围（最多 8 个）</div></div>
          <div class="nm-group nm-span2"><label>本机检测到的网段（点击填入 / 再点取消）</label><div class="nm-subnet-chips" id="cn-subnet-chips"><span class="nm-subnet-empty">检测中…</span></div></div>
          ${formField("SSH 用户名（可选）", "cn-scan-user", state.lastScanUser, { placeholder: "root" })}
          ${formField("SSH 密码（可选，一次性）", "cn-scan-pwd", state.lastScanPassword, { type: "password", placeholder: "填写后将登录校验并识别主机名" })}
        </div>`,
      confirmText: "开始扫描",
      onConfirm: async () => {
        const input = $("cn-scan-prefix").value.trim();
        const parsed = normalizeScanInput(input);
        if (parsed.error) {
          showMessage(parsed.error, "warning");
          return;
        }
        state.lastScanPrefixes = input;
        state.lastScanUser = $("cn-scan-user").value.trim() || "root";
        state.lastScanPassword = $("cn-scan-pwd").value;
        runScan(parsed.list, state.lastScanUser, state.lastScanPassword);
      },
    });
    try {
      const payload = await api("/api/cluster/nodes/scan/subnets");
      const box = $("cn-subnet-chips");
      if (!box) return;
      const subnets = payload.data?.subnets || [];
      box.innerHTML = subnets.length
        ? subnets.map((subnet) => `<button type="button" class="nm-subnet-chip" data-cidr="${escapeHtml(subnet.cidr)}"><span class="nm-subnet-cidr">${escapeHtml(subnet.cidr)}</span><span class="nm-subnet-tag">${escapeHtml(subnet.kind_label || subnet.kind)}</span><span class="nm-subnet-iface">${escapeHtml(subnet.iface)}${subnet.ip ? ` · ${escapeHtml(subnet.ip)}` : ""}</span></button>`).join("")
        : '<span class="nm-subnet-empty">未检测到可扫描的网段</span>';
      box.querySelectorAll("[data-cidr]").forEach((button) => {
        button.addEventListener("click", () => {
          const input = $("cn-scan-prefix");
          const list = currentScanList();
          const index = list.indexOf(button.dataset.cidr);
          if (index >= 0) list.splice(index, 1);
          else list.push(button.dataset.cidr);
          input.value = list.join(", ");
          button.classList.toggle("is-active", index < 0);
        });
      });
    } catch (error) {
      const box = $("cn-subnet-chips");
      if (box) box.innerHTML = `<span class="nm-subnet-empty">获取本机网段失败：${escapeHtml(error.message)}</span>`;
    }
  }

  async function runScan(prefixes, user, password) {
    openModal({
      title: "扫描发现新节点",
      content: `${runningHtml(`正在扫描 ${prefixes.length ? prefixes.join(", ") : "本机自动探测的 RoCE/内网网段"}，探测 SSH 端口与 node_agent…`)}<p class="nm-hint">此过程约需 5~30 秒</p>`,
      showCancel: false,
      confirmText: "",
    });
    try {
      const body = prefixes.length ? { prefixes, prefix: prefixes[0] } : {};
      if (password) {
        body.ssh_user = user || "root";
        body.ssh_password = password;
      }
      const payload = await api("/api/cluster/nodes/scan", {
        method: "POST",
        body: JSON.stringify(body),
      });
      const data = payload.data || {};
      const nodes = data.nodes || [];
      const newNodes = nodes.filter((node) => node.is_new);
      state.scan = { nodes, newNodes };
      let content = "";
      if (!nodes.length) {
        content = `<div class="nm-scan-empty">${icon("alert")}${escapeHtml(payload.message || "")} 未发现任何节点（SSH 22 端口与 node_agent 均不可达）。请确认网段填写正确、目标机 SSH 服务已开启。</div>`;
      } else {
        content = `<div class="nm-scan-nets">${icon("network")}扫描网段：${escapeHtml((data.prefixes || []).join(", ") || "-")}</div>
          <div class="nm-scan-list">${nodes.map((node) => {
            const display = node.external_ip || node.roce_ip || node.scan_ip || "-";
            const sub = node.gpu_name ? `GPU ${escapeHtml(node.gpu_name)} · 内存 ${escapeHtml(node.memory_total_gb || "-")}GiB` : `外部 IP ${escapeHtml(node.external_ip || "-")}`;
            const reach = [];
            if (node.has_agent) reach.push("Agent 在线");
            if (node.ssh_open) reach.push(node.ssh_verified ? "SSH 已登录" : "SSH 可达");
            const tag = node.already_managed
              ? '<span class="status-tag status-stop">已纳管</span>'
              : node.needs_install
                ? '<span class="status-tag status-warning">新节点待安装 Agent</span>'
                : '<span class="status-tag status-running">新发现</span>';
            return `<div class="nm-scan-item"><span class="cn-dot"></span><div class="nm-scan-main"><div class="nm-scan-ip">${escapeHtml(display)}${node.hostname ? ` <span class="nm-scan-host">${escapeHtml(node.hostname)}</span>` : ""}</div><div class="nm-scan-sub">${sub}${reach.length ? `<span class="nm-scan-reach">${reach.join(" · ")}</span>` : ""}${node.ssh_open && !node.ssh_verified && node.ssh_error ? `<span class="nm-scan-err">${escapeHtml(node.ssh_error)}</span>` : ""}</div></div>${tag}</div>`;
          }).join("")}</div>`;
      }
      if (newNodes.length) {
        content += `<div class="nm-scan-actions"><button class="btn btn-primary" type="button" id="cn-adopt">${icon("check")}纳管 ${newNodes.length} 个新节点</button></div>`;
      }
      openModal({
        title: `扫描结果（发现 ${nodes.length} 个节点）`,
        wide: true,
        content,
        showCancel: true,
        confirmText: "关闭",
        cancelText: "重新扫描",
        onConfirm: closeModal,
        onCancel: () => runScan(normalizeScanInput(state.lastScanPrefixes).list || [], state.lastScanUser, state.lastScanPassword),
      });
      $("cn-adopt")?.addEventListener("click", openAdopt);
    } catch (error) {
      openModal({ title: "扫描失败", content: `<p>${escapeHtml(error.message)}</p>`, showCancel: false, confirmText: "关闭", onConfirm: closeModal });
    }
  }

  function openAdopt() {
    const scan = state.scan;
    if (!scan?.newNodes?.length) return;
    const rows = scan.newNodes.map((node, index) => `
      <div class="nm-adopt-row">
        <div class="nm-adopt-node"><div class="nm-scan-ip">${escapeHtml(node.roce_ip || node.external_ip || node.scan_ip || "-")}${node.hostname ? ` <span class="nm-scan-host">${escapeHtml(node.hostname)}</span>` : ""}</div><div class="nm-scan-sub">外部 IP ${escapeHtml(node.external_ip || "-")}</div></div>
        <input class="nm-input" id="adopt-user-${index}" value="${escapeHtml(state.lastScanUser)}" placeholder="用户名">
        <input class="nm-input" id="adopt-pwd-${index}" type="password" value="${escapeHtml(state.lastScanPassword)}" placeholder="一次性密码（下发证书）">
      </div>`).join("");
    openModal({
      title: `纳管 ${scan.newNodes.length} 个新节点`,
      wide: true,
      content: `<div class="nm-hero"><div class="nm-hero-avatar">${icon("server")}</div><div><div class="nm-hero-title">纳管 ${scan.newNodes.length} 个新节点</div><div class="nm-hero-sub">填写该节点的一次性账号密码后，平台会先用它把平台证书下发到节点 root，再通过 SSH 把 node-agent 推送并启动；密码不会被保存。</div></div></div>
        <div class="nm-adopt-bulk"><span class="nm-adopt-bulk-label">统一填充</span><input class="nm-input" id="adopt-bulk-user" value="${escapeHtml(state.lastScanUser)}" placeholder="用户名"><input class="nm-input" id="adopt-bulk-pwd" type="password" value="${escapeHtml(state.lastScanPassword)}" placeholder="一次性密码"><button class="btn btn-sm btn-secondary" id="adopt-bulk-apply" type="button">应用到全部</button></div>
        <div class="nm-adopt-bulk"><span class="nm-adopt-bulk-label">平台类型</span><select class="nm-select" id="adopt-agent-type">${AGENT_TYPES.map((type) => `<option value="${type.value}">${escapeHtml(type.label)}</option>`).join("")}</select><span class="nm-adopt-bulk-hint">将按该类型把 node-agent 推送到所有新节点；纳管后可逐台修改。</span></div>
        <label class="nm-check"><input type="checkbox" id="adopt-install-agent" checked> <span>纳管后自动安装 node-agent</span></label>
        <label class="nm-check"><input type="checkbox" id="adopt-install-modelscope" checked> <span>同时安装 modelscope</span></label>
        <div class="nm-adopt-table"><div class="nm-adopt-head"><span>节点</span><span>SSH 用户名</span><span>SSH 密码</span></div>${rows}</div>
        <div class="nm-adopt-note">每台节点可单独填写；「统一填充」会把上方账号密码覆盖到所有节点。</div>`,
      confirmText: "确认纳管",
      onConfirm: async () => {
        const nodes = [];
        const missing = [];
        scan.newNodes.forEach((node, index) => {
          const user = $(`adopt-user-${index}`).value.trim() || "root";
          const password = $(`adopt-pwd-${index}`).value;
          if (!password) missing.push(node.roce_ip || node.hostname || `#${index + 1}`);
          nodes.push(Object.assign({}, node, { ssh_user: user, ssh_password: password, agent_type: $("adopt-agent-type").value }));
        });
        if (missing.length) {
          showMessage(`请填写这些节点的 SSH 密码：${missing.join("、")}`, "warning");
          return;
        }
        state.lastScanUser = nodes[0]?.ssh_user || "root";
        state.lastScanPassword = nodes[0]?.ssh_password || "";
        const wantAgent = $("adopt-install-agent").checked;
        const wantModelscope = $("adopt-install-modelscope").checked;
        openModal({ title: "纳管中", content: runningHtml("正在纳管节点…"), showCancel: false, confirmText: "" });
        try {
          const payload = await api("/api/cluster/nodes/scan/adopt", {
            method: "POST",
            body: JSON.stringify({ nodes }),
          });
          const ids = payload.data?.adopted_ids || [];
          if (ids.length && (wantAgent || wantModelscope)) {
            openModal({
              title: "纳管完成",
              content: `<p>${escapeHtml(payload.message || "纳管完成")}</p><div class="nm-install-msg">即将为 ${ids.length} 个新节点安装：${[wantAgent ? "node-agent" : "", wantModelscope ? "modelscope" : ""].filter(Boolean).join(" + ")}</div>`,
              showCancel: true,
              confirmText: "开始安装",
              cancelText: "稍后",
              onConfirm: () => { closeModal(); installNodeExtras(ids, { agent: wantAgent, modelscope: wantModelscope }); },
              onCancel: () => { closeModal(); refresh(); },
            });
          } else {
            openModal({
              title: "纳管完成",
              content: `<p>${escapeHtml(payload.message || "纳管完成")}</p>`,
              showCancel: false,
              confirmText: "关闭",
              onConfirm: () => { closeModal(); refresh(); },
            });
          }
        } catch (error) {
          openModal({ title: "纳管失败", content: `<p>${escapeHtml(error.message)}</p>`, showCancel: false, confirmText: "关闭", onConfirm: closeModal });
        }
      },
    });
    const apply = () => {
      const user = $("adopt-bulk-user").value.trim() || "root";
      const password = $("adopt-bulk-pwd").value;
      scan.newNodes.forEach((_, index) => {
        $(`adopt-user-${index}`).value = user;
        $(`adopt-pwd-${index}`).value = password;
      });
    };
    $("adopt-bulk-apply").addEventListener("click", apply);
    $("adopt-bulk-pwd").addEventListener("input", apply);
  }

  async function loadMe() {
    try {
      const payload = await api("/api/v1/auth/me");
      state.me = payload.data || null;
    } catch (_) {
      state.me = null;
    }
  }

  async function start() {
    if (state.running) return;
    state.running = true;
    await loadMe();
    renderPage();
    await refresh();
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      if (!document.hidden && location.hash === "#cluster-nodes") refresh();
    }, 10000);
  }

  function stop() {
    state.running = false;
    clearInterval(state.timer);
    state.timer = null;
    closeModal();
  }

  window.NodeManage = { start, stop, refresh };
})();
