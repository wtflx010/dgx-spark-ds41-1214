(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const token = new URLSearchParams(location.search).get("token")
    || localStorage.getItem("smallmodelsToken")
    || "";
  const TABS = ["overview", "cost", "breakdown", "calls"];
  const CALLS_PAGE_SIZE = 10;
  const MODEL_COLORS = ["#2563eb", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#14b8a6", "#0ea5e9", "#ef4444"];
  const state = {
    tab: "overview",
    data: null,
    pricing: null,
    calls: [],
    callsPage: 1,
    filter: "all",
    chart: null,
    usageTimer: null,
    chartTimer: null,
    callsTimer: null,
    started: false,
    bound: false,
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
      throw new Error(payload.message || `HTTP ${response.status}`);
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

  function fmt(value) {
    const number = Number(value) || 0;
    if (number >= 1e9) return `${(number / 1e9).toFixed(2)} B`;
    if (number >= 1e6) return `${(number / 1e6).toFixed(2)} M`;
    if (number >= 1e3) return `${(number / 1e3).toFixed(1)} K`;
    return String(Math.round(number));
  }

  function fmtRatio(item) {
    return `${fmt(item?.prompt_tokens)} / ${fmt(item?.completion_tokens)} / ${fmt(item?.request_count)}`;
  }

  function fmtMs(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    const number = Number(value);
    return number >= 1000 ? `${(number / 1000).toFixed(2)} s` : `${Math.round(number)} ms`;
  }

  function dateKeyAgo(days) {
    const date = new Date();
    date.setDate(date.getDate() - days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function priceMeta() {
    const pricing = state.pricing || {};
    return {
      input: Number(pricing.input_price) || 0,
      output: Number(pricing.output_price) || 0,
      currency: String(pricing.currency || "CNY").toUpperCase() === "USD" ? "$" : "¥",
    };
  }

  function calcCost(prompt, completion) {
    const price = priceMeta();
    return (Number(prompt) || 0) / 1e6 * price.input + (Number(completion) || 0) / 1e6 * price.output;
  }

  function fmtMoney(value) {
    const { currency } = priceMeta();
    if (!value) return `${currency}0.00`;
    if (value < 0.01) return `${currency}${value.toFixed(4)}`;
    return `${currency}${value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function switchTab(tab) {
    if (!TABS.includes(tab)) tab = "overview";
    state.tab = tab;
    document.querySelectorAll("[data-usage-tab]").forEach((button) => {
      button.classList.toggle("active", button.dataset.usageTab === tab);
    });
    document.querySelectorAll("[data-usage-pane]").forEach((pane) => {
      pane.hidden = pane.dataset.usagePane !== tab;
    });
    if (tab === "overview") {
      renderChart();
      state.chart?.resize();
    }
    if (tab === "cost") renderCost();
    if (tab === "calls") {
      renderCalls();
      renderCallsPagination();
    }
  }

  function modelOf(row) {
    if (row.model_name) return row.model_name;
    const engine = (state.data?.engines || []).find((item) => item.engine_id === row.engine_id);
    return engine?.model_name || engine?.name || row.engine_id || "未知模型";
  }

  function aggregateModels() {
    const today = (state.data?.generated_at || "").slice(0, 10);
    const map = {};
    for (const row of state.data?.daily || []) {
      const name = modelOf(row);
      const item = map[name] || (map[name] = { name, p: 0, g: 0, r: 0, tp: 0, tg: 0, tr: 0, days: new Set() });
      item.p += row.prompt_tokens || 0;
      item.g += row.completion_tokens || 0;
      item.r += row.request_count || 0;
      if (row.date === today) {
        item.tp += row.prompt_tokens || 0;
        item.tg += row.completion_tokens || 0;
        item.tr += row.request_count || 0;
      }
      if ((row.prompt_tokens || 0) + (row.completion_tokens || 0) + (row.request_count || 0) > 0) {
        item.days.add(row.date);
      }
    }
    const list = Object.values(map);
    list.forEach((item) => {
      item.total = item.p + item.g;
      item.todayTotal = item.tp + item.tg;
    });
    list.sort((left, right) => right.total - left.total);
    return { list, grand: list.reduce((sum, item) => sum + item.total, 0) };
  }

  function modelColor(name) {
    let hash = 0;
    for (let index = 0; index < name.length; index += 1) {
      hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
    }
    return MODEL_COLORS[hash % MODEL_COLORS.length];
  }

  function renderSummary(data) {
    const element = $("usage-summary");
    if (!element) return;
    const range = data.range_total || {};
    const today = data.today || {};
    const engines = data.engines || [];
    const reachable = engines.filter((engine) => engine.reachable).length;
    const items = [
      ["近 30 天输入 token", fmt(range.prompt_tokens), "跨引擎重启累计"],
      ["近 30 天输出 token", fmt(range.completion_tokens), "跨引擎重启累计"],
      ["近 30 天总用量", fmt(range.total_tokens), "输入 + 输出"],
      ["近 30 天请求数", fmt(range.request_count), "成功请求"],
      ["今日输入 token", fmt(today.prompt_tokens), (data.generated_at || "").slice(0, 10)],
      ["今日输出 token", fmt(today.completion_tokens), ""],
      ["今日总用量", fmt(today.total_tokens), "输入 + 输出"],
      ["今日请求数", fmt(today.request_count), "成功请求"],
      ["统计引擎", `${reachable}/${engines.length}`, "可达 / 总数"],
      ["最近采集", (data.generated_at || "").slice(11) || "—", "引擎计数器采样"],
    ];
    element.innerHTML = items.map(([label, value, sub]) => `
      <div class="usage-stat-item">
        <div class="usage-stat-label">${label}</div>
        <div class="usage-stat-value">${value}</div>
        <div class="usage-stat-sub">${sub}</div>
      </div>
    `).join("");
  }

  function statusHtml(engine) {
    if (!engine.reachable) return '<span style="color:var(--danger)">不可达</span>';
    const age = engine.last_ts ? Date.now() / 1000 - engine.last_ts : -1;
    if (age >= 0 && age <= 300) return '<span style="color:#16a34a">运行中</span>';
    return '<span style="color:#ca8a04">采样中</span>';
  }

  function renderEngines(data) {
    const tbody = document.querySelector("#usage-engine-table tbody");
    if (!tbody) return;
    const engines = (data.engines || [])
      .filter((engine) => engine.reachable || (engine.total?.prompt_tokens || 0) > 0 || (engine.total?.completion_tokens || 0) > 0)
      .sort((left, right) => (right.total?.prompt_tokens || 0) - (left.total?.prompt_tokens || 0));
    if (!engines.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-state">暂无数据：尚无任何引擎采样记录</td></tr>';
      return;
    }
    tbody.innerHTML = engines.map((engine) => `
      <tr>
        <td>
          <strong>引擎 ${escapeHtml(engine.engine || engine.name || engine.engine_id)}</strong>
          <div class="engine-cell-sub">${escapeHtml(engine.model_name || "")}</div>
        </td>
        <td>
          <span class="engine-type-badge">${escapeHtml(engine.engine_type || "unknown")}</span>
          <div class="engine-cell-sub">框架 ${escapeHtml(engine.framework || "—")}</div>
        </td>
        <td>${statusHtml(engine)}</td>
        <td class="engine-num-cell">${fmtRatio(engine.today)}</td>
        <td class="engine-num-cell">${fmtRatio(engine.total)}</td>
        <td style="white-space:nowrap">${engine.last_ts ? new Date(engine.last_ts * 1000).toLocaleString("zh-CN", { hour12: false }) : "-"}</td>
      </tr>
    `).join("");
  }

  function renderModelAgg(data) {
    const element = $("usage-model-agg");
    if (!element) return;
    const { list, grand } = aggregateModels(data);
    if (!list.length) {
      element.innerHTML = '<p class="empty">暂无模型用量数据</p>';
      return;
    }
    element.innerHTML = list.map((item) => {
      const percent = grand ? item.total / grand * 100 : 0;
      const color = modelColor(item.name);
      const days = [...item.days].sort();
      const meta = days.length ? `活跃 ${days.length} 天 · 最近 ${days[days.length - 1].slice(5).replace("-", "/")}` : "";
      return `
        <div class="model-agg-row">
          <div class="model-agg-id">
            <span class="model-agg-dot" style="background:${color}"></span>
            <div class="model-agg-idtext">
              <span class="model-agg-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
              <span class="model-agg-meta">${escapeHtml(meta)}</span>
            </div>
          </div>
          <div class="model-agg-bar-wrap">
            <div class="model-agg-track"><i class="model-agg-fill" style="width:${percent < 100 ? Math.max(percent, .6).toFixed(2) : 100}%;background:${color}"></i></div>
            <span class="model-agg-pct">${percent >= 99.95 ? "100" : percent.toFixed(1)}%</span>
          </div>
          <div class="model-agg-nums">
            <span>入<b>${fmt(item.p)}</b></span>
            <span>出<b>${fmt(item.g)}</b></span>
            <span>请求<b>${fmt(item.r)}</b></span>
            <span class="model-agg-today">今日<b>${fmt(item.todayTotal)}</b>${item.tr ? ` · ${fmt(item.tr)}` : ""}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  function rebuildFilter(data) {
    const select = $("usage-model-filter");
    if (!select) return;
    const names = aggregateModels(data).list.map((item) => item.name);
    const current = select.value || "all";
    const options = ['<option value="all">全部模型</option>']
      .concat(names.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`))
      .join("");
    if (select.innerHTML !== options) select.innerHTML = options;
    state.filter = current !== "all" && names.includes(current) ? current : "all";
    select.value = state.filter;
  }

  function chartSeries() {
    const rows = state.data?.daily || [];
    const days = state.data?.days || 30;
    const byDate = {};
    for (const row of rows) {
      if (state.filter !== "all" && modelOf(row) !== state.filter) continue;
      const item = byDate[row.date] || (byDate[row.date] = { p: 0, g: 0, r: 0 });
      item.p += row.prompt_tokens || 0;
      item.g += row.completion_tokens || 0;
      item.r += row.request_count || 0;
    }
    const dates = [];
    const values = [];
    for (let index = days - 1; index >= 0; index -= 1) {
      const date = new Date();
      date.setDate(date.getDate() - index);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      dates.push(key.slice(5).replace("-", "/"));
      values.push(byDate[key] || { p: 0, g: 0, r: 0 });
    }
    return { dates, values };
  }

  function renderChart() {
    const element = $("usage-chart");
    if (!element || typeof echarts === "undefined") return;
    if (!state.chart) state.chart = echarts.init(element);
    if (!state.data?.daily?.length) {
      state.chart.setOption({
        title: {
          text: "暂无打点数据（每秒采样一次，稍后自动生成）",
          left: "center",
          top: "middle",
          textStyle: { color: "#94a3b8", fontSize: 13, fontWeight: "normal" },
        },
        tooltip: { trigger: "axis" },
        xAxis: { type: "category", data: [] },
        yAxis: { type: "value" },
        series: [],
      });
      return;
    }
    const { dates, values } = chartSeries();
    state.chart.setOption({
      title: { text: "" },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "cross" },
        valueFormatter: (value) => fmt(value),
      },
      legend: { data: ["输入 token", "输出 token", "请求数"] },
      grid: { left: 70, right: 55, top: 45, bottom: 45 },
      xAxis: { type: "category", data: dates, axisLabel: { rotate: 45 } },
      yAxis: [
        { type: "value", name: "token", axisLabel: { formatter: (value) => fmt(value) } },
        { type: "value", name: "请求数", axisLabel: { formatter: (value) => fmt(value) } },
      ],
      series: [
        { name: "输入 token", type: "line", smooth: true, data: values.map((item) => item.p), itemStyle: { color: "#2563eb" }, areaStyle: { opacity: .08 } },
        { name: "输出 token", type: "line", smooth: true, data: values.map((item) => item.g), itemStyle: { color: "#10b981" }, areaStyle: { opacity: .08 } },
        { name: "请求数", type: "line", smooth: true, data: values.map((item) => item.r), itemStyle: { color: "#f59e0b" }, yAxisIndex: 1 },
      ],
    });
  }

  function costRows() {
    const byDate = {};
    for (const row of state.data?.daily || []) {
      if (state.filter !== "all" && modelOf(row) !== state.filter) continue;
      const item = byDate[row.date] || (byDate[row.date] = { p: 0, g: 0 });
      item.p += row.prompt_tokens || 0;
      item.g += row.completion_tokens || 0;
    }
    return Object.keys(byDate).sort().reverse().map((date) => {
      const item = byDate[date];
      return { date, p: item.p, g: item.g, t: item.p + item.g, cost: calcCost(item.p, item.g) };
    });
  }

  function costToday() {
    if (!state.data) return {};
    if (state.filter === "all") return state.data.today || {};
    const engine = (state.data.engines || []).find((item) => item.model_name === state.filter || item.name === state.filter);
    return engine?.today || {};
  }

  function renderCost() {
    const summary = $("cost-summary");
    const tbody = document.querySelector("#cost-daily-table tbody");
    if (!summary || !tbody) return;
    const { input, output } = priceMeta();
    const noPrice = input === 0 && output === 0;
    const today = costToday();
    const rows = costRows();
    const weekStart = dateKeyAgo(6);
    let p7 = 0;
    let g7 = 0;
    for (const row of rows) {
      if (row.date >= weekStart) {
        p7 += row.p;
        g7 += row.g;
      }
    }
    const p30 = rows.reduce((sum, row) => sum + row.p, 0);
    const g30 = rows.reduce((sum, row) => sum + row.g, 0);
    const cost7 = calcCost(p7, g7);
    const cost30 = calcCost(p30, g30);
    const weekDays = rows.filter((row) => row.date >= weekStart).length;
    const items = [
      { cls: "is-today", label: "今日费用", value: fmtMoney(calcCost(today.prompt_tokens, today.completion_tokens)), sub: `输入 ${fmt(today.prompt_tokens)} · 输出 ${fmt(today.completion_tokens)}` },
      { cls: "is-7", label: "近 7 天费用", value: fmtMoney(cost7), sub: `日均 ${fmtMoney(weekDays ? cost7 / weekDays : 0)}` },
      { cls: "is-30", label: "近 30 天费用", value: fmtMoney(cost30), sub: `共 ${rows.length} 天` },
    ];
    summary.innerHTML = items.map((item) => `
      <div class="cost-kpi ${item.cls}">
        <div class="cost-kpi-label">${item.label}</div>
        <div class="cost-kpi-value">${item.value}</div>
        <div class="cost-kpi-sub">${item.sub}</div>
      </div>
    `).join("");
    const total = $("cost-daily-total");
    if (total) total.textContent = noPrice ? "未设置单价" : `合计 ${fmtMoney(cost30)}`;
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-state">暂无按天数据</td></tr>';
      return;
    }
    const max = Math.max(...rows.map((row) => row.cost), .0000001);
    tbody.innerHTML = rows.map((row) => {
      const width = noPrice ? 0 : Math.max(2, Math.round(row.cost / max * 100));
      return `
        <tr>
          <td class="engine-num-cell">${row.date}</td>
          <td class="engine-num-cell cost-num">${row.p.toLocaleString()}</td>
          <td class="engine-num-cell cost-num">${row.g.toLocaleString()}</td>
          <td class="engine-num-cell cost-num">${row.t.toLocaleString()}</td>
          <td class="cost-cell">${noPrice ? '<span class="cost-cell-empty">—</span>' : `<span class="cost-cell-val">${fmtMoney(row.cost)}</span><span class="cost-bar"><i style="width:${width}%"></i></span>`}</td>
        </tr>
      `;
    }).join("");
  }

  function callStatus(status) {
    const map = {
      ok: ["#16a34a", "成功"],
      error: ["#dc2626", "失败"],
      aborted: ["#64748b", "中断"],
      running: ["#2563eb", "进行中"],
    };
    const [color, label] = map[status] || ["#64748b", status || "—"];
    return `<span style="color:${color};font-size:13px">${label}</span>`;
  }

  function callsPages() {
    return Math.max(1, Math.ceil(state.calls.length / CALLS_PAGE_SIZE));
  }

  function renderCalls() {
    const tbody = document.querySelector("#usage-calls-table tbody");
    if (!tbody) return;
    if (!state.calls.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="empty-state">暂无调用记录，发起一次试玩台对话后自动出现</td></tr>';
      return;
    }
    state.callsPage = Math.min(Math.max(1, state.callsPage), callsPages());
    const start = (state.callsPage - 1) * CALLS_PAGE_SIZE;
    tbody.innerHTML = state.calls.slice(start, start + CALLS_PAGE_SIZE).map((call) => {
      const cache = call.cache_hit_pct != null ? `${call.cache_hit_pct}%` : (call.prompt_tokens > 0 ? "0%" : "—");
      return `
        <tr>
          <td class="call-time">${escapeHtml(call.started_at || "")}</td>
          <td class="engine-num-cell">
            ${call.engine_type ? `<span class="engine-type-badge">${escapeHtml(call.engine_type)}</span>` : ""}
            <div class="engine-cell-sub">框架 ${escapeHtml(call.framework || "—")}</div>
            <div class="engine-cell-sub">${escapeHtml(call.engine_key || "—")}</div>
          </td>
          <td title="${escapeHtml(call.channel || "")}">${escapeHtml(call.model_name || "—")}</td>
          <td class="engine-num-cell" title="duration:${call.duration_ms ?? ""}ms">${fmtMs(call.ttft_ms)}</td>
          <td class="engine-num-cell">${(call.prompt_tokens || 0).toLocaleString()}</td>
          <td class="engine-num-cell">${(call.completion_tokens || 0).toLocaleString()}</td>
          <td class="engine-num-cell">${cache}</td>
          <td>${callStatus(call.status)}</td>
          <td class="engine-num-cell" title="${escapeHtml(call.client_ip || "")}">${escapeHtml(call.client_ip || "—")}</td>
          <td class="call-ua-cell" title="${escapeHtml(call.user_agent || "")}">${escapeHtml(call.user_agent || "—")}</td>
        </tr>
      `;
    }).join("");
  }

  function renderCallsPagination() {
    const element = $("usage-calls-pagination");
    if (!element) return;
    if (!state.calls.length) {
      element.innerHTML = "";
      return;
    }
    const total = state.calls.length;
    const pages = callsPages();
    const current = Math.min(state.callsPage, pages);
    const wanted = new Set([1, pages, current - 2, current - 1, current, current + 1, current + 2]);
    const sequence = [];
    let last = 0;
    [...wanted].filter((page) => page >= 1 && page <= pages).sort((a, b) => a - b).forEach((page) => {
      if (page - last > 1) sequence.push('<span class="calls-page-ellipsis">…</span>');
      sequence.push(`<button type="button" class="calls-page-btn${page === current ? " active" : ""}" data-page="${page}">${page}</button>`);
      last = page;
    });
    element.innerHTML = `
      <span class="calls-page-info">共 ${total} 条 · 第 ${current}/${pages} 页</span>
      <button type="button" class="calls-page-btn" data-act="prev" ${current <= 1 ? "disabled" : ""}>上一页</button>
      ${sequence.join("")}
      <button type="button" class="calls-page-btn" data-act="next" ${current >= pages ? "disabled" : ""}>下一页</button>
    `;
  }

  async function loadPricing() {
    try {
      const payload = await api("/api/telemetry/pricing");
      state.pricing = payload.data || null;
    } catch (_) {
      state.pricing = null;
    }
    const currency = $("cost-currency");
    const input = $("cost-input-price");
    const output = $("cost-output-price");
    if (!currency || !input || !output) return;
    const pricing = state.pricing || {};
    currency.value = String(pricing.currency || "CNY").toUpperCase() === "USD" ? "USD" : "CNY";
    input.value = pricing.input_price ?? "";
    output.value = pricing.output_price ?? "";
  }

  async function savePricing() {
    const button = $("cost-save-btn");
    if (!button) return;
    button.disabled = true;
    try {
      const payload = await api("/api/telemetry/pricing", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Confirm": "true" },
        body: JSON.stringify({
          currency: $("cost-currency")?.value || "CNY",
          input_price: $("cost-input-price")?.value || 0,
          output_price: $("cost-output-price")?.value || 0,
        }),
      });
      state.pricing = payload.data || state.pricing;
      toast("单价已保存", "success");
      renderCost();
    } catch (error) {
      toast(`保存失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function loadUsage() {
    try {
      const payload = await api("/api/telemetry/usage?days=30");
      state.data = payload.data || null;
      if (!state.data) return;
      renderSummary(state.data);
      renderEngines(state.data);
      renderModelAgg(state.data);
      rebuildFilter(state.data);
      renderChart();
      renderCost();
    } catch (_) {
      const summary = $("usage-summary");
      if (summary) summary.innerHTML = '<p class="empty">无法获取用量数据（服务可能离线）</p>';
      renderCost();
    }
  }

  async function loadCalls() {
    try {
      const payload = await api("/api/telemetry/calls?limit=500");
      state.calls = payload.data?.calls || [];
      renderCalls();
      renderCallsPagination();
    } catch (_) {
      /* 下一轮自动重试 */
    }
  }

  function bind() {
    if (state.bound) return;
    state.bound = true;
    document.querySelectorAll("[data-usage-tab]").forEach((button) => {
      button.addEventListener("click", () => switchTab(button.dataset.usageTab));
    });
    $("usage-model-filter")?.addEventListener("change", (event) => {
      state.filter = event.target.value;
      renderChart();
      renderCost();
    });
    $("cost-save-btn")?.addEventListener("click", savePricing);
    $("usage-calls-pagination")?.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.act === "prev") state.callsPage = Math.max(1, state.callsPage - 1);
      else if (button.dataset.act === "next") state.callsPage = Math.min(callsPages(), state.callsPage + 1);
      else if (button.dataset.page) state.callsPage = Number(button.dataset.page);
      renderCalls();
      renderCallsPagination();
    });
    window.addEventListener("resize", () => state.chart?.resize());
  }

  function start() {
    if (state.started) {
      loadUsage();
      loadCalls();
      return;
    }
    state.started = true;
    bind();
    switchTab(state.tab);
    loadPricing();
    loadUsage();
    loadCalls();
    state.usageTimer = setInterval(() => {
      if (!document.hidden && location.hash === "#usage") loadUsage();
    }, 10000);
    state.chartTimer = setInterval(() => {
      if (!document.hidden && location.hash === "#usage") renderChart();
    }, 60000);
    state.callsTimer = setInterval(() => {
      if (!document.hidden && location.hash === "#usage") loadCalls();
    }, 15000);
  }

  function stop() {
    state.started = false;
    clearInterval(state.usageTimer);
    clearInterval(state.chartTimer);
    clearInterval(state.callsTimer);
    state.usageTimer = null;
    state.chartTimer = null;
    state.callsTimer = null;
    state.chart?.dispose();
    state.chart = null;
    state.data = null;
    state.calls = [];
    state.callsPage = 1;
    state.filter = "all";
  }

  window.UsagePage = { start, stop };
})();
