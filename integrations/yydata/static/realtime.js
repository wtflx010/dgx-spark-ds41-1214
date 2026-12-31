/* 实时看板 — 系统状态页 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const token = new URLSearchParams(location.search).get("token")
    || localStorage.getItem("smallmodelsToken")
    || "";

  const REFRESH_INTERVAL = 5000;
  const ENGINE_REFRESH_INTERVAL = 1000;
  const TREND_FETCH_INTERVAL = 15000;
  const TREND_WINDOW_SECONDS = 30 * 60;
  const VLLM_RATE_WINDOW_SECONDS = 30 * 60;
  const RATE_HISTORY_RESYNC_INTERVAL = 30000;
  const RATE_SAMPLE_WINDOW_MS = 10000;
  const TREND_SMOOTH_SECONDS = 30;
  const ENGINE_SELECT_KEY = "smallmodelsSelectedEngine";
  const trendSmoothWindow = Math.max(2, Math.round(TREND_SMOOTH_SECONDS / (TREND_FETCH_INTERVAL / 1000)));
  const NODE_GAUGE_KEYS = ["cpu", "mem", "vram", "disk"];
  const GPU_COLORS = ["#3b82f6", "#8b5cf6", "#06b6d4", "#f97316", "#ec4899", "#ef4444"];
  const GPU_SUBCOLORS = ["#dbeafe", "#ede9fe", "#cffafe", "#ffedd5", "#fce7f3", "#fee2e2"];
  const GAUGE_CONFIG = {
    cpu: { label: "CPU", color: "#ef4444", subColor: "#fee2e2" },
    mem: { label: "内存", color: "#10b981", subColor: "#d1fae5" },
    vram: { label: "显存", color: "#f59e0b", subColor: "#fef3c7" },
    disk: { label: "磁盘", color: "#8b5cf6", subColor: "#ede9fe" },
  };
  const PLATFORM_BADGE = {
    gb10: "GB10", x86: "x86", ascend: "Ascend", apple: "Apple", unknown: "",
  };
  const VRAM_SRC_LABEL = {
    container: "",
    sglang_metrics: "SGLang 实测",
    vllm_reserved: "vLLM 预留",
    node_uma: "节点统一内存",
    node_vram: "节点显存",
    engine: "引擎实测",
  };

  let refreshTimer = null;
  let engineTimer = null;
  let running = false;
  let refreshInFlight = false;
  let engineInFlight = false;

  let currentNodes = [];
  let accelTerm = "GPU";
  let nodeCharts = {};
  let nodeGridSig = "";
  let lastTrendFetchAt = 0;
  let trendHistoryCache = {};
  let currentModels = [];

  let vllmRateChart = null;
  let selectedEngineId = sessionStorage.getItem(ENGINE_SELECT_KEY) || "";
  let vllmRateSamples = new Map();
  let vllmRateHistories = new Map();
  let vllmRateHistory = [];
  let vllmCounterReset = new Set();
  let rateHistoryState = { engine: "", loaded: false, lastTry: 0 };
  let lastRateResyncAt = 0;

  let _gaugeTipEl = null;

  function rateSamplesFor(engineId) {
    const key = String(engineId || "engine");
    if (!vllmRateSamples.has(key)) vllmRateSamples.set(key, { gen: [], prefill: [] });
    return vllmRateSamples.get(key);
  }

  function rateHistoryFor(engineId) {
    const key = String(engineId || "engine");
    if (!vllmRateHistories.has(key)) vllmRateHistories.set(key, []);
    return vllmRateHistories.get(key);
  }

  function selectEngine(engineId) {
    const next = String(engineId || "");
    if (!next || next === selectedEngineId) return;
    selectedEngineId = next;
    sessionStorage.setItem(ENGINE_SELECT_KEY, next);
    vllmRateHistory = rateHistoryFor(next);
    rateHistoryState = { engine: next, loaded: false, lastTry: 0 };
    applyRateChart();
    renderModelList(currentModels);
    refreshEngineStats().catch(() => {});
  }

  function bindEngineSelection() {
    const choose = (event) => {
      const target = event.target.closest("[data-engine-id]");
      if (!target) return;
      selectEngine(target.dataset.engineId);
    };
    $("engine-switcher")?.addEventListener("click", choose);
    $("model-list-body")?.addEventListener("click", choose);
    $("model-list-body")?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const target = event.target.closest("[data-engine-id]");
      if (!target) return;
      event.preventDefault();
      selectEngine(target.dataset.engineId);
    });
    document.addEventListener("yydata:select-engine", (event) => {
      selectEngine(event.detail);
    });
  }

  async function api(path) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(path, { headers });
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

  function isUmaNode(node) {
    return !!(node && node.caps && node.caps.uma);
  }

  function setAccelTerm(nodes) {
    if (!nodes.length) return;
    accelTerm = nodes.some((node) => (
      String(node.accel_term || "").toUpperCase() === "NPU"
      || /ascend/i.test(String(node.accel_vendor || ""))
      || node.platform_key === "ascend"
    )) ? "NPU" : "GPU";
  }

  function nodeGaugeKeys(node) {
    return isUmaNode(node) ? NODE_GAUGE_KEYS.filter((key) => key !== "vram") : NODE_GAUGE_KEYS;
  }

  function nodePlatformKey(node) {
    const platform = String((node && (node.platform_key || node.platform)) || "").trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(PLATFORM_BADGE, platform) && platform !== "unknown") return platform;
    return isUmaNode(node) ? "gb10" : "unknown";
  }

  function nodePlatformBadge(node) {
    const key = nodePlatformKey(node);
    const short = PLATFORM_BADGE[key];
    if (!short) return null;
    const full = String((node && (node.platform_label || node.platform)) || short).trim();
    return { short, tip: `${full} · ${isUmaNode(node) ? "统一内存" : "独立显存"}` };
  }

  function gpuCards(node) {
    const raw = (Array.isArray(node && node.gpu_details) ? node.gpu_details : []).filter(Boolean);
    const declared = Number(node && node.gpu_count) || 0;
    const indexes = raw.map((gpu) => Number(gpu.index));
    const indexed = indexes.length > 0
      && indexes.every((value, index) => Number.isFinite(value) && value >= 0 && indexes.indexOf(value) === index);
    const synthOne = isUmaNode(node) && node.gpu_percent != null;
    const count = Math.max(raw.length, declared, (!raw.length && synthOne) ? 1 : 0);
    if (!count) return [];
    const cards = [];
    for (let index = 0; index < count; index += 1) {
      const detail = indexed ? raw.find((gpu) => Number(gpu.index) === index) : raw[index];
      cards.push(detail ? Object.assign({}, detail, { index }) : { index, missing: true });
    }
    return cards;
  }

  function nodeGpuKeys(node) {
    return gpuCards(node).map((card) => `gpu${card.index}`);
  }

  function gpuCardVal(node, card, field, count) {
    const raw = card ? card[field] : null;
    if (raw != null && raw !== "" && Number.isFinite(Number(raw))) return Number(raw);
    if (count === 1) {
      const fallback = {
        gpu_util: node.gpu_percent,
        temp: node.gpu_temperature,
        used: node.vram_used_mb,
        total: node.vram_total_mb,
        power_w: node.gpu_power_w,
      }[field];
      if (fallback != null && Number.isFinite(Number(fallback))) return Number(fallback);
    }
    return null;
  }

  function balancedCols(count, maxCols) {
    if (!count || count < 1) return 1;
    const top = Math.max(1, Math.min(count, maxCols));
    const rowsMin = Math.ceil(count / top);
    const minCols = Math.ceil(count / rowsMin);
    let best = minCols;
    let bestEmpty = Infinity;
    for (let cols = minCols; cols <= top; cols += 1) {
      const empty = Math.ceil(count / cols) * cols - count;
      if (empty < bestEmpty) {
        bestEmpty = empty;
        best = cols;
      }
    }
    return best;
  }

  function applyGridCols(element, cols) {
    if (!element || !cols) return;
    const value = `repeat(${cols}, minmax(0, 1fr))`;
    if (element.style.gridTemplateColumns !== value) element.style.gridTemplateColumns = value;
  }

  function layoutStatGrid(grid, count) {
    if (!grid || !count) return;
    const width = grid.clientWidth;
    if (!width) return;
    const maxCols = Math.max(1, Math.min(7, Math.floor((width + 16) / 176)));
    applyGridCols(grid, balancedCols(count, maxCols));
  }

  function layoutNodeGrid(count) {
    const grid = $("node-detail-grid");
    if (!grid || !count) return;
    const width = grid.clientWidth;
    if (!width) return;
    const maxCols = Math.max(1, Math.floor((width + 18) / 470));
    applyGridCols(grid, balancedCols(count, maxCols));
  }

  function formatBytes(bytes) {
    if (bytes === 0 || !bytes) return "0 MiB";
    const gib = bytes / (1024 ** 3);
    if (gib >= 1) return `${gib.toFixed(2)} GiB`;
    const mib = bytes / (1024 ** 2);
    if (mib >= 1) return `${Math.round(mib)} MiB`;
    return `${bytes} B`;
  }

  function fmtCount(value) {
    if (value == null || !Number.isFinite(Number(value))) return "0";
    const number = Math.round(Number(value));
    if (number >= 1e9) return `${(number / 1e9).toFixed(2)} B`;
    if (number >= 1e6) return `${(number / 1e6).toFixed(2)} M`;
    if (number >= 1e3) return `${(number / 1e3).toFixed(1)} K`;
    return String(number);
  }

  function rateUnit(max) {
    if (max >= 1e9) return [1e9, "G"];
    if (max >= 1e6) return [1e6, "M"];
    if (max >= 1e3) return [1e3, "K"];
    return [1, ""];
  }

  function fmtRate(rate) {
    if (rate == null || !Number.isFinite(Number(rate)) || Number(rate) < 0) return "—";
    const [divisor, suffix] = rateUnit(Number(rate));
    const scaled = Number(rate) / divisor;
    const text = suffix
      ? String(scaled >= 10 ? Math.round(scaled) : Math.round(scaled * 10) / 10)
      : String(Math.round(scaled));
    return `${text}${suffix} tok/s`;
  }

  function fmtSeconds(seconds) {
    if (seconds == null || !Number.isFinite(Number(seconds)) || Number(seconds) < 0) return "—";
    const value = Number(seconds);
    if (value < 0.001) return `${(value * 1000).toFixed(1)} ms`;
    if (value < 1) return `${(value * 1000).toFixed(0)} ms`;
    if (value < 60) return `${value.toFixed(2)} s`;
    return `${Math.round(value)} s`;
  }

  function fmtPercent(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    return `${(Number(value) * 100).toFixed(1)}%`;
  }

  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    const exponent = 10 ** Math.floor(Math.log10(raw));
    const multiple = raw / exponent;
    return (multiple <= 1 ? 1 : multiple <= 2 ? 2 : multiple <= 5 ? 5 : 10) * exponent;
  }

  function fmtAxisNumber(value) {
    if (!Number.isFinite(value)) return "";
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function rateAxisMeta(values) {
    let max = 0;
    for (const value of values) {
      if (value != null && Number.isFinite(Number(value)) && Number(value) > max) max = Number(value);
    }
    const raw = max || 1;
    const step0 = niceStep(raw / 4);
    const topRaw = Math.max(step0, Math.ceil(raw / step0) * step0);
    const [divisor, suffix] = rateUnit(topRaw);
    const top = topRaw / divisor;
    const step = niceStep(top / 4);
    return { divisor, suffix, max: Math.max(step, Math.ceil(top / step) * step), step };
  }

  function axisGap(meta) {
    return Math.ceil(9 + (fmtAxisNumber(meta.max) + meta.suffix).length * 6.5);
  }

  function rateAxesOption() {
    const prefill = rateAxisMeta(vllmRateHistory.map((item) => item.prefill));
    const gen = rateAxisMeta(vllmRateHistory.map((item) => item.gen));
    const rightPad = Math.max(64, Math.ceil(axisGap(gen) * 0.62) + 29);
    return {
      grid: { top: 32, right: rightPad, bottom: 24, left: axisGap(prefill) },
      yAxis: [
        {
          type: "value",
          min: 0,
          max: prefill.max * prefill.divisor,
          interval: prefill.step * prefill.divisor,
          splitLine: { lineStyle: { color: chartGridColor() } },
          axisLabel: {
            formatter: (value) => `${fmtAxisNumber(value / prefill.divisor)}${prefill.suffix}`,
            color: "#3b82f6",
            fontSize: 10.5,
          },
        },
        {
          type: "value",
          min: 0,
          max: gen.max * gen.divisor,
          interval: gen.step * gen.divisor,
          splitLine: { show: false },
          axisLabel: {
            formatter: (value) => `${fmtAxisNumber(value / gen.divisor)}${gen.suffix}`,
            color: "#ef4444",
            fontSize: 10.5,
          },
        },
      ],
    };
  }

  function chartGridColor() {
    return document.documentElement.getAttribute("data-theme") === "dark"
      ? "rgba(148, 163, 184, .16)"
      : "#eef3f9";
  }

  function axisRight(now, timestamps) {
    if (!Array.isArray(timestamps) || !timestamps.length) return now;
    const last = timestamps[timestamps.length - 1];
    if (!(last > 0)) return now;
    if (now - last <= 30) return Math.min(now + 30, last + 30);
    return now;
  }

  function vllmRateChartOption() {
    const now = Math.floor(Date.now() / 1000);
    const axes = rateAxesOption();
    return {
      animation: false,
      tooltip: {
        trigger: "axis",
        formatter: (params) => {
          const time = new Date(params[0].axisValue * 1000);
          let html = `<div style="font-size:12px;margin-bottom:4px">${time.toLocaleTimeString("zh-CN")}</div>`;
          params.forEach((item) => {
            const value = item.value && item.value.length > 1 ? item.value[1] : null;
            html += `<div style="display:flex;align-items:center;gap:6px;font-size:12px">
              <span style="width:12px;height:3px;border-radius:2px;background:${item.color};flex:0 0 auto"></span>
              <span>${item.seriesName}:</span><span style="font-weight:600">${fmtRate(value)}</span></div>`;
          });
          return html;
        },
      },
      legend: { data: ["预填充", "生成"], top: 0, textStyle: { color: "#64748b", fontSize: 11 } },
      grid: axes.grid,
      xAxis: {
        type: "value",
        min: now - VLLM_RATE_WINDOW_SECONDS,
        max: now,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: chartGridColor() } },
        axisLabel: {
          formatter: (value) => {
            const date = new Date(value * 1000);
            return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
          },
          color: "#94a3b8",
          fontSize: 10.5,
          interval: 60 * 1000,
          hideOverlap: true,
          width: 34,
          overflow: "none",
          align: "center",
        },
      },
      yAxis: axes.yAxis,
      series: [
        {
          name: "预填充", type: "line", yAxisIndex: 0, smooth: true, showSymbol: false,
          connectNulls: false, itemStyle: { color: "#3b82f6" },
          lineStyle: { width: 2, color: "#3b82f6" },
          areaStyle: { color: "rgba(59,130,246,.08)" }, data: [],
        },
        {
          name: "生成", type: "line", yAxisIndex: 1, smooth: true, showSymbol: false,
          connectNulls: false, itemStyle: { color: "#ef4444" },
          lineStyle: { width: 2, color: "#ef4444" },
          areaStyle: { color: "rgba(239,68,68,.08)" }, data: [],
        },
      ],
    };
  }

  function initVllmRateChart() {
    const dom = $("vllm-rate-chart");
    if (!dom || typeof echarts === "undefined") return;
    if (vllmRateChart && (
      (vllmRateChart.isDisposed && vllmRateChart.isDisposed())
      || (vllmRateChart.getDom && vllmRateChart.getDom() !== dom)
    )) {
      try { vllmRateChart.dispose(); } catch (_) { /* ignore */ }
      vllmRateChart = null;
    }
    if (vllmRateChart) return;
    vllmRateChart = echarts.init(dom);
    vllmRateChart.setOption(vllmRateChartOption());
    window.ChartResilience?.kick();
    if (vllmRateHistory.length) applyRateChart();
  }

  function applyRateChart() {
    if (!vllmRateChart) return;
    const now = Math.floor(Date.now() / 1000);
    vllmRateChart.setOption(Object.assign({
      xAxis: { min: now - VLLM_RATE_WINDOW_SECONDS, max: axisRight(now, vllmRateHistory.map((item) => item.ts)) },
      series: [
        { data: vllmRateHistory.map((item) => [item.ts, item.prefill]) },
        { data: vllmRateHistory.map((item) => [item.ts, item.gen]) },
      ],
    }, rateAxesOption()));
  }

  async function syncServerRateHistory(active, force = false) {
    const engineId = String((active && active.config_id) || "");
    if (!engineId) return;
    const port = active && active.port != null ? String(active.port) : "";
    const now = Date.now();
    if (force) {
      if (now - lastRateResyncAt < RATE_HISTORY_RESYNC_INTERVAL) return;
      lastRateResyncAt = now;
    } else {
      if (rateHistoryState.loaded && rateHistoryState.engine === engineId) return;
      if (now - rateHistoryState.lastTry < RATE_HISTORY_RESYNC_INTERVAL) return;
      rateHistoryState.lastTry = now;
    }
    try {
      const payload = await api("/api/realtime/engine-rate-history");
      const engines = payload.data?.engines || [];
      let picked = engines.find((item) => String(item.config_id || "") === engineId);
      if (!picked && port) {
        picked = engines.find((item) => String(item.engine_key || "").endsWith(`:${port}`));
      }
      if (!picked) picked = engines.find((item) => item.history?.length) || engines[0] || null;
      const cutoff = Math.floor(Date.now() / 1000) - VLLM_RATE_WINDOW_SECONDS;
      const target = rateHistoryFor(engineId);
      const merged = new Map(target.map((item) => [item.ts, item]));
      for (const item of picked?.history || []) {
        if (item && Number.isFinite(Number(item.ts)) && Number(item.ts) >= cutoff) {
          merged.set(Number(item.ts), {
            ts: Number(item.ts),
            prefill: item.prefill,
            gen: item.gen,
          });
        }
      }
      const next = [...merged.values()]
        .filter((item) => item.ts >= cutoff)
        .sort((a, b) => a.ts - b.ts);
      vllmRateHistories.set(engineId, next);
      rateHistoryState.loaded = true;
      rateHistoryState.engine = engineId;
      if (engineId === selectedEngineId) {
        vllmRateHistory = next;
        applyRateChart();
      }
    } catch (_) {
      /* 服务端暂不可达则继续本地累积 */
    }
  }

  function computeTokenRate(engineId, key, currentTokens) {
    const samples = rateSamplesFor(engineId)[key];
    const now = Date.now();
    samples.push({ tokens: currentTokens, ts: now });
    const cutoff = now - RATE_SAMPLE_WINDOW_MS;
    while (samples.length > 1 && samples[0].ts < cutoff) samples.shift();
    if (samples.length < 2) return null;
    const first = samples[0];
    const last = samples[samples.length - 1];
    const deltaTokens = last.tokens - first.tokens;
    const deltaSeconds = (last.ts - first.ts) / 1000;
    if (deltaTokens < 0) {
      samples.length = 0;
      samples.push({ tokens: currentTokens, ts: now });
      vllmCounterReset.add(engineId);
      return null;
    }
    if (deltaSeconds <= 0) return null;
    return deltaTokens / deltaSeconds;
  }

  function computePrefillRate(engineId, currentTokens) {
    const samples = rateSamplesFor(engineId).prefill;
    const now = Date.now();
    samples.push({ tokens: currentTokens, ts: now });
    const cutoff = now - RATE_SAMPLE_WINDOW_MS;
    while (samples.length > 1 && samples[0].ts < cutoff) samples.shift();
    if (samples.length < 2) return null;
    if (samples[samples.length - 1].tokens < samples[0].tokens) {
      samples.length = 0;
      samples.push({ tokens: currentTokens, ts: now });
      vllmCounterReset.add(engineId);
      return null;
    }
    let tokens = 0;
    let activeMs = 0;
    for (let index = 1; index < samples.length; index += 1) {
      const delta = samples[index].tokens - samples[index - 1].tokens;
      if (delta > 0) {
        tokens += delta;
        activeMs += samples[index].ts - samples[index - 1].ts;
      }
    }
    if (tokens <= 0 || activeMs <= 0) return 0;
    return tokens / (activeMs / 1000);
  }

  function updateVllmRateChart(engineId, prefillRate, genRate) {
    if (!vllmRateChart) return;
    const now = Math.floor(Date.now() / 1000);
    const history = rateHistoryFor(engineId);
    if (vllmCounterReset.has(engineId)) {
      vllmCounterReset.delete(engineId);
      history.length = 0;
      if (rateHistoryState.engine === engineId) rateHistoryState.loaded = false;
    }
    history.push({ ts: now, prefill: prefillRate, gen: genRate });
    const cutoff = now - VLLM_RATE_WINDOW_SECONDS;
    while (history.length && history[0].ts < cutoff) history.shift();
    if (engineId === selectedEngineId) {
      vllmRateHistory = history;
      applyRateChart();
    }
  }

  function vramSrcTag(model) {
    const label = VRAM_SRC_LABEL[model.vram_source];
    if (!label) return "";
    const tip = model.vram_detail ? ` title="${escapeHtml(model.vram_detail)}"` : "";
    return `<span class="model-list-vram-src"${tip}>${label}</span>`;
  }

  function clusterTone(value, warn, danger) {
    if (value == null) return "tone-success";
    if (value >= danger) return "tone-danger";
    if (value >= warn) return "tone-warning";
    return "tone-success";
  }

  function setClusterCard(name, tone, value, sub) {
    const card = document.querySelector(`[data-cluster="${name}"]`);
    if (!card) return;
    card.classList.remove("tone-success", "tone-warning", "tone-danger", "tone-power");
    card.classList.add(tone);
    const valueElement = card.querySelector("strong");
    const subElement = card.querySelector("small");
    if (valueElement) valueElement.textContent = value;
    if (subElement) subElement.textContent = sub;
  }

  function clusterPercent(value) {
    const number = Number(value);
    return `${Number.isInteger(number) ? number.toFixed(0) : number.toFixed(1)}%`;
  }

  async function loadClusterStats() {
    const strip = $("cluster-strip");
    if (!strip) return;
    let data;
    try {
      const payload = await api("/api/cluster/summary");
      data = payload.data || {};
    } catch (_) {
      strip.classList.add("is-stale");
      return;
    }
    strip.classList.toggle("is-stale", !data.available);
    const online = Number(data.online) || 0;
    const total = Number(data.total) || 0;
    setClusterCard(
      "online",
      total && online === total ? "tone-success" : online ? "tone-warning" : "tone-danger",
      `${online}/${total}`,
      total && online === total
        ? "全部节点在线"
        : `在线率 ${Number(data.online_rate) || 0}%${data.disabled ? ` · ${Number(data.disabled)} 台停用` : ""}`,
    );
    const gpuTemp = data.max_gpu_temp == null ? null : Number(data.max_gpu_temp);
    setClusterCard(
      "gpu-temp",
      clusterTone(gpuTemp, 60, 80),
      gpuTemp == null ? "—" : `${gpuTemp.toFixed(1)} °C`,
      data.max_gpu_host || "暂无在线节点",
    );
    const boardTemp = data.max_board_temp == null ? null : Number(data.max_board_temp);
    setClusterCard(
      "board-temp",
      clusterTone(boardTemp, 60, 80),
      boardTemp == null ? "—" : `${boardTemp.toFixed(1)} °C`,
      data.max_board_host || "暂无在线节点",
    );
    const gpuAvg = data.gpu_avg == null ? null : Number(data.gpu_avg);
    setClusterCard(
      "gpu-avg",
      clusterTone(gpuAvg, 60, 85),
      gpuAvg == null ? "—" : clusterPercent(gpuAvg),
      data.gpu_peak == null
        ? "暂无在线节点"
        : `峰值 ${clusterPercent(data.gpu_peak)}（${data.gpu_peak_host || "-"}）`,
    );
    const memAvg = data.mem_avg == null ? null : Number(data.mem_avg);
    setClusterCard(
      "mem-avg",
      clusterTone(memAvg, 80, 95),
      memAvg == null ? "—" : clusterPercent(memAvg),
      data.node_count ? `${Number(data.node_count)} 个节点统计` : "暂无在线节点",
    );
    const power = data.total_power_w == null ? null : Number(data.total_power_w);
    setClusterCard(
      "power",
      "tone-power",
      power == null ? "—" : `${power.toFixed(0)} W`,
      `GPU ${Number(data.gpu_power_w || 0).toFixed(0)} W · ${Number(data.node_count) || 0} 个节点`,
    );
  }

  function renderEngineSwitcher(engines, activeId) {
    const box = $("engine-switcher");
    if (!box) return;
    if (!engines || engines.length < 2) {
      box.innerHTML = "";
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.innerHTML = engines.map((engine) => {
      const id = String(engine.config_id || "");
      const active = id === String(activeId || "");
      const status = engine.healthy && engine.reachable
        ? "运行中"
        : engine.reachable ? "异常" : "已停止";
      return `<button type="button" role="tab" class="engine-switch${active ? " is-active" : ""}${engine.reachable ? "" : " is-offline"}"
        data-engine-id="${escapeHtml(id)}" aria-selected="${active}" title="${escapeHtml(engine.name || id)}">
        <span class="engine-switch-dot" aria-hidden="true"></span>
        <span class="engine-switch-name">${escapeHtml(engine.name || id)}</span>
        <span class="engine-switch-status">${status}</span>
      </button>`;
    }).join("");
  }

  function renderModelList(models) {
    const body = $("model-list-body");
    const subtitle = $("model-list-subtitle");
    const card = $("model-list-card");
    if (!body) return;
    if (!models || !models.length) {
      body.innerHTML = '<div class="model-list-empty">暂无运行中的模型</div>';
      if (subtitle) subtitle.textContent = "";
      card?.classList.add("is-collapsed");
      return;
    }
    card?.classList.remove("is-collapsed");
    const totalVram = models.reduce((sum, model) => sum + (Number(model.vram_used_mb) || 0), 0);
    const totalSize = models.reduce((sum, model) => sum + (Number(model.model_size_bytes) || 0), 0);
    if (subtitle) {
      subtitle.textContent = `共 ${models.length} 个 · 显存合计 ${formatBytes(totalVram * 1024 * 1024)} · 模型合计 ${totalSize ? formatBytes(totalSize) : "—"}`;
    }
    const statusMap = {
      running: { label: "运行中", className: "status-running" },
      starting: { label: "启动中", className: "status-starting" },
      error: { label: "异常", className: "status-error" },
      stop: { label: "已停止", className: "status-stop" },
    };
    body.innerHTML = models.map((model) => {
      const status = statusMap[model.status] || statusMap.stop;
      const vramPercent = Math.max(0, Math.min(100, Number(model.vram_percent) || 0));
      const vramUsed = Number(model.vram_used_mb) || 0;
      const vramTotal = Number(model.vram_total_mb) || 0;
      const hasVram = vramTotal > 0;
      const vramTitle = model.vram_detail || "引擎进程显存";
      const engineId = String(model.config_id || "");
      const selected = engineId && engineId === selectedEngineId;
      const selectable = engineId
        ? ` data-engine-id="${escapeHtml(engineId)}" role="button" tabindex="0" aria-pressed="${selected}" title="查看该模型的引擎实时统计"`
        : "";
      return `<div class="model-list-item${selected ? " is-selected" : ""}"${selectable}>
        <div class="model-list-item-main">
          <div class="model-list-item-text">
            <span class="model-list-name">${escapeHtml(model.name)}</span>
          </div>
          <span class="model-list-status ${status.className}">${status.label}</span>
        </div>
        <div class="model-list-item-vram">
          <div class="model-list-vram-bar-wrap">
            <div class="model-list-vram-bar" style="width:${vramPercent}%"></div>
          </div>
          <span class="model-list-vram-text" title="${escapeHtml(vramTitle)}">${hasVram ? `显存 ${formatBytes(vramUsed * 1024 * 1024)} / ${formatBytes(vramTotal * 1024 * 1024)}` : "显存 —"}</span>
          ${vramSrcTag(model)}
          <span class="model-list-vram-percent">${hasVram ? `${vramPercent.toFixed(1)}%` : "—"}</span>
        </div>
      </div>`;
    }).join("");
  }

  function setVllmCardCollapsed(collapsed) {
    const card = $("vllm-stats-card");
    const chart = $("vllm-rate-chart");
    card?.classList.toggle("is-collapsed", collapsed);
    if (chart) chart.style.display = collapsed ? "none" : "";
    if (!collapsed && vllmRateChart) window.ChartResilience?.kick();
  }

  async function refreshEngineStats() {
    if (engineInFlight) return;
    engineInFlight = true;
    try {
      let engines = [];
      try {
        const payload = await api("/api/realtime/engine-status");
        engines = payload.data?.engines || [];
      } catch (_) {
        engines = [];
      }
      const grid = $("vllm-stats-grid");
      const subtitle = $("vllm-stats-subtitle");
      initVllmRateChart();
      if (!grid) return;
      if (!engines.length) {
        renderEngineSwitcher([], "");
        if (subtitle) subtitle.textContent = "无运行中的推理引擎";
        grid.innerHTML = '<div class="model-list-empty">暂无运行中的推理引擎</div>';
        setVllmCardCollapsed(true);
        return;
      }
      setVllmCardCollapsed(false);
      let active = engines.find(
        (item) => String(item.config_id || "") === selectedEngineId,
      );
      if (!active) {
        active = engines.find((item) => item.healthy && item.reachable)
          || engines.find((item) => item.reachable)
          || engines[0];
        selectedEngineId = String(active.config_id || "");
        if (selectedEngineId) sessionStorage.setItem(ENGINE_SELECT_KEY, selectedEngineId);
        vllmRateHistory = rateHistoryFor(selectedEngineId);
      }
      renderEngineSwitcher(engines, active.config_id);
      const activeStatus = active.healthy && active.reachable
        ? "运行中"
        : active.reachable ? "异常" : "已停止";
      if (subtitle) {
        subtitle.textContent = `${activeStatus} · 引擎 ${active.engine || "-"} · 端口 ${active.port || "-"} · 每 ${ENGINE_REFRESH_INTERVAL / 1000}s 刷新`;
      }
      const activeId = String(active.config_id || "");
      const prefillComputed = computePrefillRate(activeId, active.prompt_tokens);
      const genComputed = computeTokenRate(activeId, "gen", active.completion_tokens);
      const prefillRate = active.prefill_throughput != null ? active.prefill_throughput : prefillComputed;
      const genRate = active.gen_throughput != null ? active.gen_throughput : genComputed;
      await syncServerRateHistory(active);
      await syncServerRateHistory(active, true);
      initVllmRateChart();
      updateVllmRateChart(activeId, prefillRate, genRate);
      const kvPercent = active.kv_pool_usage ?? active.kv_cache_usage;
      const kvTokens = active.kv_cache_tokens;
      const kvValue = kvPercent != null
        ? fmtPercent(kvPercent)
        : kvTokens != null ? `${fmtCount(kvTokens)} tok` : "—";
      const splash = active.source === "splash";
      const kvSub = splash
        ? "KV 活跃 / 已分配"
        : active.kv_pool_usage != null
          ? "KV 池水位（空闲含残留）"
          : kvPercent == null && kvTokens != null
            ? "已缓存 KV tokens（SSD 前缀缓存）"
            : "引擎 KV 池占用率";
      const items = [
        ["预填充速率", fmtRate(prefillRate), "#1d4ed8", "预填充期间吞吐"],
        ["生成速率", fmtRate(genRate), "#dc2626", "decode tokens/s"],
        ["实时并发", String(active.running_requests ?? 0), "#0e7490", "当前并发请求"],
        ["请求数", fmtCount(active.request_count), "#1d4ed8", splash ? "已完成请求累计" : "成功请求累计"],
        ["生成 token", fmtCount(active.completion_tokens), "#047857", "输出累计"],
        [
          splash ? "生成中请求" : "生成中 token",
          fmtCount(active.generation_tokens_running ?? 0),
          "#15803d",
          splash ? "当前解码请求" : "当前生成中",
        ],
        ["输入 token", fmtCount(active.prompt_tokens), "#b45309", "prompt 累计"],
        ["总 token", fmtCount(active.total_tokens), "#6d28d9", "输入 + 输出"],
        ["首 token 平均", fmtSeconds(active.ttft_avg), "#be123c", "TTFT avg (累计)"],
        ["首 token p95", fmtSeconds(active.ttft_p95), "#be123c", "TTFT p95 (累计)"],
        ["prefill 平均", fmtSeconds(active.prefill_avg), "#c2410c", "prefill 每请求耗时"],
        ["缓存命中率", fmtPercent(active.cache_hit_rate), "#0f766e", "prefix cache 累计"],
        ["KV 缓存占用", kvValue, "#6d28d9", kvSub],
        ["排队请求", String(active.waiting_requests ?? 0), "var(--text-secondary)", "当前排队请求"],
      ];
      layoutStatGrid(grid, items.length);
      grid.innerHTML = items.map(([label, value, color, sub]) => `<div class="usage-stat-item">
        <div class="usage-stat-label">${label}</div>
        <div class="usage-stat-value" style="color:${color}">${value}</div>
        <div class="usage-stat-sub">${sub}</div>
      </div>`).join("");
    } finally {
      engineInFlight = false;
    }
  }

  function gaugeOption(key) {
    let config;
    if (/^gpu\d+$/.test(key)) {
      const index = parseInt(key.replace("gpu", ""), 10) % GPU_COLORS.length;
      config = { color: GPU_COLORS[index], subColor: GPU_SUBCOLORS[index] };
    } else {
      config = GAUGE_CONFIG[key];
    }
    return {
      animation: false,
      animationDurationUpdate: 0,
      series: [{
        type: "gauge",
        startAngle: 90,
        endAngle: -270,
        radius: "92%",
        pointer: { show: false },
        progress: { show: true, roundCap: true, itemStyle: { color: config.color } },
        axisLine: { lineStyle: { width: 9, color: [[1, config.subColor]] } },
        max: 100,
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        detail: {
          fontSize: 12, fontWeight: "bold", color: config.color,
          formatter: "{value}%", offsetCenter: [0, 0],
        },
        data: [{ value: 0 }],
      }],
    };
  }

  function gaugeTooltipHtml(key, nodeKey) {
    const node = nodeCharts[nodeKey]?.snap;
    if (!node) return "";
    const isGpu = /^gpu\d+$/.test(key);
    const number = (value) => (value == null || !Number.isFinite(Number(value)) ? null : Number(value));
    const gib = (value) => formatBytes(value * 1024 ** 3);
    const mib = (value) => formatBytes(value * 1024 ** 2);
    const rows = [];
    const line = (label, value) => {
      if (value == null || value === "") return;
      rows.push(`<div style="display:flex;justify-content:space-between;gap:14px;font-size:12px;line-height:18px">
        <span style="color:var(--text-secondary)">${label}</span>
        <span style="font-weight:600;color:var(--text-primary)">${value}</span></div>`);
    };
    const capacityLines = (used, total, formatter) => {
      if (used != null) line("占用量", formatter(used));
      if (used != null && total != null) line("剩余量", formatter(Math.max(0, total - used)));
      if (total != null) line("总量", formatter(total));
    };
    let title = key;
    let color = "#0f172a";
    let percent = null;
    if (key === "cpu") {
      title = "CPU";
      color = GAUGE_CONFIG.cpu.color;
      percent = number(node.cpu_percent);
      const load = Array.isArray(node.load_avg) ? node.load_avg.filter((value) => number(value) != null) : [];
      if (load.length) line("平均负载", load.map((value) => Number(value).toFixed(2)).join(" / "));
      const freq = number(node.cpu_freq_mhz);
      const limit = number(node.cpu_freq_limit_mhz != null ? node.cpu_freq_limit_mhz : node.cpu_freq_max_mhz);
      if (freq != null) line("主频", limit != null ? `${freq.toFixed(0)} / ${limit.toFixed(0)} MHz` : `${freq.toFixed(0)} MHz`);
    } else if (key === "mem") {
      const uma = isUmaNode(node);
      title = uma ? "内存/显存" : "内存";
      color = GAUGE_CONFIG.mem.color;
      percent = number(node.memory_percent);
      capacityLines(number(node.memory_used_gb), number(node.memory_total_gb), gib);
      if (uma) line("统一内存", "显存与内存同池");
    } else if (key === "vram") {
      title = "显存";
      color = GAUGE_CONFIG.vram.color;
      percent = number(node.vram_percent);
      capacityLines(number(node.vram_used_mb), number(node.vram_total_mb), mib);
    } else if (key === "disk") {
      title = "磁盘";
      color = GAUGE_CONFIG.disk.color;
      percent = number(node.disk_percent);
      capacityLines(number(node.disk_used_gb), number(node.disk_total_gb), gib);
    } else if (isGpu) {
      const index = parseInt(key.replace("gpu", ""), 10);
      title = `${accelTerm}${index}`;
      color = GPU_COLORS[index % GPU_COLORS.length];
      const cards = gpuCards(node);
      const card = cards.find((item) => item.index === index);
      percent = gpuCardVal(node, card, "gpu_util", cards.length);
      const used = gpuCardVal(node, card, "used", cards.length);
      const total = gpuCardVal(node, card, "total", cards.length);
      capacityLines(used, total, mib);
      if (isUmaNode(node) && cards.length === 1) line("统一内存", "显存与内存同池");
      const temperature = gpuCardVal(node, card, "temp", cards.length);
      if (temperature != null) line("温度", `${temperature.toFixed(0)}°C`);
      const power = gpuCardVal(node, card, "power_w", cards.length);
      if (power != null) line("功耗", `${power.toFixed(0)}W`);
      if (card && card.missing) line("明细", "该卡未上报明细");
    } else {
      return "";
    }
    if (!rows.length && percent == null) return "";
    return `<div style="font-size:12px;font-weight:700;color:${color};margin-bottom:3px">${title}${percent == null ? "" : ` ${percent.toFixed(1)}%`}</div>${rows.join("")}`;
  }

  function gaugeTipElement() {
    if (!_gaugeTipEl || !document.body.contains(_gaugeTipEl)) {
      _gaugeTipEl = document.createElement("div");
      _gaugeTipEl.className = "nd-gauge-tip";
      document.body.appendChild(_gaugeTipEl);
    }
    return _gaugeTipEl;
  }

  function showGaugeTip(event, key, nodeKey) {
    const html = gaugeTooltipHtml(key, nodeKey);
    if (!html) return;
    const tip = gaugeTipElement();
    tip.innerHTML = html;
    tip.style.display = "block";
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    let x = event.clientX + 12;
    let y = event.clientY + 14;
    if (x + width > window.innerWidth - 6) x = Math.max(6, event.clientX - width - 12);
    if (y + height > window.innerHeight - 6) y = Math.max(6, event.clientY - height - 14);
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }

  function hideGaugeTip() {
    if (_gaugeTipEl) _gaugeTipEl.style.display = "none";
  }

  function bindGaugeTip(dom, key, nodeKey) {
    if (dom.__tipBound) return;
    dom.__tipBound = 1;
    dom.addEventListener("mousemove", (event) => showGaugeTip(event, key, nodeKey));
    dom.addEventListener("click", (event) => showGaugeTip(event, key, nodeKey));
    dom.addEventListener("mouseleave", hideGaugeTip);
  }

  function trendBaseOption(gpuCount = 0, uma = false) {
    const now = Math.floor(Date.now() / 1000);
    const gpuSeries = Array.from({ length: gpuCount }, (_, index) => ({
      name: `${accelTerm}${index}`,
      type: "line", smooth: true, showSymbol: false,
      itemStyle: { color: GPU_COLORS[index % GPU_COLORS.length] },
      lineStyle: { width: 2, color: GPU_COLORS[index % GPU_COLORS.length] },
      areaStyle: { color: "rgba(59,130,246,.06)" },
      data: [],
    }));
    const gpuTempSeries = Array.from({ length: gpuCount }, (_, index) => ({
      name: `${accelTerm}${index}℃`,
      type: "line", smooth: true, showSymbol: false, yAxisIndex: 1,
      itemStyle: { color: GPU_COLORS[index % GPU_COLORS.length] },
      lineStyle: { width: 2, color: GPU_COLORS[index % GPU_COLORS.length], type: "dashed" },
      data: [],
    }));
    const allSeries = [
      {
        name: "CPU", type: "line", smooth: true, showSymbol: false,
        itemStyle: { color: "#ef4444" }, lineStyle: { width: 2, color: "#ef4444" },
        areaStyle: { color: "rgba(239,68,68,.06)" }, data: [],
      },
      ...gpuSeries,
      {
        name: "内存", type: "line", smooth: true, showSymbol: false,
        itemStyle: { color: "#10b981" }, lineStyle: { width: 2, color: "#10b981" },
        areaStyle: { color: "rgba(16,185,129,.06)" }, data: [],
      },
      ...(!uma ? [{
        name: "显存", type: "line", smooth: true, showSymbol: false,
        itemStyle: { color: "#f59e0b" }, lineStyle: { width: 2, color: "#f59e0b" },
        areaStyle: { color: "rgba(245,158,11,.06)" }, data: [],
      }] : []),
      ...gpuTempSeries,
      {
        name: `${accelTerm}功耗`, type: "line", smooth: true, showSymbol: false, yAxisIndex: 1,
        itemStyle: { color: "#ec4899" }, lineStyle: { width: 2, color: "#ec4899" },
        areaStyle: { color: "rgba(236,72,153,.05)" }, data: [],
      },
    ];
    return {
      animation: false,
      animationDurationUpdate: 0,
      legend: {
        data: allSeries.map((item) => item.name), top: 0,
        textStyle: { color: "#64748b", fontSize: 10.5 },
        itemWidth: 11, itemHeight: 7, itemGap: 6, padding: 0,
      },
      tooltip: {
        trigger: "axis",
        formatter: (params) => {
          const time = new Date(params[0].axisValue * 1000);
          let html = `<div style="font-size:12px;margin-bottom:4px">${time.toLocaleTimeString("zh-CN")}</div>`;
          params.forEach((item) => {
            const value = Array.isArray(item.value) ? item.value[1] : item.value;
            const numeric = Number(value);
            const temperature = item.seriesName.includes("℃");
            const power = item.seriesName.includes("功耗");
            const unit = temperature ? "°C" : power ? "W" : "%";
            const text = Number.isFinite(numeric)
              ? (temperature || power ? numeric.toFixed(0) : numeric.toFixed(1))
              : "-";
            html += `<div style="display:flex;align-items:center;gap:6px;font-size:12px">
              <span style="width:12px;height:3px;border-radius:2px;background:${item.color};flex:0 0 auto"></span>
              <span>${item.seriesName}:</span><span style="font-weight:600">${text}${unit}</span></div>`;
          });
          return html;
        },
      },
      grid: { top: 36, right: 48, bottom: 24, left: 40 },
      xAxis: {
        type: "value",
        min: now - TREND_WINDOW_SECONDS,
        max: now,
        splitNumber: 3,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: chartGridColor() } },
        axisLabel: {
          formatter: (value) => {
            const date = new Date(value * 1000);
            return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
          },
          color: "#94a3b8", fontSize: 10.5,
          interval: 5 * 60 * 1000, hideOverlap: true,
        },
      },
      yAxis: [
        {
          type: "value", min: 0, max: 100,
          splitLine: { lineStyle: { color: chartGridColor() } },
          axisLabel: { formatter: "{value}%", color: "#94a3b8", fontSize: 10.5 },
        },
        {
          type: "value", min: 0, splitLine: { show: false },
          axisLabel: { formatter: "{value}", color: "#94a3b8", fontSize: 10.5 },
        },
      ],
      series: allSeries,
    };
  }

  function ensureNodeChartInstances(nodes) {
    if (typeof echarts === "undefined") return;
    nodes.forEach((node) => {
      const key = node.ip || node.fetch_ip;
      if (!key) return;
      const gauges = {};
      [...nodeGaugeKeys(node), ...nodeGpuKeys(node)].forEach((gaugeKey) => {
        const dom = document.getElementById(`nd-gauge-${gaugeKey}-${key}`);
        if (!dom) return;
        let instance = echarts.getInstanceByDom(dom);
        if (!instance) {
          instance = echarts.init(dom);
          instance.setOption(gaugeOption(gaugeKey));
          bindGaugeTip(dom, gaugeKey, key);
        }
        gauges[gaugeKey] = instance;
      });
      let trend = null;
      const trendDom = document.getElementById(`nd-trend-${key}`);
      if (trendDom) {
        trend = echarts.getInstanceByDom(trendDom);
        if (!trend) {
          trend = echarts.init(trendDom);
          trend.setOption(trendBaseOption(nodeGpuKeys(node).length, isUmaNode(node)));
          lastTrendFetchAt = 0;
        }
      }
      nodeCharts[key] = { gauges, trend, snap: node };
      if (trend && trendHistoryCache[key]) applyNodeTrend(key, trendHistoryCache[key]);
    });
    window.ChartResilience?.kick();
  }

  function nodeSummaryHtml(node) {
    const temperatures = node.temperatures || {};
    const acpi = temperatures.acpi || [];
    const cpuTemp = acpi.length ? acpi[acpi.length - 1].temp : null;
    const parts = [];
    if (node.system_power_w != null) {
      const source = node.system_power_source ? `（${escapeHtml(node.system_power_source)}）` : "";
      const value = Number(node.system_power_w);
      parts.push(`<span class="nd-sum-item" title="整机实测功耗${source}">
        <span class="nd-sum-label">整机功耗</span>
        <span class="nd-sum-power">${Number.isFinite(value) ? value.toFixed(0) : "-"}W</span></span>`);
    }
    if (cpuTemp != null) {
      parts.push(`<span class="nd-sum-item"><span class="nd-sum-label">CPU</span>
        <span class="nd-sum-temp">${Number(cpuTemp).toFixed(0)}°C</span></span>`);
    }
    const cards = gpuCards(node);
    if (cards.length === 1) {
      const card = cards[0];
      const uma = isUmaNode(node);
      const util = gpuCardVal(node, card, "gpu_util", 1);
      const temp = gpuCardVal(node, card, "temp", 1);
      const power = gpuCardVal(node, card, "power_w", 1);
      const used = gpuCardVal(node, card, "used", 1);
      const total = gpuCardVal(node, card, "total", 1);
      const memoryOk = used != null && total != null && total > 0;
      parts.push(`<span class="nd-sum-item">
        <span class="nd-sum-label">${accelTerm}${card.index}</span>
        <span class="nd-gpu-util">${util != null ? `${util.toFixed(0)}%` : "-"}</span>
        <span class="nd-gpu-temp">${temp != null ? `${temp.toFixed(0)}°C` : "-"}</span>
        ${power != null ? `<span class="nd-sum-power" title="${accelTerm} 实测功耗">${power.toFixed(0)}W</span>` : ""}
        ${memoryOk ? `<span class="nd-gpu-mem"${uma ? ' title="统一内存（显存与内存同池）"' : ""}>${formatBytes(used * 1024 * 1024)} / ${formatBytes(total * 1024 * 1024)}</span>` : ""}
      </span>`);
    }
    return parts.length ? `<div class="nd-node-summary">${parts.join("")}</div>` : "";
  }

  function nodeDetailRowsHtml(node) {
    const cards = gpuCards(node);
    if (cards.length <= 1) return "";
    return cards.map((card) => {
      const util = gpuCardVal(node, card, "gpu_util", cards.length);
      const temp = gpuCardVal(node, card, "temp", cards.length);
      const power = gpuCardVal(node, card, "power_w", cards.length);
      const used = gpuCardVal(node, card, "used", cards.length);
      const total = gpuCardVal(node, card, "total", cards.length);
      const memoryOk = used != null && total != null && total > 0;
      return `<div class="nd-gpu-item"${card.missing ? ' title="该卡未上报明细"' : ""}>
        <div class="nd-gpu-line">
          <span class="nd-gpu-name">${accelTerm}${card.index}</span>
          <span class="nd-gpu-util">${util != null ? `${util.toFixed(0)}%` : "-"}</span>
          <span class="nd-gpu-temp">${temp != null ? `${temp.toFixed(0)}°C` : "-"}</span>
        </div>
        <div class="nd-gpu-line">
          ${memoryOk ? `<span class="nd-gpu-mem">${formatBytes(used * 1024 * 1024)} / ${formatBytes(total * 1024 * 1024)}</span>` : ""}
          ${power != null ? `<span class="nd-gpu-power" title="${accelTerm} 实测功耗" style="color:#ec4899;font-weight:600">${power.toFixed(0)}W</span>` : ""}
        </div>
      </div>`;
    }).join("");
  }

  function nodeDetailHtml(node) {
    const rows = nodeDetailRowsHtml(node);
    const gpu = rows ? `<div class="nd-gpu-details">${rows}</div>` : "";
    const cards = gpuCards(node);
    const key = nodePlatformKey(node);
    const expected = key === "x86" || key === "gb10" || key === "ascend" || !!node.gpu_name;
    const degraded = !cards.length && expected;
    const hint = degraded ? `<div class="nd-gpu-empty">${accelTerm} 数据暂不可用（节点采集降级，稍后自动恢复）</div>` : "";
    const inner = `${nodeSummaryHtml(node)}${gpu}${hint}`;
    return inner ? `<div class="nd-info">${inner}</div>` : "";
  }

  function renderNodeDetailGrid(nodes) {
    const grid = $("node-detail-grid");
    const subtitle = $("node-status-subtitle");
    if (!grid) return;
    if (!nodes || !nodes.length) {
      grid.innerHTML = '<div class="model-list-empty">暂无节点数据</div>';
      if (subtitle) subtitle.textContent = "";
      nodeGridSig = "";
      grid.style.gridTemplateColumns = "";
      return;
    }
    const enabledNodes = nodes.filter((node) => node.enabled !== false);
    const disabledCount = nodes.length - enabledNodes.length;
    const onlineCount = enabledNodes.filter((node) => node.online).length;
    if (subtitle) {
      subtitle.textContent = `${onlineCount}/${enabledNodes.length} 在线${disabledCount ? ` · ${disabledCount} 台停用` : ""} · 30s 滑动平均`;
    }
    const signature = nodes.map((node) => [
      node.ip || node.fetch_ip,
      node.enabled === false ? 0 : 1,
      node.online ? 1 : 0,
      gpuCards(node).length,
      isUmaNode(node) ? "uma" : "discrete",
      nodePlatformKey(node),
    ].join("#")).sort().join("|");
    const rebuilt = signature !== nodeGridSig;
    if (rebuilt) {
      Object.values(nodeCharts).forEach((chart) => {
        if (chart.gauges) Object.values(chart.gauges).forEach((instance) => instance?.dispose());
        chart.trend?.dispose();
      });
      nodeCharts = {};
      nodeGridSig = signature;
      lastTrendFetchAt = 0;
    }
    if (rebuilt) {
      grid.innerHTML = nodes.map((node) => {
        const key = node.ip || node.fetch_ip;
        const head = !!node.is_head;
        const platform = nodePlatformBadge(node);
        const gauges = [...nodeGaugeKeys(node), ...nodeGpuKeys(node)].map((gaugeKey) => {
          const isGpu = /^gpu\d+$/.test(gaugeKey);
          const index = isGpu ? parseInt(gaugeKey.replace("gpu", ""), 10) : -1;
          const label = isGpu
            ? `${accelTerm}${index}`
            : (gaugeKey === "mem" && isUmaNode(node)) ? "内存/显存" : GAUGE_CONFIG[gaugeKey].label;
          return `<div class="nd-gauge-wrap">
            <div class="nd-gauge" id="nd-gauge-${gaugeKey}-${key}"></div>
            <div class="nd-gauge-label">${label}</div>
          </div>`;
        }).join("");
        const disabled = node.enabled === false;
        return `<div class="node-detail-card ${node.online ? "" : "offline"}${disabled ? " disabled" : ""} ${isUmaNode(node) ? "is-uma" : "is-discrete"}" data-node="${escapeHtml(key)}">
          <div class="node-detail-head">
            <span class="node-name">${escapeHtml(node.hostname || node.ip || "node")}</span>
            <span class="node-role ${head ? "head" : "worker"}">${head ? "Head" : "Worker"}</span>
            ${platform ? `<span class="node-plat" title="${escapeHtml(platform.tip)}">${platform.short}</span>` : ""}
            <span class="node-online ${node.online ? "" : "off"}">${disabled ? "○ 停用" : node.online ? "● 在线" : "○ 离线"}</span>
          </div>
          <div class="nd-gauges">${gauges}</div>
          <div class="nd-node-metrics">${nodeDetailHtml(node)}</div>
          <div class="nd-trend" id="nd-trend-${key}"></div>
        </div>`;
      }).join("");
    }
    layoutNodeGrid(nodes.length);
    ensureNodeChartInstances(nodes);
  }

  function updateNodeGauges(nodes) {
    nodes.forEach((node) => {
      const key = node.ip || node.fetch_ip;
      const chart = nodeCharts[key];
      if (!chart || !chart.gauges) return;
      chart.snap = node;
      const cards = gpuCards(node);
      const values = {
        cpu: node.cpu_percent || 0,
        mem: node.memory_percent || 0,
        vram: node.vram_percent || 0,
        disk: node.disk_percent || 0,
      };
      nodeGpuKeys(node).forEach((gaugeKey) => {
        const index = parseInt(gaugeKey.replace("gpu", ""), 10);
        const card = cards.find((item) => item.index === index);
        values[gaugeKey] = gpuCardVal(node, card, "gpu_util", cards.length) ?? 0;
      });
      Object.keys(chart.gauges).forEach((gaugeKey) => {
        const instance = chart.gauges[gaugeKey];
        if (!instance) return;
        const value = values[gaugeKey] != null ? values[gaugeKey] : 0;
        instance.setOption({ series: [{ data: [{ value: Math.max(0, Math.min(100, value)) }] }] });
      });
      const card = document.querySelector(`.node-detail-card[data-node="${CSS.escape(key)}"]`);
      const box = card?.querySelector(".nd-node-metrics");
      if (box) box.innerHTML = nodeDetailHtml(node);
    });
  }

  function smoothTrendVals(values) {
    const output = new Array(values.length);
    const windowValues = [];
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index];
      if (value == null || !Number.isFinite(Number(value))) {
        windowValues.length = 0;
        output[index] = value;
        continue;
      }
      windowValues.push(Number(value));
      if (windowValues.length > trendSmoothWindow) windowValues.shift();
      output[index] = +(windowValues.reduce((sum, item) => sum + item, 0) / windowValues.length).toFixed(2);
    }
    return output;
  }

  function applyNodeTrend(key, history) {
    const chart = nodeCharts[key];
    if (!chart || !chart.trend) return;
    const timestamps = history.map((item) => item.timestamp);
    const maxTime = Math.floor(Date.now() / 1000);
    const minTime = maxTime - TREND_WINDOW_SECONDS;
    const gpuCount = Object.keys(chart.gauges).filter((gaugeKey) => /^gpu\d+$/.test(gaugeKey)).length;
    const cpuValues = smoothTrendVals(history.map((item) => item.cpu_percent ?? 0));
    const memValues = smoothTrendVals(history.map((item) => item.memory_percent ?? 0));
    const vramValues = smoothTrendVals(history.map((item) => item.vram_percent ?? 0));
    const utilByGpu = Array.from({ length: gpuCount }, (_, index) =>
      smoothTrendVals(history.map((item) => (
        item.gpu_utils && item.gpu_utils[index] != null ? item.gpu_utils[index] : (item.gpu_percent ?? 0)
      ))));
    const tempByGpu = Array.from({ length: gpuCount }, (_, index) =>
      history.map((item) => (item.gpu_temperatures && item.gpu_temperatures[index] != null
        ? item.gpu_temperatures[index]
        : null)));
    const powerValues = history.map((item) => (item.gpu_power_w != null ? item.gpu_power_w : null));
    const pairs = (values) => values.map((value, index) => [timestamps[index], value]);
    const uma = isUmaNode(chart.snap);
    chart.trend.setOption({
      xAxis: { min: minTime, max: axisRight(maxTime, timestamps) },
      series: [
        { data: pairs(cpuValues) },
        ...utilByGpu.map((values) => ({ data: pairs(values) })),
        { data: pairs(memValues) },
        ...(!uma ? [{ data: pairs(vramValues) }] : []),
        ...tempByGpu.map((values) => ({ data: pairs(values) })),
        { data: pairs(powerValues) },
      ],
    });
  }

  async function refreshData() {
    if (refreshInFlight) return;
    refreshInFlight = true;
    try {
      await Promise.allSettled([
        loadClusterStats(),
        (async () => {
          try {
            const payload = await api("/api/realtime/nodes");
            if (!Array.isArray(payload.data)) return;
            currentNodes = payload.data;
            setAccelTerm(currentNodes);
            renderNodeDetailGrid(currentNodes);
            updateNodeGauges(currentNodes);
            const now = Date.now();
            if (now - lastTrendFetchAt < TREND_FETCH_INTERVAL) return;
            lastTrendFetchAt = now;
            await Promise.allSettled(currentNodes.map(async (node) => {
              const key = node.ip || node.fetch_ip;
              try {
                const history = await api(`/api/realtime/nodes/history?node=${encodeURIComponent(key)}`);
                if (!Array.isArray(history.data)) return;
                trendHistoryCache[key] = history.data;
                applyNodeTrend(key, history.data);
              } catch (_) { /* 静默失败 */ }
            }));
          } catch (_) {
            if (!currentNodes.length) renderNodeDetailGrid([]);
          }
        })(),
        (async () => {
          try {
            const payload = await api("/api/realtime/running-models");
            if (Array.isArray(payload.data)) {
              currentModels = payload.data;
              renderModelList(currentModels);
            }
          } catch (_) { /* 静默失败 */ }
        })(),
        refreshEngineStats().catch(() => {}),
      ]);
    } finally {
      refreshInFlight = false;
    }
  }

  async function engineLoop() {
    if (!running || document.hidden) return;
    try {
      await refreshEngineStats();
    } catch (_) { /* 定时器继续 */ }
  }

  function start() {
    stop();
    running = true;
    vllmRateHistory = rateHistoryFor(selectedEngineId);
    initVllmRateChart();
    const loop = async () => {
      if (!running) return;
      const started = Date.now();
      if (!document.hidden) {
        try {
          await refreshData();
        } catch (_) { /* 定时器继续 */ }
      }
      if (!running) return;
      refreshTimer = setTimeout(loop, Math.max(0, REFRESH_INTERVAL - (Date.now() - started)));
    };
    refreshTimer = setTimeout(loop, 0);
    const engineTick = async () => {
      if (!running) return;
      const started = Date.now();
      await engineLoop();
      if (!running) return;
      engineTimer = setTimeout(engineTick, Math.max(0, ENGINE_REFRESH_INTERVAL - (Date.now() - started)));
    };
    engineTimer = setTimeout(engineTick, ENGINE_REFRESH_INTERVAL);
    window.addEventListener("resize", relayout);
    window.addEventListener("layoutchange", relayout);
  }

  function stop() {
    running = false;
    if (refreshTimer) clearTimeout(refreshTimer);
    if (engineTimer) clearTimeout(engineTimer);
    refreshTimer = null;
    engineTimer = null;
    window.removeEventListener("resize", relayout);
    window.removeEventListener("layoutchange", relayout);
  }

  function relayout() {
    layoutNodeGrid(currentNodes.length);
    const grid = $("vllm-stats-grid");
    if (grid) layoutStatGrid(grid, grid.children.length);
    window.ChartResilience?.kick();
  }

  async function refresh() {
    lastTrendFetchAt = 0;
    await refreshData();
  }

  bindEngineSelection();
  window.Realtime = { start, stop, refresh, relayout };
})();
