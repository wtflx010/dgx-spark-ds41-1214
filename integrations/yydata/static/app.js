import { $, FocusTrap, debounce, createApi, createToast, createConfirm, copyText, escapeHtml } from "./js/core.js?v=984d3b60e805";

(() => {
  "use strict";

  const staticBuild = document.querySelector('meta[name="static-build"]')?.content || "";
  const OVERVIEW_REFRESH_INTERVAL = 5000;
  const MODEL_REFRESH_INTERVAL = 10000;
  if (staticBuild) {
    setInterval(async () => {
      if (document.hidden || document.querySelector("dialog[open]")) return;
      try {
        const html = await fetch("/", { cache: "no-store" }).then((response) => response.text());
        const next = html.match(/name="static-build" content="([^"]+)"/)?.[1];
        if (next && next !== staticBuild) location.reload();
      } catch (_) { /* 下次再试 */ }
    }, 60_000);
  }
  const currentView = () => location.hash.replace("#", "") || "overview";
  const token = new URLSearchParams(location.search).get("token") || localStorage.getItem("smallmodelsToken") || "";
  if (token) localStorage.setItem("smallmodelsToken", token);

  const palette = ["#2563eb", "#10b981", "#f59e0b", "#8b5cf6", "#06b6d4", "#ef4444", "#64748b"];
  const labels = {
    online: "在线", degraded: "异常", offline: "离线", unknown: "等待数据", disabled: "已停用",
    busy: "推理中", idle: "空闲", loaded: "已加载", unloaded: "未加载",
  };
  const kindLabels = { tts: "TTS", image: "生图", svg: "SVG", ocr: "OCR", music: "音乐", asr: "ASR", model: "模型权重", other: "其他" };
  const kindAbbr = { tts: "T", image: "图", svg: "S", ocr: "O", music: "M", asr: "A", model: "权", other: "·" };
  const detailKindLabels = { tts: "语音合成", image: "图像生成", svg: "矢量图", ocr: "文字识别", music: "音乐", asr: "语音识别", model: "模型权重", other: "其他" };
  const chartMetrics = {
    latency: { key: "avg_latency_ms", unit: "ms" },
    cpu: { key: "avg_cpu_pct", unit: "%" },
    rss: { key: "rss_max", unit: "MB" },
    calls: { key: "calls", unit: "次" },
  };

  const storeMeta = {
    "qwen4-35b-a3b": {
      engineId: "omlx-local", engine: "Splash / MLX", type: "文本 / 多模态",
      resource: "33 GB 权重 · 重型", tags: ["文本", "多模态", "MoE"],
      logo: "qwen", featured: true, panel: "inference", component: true,
      modelId: "local/Qwen4-35B-A3B-oQ6e-mtp",
    },
    "qwen-image": {
      engineId: "drawthings", engine: "Draw Things", type: "图像生成",
      resource: "6.7 GB 权重", tags: ["文生图", "Qwen Image", "Draw Things"], component: true,
      logo: "qwen-image", panel: "image",
    },
    "whisper-large-v3-mlx": {
      engineId: "whisper", engine: "Whisper / MLX", type: "语音识别权重",
      resource: "3.1 GB 权重", tags: ["ASR", "Whisper", "MLX"], component: true,
      logo: "whisper", panel: "tts",
    },
    "local-image": {
      engineId: "drawthings", engine: "Draw Things", type: "图像生成",
      resource: "约 16 GB 内存", tags: ["文生图", "本地推理", "Draw Things"],
      logo: "drawthings", featured: true, panel: "image",
    },
    "local-tts": {
      engineId: "indextts", engine: "IndexTTS 2.5", type: "语音合成",
      resource: "约 16 GB 内存", tags: ["TTS", "声音克隆"],
      logo: "indextts", featured: true, panel: "tts",
    },
    "local-svg": {
      engineId: "localsvg", engine: "Unlimited SVG", type: "矢量生成",
      resource: "约 4 GB 内存", tags: ["SVG", "矢量化"],
      logo: "unlimitedsvg", featured: true, panel: "svg",
    },
    "local-ocr": {
      engineId: "localocr", engine: "本地 OCR", type: "文字识别",
      resource: "约 2 GB 内存", tags: ["OCR", "图片理解"], logo: "ocr", panel: "ocr",
    },
    "local-whisper": {
      engineId: "whisper", engine: "Whisper ASR", type: "语音识别",
      resource: "约 1 GB 内存", tags: ["ASR", "转写"], logo: "whisper", panel: "tts",
    },
    "ace-step": {
      engineId: "acestep", engine: "ACE-Step", type: "音乐生成",
      resource: "约 8 GB 内存", tags: ["音乐", "扩散"], logo: "acestep", panel: "tts",
    },
    "local-woosh": {
      engineId: "woosh", engine: "Woosh SFX", type: "音效生成",
      resource: "约 1 GB 内存", tags: ["音效", "SFX"], logo: "woosh", panel: "tts",
    },
  };

  function storeMetaFor(item) {
    if (item.engine?.name) {
      const engineLogo = {
        "Draw Things": "drawthings",
        "Whisper": "whisper",
        "Whisper ASR": "whisper",
        "IndexTTS 2.5": "indextts",
        "Unlimited SVG": "unlimitedsvg",
        "本地 OCR": "ocr",
        "ACE-Step": "acestep",
        "Woosh SFX": "woosh",
      }[item.engine.name];
      return {
        engineId: item.engine.id,
        engine: item.engine.name,
        type: "引擎模型",
        resource: "引擎托管",
        tags: ["推理", "引擎托管"],
        logo: engineLogo || "qwen",
        component: true,
        panel: "inference",
        modelId: item.inference?.model_id || "",
      };
    }
    return storeMeta[item.id] || {
      engineId: item.kind === "model" ? "component" : item.kind,
      engine: item.kind === "model" ? "本地权重" : "本机服务",
      type: kindLabels[item.kind] || item.kind,
      resource: "—",
      tags: [kindLabels[item.kind] || item.kind],
      component: item.kind === "model",
      panel: "inference",
      logo: null,
    };
  }

  let services = [];
  let storeModels = [];
  const storeModelJobs = new Map();
  let storeModelTimer = null;
  let storeRenderKey = "";
  let histories = {};
  let events = [];
  let auditRows = [];
  let alerts = [];
  let jobs = [];
  const probeStates = {};
  const controlStates = {};
  let controlSettings = null;
  let voicesLoaded = false;
  let filter = "all";
  let serviceQuery = "";
  let eventService = "all";
  let jobState = "all";
  let selected = null;
  let timer = null;
  let modelTimer = null;
  let historyTimer = null;
  let eventTimer = null;
  let jobTimer = null;
  let alertTimer = null;
  let installTimer = null;
  const pageLimits = { events: 30, audit: 30, jobs: 20, alerts: 20 };
  let historyLoadedAt = 0;
  let historyInFlight = false;
  let modelsRefreshInFlight = false;
  let gatewayConfigLoadedAt = 0;
  let dgxModels = [];
  let dgxEngines = [];
  let dgxNodes = [];
  let dgxEditing = null;
  let dgxTuning = null;
  let dgxEngineEditing = null;
  let dgxLogModel = null;
  let dgxLogTimer = null;
  let dgxHealthTimer = null;
  let dgxTab = "models";
  let dgxEngineNode = 0;
  let dgxNodeItems = [];
  let dgxEngineMessage = "";
  let dgxHoverCard = null;
  const dgxCollapsed = { live: false, idle: true };
  let dockerTab = "containers";
  let dockerNodes = [];
  let dockerNode = 0;
  let dockerContainers = [];
  let dockerStats = {};
  let dockerImages = [];
  let dockerImageData = null;
  let dockerTagsGroup = null;
  let dockerStatsTimer = null;
  let dockerConfirmAction = null;
  let dockerCtrKw = "";
  let dockerImageKw = "";
  let dockerCtrMode = "all";
  let dockerImageMode = "all";
  const dockerPullTimers = {};
  const DOCKER_NODE_KEY = "smallmodels_docker_node";
  let inferenceMessages = [];
  let inferenceModels = [];
  let pendingInferenceModel = "";
  let pendingInferenceEngine = "";
  let inferenceRuns = [];
  let inferenceAbort = null;
  let inferenceGenerating = false;
  let inferenceTicker = null;
  let videoJobId = "";
  let videoPollTimer = null;
  let videoSubmitting = false;
  let videoRefs = [];
  let videoJobs = [];
  let inferenceComposing = false;
  const inferenceSessionId = window.crypto?.randomUUID?.()
    || `inference-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let playgroundTab = "video";
  let ttsMode = "library";
  let ttsStudio = null;
  let ttsVoices = [];
  let ttsClones = [];
  let ttsSelectedVoice = null;
  let ttsSelectedClone = null;
  let ttsPendingReference = null;
  let ttsVoiceLimit = 12;
  let ttsVoiceQuery = "";
  let ttsVoiceLanguage = "all";
  let ttsVoiceGender = "all";
  let activeTtsJobId = null;
  let ttsRecorder = null;
  let ttsRecordChunks = [];
  let ttsRecordStream = null;
  let ttsRecordTimer = null;
  let ttsRecordInterval = null;
  let ttsRecordStartedAt = 0;
  let ttsRecordAudioContext = null;
  let ttsRecordAnalyser = null;
  let ttsRecordRaf = null;
  let jobsSignature = null;
  let ttsResultKey = "";
  let imageCapability = null;
  let imageService = null;
  let imageJobs = [];
  let imageJobsSignature = "";
  let activeImageJobId = null;
  let imageResultKey = "";
  let svgCapability = null;
  let svgService = null;
  let svgJobs = [];
  let svgJobsSignature = "";
  let activeSvgJobId = null;
  let svgResultKey = "";
  let svgPendingFile = null;
  let svgPendingUrl = null;
  let ocrCapability = null;
  let ocrService = null;
  let ocrJobs = [];
  let ocrJobsSignature = "";
  let activeOcrJobId = null;
  let ocrResultKey = "";
  let ocrPendingFile = null;
  let ocrPendingUrl = null;
  const audioPlayback = new Map();
  const SIDEBAR_COLLAPSE_KEY = "smallmodels_sidebar_collapsed";
  let sidebarCollapsed = false;
  try {
    sidebarCollapsed = localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === "1";
  } catch (_) {
    sidebarCollapsed = false;
  }

  const api = createApi(() => token);
  const showToast = createToast();
  const confirmAction = createConfirm();
  window.appConfirm = confirmAction;
  window.showToast = showToast;

  function loadMoreButton(key, total, visible) {
    if (total <= visible) return "";
    return `<button class="load-more" data-load-more="${key}" type="button">显示更多（剩余 ${total - visible} 条）</button>`;
  }

  function fmtMs(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    const ms = Number(value);
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
  }

  function fmtBytes(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    const bytes = Number(value);
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  }

  function fmtTime(ts) {
    if (!ts) return "—";
    return new Date(Number(ts) * 1000).toLocaleString("zh-CN", { hour12: false });
  }

  function fmtShortTime(ts) {
    if (!ts) return "";
    return new Date(Number(ts) * 1000).toLocaleTimeString("zh-CN", {
      hour: "2-digit", minute: "2-digit", hour12: false,
    });
  }

  function fmtAgo(ts) {
    if (!ts) return "—";
    const seconds = Math.max(0, Date.now() / 1000 - Number(ts));
    if (seconds < 60) return `${Math.round(seconds)} 秒前`;
    if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟前`;
    return `${Math.round(seconds / 3600)} 小时前`;
  }

  function modelStatusBadge(status) {
    return `<span class="badge ${escapeHtml(status)}">${escapeHtml(labels[status] || status)}</span>`;
  }

  const DGX_FLAGS = {
    kvDtype: "--kv-cache-dtype",
    gpuMem: "--gpu-memory-utilization",
    blockSize: "--block-size",
    maxLen: "--max-model-len",
    tp: "--tensor-parallel-size",
    maxSeqs: "--max-num-seqs",
    maxBatched: "--max-num-batched-tokens",
    spec: "--speculative-config",
  };
  const DGX_MARKER = "# === 推理可调参数（由界面生成） ===";
  const DGX_TUNE_IDS = {
    kvDtype: "dgx-kv",
    gpuMem: "dgx-gpu-mem",
    blockSize: "dgx-block",
    maxLen: "dgx-max-len",
    tp: "dgx-tp",
    maxSeqs: "dgx-max-seqs",
    maxBatched: "dgx-max-batched",
    specMethod: "dgx-spec-method",
    specTokens: "dgx-spec-tokens",
  };

  function dgxTokenize(line) {
    const out = [];
    let cur = "";
    let quote = null;
    for (const ch of line) {
      if (quote) {
        if (ch === quote) quote = null;
        else cur += ch;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (/\s/.test(ch)) {
        if (cur) {
          out.push(cur);
          cur = "";
        }
      } else {
        cur += ch;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  function dgxQuote(value) {
    return /[\s"']/.test(value) ? `'${value.replace(/'/g, "'\\''")}'` : value;
  }

  function dgxExtract(text) {
    const names = Object.values(DGX_FLAGS);
    const found = {};
    const kept = [];
    for (const line of (text || "").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed === DGX_MARKER) continue;
      if (trimmed.startsWith("#")) {
        kept.push(line);
        continue;
      }
      const tokens = dgxTokenize(line);
      const remain = [];
      for (let i = 0; i < tokens.length; i += 1) {
        let name = tokens[i];
        let value = null;
        const eq = name.indexOf("=");
        if (name.startsWith("--") && eq > 2) {
          value = name.slice(eq + 1);
          name = name.slice(0, eq);
        }
        if (!names.includes(name)) {
          remain.push(tokens[i]);
          continue;
        }
        if (value == null) {
          if (i + 1 < tokens.length && !tokens[i + 1].startsWith("--")) value = tokens[++i];
          else value = "";
        }
        found[name] = value;
      }
      if (remain.length) kept.push(remain.map(dgxQuote).join(" "));
    }
    return { found, kept };
  }

  function dgxReadTuning(text) {
    const { found } = dgxExtract(text);
    let spec = {};
    try {
      spec = found[DGX_FLAGS.spec] ? JSON.parse(found[DGX_FLAGS.spec]) : {};
    } catch (_) {
      spec = {};
    }
    return {
      kvDtype: found[DGX_FLAGS.kvDtype] || "",
      gpuMem: found[DGX_FLAGS.gpuMem] || "",
      blockSize: found[DGX_FLAGS.blockSize] || "",
      maxLen: found[DGX_FLAGS.maxLen] || "",
      tp: found[DGX_FLAGS.tp] || "",
      maxSeqs: found[DGX_FLAGS.maxSeqs] || "",
      maxBatched: found[DGX_FLAGS.maxBatched] || "",
      specMethod: spec.method || "",
      specTokens: spec.num_speculative_tokens == null ? "" : String(spec.num_speculative_tokens),
    };
  }

  function dgxApplyTuning(text, values) {
    const { kept } = dgxExtract(text);
    const add = [];
    if (values.kvDtype) add.push(`${DGX_FLAGS.kvDtype} ${dgxQuote(values.kvDtype)}`);
    if (values.gpuMem) add.push(`${DGX_FLAGS.gpuMem} ${values.gpuMem}`);
    if (values.blockSize) add.push(`${DGX_FLAGS.blockSize} ${values.blockSize}`);
    if (values.maxLen) add.push(`${DGX_FLAGS.maxLen} ${values.maxLen}`);
    if (values.tp) add.push(`${DGX_FLAGS.tp} ${values.tp}`);
    if (values.maxSeqs) add.push(`${DGX_FLAGS.maxSeqs} ${values.maxSeqs}`);
    if (values.maxBatched) add.push(`${DGX_FLAGS.maxBatched} ${values.maxBatched}`);
    if (values.specMethod || values.specTokens) {
      const spec = {};
      if (values.specMethod) spec.method = values.specMethod;
      if (values.specTokens) spec.num_speculative_tokens = Number(values.specTokens);
      add.push(`${DGX_FLAGS.spec} ${dgxQuote(JSON.stringify(spec))}`);
    }
    if (add.length) kept.push(DGX_MARKER, ...add);
    return kept.join("\n");
  }

  function dgxFormValues() {
    return {
      kvDtype: $("dgx-kv").value,
      gpuMem: $("dgx-gpu-mem").value.trim(),
      blockSize: $("dgx-block").value,
      maxLen: $("dgx-max-len").value.trim(),
      tp: $("dgx-tp").value.trim(),
      maxSeqs: $("dgx-max-seqs").value.trim(),
      maxBatched: $("dgx-max-batched").value.trim(),
      specMethod: $("dgx-spec-method").value,
      specTokens: $("dgx-spec-tokens").value.trim(),
    };
  }

  function dgxTagList() {
    return $("dgx-tags").value.split(",").map((tag) => tag.trim()).filter(Boolean);
  }

  function renderDgxTags() {
    const box = $("dgx-tags-list");
    if (!box) return;
    box.innerHTML = dgxTagList().map((tag) => `<span class="dgx-tag" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)} ×</span>`).join("");
  }

  function addDgxTags(raw) {
    const tags = dgxTagList();
    for (const item of raw.split(",")) {
      const tag = item.trim();
      if (tag && !tags.includes(tag)) tags.push(tag);
    }
    $("dgx-tags").value = tags.join(",");
    renderDgxTags();
  }

  function dgxPost(path, body = {}) {
    return api(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  function dgxFillTuning(values) {
    const set = (id, value) => {
      const element = $(id);
      if (!element) return;
      if (element.tagName === "SELECT" && value && !Array.from(element.options).some((o) => o.value === value)) {
        element.add(new Option(value, value));
      }
      element.value = value || "";
    };
    set("dgx-kv", values.kvDtype);
    set("dgx-gpu-mem", values.gpuMem);
    set("dgx-block", values.blockSize);
    set("dgx-max-len", values.maxLen);
    set("dgx-tp", values.tp);
    set("dgx-max-seqs", values.maxSeqs);
    set("dgx-max-batched", values.maxBatched);
    set("dgx-spec-method", values.specMethod);
    set("dgx-spec-tokens", values.specTokens);
  }

  function dgxStatusLabel(status) {
    return { running: "运行中", starting: "启动中", error: "异常", stopped: "已停止" }[status] || status || "未知";
  }

  function dgxTypeLabel(type) {
    return {
      llm: "大语言模型",
      embedding: "向量模型",
      rerank: "重排模型",
      image: "文生图模型",
      tts: "语音合成模型",
      asr: "语音识别模型",
    }[type] || type;
  }

  function dgxUptime(started) {
    const value = Date.parse(String(started || "").replace(" ", "T"));
    if (!Number.isFinite(value)) return "—";
    const seconds = Math.max(0, Math.floor((Date.now() - value) / 1000));
    if (seconds < 60) return `${seconds} 秒`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时`;
    return `${Math.floor(seconds / 86400)} 天`;
  }

  const DGX_ICONS = {
    stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
    play: '<path d="M8 5v14l11-7z"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    pause: '<rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/>',
    logs: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/>',
    delete: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
    clear: '<path d="M20 11a8 8 0 1 0-2.3 6.7"/><path d="M20 4v7h-7"/>',
    caret: '<path d="m6 9 6 6 6-6"/>',
    check: '<path d="m20 6-11 11-5-5"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>',
    box: '<path d="M4 7l8-4 8 4-8 4z"/><path d="M4 12l8 4 8-4M4 17l8 4 8-4"/>',
    docker: '<path d="M3 15h14a4 4 0 0 0 4-4c0-2-1.5-3.5-3.5-3.5-.8 0-1.5.2-2.1.6C14.9 6.6 13.4 5.5 12 5.5c-.6 0-1.2.1-1.7.4V4H9v2.2c-.3.1-.5.2-.8.4H6v2.5H3z"/><path d="M7 9h2v2H7zM11 9h2v2h-2zM15 9h2v2h-2zM7 12h2v2H7zM11 12h2v2h-2zM15 12h2v2h-2z"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.7"/><path d="M20 4v7h-7"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
    settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    id: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M15 10h3M15 14h3M6 16c.5-1.3 1.5-2 3-2s2.5.7 3 2"/>',
    skip: '<path d="M5 5v14l11-7z"/><path d="M18 5v14"/>',
    square: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
    repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 21h16"/>',
    activity: '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
  };

  function dgxIcon(name, cls = "") {
    return `<svg class="dgx-svg ${cls}" viewBox="0 0 24 24" aria-hidden="true">${DGX_ICONS[name] || ""}</svg>`;
  }

  function dgxStatusClass(status) {
    if (status === "running") return "live";
    if (status === "starting") return "starting";
    if (status === "error") return "error";
    return "idle";
  }

  function dgxHoverHtml(model) {
    const live = model.status === "running" || model.status === "starting";
    const url = model.cluster_access_url || (model.port ? `${model.run_node_ip || "127.0.0.1"}:${model.port}` : "—");
    return `<strong>${escapeHtml(model.name)}</strong>
      <span class="dgx-hover-id">#${model.id} · ${escapeHtml(model.description || model.model_path || "无描述")}</span>
      <div class="dgx-hover-meta">
        <span>类型</span><span>${escapeHtml(dgxTypeLabel(model.model_type))}</span>
        <span>部署</span><span>${model.deploy_mode === "cluster" ? "集群" : `单机${model.run_node_name ? ` · ${escapeHtml(model.run_node_name)}` : ""}`}</span>
        <span>状态</span><span>${escapeHtml(dgxStatusLabel(model.status))}</span>
        <span>推理引擎</span><span>${escapeHtml(model.engine_name || `引擎 ${model.engine_id}`)}</span>
        <span>启动时间</span><span>${live && model.started_at ? `${escapeHtml(model.started_at)} · 已运行 ${dgxUptime(model.started_at)}` : "—"}</span>
        <span>访问地址</span><span>${escapeHtml(url)}</span>
      </div>`;
  }

  function hideDgxHover() {
    if (dgxHoverCard) {
      dgxHoverCard.remove();
      dgxHoverCard = null;
    }
  }

  function showDgxHover(target) {
    hideDgxHover();
    const model = dgxModels.find((item) => String(item.id) === target.dataset.modelId);
    if (!model) return;
    const card = document.createElement("div");
    card.className = "dgx-hover-card";
    card.innerHTML = dgxHoverHtml(model);
    document.body.append(card);
    const rect = target.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - box.width - 12));
    let top = rect.bottom + 8;
    if (top + box.height > window.innerHeight - 12) top = Math.max(12, rect.top - box.height - 8);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    dgxHoverCard = card;
  }

  function renderDgxModels() {
    const box = $("dgx-model-list");
    if (!box) return;
    const live = dgxModels.filter((model) => model.status === "running" || model.status === "starting");
    const idle = dgxModels.filter((model) => !live.includes(model));
    const counts = $("dgx-model-counts");
    if (counts) {
      counts.innerHTML = `<span class="dgx-total">${dgxModels.length}</span><span class="dgx-head-unit">个模型实例</span><span class="dgx-head-chip is-live">运行中 <b>${live.length}</b></span><span class="dgx-head-chip">未运行 <b>${idle.length}</b></span>`;
    }
    if (!dgxModels.length) {
      box.innerHTML = '<tr><td class="dgx-empty" colspan="8">暂无 DGX 模型实例，点击右上角添加</td></tr>';
      return;
    }
    const card = (model) => {
      const live = model.status === "running" || model.status === "starting";
    const host = model.run_node_ip || "127.0.0.1";
      const url = model.cluster_access_url || (model.port ? `${host}:${model.port}` : "—");
      const urlHref = url === "—" ? "" : (url.startsWith("http") ? url : `http://${url}`);
      const deploy = model.deploy_mode === "cluster"
        ? '<span class="dgx-badge warning">集群</span>'
        : `<span class="dgx-badge info">单机</span>${model.run_node_name ? `<span class="dgx-node-tag" title="${escapeHtml(model.run_node_name)}">${escapeHtml(model.run_node_name)}</span>` : ""}`;
      return `<tr class="${live ? "is-live" : ""}" data-id="${model.id}">
        <td class="dgx-c-name" data-label="模型名称">
          <div class="dgx-name" data-model-id="${model.id}" tabindex="0">
            <span class="dgx-name-text" title="${escapeHtml(model.name)}">${escapeHtml(model.name)}</span>
            <span class="dgx-name-id" title="${escapeHtml(`#${model.id} · ${model.description || model.model_path || ""}`)}">#${model.id} · ${escapeHtml(model.description || model.model_path || "")}</span>
          </div>
        </td>
        <td class="dgx-c-type" data-label="类型"><span class="dgx-badge success">${escapeHtml(dgxTypeLabel(model.model_type))}</span></td>
        <td class="dgx-c-engine" data-label="推理引擎"><span class="dgx-clip" title="${escapeHtml(model.engine_name || "")}">${escapeHtml(model.engine_name || `引擎 ${model.engine_id}`)}</span></td>
        <td class="dgx-c-deploy" data-label="部署">${deploy}</td>
        <td class="dgx-c-status" data-label="状态"><span class="dgx-status-tag ${dgxStatusClass(model.status)}">${escapeHtml(dgxStatusLabel(model.status))}</span></td>
        <td class="dgx-c-started" data-label="启动时间">${live && model.started_at ? `<span class="dgx-started"><span>${escapeHtml(model.started_at)}</span><span class="dgx-started-uptime">已运行 ${dgxUptime(model.started_at)}</span></span>` : "—"}</td>
        <td class="dgx-c-url" data-label="访问地址">${live && urlHref ? `<a class="dgx-url" href="${escapeHtml(urlHref)}" target="_blank" rel="noopener" title="${escapeHtml(urlHref)}">${escapeHtml(url.replace(/^https?:\/\//, ""))}</a>` : "—"}</td>
        <td class="dgx-c-actions" data-label="操作"><div class="dgx-actions">
          ${live
            ? `<button class="dgx-icon-btn is-warn" data-dgx-action="stop" data-tip="停止" aria-label="停止">${dgxIcon("stop")}</button>`
            : `<button class="dgx-icon-btn" data-dgx-action="start" data-tip="启动" aria-label="启动">${dgxIcon("play")}</button>`}
          <button class="dgx-icon-btn" data-dgx-action="edit" data-tip="编辑" aria-label="编辑">${dgxIcon("edit")}</button>
          <span class="dgx-act-icons">
            ${model.status === "running" ? `<button class="dgx-icon-btn" data-dgx-action="interrupt" data-tip="中断该模型所有正在进行的会话（打断死循环生成）" aria-label="中断">${dgxIcon("pause")}</button>` : ""}
            ${model.status === "error" ? `<button class="dgx-icon-btn" data-dgx-action="clear-error" data-tip="清除异常" aria-label="清除异常">${dgxIcon("clear")}</button>` : ""}
            ${model.container_id || model.deploy_mode === "cluster" ? `<button class="dgx-icon-btn" data-dgx-action="logs" data-tip="查看日志" aria-label="查看日志">${dgxIcon("logs")}</button>` : ""}
            <button class="dgx-icon-btn is-danger" data-dgx-action="delete" data-tip="删除" aria-label="删除">${dgxIcon("delete")}</button>
          </span>
        </div></td>
      </tr>`;
    };
    const group = (label, rows, key) => {
      if (!rows.length) return "";
      const collapsed = dgxCollapsed[key];
      return `<tr class="dgx-group-row ${key === "live" ? "is-live" : ""} ${collapsed ? "is-collapsed" : ""}" data-dgx-group="${key}" role="button" tabindex="0" aria-expanded="${!collapsed}">
        <td colspan="8">
          <span class="dgx-group-label ${key === "live" ? "is-live" : ""}"><span class="dgx-caret ${collapsed ? "is-collapsed" : ""}">${dgxIcon("caret")}</span>${label}</span>
          <span class="dgx-group-count">${rows.length}</span>
          <span class="dgx-group-hint"><span class="when-collapsed">点击展开</span><span class="when-expanded">点击收起</span></span>
        </td>
      </tr>${collapsed ? "" : rows.map(card).join("")}`;
    };
    box.innerHTML = group("运行中", live, "live") + group("未运行", idle, "idle");
  }

  async function loadDgxModels() {
    const box = $("dgx-model-list");
    hideDgxHover();
    if (box) box.innerHTML = '<tr><td class="dgx-empty" colspan="8">正在加载 DGX 模型</td></tr>';
    try {
      const payload = await api("/api/dgx/models");
      dgxModels = payload.data || [];
      renderDgxModels();
      startDgxHealthPoll();
    } catch (error) {
      if (box) box.innerHTML = `<tr><td class="dgx-empty" colspan="8">加载失败：${escapeHtml(error.message)}</td></tr>`;
    }
  }

  function startDgxHealthPoll() {
    if (dgxHealthTimer) clearInterval(dgxHealthTimer);
    const watched = dgxModels.filter((model) => model.status === "starting" || model.status === "running");
    if (!watched.length) return;
    dgxHealthTimer = setInterval(async () => {
      if (currentView() !== "dgx") return;
      let changed = false;
      for (const model of watched) {
        try {
          const payload = await api(`/api/dgx/models/${model.id}/health`);
          const status = payload.data?.status;
          if (status && status !== model.status) changed = true;
        } catch (_) {
          /* keep polling */
        }
      }
      if (changed) await loadDgxModels();
    }, 2000);
  }

  function stopDgxHealthPoll() {
    if (dgxHealthTimer) clearInterval(dgxHealthTimer);
    dgxHealthTimer = null;
  }

  async function dgxLoadNodes(selected = 0) {
    try {
      const payload = await api("/api/dgx/nodes");
      dgxNodes = payload.data || [];
    } catch (_) {
      dgxNodes = [];
    }
    const head = dgxNodes.find((node) => node.is_head) || dgxNodes.find((node) => node.is_platform) || null;
    dgxNodeItems = [
      {
        id: 0,
        name: head?.name || "主节点",
        sub: "主节点",
        is_head: true,
        ip: head?.external_ip || "",
        online: head?.online !== false,
        disabled: !!head?.disabled,
      },
      ...dgxNodes
        .filter((node) => !node.is_head && !node.is_platform)
        .map((node) => ({
          id: Number(node.id) || 0,
          name: node.name || node.hostname || `#${node.id}`,
          sub: node.external_ip || node.roce_ip || "",
          is_head: false,
          ip: node.external_ip || "",
          online: node.online !== false,
          disabled: !!node.disabled,
        })),
    ];
    const select = $("dgx-node");
    if (!select) return;
    select.innerHTML = dgxNodeItems.map((node) => {
      const suffix = node.is_head ? " · head（主节点）" : node.sub ? ` · ${node.sub}` : "";
      return `<option value="${node.id}">${escapeHtml(node.name)}${escapeHtml(suffix)}</option>`;
    }).join("");
    select.value = String(dgxNodeItems.some((node) => node.id === Number(selected)) ? Number(selected) : 0);
    renderDgxNodeMenu();
  }

  function renderDgxNodeMenu() {
    const list = $("dgx-engine-node-list");
    const count = $("dgx-engine-node-count");
    if (!list) return;
    if (!dgxNodeItems.length) {
      list.innerHTML = '<p class="dgx-node-menu-head">暂无节点</p>';
      if (count) count.textContent = "共 0 个节点";
      return;
    }
    if (count) count.textContent = `共 ${dgxNodeItems.length} 个节点`;
    list.innerHTML = dgxNodeItems.map((node) => {
      const active = node.id === dgxEngineNode;
      return `<button class="dgx-node-item ${active ? "is-active" : ""}" type="button" role="option" aria-selected="${active}" data-node-id="${node.id}">
        <span class="dgx-node-item-main">
          <span class="dgx-node-item-name">${escapeHtml(node.name)}${node.is_head ? '<span class="dgx-node-head">head</span>' : ""}
            <span class="dgx-node-state ${node.disabled ? "is-disabled" : node.online ? "is-online" : "is-offline"}">${node.disabled ? "停用" : node.online ? "在线" : "离线"}</span>
          </span>
          <span class="dgx-node-item-sub">${escapeHtml(node.sub)}</span>
        </span>
        ${dgxIcon("check", "dgx-node-check")}
      </button>`;
    }).join("");
    const current = dgxNodeItems.find((node) => node.id === dgxEngineNode) || dgxNodeItems[0];
    const name = $("dgx-engine-node-name");
    if (name) {
      name.innerHTML = `${escapeHtml(current.name)}${current.is_head ? '<span class="dgx-node-head">head</span>' : ""}`;
    }
  }

  function setDgxEngineNode(nodeId) {
    dgxEngineNode = Number(nodeId) || 0;
    renderDgxNodeMenu();
    closeDgxNodeMenu();
  }

  function closeDgxNodeMenu() {
    $("dgx-node-switch")?.classList.remove("is-open");
    $("dgx-engine-node-trigger")?.setAttribute("aria-expanded", "false");
    const menu = $("dgx-engine-node-menu");
    if (menu) menu.hidden = true;
  }

  async function dgxLoadEngines(nodeId = 0) {
    dgxEngineMessage = "";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const payload = await api(`/api/dgx/engines?node_id=${Number(nodeId) || 0}`, { signal: controller.signal });
      dgxEngines = payload.data || [];
      dgxEngineMessage = payload.message || "";
      if (payload.meta?.offline) dgxEngineMessage = dgxEngineMessage || "节点离线，显示本地保存的引擎配置";
    } catch (error) {
      dgxEngines = [];
      dgxEngineMessage = error?.name === "AbortError"
        ? "读取引擎列表超时，节点可能已离线"
        : (error?.message || "读取引擎列表失败");
    } finally {
      clearTimeout(timer);
    }
    const select = $("dgx-engine");
    if (!select) return;
    select.innerHTML = dgxEngines.length
      ? dgxEngines.map((engine) => {
        const hint = engine.runtime_type === "systemd"
          ? " — 裸机服务"
          : engine.image_exists === false
            ? " — 该节点缺镜像"
            : engine.image_exists === true
              ? " — 该节点已存在"
              : "";
        return `<option value="${engine.id}">${escapeHtml(engine.name)} (${escapeHtml(engine.docker_image)})${hint}</option>`;
      }).join("")
      : '<option value="">暂无可用引擎</option>';
  }

  function renderDgxEngines() {
    const box = $("dgx-engine-list");
    if (!box) return;
    const note = $("dgx-engine-note");
    if (note) {
      note.textContent = dgxEngineMessage;
      note.hidden = !dgxEngineMessage;
    }
    if (!dgxEngines.length) {
      const text = dgxEngineMessage || "暂无推理引擎，点击右上角添加";
      box.innerHTML = `<tr><td class="dgx-empty" colspan="7">${escapeHtml(text)}</td></tr>`;
      return;
    }
    box.innerHTML = dgxEngines.map((engine) => {
      const systemd = engine.runtime_type === "systemd";
      const exists = engine.image_exists === true;
      const missing = engine.image_exists === false;
      const image = systemd
        ? '<span class="dgx-img-na">不适用</span>'
        : exists
          ? `<span class="dgx-img-ok">${dgxIcon("check")}已存在${engine.image_size ? ` · ${escapeHtml(engine.image_size)}` : ""}</span>`
          : missing
            ? `<span class="dgx-img-miss">${dgxIcon("alert")}未找到</span><button class="btn btn-primary btn-sm" data-engine-action="pull" type="button">拉取到该节点</button>`
            : `<span class="dgx-img-unknown">${dgxIcon("alert")}未检查</span>`;
      const runtime = `<span class="dgx-runtime-badge ${systemd ? "systemd" : "docker"}">${systemd ? "裸机 / systemd" : "Docker"}</span>`;
      return `<tr data-engine-id="${engine.id}">
        <td data-label="ID">${engine.id}</td>
        <td data-label="引擎名称">${escapeHtml(engine.name)}</td>
        <td data-label="运行类型">${runtime}</td>
        <td data-label="镜像 / 服务标识" title="${escapeHtml(engine.docker_image)}"><span class="dgx-engine-image">${escapeHtml(engine.docker_image)}</span>${systemd ? '<small class="dgx-runtime-hint">服务标识，非 Docker 镜像</small>' : ""}</td>
        <td data-label="预置参数" title="${escapeHtml(engine.preset_params || "")}">${escapeHtml(engine.preset_params || "—")}</td>
        <td data-label="节点镜像"><div class="dgx-actions">${image}</div></td>
        <td data-label="操作"><div class="dgx-actions">
          <button class="btn btn-secondary btn-sm" data-engine-action="edit" type="button">编辑</button>
          <button class="btn btn-danger btn-sm" data-engine-action="delete" type="button">删除</button>
        </div></td>
      </tr>`;
    }).join("");
  }

  async function loadDgxEngineList() {
    const box = $("dgx-engine-list");
    const node = dgxNodeItems.find((item) => item.id === dgxEngineNode);
    const hint = node && node.disabled ? "节点已停用，正在尝试读取引擎…"
      : node && !node.online ? "节点离线，正在快速读取引擎…"
        : "正在检查该节点镜像…";
    if (box) box.innerHTML = `<tr><td class="dgx-empty" colspan="7">${hint}</td></tr>`;
    await dgxLoadEngines(dgxEngineNode);
    renderDgxEngines();
  }

  function openDgxEngineDialog(engine = null) {
    dgxEngineEditing = engine;
    $("dgx-engine-title").textContent = engine ? "编辑推理引擎" : "添加推理引擎";
    $("dgx-engine-form").reset();
    $("dgx-engine-name").value = engine?.name || "";
    $("dgx-engine-image").value = engine?.docker_image || "";
    $("dgx-engine-preset").value = engine?.preset_params || "";
    $("dgx-engine-state").textContent = "";
    $("dgx-engine-dialog").showModal();
  }

  async function saveDgxEngine(event) {
    event.preventDefault();
    const state = $("dgx-engine-state");
    const body = {
      name: $("dgx-engine-name").value.trim(),
      docker_image: $("dgx-engine-image").value.trim(),
      preset_params: $("dgx-engine-preset").value,
    };
    if (!body.name) {
      state.textContent = "引擎名称不能为空";
      state.classList.add("error");
      return;
    }
    if (!body.docker_image) {
      state.textContent = "Docker 镜像名不能为空";
      state.classList.add("error");
      return;
    }
    state.classList.remove("error");
    state.textContent = "保存中…";
    try {
      if (dgxEngineEditing) {
        await dgxPost(`/api/dgx/engines/${dgxEngineEditing.id}/update`, body);
      } else {
        await dgxPost("/api/dgx/engines", body);
      }
      $("dgx-engine-dialog").close();
      await loadDgxEngineList();
    } catch (error) {
      state.textContent = error.message;
      state.classList.add("error");
    }
  }

  async function dgxEngineAction(engine, action) {
    if (action === "edit") return openDgxEngineDialog(engine);
    if (action === "pull") {
      if (engine.runtime_type === "systemd") {
        showToast("裸机服务由 systemd 管理，无需拉取镜像", "info");
        return;
      }
      const node = dgxNodeItems.find((item) => item.id === dgxEngineNode);
      if (!(await confirmAction(`在节点 ${node?.name || "主节点"} 上拉取镜像「${engine.docker_image}」？`))) return;
      try {
        await dgxPost(`/api/dgx/engines/${engine.id}/pull`, { node_id: dgxEngineNode });
        await loadDgxEngineList();
      } catch (error) {
        showToast(`拉取失败：${error.message}`, "error");
      }
      return;
    }
    if (action === "delete") {
      if (!(await confirmAction(`删除引擎「${engine.name}」？关联模型也会删除。`))) return;
      try {
        await dgxPost(`/api/dgx/engines/${engine.id}/delete`);
        await loadDgxEngineList();
        await loadDgxModels();
      } catch (error) {
        showToast(`删除失败：${error.message}`, "error");
      }
    }
  }

  async function runDgxBulk(path, title, confirmText) {
    if (!(await confirmAction(`${title}\n\n${confirmText}`))) return;
    try {
      const payload = await dgxPost(path);
      const rows = payload.data || [];
      const cleanSwap = path.endsWith("clean-swap");
      const table = cleanSwap
        ? `<table class="dgx-result-table"><thead><tr><th>节点</th><th>IP</th><th>清理前</th><th>清理后</th><th>结果</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escapeHtml(row.name || "")}${row.is_local ? "（本机）" : ""}</td><td>${escapeHtml(row.ip || "")}</td><td>${escapeHtml(row.before || "")}</td><td>${escapeHtml(row.after || "")}</td><td class="${row.result === "成功" ? "ok" : "bad"}">${escapeHtml(row.result || "")}</td></tr>`).join("")}</tbody></table>`
        : `<table class="dgx-result-table"><thead><tr><th>节点</th><th>IP</th><th>已停止 / 失败容器</th><th>结果</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escapeHtml(row.name || "")}${row.is_local ? "（本机）" : ""}</td><td>${escapeHtml(row.ip || "")}</td><td>${(row.stopped || []).map(escapeHtml).join("<br>")}${(row.failed || []).map((item) => `<br><span class="bad">${escapeHtml(item.name)}：${escapeHtml(item.error)}</span>`).join("")}</td><td>${escapeHtml(row.result || "")}</td></tr>`).join("")}</tbody></table>`;
      $("dgx-result-title").textContent = `${title}结果`;
      $("dgx-result-body").innerHTML = rows.length ? table : '<p class="empty">没有返回节点结果</p>';
      $("dgx-result-dialog").showModal();
      await loadDgxModels();
    } catch (error) {
      showToast(`${title}失败：${error.message}`, "error");
    }
  }

  async function openDgxLogs(model) {
    dgxLogModel = model;
    $("dgx-log-title").textContent = `实例日志 · ${model.name}`;
    $("dgx-log-meta").textContent = `${model.status} · 每 2 秒刷新`;
    $("dgx-log-dialog").showModal();
    await loadDgxLogs();
    if (dgxLogTimer) clearInterval(dgxLogTimer);
    dgxLogTimer = setInterval(loadDgxLogs, 2000);
  }

  async function loadDgxLogs() {
    if (!dgxLogModel) return;
    try {
      const payload = await api(`/api/dgx/models/${dgxLogModel.id}/logs?lines=300`);
      const data = payload.data;
      $("dgx-log-text").textContent = typeof data === "string" ? data : JSON.stringify(data, null, 2);
      $("dgx-log-text").scrollTop = $("dgx-log-text").scrollHeight;
    } catch (error) {
      $("dgx-log-text").textContent = `获取日志失败：${error.message}`;
    }
  }

  function closeDgxLogs() {
    if (dgxLogTimer) clearInterval(dgxLogTimer);
    dgxLogTimer = null;
    dgxLogModel = null;
    $("dgx-log-dialog").close();
  }

  async function setDgxTab(tab) {
    dgxTab = tab === "engines" ? "engines" : "models";
    document.querySelectorAll("[data-dgx-tab]").forEach((button) => {
      const active = button.dataset.dgxTab === dgxTab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    $("dgx-models-panel").hidden = dgxTab !== "models";
    $("dgx-engines-panel").hidden = dgxTab !== "engines";
    closeDgxNodeMenu();
    hideDgxHover();
    if (dgxTab === "engines") {
      renderDgxNodeMenu();
      await loadDgxEngineList();
    } else {
      await loadDgxModels();
    }
  }

  async function loadDgxPage() {
    await dgxLoadNodes(0);
    await loadDgxModels();
    if (dgxTab === "engines") await setDgxTab("engines");
  }

  async function dgxLoadPaths(nodeId = 0) {
    const list = $("dgx-path-options");
    if (!list) return;
    list.innerHTML = "";
    try {
      const payload = await api(`/api/dgx/local-models?node_id=${Number(nodeId) || 0}`);
      list.innerHTML = (payload.data || []).map((item) => `<option value="${escapeHtml(item.path)}">${escapeHtml(item.name)} · ${escapeHtml(item.size_human || "")}</option>`).join("");
    } catch (_) {
      /* optional */
    }
  }

  function dgxToggleDeploy() {
    const cluster = $("dgx-deploy").value === "cluster";
    $("dgx-cluster-fields").hidden = !cluster;
    $("dgx-node-field").hidden = cluster;
    $("dgx-cluster-hint").hidden = !cluster;
    $("dgx-run-node-hint").textContent = cluster
      ? "集群模式由主节点编排脚本拉起分布式推理服务，运行节点取集群主节点"
      : "实例将运行在主节点；「模型路径」候选为主节点上的本地模型";
    if (!cluster) {
      Object.values(DGX_TUNE_IDS).forEach((id) => {
        const field = $(id);
        if (field) field.disabled = false;
      });
    }
  }

  async function openDgxDialog(model = null) {
    dgxEditing = model;
    dgxTuning = null;
    $("dgx-dialog-title").textContent = model ? "编辑模型实例" : "添加模型实例";
    $("dgx-form").reset();
    $("dgx-form-state").textContent = "";
    $("dgx-name").value = model?.name || "";
    $("dgx-type").value = model?.model_type || "llm";
    $("dgx-description").value = model?.description || "";
    $("dgx-path").value = model?.model_path || "";
    $("dgx-tags").value = model?.tags || "";
    renderDgxTags();
    $("dgx-preset").value = model?.override_preset_params || "";
    $("dgx-params").value = model?.start_params || "";
    $("dgx-deploy").value = model?.deploy_mode || "docker";
    $("dgx-vision").checked = !!model?.vision_enabled;
    $("dgx-auto-restart").checked = model ? !!model.auto_restart : true;
    $("dgx-cluster-start").value = model?.cluster_start_script || "";
    $("dgx-cluster-stop").value = model?.cluster_stop_script || "";
    $("dgx-cluster-health").value = model?.cluster_health_url || "";
    $("dgx-cluster-access").value = model?.cluster_access_url || "";
    dgxToggleDeploy();
    $("dgx-dialog").showModal();
    await Promise.all([
      dgxLoadNodes(model?.run_node_id || 0),
      dgxLoadEngines(model?.run_node_id || 0),
      dgxLoadPaths(model?.run_node_id || 0),
    ]);
    if (model?.engine_id) $("dgx-engine").value = String(model.engine_id);
    if (model?.deploy_mode === "cluster") {
      try {
        const payload = await api(`/api/dgx/models/${model.id}/tuning`);
        const values = {};
        for (const item of payload.data?.params || []) {
          values[item.key] = item.value || "";
          const field = $(DGX_TUNE_IDS[item.key]);
          if (field) field.disabled = !item.source;
        }
        dgxTuning = { values };
        dgxFillTuning(values);
        $("dgx-tune-hint").textContent = `参数读取自 ${payload.data?.cluster_dir || "启动脚本"}，不可编辑项表示脚本中未找到；留空表示不修改。`;
      } catch (error) {
        $("dgx-tune-hint").textContent = `参数读取失败：${error.message}`;
      }
    } else {
      Object.values(DGX_TUNE_IDS).forEach((id) => { $(id).disabled = false; });
      dgxFillTuning(dgxReadTuning(model?.start_params || ""));
      $("dgx-tune-hint").textContent = "保存时会自动写入「模型启动参数」并替换同名参数。留空表示不注入该参数。";
    }
  }

  async function saveDgxModel(event) {
    event.preventDefault();
    const state = $("dgx-form-state");
    const values = dgxFormValues();
    const body = {
      name: $("dgx-name").value.trim(),
      engine_id: Number($("dgx-engine").value),
      model_type: $("dgx-type").value,
      description: $("dgx-description").value.trim(),
      model_path: $("dgx-path").value.trim(),
      tags: $("dgx-tags").value.trim(),
      override_preset_params: $("dgx-preset").value.trim(),
      start_params: $("dgx-params").value,
      deploy_mode: $("dgx-deploy").value,
      run_node_id: Number($("dgx-node").value) || 0,
      vision_enabled: $("dgx-vision").checked,
      auto_restart: $("dgx-auto-restart").checked,
      cluster_start_script: $("dgx-cluster-start").value.trim(),
      cluster_stop_script: $("dgx-cluster-stop").value.trim(),
      cluster_health_url: $("dgx-cluster-health").value.trim(),
      cluster_access_url: $("dgx-cluster-access").value.trim(),
    };
    if (!body.name) return dgxFormError("模型名称不能为空");
    if (!body.engine_id) return dgxFormError("请选择推理引擎");
    if (body.deploy_mode === "cluster" && !body.cluster_start_script) return dgxFormError("集群模式必须填写启动脚本");
    if (values.specTokens && !values.specMethod) return dgxFormError("填写投机步长时必须选择投机方法");

    const button = $("dgx-save");
    button.disabled = true;
    state.textContent = "保存中…";
    state.classList.remove("error");
    try {
      if (body.deploy_mode === "cluster" && dgxEditing && dgxTuning) {
        const updates = {};
        for (const [key, value] of Object.entries(values)) {
          if (String(value || "").trim() !== String(dgxTuning.values[key] || "").trim()) updates[key] = value;
        }
        if (Object.keys(updates).length) {
          await dgxPost(`/api/dgx/models/${dgxEditing.id}/tuning`, { updates });
        }
      } else if (body.deploy_mode !== "cluster") {
        body.start_params = dgxApplyTuning(body.start_params, values);
      }
      if (dgxEditing) {
        await dgxPost(`/api/dgx/models/${dgxEditing.id}/update`, body);
      } else {
        await dgxPost("/api/dgx/models", body);
      }
      $("dgx-dialog").close();
      await loadDgxModels();
    } catch (error) {
      dgxFormError(error.message);
    } finally {
      button.disabled = false;
    }
  }

  function dgxFormError(message) {
    const state = $("dgx-form-state");
    state.textContent = message;
    state.classList.add("error");
  }

  async function dgxAction(model, action) {
    if (action === "edit") return openDgxDialog(model);
    if (action === "logs") return openDgxLogs(model);
    if (action === "delete") {
      if (!(await confirmAction(`确认删除模型「${model.name}」？`))) return;
      try {
        await dgxPost(`/api/dgx/models/${model.id}/delete`);
        await loadDgxModels();
      } catch (error) {
        showToast(`删除失败：${error.message}`, "error");
      }
      return;
    }
    try {
      let payload;
      try {
        payload = await dgxPost(`/api/dgx/models/${model.id}/${action}`);
      } catch (error) {
        if (!(await confirmAction(error.message))) return;
        payload = await dgxPost(`/api/dgx/models/${model.id}/${action}`, { confirm: true });
      }
      if (payload?.data?.warning && (await confirmAction(payload.data.message))) {
        await dgxPost(`/api/dgx/models/${model.id}/${action}`, { confirm: true });
      }
      await loadDgxModels();
    } catch (error) {
      const labels = { start: "启动", stop: "停止", interrupt: "中断", "clear-error": "清除异常" };
      showToast(`${labels[action] || action}失败：${error.message}`, "error");
    }
  }

  function dkIcon(name, cls = "") {
    return dgxIcon(name, cls);
  }

  async function dkPost(path, body = {}, method = "POST") {
    return api(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body && method !== "DELETE" ? JSON.stringify(body) : undefined,
    });
  }

  async function dkGet(path) {
    try {
      return await api(path);
    } catch (error) {
      await new Promise((resolve) => setTimeout(resolve, 700));
      return api(path);
    }
  }

  function dkBytes(value) {
    let bytes = Number(value);
    if (!Number.isFinite(bytes)) return "—";
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let index = 0;
    while (bytes >= 1024 && index < units.length - 1) {
      bytes /= 1024;
      index += 1;
    }
    return `${index === 0 ? bytes : bytes.toFixed(1)} ${units[index]}`;
  }

  function dockerNodeItem(id) {
    return dockerNodes.find((node) => Number(node.id) === Number(id)) || dockerNodes[0] || null;
  }

  function dockerNodeLabel(node) {
    if (!node) return "主节点";
    return node.name || `#${node.id}`;
  }

  function dockerNodeSub(node) {
    if (!node) return "";
    return `${node.is_platform ? "主节点" : "集群节点"}${node.comm_ip ? ` · ${node.comm_ip}` : ""}`;
  }

  async function loadDockerNodes() {
    try {
      const payload = await dkGet("/api/docker/nodes");
      dockerNodes = payload.data?.nodes || [];
    } catch (_) {
      dockerNodes = [{ id: 0, name: "主节点", comm_ip: "127.0.0.1", is_platform: true, online: true }];
    }
    let saved = 0;
    try {
      saved = Number(localStorage.getItem(DOCKER_NODE_KEY) || 0);
    } catch (_) {
      saved = 0;
    }
    if (saved && dockerNodes.some((node) => Number(node.id) === saved)) {
      dockerNode = saved;
    }
    if (!dockerNode || !dockerNodes.some((node) => Number(node.id) === Number(dockerNode))) {
      dockerNode = Number((dockerNodes.find((node) => node.is_platform) || dockerNodes[0])?.id || 0);
    }
    renderDockerNodeMenu();
  }

  function renderDockerNodeMenu() {
    const current = dockerNodeItem(dockerNode);
    const name = $("dk-node-name");
    const sub = $("dk-node-sub");
    if (name) {
      name.innerHTML = `${escapeHtml(dockerNodeLabel(current))}${current?.is_head ? '<span class="dgx-node-head">head</span>' : ""}`;
    }
    if (sub) sub.textContent = dockerNodeSub(current);
    $("dk-node-bar")?.classList.toggle("is-remote", !!current && !current.is_platform);
    const count = $("dk-node-count");
    if (count) count.textContent = `共 ${dockerNodes.length} 个节点`;
    const list = $("dk-node-list");
    if (!list) return;
    list.innerHTML = dockerNodes.map((node) => {
      const active = Number(node.id) === Number(dockerNode);
      const offline = node.online === false;
      return `<button class="dgx-node-item ${active ? "is-active" : ""} ${offline ? "is-disabled" : ""}" type="button" role="option" aria-selected="${active}" data-node-id="${node.id}" ${offline ? "disabled" : ""}>
        <span class="dgx-node-item-main">
          <span class="dgx-node-item-name">${escapeHtml(dockerNodeLabel(node))}${node.is_head ? '<span class="dgx-node-head">head</span>' : ""}</span>
          <span class="dgx-node-item-sub">${escapeHtml(dockerNodeSub(node))}${offline ? " · 不可用" : ""}</span>
        </span>
        ${dkIcon("check", "dgx-node-check")}
      </button>`;
    }).join("");
  }

  function closeDockerNodeMenu() {
    $("dk-node-switch")?.classList.remove("is-open");
    $("dk-node-trigger")?.setAttribute("aria-expanded", "false");
    const menu = $("dk-node-menu");
    if (menu) menu.hidden = true;
  }

  async function setDockerNode(id) {
    dockerNode = Number(id) || 0;
    try {
      localStorage.setItem(DOCKER_NODE_KEY, String(dockerNode));
    } catch (_) {
      /* storage may be unavailable */
    }
    dockerContainers = [];
    dockerStats = {};
    dockerImages = [];
    dockerImageData = null;
    renderDockerNodeMenu();
    closeDockerNodeMenu();
    await refreshDockerTab();
  }

  function stopDockerStatsPoll() {
    if (dockerStatsTimer) clearInterval(dockerStatsTimer);
    dockerStatsTimer = null;
  }

  function renderDockerContainers() {
    const box = $("dk-container-list");
    if (!box) return;
    const kw = dockerCtrKw.trim().toLowerCase();
    const rows = dockerContainers.filter((item) => {
      if (dockerCtrMode === "running" && item.state !== "running") return false;
      if (dockerCtrMode === "exited" && item.state === "running") return false;
      if (dockerCtrMode === "managed" && !item.managed) return false;
      if (kw) {
        const hay = `${item.name || ""} ${item.image || ""} ${item.id || ""}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    if (!dockerContainers.length) {
      box.innerHTML = `<tr><td colspan="6"><div class="dk-empty">
        <div class="dk-empty-icon">${dkIcon("box")}</div>
        <div class="dk-empty-title">该节点暂无容器实例</div>
        <div class="dk-empty-desc">点右上角「新增容器」可以从镜像启动一个实例；「模型实例管理」里启动的推理容器也会出现在这里。</div>
        <div class="dk-empty-actions"><button class="btn btn-primary btn-sm" data-dk-action="create">+ 新增容器</button></div>
      </div></td></tr>`;
      return;
    }
    if (!rows.length) {
      box.innerHTML = `<tr><td colspan="6"><div class="dk-empty">
        <div class="dk-empty-icon">${dkIcon("search")}</div>
        <div class="dk-empty-title">没有符合条件的容器</div>
        <div class="dk-empty-desc">试试清空搜索词或换一个筛选条件。</div>
        <div class="dk-empty-actions"><button class="btn btn-secondary btn-sm" data-dk-action="clear-ctr">清空筛选</button></div>
      </div></td></tr>`;
      return;
    }
    box.innerHTML = rows.map((item) => {
      const running = item.state === "running";
      const stateMeta = item.state === "running"
        ? ["is-ok", "is-ok", "运行中"]
        : item.state === "exited"
          ? ["is-off", "", "已停止"]
          : item.state === "created"
            ? ["is-warn", "is-warn", "已创建未启动"]
            : item.state === "paused"
              ? ["is-warn", "is-warn", "已暂停"]
            : item.state === "restarting"
              ? ["is-warn", "is-warn", "重启中"]
              : item.state === "dead"
                ? ["is-err", "is-err", "异常退出"]
                : ["", "", item.state || "-"];
      const stat = dockerStats[item.short_id] || dockerStats[String(item.id || "").slice(0, 12)] || null;
      const memUsed = stat ? dkBytes(stat.mem_used) : "";
      const memText = stat?.mem_limit
        ? `${memUsed} / ${dkBytes(stat.mem_limit)}`
        : memUsed;
      const res = running
        ? stat
          ? `<div class="dk-res">
              <div class="dk-res-item" title="CPU 占用"><span class="dk-res-k">CPU</span><span class="dk-res-v">${Number(stat.cpu_percent || 0).toFixed(1)}%</span></div>
              <div class="dk-res-item" title="内存占用"><span class="dk-res-k">内存</span><span class="dk-res-v">${memText}</span></div>
              <div class="dk-res-item" title="GPU 显存占用${stat.gpu_count ? ` · ${stat.gpu_count} 个进程` : ""}"><span class="dk-res-k">显存</span><span class="dk-res-v">${stat.gpu_mem_mb ? dkBytes(Number(stat.gpu_mem_mb) * 1024 * 1024) : "-"}</span></div>
              <div class="dk-res-item" title="容器可写层占用"><span class="dk-res-k">磁盘</span><span class="dk-res-v">${stat.size_rw ? dkBytes(stat.size_rw) : "-"}</span></div>
            </div>`
          : '<span class="dk-sub">-</span>'
        : `<span class="dk-sub">未运行${stat?.size_rw ? ` · 可写层 ${dkBytes(stat.size_rw)}` : ""}</span>`;
      const ports = String(item.ports || "").split(",").map((part) => part.trim()).filter(Boolean);
      return `<tr data-container-id="${escapeHtml(item.id)}">
        <td data-label="容器"><div class="dk-ctr-name">${escapeHtml(item.name || item.short_id)}${item.managed ? `<span class="dk-badge is-managed" title="由模型实例「${escapeHtml(item.managed_by || "")}」托管，建议在「模型实例管理」里操作">${dkIcon("cpu")}实例托管</span>` : ""}</div>
          <div class="dk-sub is-wrap" title="${escapeHtml(`${item.short_id || ""} · ${item.image || ""}`)}"><code class="dk-image-id">${escapeHtml(item.short_id || "")}</code> · ${escapeHtml(item.image || "")}</div></td>
        <td data-label="状态"><span class="dk-state ${stateMeta[1]}"><span class="dk-dot ${stateMeta[0]}"></span>${escapeHtml(stateMeta[2])}</span><div class="dk-sub">${escapeHtml(item.status || "")}</div></td>
        <td data-label="资源占用">${res}</td>
        <td data-label="端口"><span class="dk-sub">${ports.length ? ports.map(escapeHtml).join("<br>") : "-"}</span></td>
        <td data-label="创建时间"><span class="dk-sub">${escapeHtml(item.created_at || "-")}</span></td>
        <td data-label="操作"><div class="dk-actions">
          <button class="dk-icon-btn" data-dk-action="${running ? "stop" : "start"}" data-id="${escapeHtml(item.id)}" data-tip="${running ? "停止" : "启动"}" aria-label="${running ? "停止" : "启动"}">${dkIcon(running ? "square" : "skip")}</button>
          <button class="dk-icon-btn" data-dk-action="restart" data-id="${escapeHtml(item.id)}" data-tip="重启" aria-label="重启">${dkIcon("repeat")}</button>
          <button class="dk-icon-btn" data-dk-action="detail" data-id="${escapeHtml(item.id)}" data-tip="详情" aria-label="详情">${dkIcon("id")}</button>
          <button class="dk-icon-btn" data-dk-action="logs" data-id="${escapeHtml(item.id)}" data-tip="日志" aria-label="日志">${dkIcon("logs")}</button>
          <button class="dk-icon-btn is-danger" data-dk-action="remove" data-id="${escapeHtml(item.id)}" data-tip="删除" aria-label="删除">${dkIcon("x")}</button>
        </div></td>
      </tr>`;
    }).join("");
  }

  async function loadDockerContainers() {
    const box = $("dk-container-list");
    const count = $("dk-ctr-count");
    if (count) count.textContent = "";
    if (box) box.innerHTML = '<tr><td class="dgx-empty" colspan="6">正在加载容器</td></tr>';
    try {
      const payload = await dkGet(`/api/docker/containers?node_id=${dockerNode}`);
      dockerContainers = payload.data?.containers || [];
      const summary = payload.data?.summary || {};
      if (count) {
        count.textContent = `${summary.total || 0} 个（运行中 ${summary.running || 0}）`;
        count.title = summary.managed ? `其中 ${summary.managed} 个由模型实例托管` : "";
      }
      renderDockerContainers();
      await refreshDockerContainerStats();
      if (!dockerStatsTimer && currentView() === "docker") {
        dockerStatsTimer = setInterval(refreshDockerContainerStats, 5000);
      }
    } catch (error) {
      if (box) box.innerHTML = `<tr><td class="dgx-empty" colspan="6">加载失败：${escapeHtml(error.message)}</td></tr>`;
    }
  }

  async function refreshDockerContainerStats() {
    if (!$("dk-container-list") || currentView() !== "docker") {
      stopDockerStatsPoll();
      return;
    }
    try {
      const payload = await dkGet(`/api/docker/containers/stats?node_id=${dockerNode}`);
      dockerStats = payload.data?.containers || {};
      renderDockerContainers();
    } catch (_) {
      /* keep last stats */
    }
  }

  function openDockerConfirm({ title, body, confirmText, danger = false, onConfirm }) {
    $("dk-confirm-title").textContent = title;
    $("dk-confirm-body").innerHTML = body;
    $("dk-confirm-ok").textContent = confirmText;
    $("dk-confirm-ok").className = `btn ${danger ? "btn-danger" : "btn-primary"}`;
    dockerConfirmAction = onConfirm;
    $("dk-confirm-dialog").showModal();
  }

  async function dockerContainerAction(action, id) {
    const item = dockerContainers.find((row) => row.id === id) || {};
    const name = item.name || item.short_id || id;
    const labels = { start: "启动", stop: "停止", restart: "重启", remove: "删除" };
    const run = async () => {
      try {
        const payload = await dkPost("/api/docker/containers/action", { node_id: dockerNode, action, ids: [id] });
        showToast(payload.message || `已${labels[action]}容器 ${name}`);
        await Promise.all([loadDockerContainers(), loadDockerImages()]);
      } catch (error) {
        showToast(`${labels[action]}失败：${error.message}`, "error");
      }
    };
    const managed = item.managed
      ? `<div class="dk-warn-line">${dkIcon("alert")}该容器由模型实例「${escapeHtml(item.managed_by || "")}」托管，在此操作会让实例状态不一致，建议在「模型实例管理」里操作。</div>`
      : "";
    if (action === "start") return run();
    const body = `<div>确定要${labels[action]}容器「${escapeHtml(name)}」吗？</div>${managed}${action === "restart" ? '<div class="dk-hint-line">重启会中断该容器内进行中的请求/推理任务。</div>' : ""}${action === "remove" ? '<div class="dk-hint-line">容器内未挂载到宿主机的数据会一起丢失；镜像本身不受影响。</div>' : ""}`;
    openDockerConfirm({
      title: `${labels[action]}容器`,
      body,
      confirmText: `确认${labels[action]}`,
      danger: action === "remove",
      onConfirm: async () => {
        $("dk-confirm-dialog").close();
        await run();
      },
    });
  }

  async function openDockerDetail(id) {
    try {
      const payload = await dkGet(`/api/docker/containers/${encodeURIComponent(id)}?node_id=${dockerNode}`);
      const item = payload.data?.container || {};
      const list = (values, format) => values?.length ? values.map(format).join("<br>") : "-";
      const rows = [
        ["容器 ID", `<code class="dk-image-id">${escapeHtml(item.id || "")}</code>`],
        ["容器名", escapeHtml(item.name || "")],
        ["镜像", escapeHtml(item.image || "")],
        ["状态", `${escapeHtml(item.state || "")}${item.exit_code != null ? ` · 退出码 ${item.exit_code}` : ""}`],
        ["启动时间", escapeHtml(item.started_at || "-")],
        ["创建时间", escapeHtml(item.created || "-")],
        ["重启策略", `${escapeHtml(item.restart_policy || "-")} · 已重启 ${item.restart_count || 0} 次`],
        ["网络", escapeHtml((item.networks || []).join(", ") || "-")],
        ["GPU / 特权", `${item.gpus ? "使用 GPU" : "未使用 GPU"} · ${item.privileged ? "特权模式" : "非特权"}`],
        ["端口", list(Object.keys(item.ports || {}), escapeHtml)],
        ["挂载", list(item.mounts, (mount) => `${escapeHtml(mount.source)} → ${escapeHtml(mount.target)}${mount.mode ? ` (${escapeHtml(mount.mode)})` : ""}`)],
        ["启动命令", escapeHtml((item.entrypoint || []).concat(item.cmd || []).join(" ") || "-")],
        ["环境变量", list(item.env, escapeHtml)],
      ];
      $("dk-detail-title").textContent = `容器详情 · ${item.name || id}`;
      $("dk-detail-body").innerHTML = `<div class="dk-kv">${rows.map(([key, value]) => `<div class="dk-kv-row"><div class="dk-kv-key">${key}</div><div class="dk-kv-val">${value}</div></div>`).join("")}</div>`;
      $("dk-detail-dialog").showModal();
    } catch (error) {
      showToast(`获取容器详情失败：${error.message}`, "error");
    }
  }

  async function openDockerLogs(id) {
    const item = dockerContainers.find((row) => row.id === id) || {};
    $("dk-logs-title").textContent = `容器日志 · ${item.name || id}`;
    $("dk-logs-text").textContent = "加载中…";
    $("dk-logs-dialog").showModal();
    try {
      const payload = await dkGet(`/api/docker/containers/${encodeURIComponent(id)}/logs?node_id=${dockerNode}`);
      $("dk-logs-text").textContent = String(payload.data?.logs || "").trim() || "（暂无日志输出）";
      $("dk-logs-text").scrollTop = $("dk-logs-text").scrollHeight;
    } catch (error) {
      $("dk-logs-text").textContent = `获取日志失败：${error.message}`;
    }
  }

  async function openDockerCreate() {
    const refs = dockerImages.flatMap((group) => group.refs || []).map((ref) => ref.ref)
      .filter((ref) => ref && !String(ref).startsWith("<none>"));
    $("dk-image-options").innerHTML = refs.slice(0, 300).map((ref) => `<option value="${escapeHtml(ref)}"></option>`).join("");
    $("dk-create-form").reset();
    $("dk-create-state").textContent = "";
    $("dk-create-dialog").showModal();
    if (!refs.length) {
      try {
        const payload = await dkGet(`/api/docker/images?node_id=${dockerNode}`);
        const images = payload.data?.images || [];
        const fallback = images.map((image) => image.repository && image.tag && !String(image.repository).startsWith("<none>")
          ? `${image.repository}:${image.tag}` : "").filter(Boolean);
        $("dk-image-options").innerHTML = fallback.slice(0, 300).map((ref) => `<option value="${escapeHtml(ref)}"></option>`).join("");
      } catch (_) {
        /* optional */
      }
    }
  }

  async function saveDockerContainer(event) {
    event.preventDefault();
    const state = $("dk-create-state");
    const image = $("dk-c-image").value.trim();
    if (!image) {
      state.textContent = "请填写镜像名称";
      state.classList.add("error");
      return;
    }
    state.classList.remove("error");
    state.textContent = "创建中…";
    try {
      const payload = await dkPost("/api/docker/containers/create", {
        node_id: dockerNode,
        image,
        name: $("dk-c-name").value.trim(),
        restart: $("dk-c-restart").value,
        ports: $("dk-c-ports").value,
        volumes: $("dk-c-volumes").value,
        envs: $("dk-c-envs").value,
        command: $("dk-c-command").value.trim(),
        gpus: $("dk-c-gpus").checked,
        privileged: $("dk-c-privileged").checked,
      });
      $("dk-create-dialog").close();
      showToast(payload.message || "容器已启动");
      await Promise.all([loadDockerContainers(), loadDockerImages()]);
    } catch (error) {
      state.textContent = error.message;
      state.classList.add("error");
    }
  }

  function groupDockerImages(images) {
    const groups = new Map();
    for (const image of images) {
      const key = image.image_id || `${image.repository}:${image.tag}`;
      if (!groups.has(key)) {
        groups.set(key, {
          image_id: image.image_id || "",
          short_id: image.short_id || "",
          refs: [],
          created_since: image.created_since || "",
          size_bytes: Number(image.size_bytes) || 0,
          dangling: !!image.dangling,
          containers_total: image.containers_total,
          containers_running: image.containers_running,
          last_used_at: image.last_used_at || "",
          idle_basis: image.idle_basis || "unknown",
          idle_days: image.idle_days,
          idle_since: image.idle_since || "",
        });
      }
      const group = groups.get(key);
      const repository = image.repository || "<none>";
      const tag = image.tag || "<none>";
      const ref = `${repository}:${tag}`;
      if (!group.refs.some((item) => item.ref === ref)) group.refs.push({ repository, tag, ref });
    }
    return [...groups.values()].sort((a, b) => {
      const an = a.refs[0]?.ref || "";
      const bn = b.refs[0]?.ref || "";
      if (an.startsWith("<none>") === bn.startsWith("<none>")) return an.localeCompare(bn);
      return an.startsWith("<none>") ? 1 : -1;
    }).map((group, index) => ({ ...group, _idx: index }));
  }

  function renderDockerImageStats() {
    const box = $("dk-image-stats");
    if (!box) return;
    const data = dockerImageData || {};
    const summary = data.summary || {};
    const running = dockerImages.reduce((total, group) => total + (Number(group.containers_running) || 0), 0);
    const cards = [
      ["镜像总数", data.total || 0, `引用标签 ${data.refs_total || 0} 个`, "box", "primary"],
      ["占用空间", data.total_size || "0 B", `其中从未被引用 ${summary.never_used_size || "0 B"}`, "chart", "info", summary.never_used_size_bytes > 0 ? "is-warn" : ""],
      ["正在使用", summary.in_use || 0, running ? `运行中容器 ${running} 个` : "当前没有运行中的容器", "activity", summary.in_use ? "success" : "muted"],
      ["从未被引用", summary.never_used || 0, summary.idle ? `另有 ${summary.idle} 个已停止引用` : `合计 ${summary.never_used_size || "0 B"}`, "alert", summary.never_used ? "warning" : "muted"],
    ];
    box.innerHTML = cards.map(([label, value, sub, icon, tone, subTone]) => `<div class="dk-kpi">
      <span class="dk-kpi-icon is-${tone}">${dkIcon(icon)}</span>
      <div class="dk-kpi-body"><div class="dk-kpi-label">${label}</div><div class="dk-kpi-value">${escapeHtml(String(value))}</div><div class="dk-kpi-sub ${subTone || ""}">${escapeHtml(sub)}</div></div>
    </div>`).join("");
  }

  function dockerIdleCell(group) {
    if (group.containers_total == null) return '<span class="dk-sub">未探测</span>';
    if (group.containers_running > 0) {
      return `<span class="dk-state is-ok"><span class="dk-dot is-ok"></span>正在使用</span><div class="dk-sub">${group.containers_running} 个容器运行中</div>`;
    }
    if (group.idle_basis === "image") {
      return `<span class="dk-state is-warn" title="没有任何容器引用过该镜像"><span class="dk-dot is-warn"></span>从未被引用</span><div class="dk-sub">镜像创建于 ${escapeHtml(group.idle_since || "-")}</div>`;
    }
    if (group.idle_basis === "container") {
      const days = Number(group.idle_days || 0);
      const tone = days >= 30 ? "is-err" : days >= 7 ? "is-warn" : "";
      const extra = group.containers_total > 1 ? ` · ${group.containers_total} 个容器` : "";
      return `<span class="dk-state ${tone}"><span class="dk-dot ${tone || "is-off"}"></span>${escapeHtml(group.idle_since || "-")}</span><div class="dk-sub">最后引用 ${escapeHtml(group.last_used_at || "-")}${extra}</div>`;
    }
    return `<span class="dk-state"><span class="dk-dot is-off"></span>${group.containers_total || 0} 个容器（已停止）</span>`;
  }

  function dockerRefsCell(group) {
    const refs = group.refs.filter((item) => !String(item.repository).startsWith("<none>"));
    if (!refs.length) {
      return `<span class="dk-badge is-warn">无标签镜像</span><div class="dk-sub"><code class="dk-image-id">${escapeHtml(group.short_id)}</code> · dangling，通常可清理</div>`;
    }
    const shown = refs.slice(0, 2);
    const rest = refs.slice(2);
    return `<div class="dk-tags">${shown.map((ref, index) => `<span class="dk-tag ${index ? "is-sub" : ""}">${escapeHtml(ref.ref)}</span>`).join("")}${rest.length ? `<span class="dk-tag is-more" title="${escapeHtml(rest.map((item) => item.ref).join("\n"))}">+${rest.length}</span>` : ""}</div><div class="dk-sub"><code class="dk-image-id">${escapeHtml(group.short_id)}</code></div>`;
  }

  function renderDockerImages() {
    const box = $("dk-image-list");
    if (!box) return;
    const kw = dockerImageKw.trim().toLowerCase();
    const rows = dockerImages.filter((group) => {
      if (dockerImageMode === "inuse" && !(group.containers_running > 0)) return false;
      if (dockerImageMode === "never" && group.idle_basis !== "image") return false;
      if (dockerImageMode === "stopped" && !(group.idle_basis === "container" && !(group.containers_running > 0))) return false;
      if (dockerImageMode === "dangling" && !group.dangling) return false;
      if (kw) {
        const hay = `${group.refs.map((item) => item.ref).join(" ")} ${group.short_id} ${group.image_id}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    if (!dockerImages.length) {
      box.innerHTML = `<tr><td colspan="5"><div class="dk-empty"><div class="dk-empty-icon">${dkIcon("docker")}</div><div class="dk-empty-title">该节点暂无 Docker 镜像</div><div class="dk-empty-desc">在右上角「拉取镜像」里输入镜像名即可拉到该节点。</div></div></td></tr>`;
      return;
    }
    if (!rows.length) {
      box.innerHTML = `<tr><td colspan="5"><div class="dk-empty"><div class="dk-empty-icon">${dkIcon("search")}</div><div class="dk-empty-title">没有符合条件的镜像</div><div class="dk-empty-desc">试试清空搜索词或换一个筛选条件。</div><div class="dk-empty-actions"><button class="btn btn-secondary btn-sm" data-dk-action="clear-img">清空筛选</button></div></div></td></tr>`;
      return;
    }
    const maxBytes = Math.max(...dockerImages.map((group) => group.size_bytes || 0), 1);
    const totalBytes = dockerImageData?.total_size_bytes || 0;
    box.innerHTML = rows.map((group) => {
      const editable = group.refs.some((item) => !String(item.repository).startsWith("<none>") && !String(item.tag).startsWith("<none>"));
      const pct = Math.max(1, Math.round((group.size_bytes / maxBytes) * 100));
      const share = totalBytes ? ((group.size_bytes / totalBytes) * 100).toFixed(1) : "0.0";
      const refsCsv = group.refs.map((item) => item.ref).join(",");
      return `<tr data-image-index="${group._idx}">
        <td data-label="镜像 / 标签">${dockerRefsCell(group)}</td>
        <td data-label="上次引用时间">${dockerIdleCell(group)}</td>
        <td data-label="大小"><div class="dk-size" title="占该节点镜像总空间的 ${share}%"><span class="dk-size-value">${dkBytes(group.size_bytes)}</span><span class="dk-bar"><span class="dk-bar-fill" style="width:${pct}%"></span></span></div></td>
        <td data-label="创建时间"><span class="dk-sub">${escapeHtml(group.created_since || "-")}</span></td>
        <td data-label="操作"><div class="dk-actions">
          ${editable ? `<button class="dk-icon-btn" data-dk-action="tags" data-index="${group._idx}" data-tip="编辑 Tag" aria-label="编辑 Tag">${dkIcon("settings")}</button>` : ""}
          <button class="dk-icon-btn" data-dk-action="copy" data-short="${escapeHtml(group.short_id)}" data-tip="复制镜像 ID" aria-label="复制镜像 ID">${dkIcon("copy")}</button>
          <button class="dk-icon-btn is-danger" data-dk-action="delete-image" data-index="${group._idx}" data-image-id="${escapeHtml(group.image_id)}" data-refs="${escapeHtml(refsCsv)}" data-tip="删除镜像" aria-label="删除镜像">${dkIcon("x")}</button>
        </div></td>
      </tr>`;
    }).join("");
  }

  async function loadDockerImages() {
    const box = $("dk-image-list");
    if (box) box.innerHTML = '<tr><td class="dgx-empty" colspan="5">正在加载镜像</td></tr>';
    try {
      const payload = await dkGet(`/api/docker/images?node_id=${dockerNode}`);
      dockerImageData = payload.data || {};
      dockerImages = groupDockerImages(dockerImageData.images || []);
      const updated = $("dk-updated-at");
      if (updated) {
        const now = new Date();
        const collected = dockerImageData.usage_source === "db" && dockerImageData.usage_collected_at
          ? ` · 引用采集于 ${dockerImageData.usage_collected_at}` : "";
        updated.textContent = `更新于 ${now.toLocaleTimeString("zh-CN", { hour12: false })}${collected}`;
        updated.title = dockerImageData.usage_source === "db" && dockerImageData.usage_collected_at
          ? `引用采集于 ${dockerImageData.usage_collected_at}；每 ${dockerImageData.usage_collect_interval || 300} 秒一轮`
          : "引用为实时探测";
      }
      renderDockerImageStats();
      renderDockerImages();
    } catch (error) {
      if (box) box.innerHTML = `<tr><td class="dgx-empty" colspan="5">加载失败：${escapeHtml(error.message)}</td></tr>`;
    }
  }

  function openDockerPull() {
    $("dk-pull-form").reset();
    $("dk-pull-state").textContent = "";
    $("dk-pull-node").textContent = `目标节点：${dockerNodeLabel(dockerNodeItem(dockerNode))}`;
    $("dk-pull-dialog").showModal();
  }

  function startDockerPullTask(taskId, imageName) {
    const box = $("dk-pull-tasks");
    const elementId = `dk-task-${taskId}`;
    box.insertAdjacentHTML("beforeend", `<div class="dk-task-card" id="${elementId}">
      <div class="dgx-card-header"><span class="dgx-card-title">${dkIcon("download")}拉取 ${escapeHtml(imageName)}</span><span class="status-tag status-info dk-task-status" id="${elementId}-status">拉取中…</span></div>
      <div class="dgx-card-body"><pre class="dk-task-output" id="${elementId}-output">等待输出…</pre><button class="btn btn-sm btn-secondary" id="${elementId}-close" type="button" hidden>关闭</button></div>
    </div>`);
    const close = $(`${elementId}-close`);
    close?.addEventListener("click", () => $(elementId)?.remove());
    const timer = setInterval(async () => {
      try {
        const payload = await dkGet(`/api/docker/images/pull/${encodeURIComponent(taskId)}`);
        const task = payload.data || {};
        const status = $(`${elementId}-status`);
        const output = $(`${elementId}-output`);
        if (status) {
          status.className = `status-tag ${task.status === "success" ? "status-running" : task.status === "failed" ? "status-error" : "status-info"} dk-task-status`;
          status.textContent = task.status === "success" ? "成功" : task.status === "failed" ? "失败" : "拉取中…";
        }
        if (output) {
          output.textContent = task.output || task.message || "";
          output.scrollTop = output.scrollHeight;
        }
        if (task.status === "success" || task.status === "failed") {
          clearInterval(timer);
          delete dockerPullTimers[taskId];
          close?.removeAttribute("hidden");
          if (task.status === "success") await loadDockerImages();
        }
      } catch (_) {
        /* keep polling */
      }
    }, 1500);
    dockerPullTimers[taskId] = timer;
  }

  async function saveDockerPull(event) {
    event.preventDefault();
    const imageName = $("dk-pull-image").value.trim();
    const state = $("dk-pull-state");
    if (!imageName) {
      state.textContent = "请输入镜像名称";
      state.classList.add("error");
      return;
    }
    state.classList.remove("error");
    state.textContent = "正在创建任务…";
    try {
      const payload = await dkPost("/api/docker/images/pull", { node_id: dockerNode, image_name: imageName });
      if (!payload.data?.task_id) throw new Error(payload.message || "创建拉取任务失败");
      $("dk-pull-dialog").close();
      showToast("拉取任务已创建");
      startDockerPullTask(payload.data.task_id, imageName);
    } catch (error) {
      state.textContent = error.message;
      state.classList.add("error");
    }
  }

  function openDockerTags(groupIndex) {
    const group = dockerImages[groupIndex];
    if (!group) return;
    const refs = group.refs.filter((item) => item.repository && item.tag && !String(item.repository).startsWith("<none>") && !String(item.tag).startsWith("<none>"));
    if (!refs.length || !group.image_id) {
      showToast(group.image_id ? "该镜像没有可编辑的标签" : "缺少镜像 ID，无法编辑标签", "warning");
      return;
    }
    dockerTagsGroup = group;
    $("dk-tag-image-id").textContent = group.short_id || group.image_id;
    $("dk-repo-options").innerHTML = [...new Set(refs.map((item) => item.repository))].map((repo) => `<option value="${escapeHtml(repo)}"></option>`).join("");
    $("dk-tag-node").textContent = `目标节点：${dockerNodeLabel(dockerNodeItem(dockerNode))} · 保存后按此标签集合生效；删除标签只解除引用，不会删除镜像文件。`;
    $("dk-tag-summary").textContent = "标签未发生变化";
    $("dk-tags-state").textContent = "";
    $("dk-tag-list").innerHTML = refs.map((item) => `<div class="dk-tag-row"><input class="dk-tag-repo" value="${escapeHtml(item.repository)}" placeholder="仓库名"><span class="dk-tag-sep">:</span><input class="dk-tag-value" value="${escapeHtml(item.tag)}" placeholder="标签"><button class="dk-tag-del" type="button" data-tip="删除该标签">${dkIcon("x")}</button></div>`).join("");
    $("dk-tags-dialog").showModal();
    updateDockerTagSummary();
  }

  function readDockerTagRows() {
    const rows = [...$("dk-tag-list").querySelectorAll(".dk-tag-row:not(.is-removed)")];
    const refs = [];
    const seen = new Set();
    let skipped = 0;
    for (const row of rows) {
      const repository = row.querySelector(".dk-tag-repo").value.trim();
      const tag = row.querySelector(".dk-tag-value").value.trim();
      if (!repository || !tag) {
        skipped += 1;
        continue;
      }
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(tag)) {
        return { error: `标签格式不合法：${repository}:${tag}` };
      }
      const key = `${repository}:${tag}`;
      if (seen.has(key)) return { error: `标签重复：${key}` };
      seen.add(key);
      refs.push({ repository, tag });
    }
    return { refs, skipped };
  }

  function updateDockerTagSummary() {
    const summary = $("dk-tag-summary");
    if (!summary || !dockerTagsGroup) return;
    const result = readDockerTagRows();
    if (result.error) {
      summary.textContent = result.error;
      summary.style.color = "var(--danger)";
      return;
    }
    summary.style.color = "";
    const current = new Set(dockerTagsGroup.refs.map((item) => item.ref));
    const target = new Set(result.refs.map((item) => `${item.repository}:${item.tag}`));
    const added = [...target].filter((key) => !current.has(key)).length;
    const removed = [...current].filter((key) => !target.has(key)).length;
    const parts = [];
    if (added) parts.push(`将新增 ${added} 个标签`);
    if (removed) parts.push(`将删除 ${removed} 个标签`);
    if (result.skipped) parts.push(`${result.skipped} 行未填写完整，将被忽略`);
    summary.textContent = parts.join("，") || "标签未发生变化";
  }

  async function saveDockerTags(event) {
    event.preventDefault();
    if (!dockerTagsGroup) return;
    const result = readDockerTagRows();
    const state = $("dk-tags-state");
    if (result.error) {
      state.textContent = result.error;
      state.classList.add("error");
      return;
    }
    if (result.skipped) {
      state.textContent = "有未填写完整的标签行，请补全或删除";
      state.classList.add("error");
      return;
    }
    const current = dockerTagsGroup.refs.map((item) => item.ref);
    const target = result.refs.map((item) => `${item.repository}:${item.tag}`);
    if (!target.length && !(await confirmAction("删除全部标签后该镜像将变为悬空镜像，确定继续吗？"))) return;
    if (current.length === target.length && target.every((key) => current.includes(key))) {
      $("dk-tags-dialog").close();
      showToast("标签未发生变化");
      return;
    }
    state.classList.remove("error");
    state.textContent = "保存中…";
    try {
      const payload = await dkPost("/api/docker/images/tags", { node_id: dockerNode, image_id: dockerTagsGroup.image_id, refs: result.refs });
      $("dk-tags-dialog").close();
      showToast(payload.message || "标签已更新");
      await loadDockerImages();
    } catch (error) {
      state.textContent = error.message;
      state.classList.add("error");
    }
  }

  function openDockerImageDelete(index) {
    const group = dockerImages[index];
    if (!group) return;
    const refs = group.refs.map((item) => item.ref);
    let usage = "";
    if (group.containers_running > 0) usage = `<div class="dk-warn-line">${dkIcon("alert")}该镜像正被 ${group.containers_running} 个运行中的容器使用，docker 会拒绝删除。</div>`;
    else if (group.idle_basis === "image") usage = `<div class="dk-hint-line">${dkIcon("check")}没有被任何容器引用（含已停止的容器）。</div>`;
    else if (group.containers_total > 0) usage = `<div class="dk-hint-line">${dkIcon("check")}有 ${group.containers_total} 个容器引用该镜像，但当前都没有运行。</div>`;
    openDockerConfirm({
      title: "删除镜像",
      body: `<div>确定要删除以下镜像吗？</div><div class="dk-tags" style="margin:10px 0">${refs.map((ref) => `<span class="dk-tag">${escapeHtml(ref)}</span>`).join("")}</div>${usage}<div class="dk-hint-line">删除后该节点上依赖此镜像的容器将无法启动。</div>`,
      confirmText: "确认删除",
      danger: true,
      onConfirm: async () => {
        $("dk-confirm-dialog").close();
        try {
          const params = new URLSearchParams({ node_id: String(dockerNode), image_id: group.image_id, refs: refs.join(",") });
          const payload = await dkPost(`/api/docker/images?${params}`, null, "DELETE");
          showToast(payload.message || "删除成功");
          await loadDockerImages();
        } catch (error) {
          showToast(error.message.startsWith("删除失败") ? error.message : `删除失败：${error.message}`, "error");
        }
      },
    });
  }

  async function setDockerTab(tab) {
    dockerTab = tab === "images" ? "images" : "containers";
    document.querySelectorAll("[data-docker-tab]").forEach((button) => {
      const active = button.dataset.dockerTab === dockerTab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    $("docker-containers-panel").hidden = dockerTab !== "containers";
    $("docker-images-panel").hidden = dockerTab !== "images";
    closeDockerNodeMenu();
    stopDockerStatsPoll();
    if (dockerTab === "containers") await loadDockerContainers();
    else await loadDockerImages();
  }

  async function refreshDockerTab() {
    if (dockerTab === "containers") await loadDockerContainers();
    else await loadDockerImages();
  }

  async function loadDockerPage() {
    await loadDockerNodes();
    await setDockerTab(dockerTab);
  }

  function inferenceEl(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }

  function renderInferenceMessages() {
    const box = $("inference-messages");
    if (!box) return;
    box.innerHTML = "";
    if (!inferenceMessages.length) {
      const empty = inferenceEl("div", "inference-empty");
      empty.append(
        inferenceEl("strong", "", "开始一次本地推理"),
        inferenceEl("span", "", "选择模型后输入问题，Enter 发送，Shift+Enter 换行。"),
      );
      box.append(empty);
      return;
    }
    inferenceMessages.forEach((message) => {
      const row = inferenceEl(
        "article",
        `inference-message ${message.role}${message.error ? " error" : ""}`,
      );
      row.append(inferenceEl(
        "div",
        "inference-message-role",
        message.role === "user" ? "你" : message.role === "assistant" ? "模型" : "系统",
      ));
      if (message.reasoning) {
        const details = document.createElement("details");
        details.className = "inference-reasoning";
        details.open = !!message.reasoningOpen;
        const summary = document.createElement("summary");
        summary.textContent = message.reasoningStats
          ? `思考过程 · ${message.reasoningStats}`
          : "思考过程";
        details.append(summary, inferenceEl("div", "", message.reasoning));
        details.addEventListener("toggle", () => {
          message.reasoningOpen = details.open;
        });
        row.append(details);
      }
      row.append(inferenceEl("div", "inference-bubble", message.content || (message.streaming ? "…" : "")));
      if (message.meta) row.append(inferenceEl("div", "inference-message-meta", message.meta));
      box.append(row);
    });
    box.scrollTop = box.scrollHeight;
  }

  function updateInferenceSendState() {
    const send = $("inference-send");
    const stop = $("inference-stop");
    const model = inferenceModels.find((item) => item.id === $("inference-model")?.value);
    if (send) {
      send.disabled = inferenceGenerating || !model || model.available === false;
      if (model?.available === false) {
        send.dataset.inferenceReason = model.reason || "模型不可用";
        send.title = send.dataset.inferenceReason;
      } else {
        delete send.dataset.inferenceReason;
        send.removeAttribute("title");
      }
    }
    if (stop) stop.hidden = !inferenceGenerating;
  }

  function updateInferenceModelActions() {
    const model = inferenceModels.find((item) => item.id === $("inference-model")?.value);
    const load = $("inference-model-load");
    const unload = $("inference-model-unload");
    const state = $("inference-model-state");
    if (!load || !unload || !state) return;
    const local = model?.engine_mode === "local";
    load.hidden = !local || model?.load_supported === false;
    unload.hidden = !local;
    if (!model || !local) {
      load.disabled = true;
      unload.disabled = true;
      state.textContent = model ? "远程引擎" : "等待选择";
      return;
    }
    load.disabled = model.available === false || model.loaded || model.loading;
    unload.disabled = model.available === false || !model.loaded || model.loading;
    state.textContent = model.loading
      ? model.loaded ? "释放中" : "恢复权重中"
      : model.loaded
        ? `已加载${model.model_size ? ` · ${fmtBytes(model.model_size)}` : ""}`
        : "已释放 · 发送时自动加载";
  }

  async function loadInferenceRuns() {
    try {
      const response = await api("/api/v1/inference/runs?limit=20");
      inferenceRuns = response.data || [];
      renderInferenceRuns();
    } catch (error) {
      $("inference-runs").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  function renderInferenceRuns() {
    const box = $("inference-runs");
    if (!box) return;
    if (!inferenceRuns.length) {
      box.innerHTML = '<p class="empty">暂无记录</p>';
      return;
    }
    box.innerHTML = inferenceRuns.map((run) => `
      <article class="inference-run-row ${escapeHtml(run.state)}">
        <strong>${escapeHtml(run.model_id)}</strong>
        <span>${fmtTime(run.started_at)} · ${escapeHtml(jobLabels[run.state] || run.state)}${run.first_token_ms != null ? ` · 首字 ${Math.round(run.first_token_ms)} ms` : ""}${run.completion_tokens != null ? ` · ${run.completion_tokens} tokens` : ""}</span>
        <button class="inference-run-delete" type="button" data-inference-run-delete="${escapeHtml(run.id)}" title="删除记录" aria-label="删除记录">×</button>
      </article>`).join("");
  }

  async function deleteInferenceRun(runId) {
    if (!(await confirmAction("删除这条推理记录？"))) return;
    try {
      await api(`/api/v1/inference/runs/${encodeURIComponent(runId)}`, {
        method: "DELETE",
        headers: { "X-Confirm": "true" },
      });
      await loadInferenceRuns();
      showToast("推理记录已删除", "success");
    } catch (error) {
      showToast(`删除失败：${error.message}`, "error");
    }
  }

  async function clearInferenceRuns() {
    if (!inferenceRuns.length) return;
    if (!(await confirmAction("清空全部推理记录？运行中的对话不会中断。"))) return;
    try {
      const response = await api("/api/v1/inference/runs", {
        method: "DELETE",
        headers: { "X-Confirm": "true" },
      });
      await loadInferenceRuns();
      showToast(`已删除 ${Number(response.data?.deleted || 0)} 条记录`, "success");
    } catch (error) {
      showToast(`清空失败：${error.message}`, "error");
    }
  }

  async function runInferenceModelAction(action) {
    const model = $("inference-model").value;
    if (!model) return;
    const button = $(action === "load" ? "inference-model-load" : "inference-model-unload");
    button.disabled = true;
    try {
      await api(`/api/v1/admin/inference/models/${encodeURIComponent(model)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      showToast(action === "load" ? "模型已加载" : "模型权重已释放", "success");
      await loadInferenceModels();
    } catch (error) {
      showToast(`${action === "load" ? "加载" : "卸载"}失败：${error.message}`, "error");
      button.disabled = false;
    }
  }

  async function refreshInferenceEngineState(engineId) {
    const state = $("inference-engine-state");
    if (!state) return;
    if (!engineId) {
      state.className = "inference-engine-state";
      state.textContent = "等待引擎";
      return;
    }
    try {
      const statusPayload = await api("/api/engine/status");
      const engine = (statusPayload.data?.engines || []).find(
        (item) => item.config_id === engineId,
      );
      state.className = `inference-engine-state ${engine?.healthy ? "ok" : "warn"}`;
      state.textContent = engine
        ? `引擎 ${engine.engine || "推理引擎"} · 框架 ${engine.framework || "-"} · 端口 ${engine.port} · ${engine.healthy ? "在线" : "异常"}`
        : "引擎状态未知";
    } catch (_) {
      state.className = "inference-engine-state warn";
      state.textContent = "引擎状态不可用";
    }
  }

  async function loadInferenceModels() {
    const select = $("inference-model");
    const state = $("inference-engine-state");
    if (!select) return;
    const previousModel = select.value;
    select.disabled = true;
    select.innerHTML = '<option value="">正在读取模型</option>';
    try {
      const modelsPayload = await api("/api/inference/models");
      inferenceModels = modelsPayload.data || [];
      select.innerHTML = inferenceModels.length
        ? inferenceModels.map((model) => (
          `<option value="${escapeHtml(model.id)}" ${model.available === false ? "disabled" : ""} data-inference-reason="${escapeHtml(model.reason || "")}">${escapeHtml(model.name || model.id)}${model.engine_id ? ` · ${escapeHtml(model.engine_id)}` : ""}${model.available === false ? ` · ${escapeHtml(model.reason || "不可用")}` : ""}</option>`
        )).join("")
        : '<option value="">无可用模型</option>';
      const availableModels = inferenceModels.filter((model) => model.available !== false);
      select.disabled = !availableModels.length;
      const activeModel = availableModels.find((model) => model.id === pendingInferenceModel)
        || availableModels.find((model) => model.engine_id === pendingInferenceEngine)
        || availableModels.find((model) => model.id === previousModel)
        || availableModels[0];
      if (activeModel) {
        select.value = activeModel.id;
        pendingInferenceModel = "";
        pendingInferenceEngine = "";
        document.dispatchEvent(new CustomEvent("yydata:select-engine", {
          detail: activeModel.engine_id,
        }));
      }
      if (state) state.textContent = "读取引擎状态";
      await refreshInferenceEngineState(activeModel?.engine_id);
      $("inference-model-count").textContent = `${availableModels.length}/${inferenceModels.length}`;
      const selected = select.options[select.selectedIndex];
      $("inference-model-label").textContent = selected?.textContent || "未选择模型";
      updateInferenceSendState();
      updateInferenceModelActions();
      loadInferenceRuns();
    } catch (error) {
      inferenceModels = [];
      select.innerHTML = '<option value="">引擎不可用</option>';
      select.disabled = true;
      if (state) {
        state.className = "inference-engine-state error";
        state.textContent = error.message || "推理引擎不可用";
      }
      $("inference-model-count").textContent = "0";
      $("inference-model-label").textContent = "引擎不可用";
    }
  }

  function estimateInferenceTokens(text) {
    let cjk = 0;
    let other = 0;
    for (const char of text || "") {
      if (/\p{Script=Han}/u.test(char)) cjk += 1;
      else other += 1;
    }
    return cjk + other / 4;
  }

  function noteInferenceTokens(assistant, text, field) {
    if (!text) return;
    const now = performance.now();
    const tokens = estimateInferenceTokens(text);
    if (field === "reasoning") {
      assistant.reasoningTokens = (assistant.reasoningTokens || 0) + tokens;
      assistant.reasoningStartedAt ||= now;
      assistant.reasoningEndedAt = 0;
    } else {
      assistant.contentTokens = (assistant.contentTokens || 0) + tokens;
      if (assistant.reasoningStartedAt && !assistant.reasoningEndedAt) {
        assistant.reasoningEndedAt = now;
      }
    }
    assistant.tokenSamples ||= [];
    assistant.tokenSamples.push({
      at: now,
      reasoning: assistant.reasoningTokens || 0,
      total: (assistant.reasoningTokens || 0) + (assistant.contentTokens || 0),
    });
    const cutoff = now - 5000;
    assistant.tokenSamples = assistant.tokenSamples.filter((sample) => sample.at >= cutoff);
  }

  function inferenceLiveSpeed(assistant, field) {
    const now = performance.now();
    const samples = (assistant.tokenSamples || []).filter((sample) => sample.at >= now - 2000);
    if (samples.length < 2) return 0;
    const first = samples[0];
    const last = samples[samples.length - 1];
    const seconds = Math.max(0.25, (now - first.at) / 1000);
    return Math.max(0, (last[field] - first[field]) / seconds);
  }

  function inferenceStatsText(started, assistant, usage, streaming = false) {
    const seconds = Math.max(0.001, (performance.now() - started) / 1000);
    const estimated = (assistant.contentTokens || 0) + (assistant.reasoningTokens || 0);
    const tokens = usage?.completion_tokens || Math.round(estimated);
    const speed = streaming ? inferenceLiveSpeed(assistant, "total") : tokens / seconds;
    return `${seconds.toFixed(1)} s · ${tokens} tokens · ${speed.toFixed(1)} tok/s`;
  }

  function inferenceReasoningStats(assistant) {
    const tokens = Math.round(assistant.reasoningTokens || 0);
    const speed = assistant.reasoningEndedAt
      ? tokens / Math.max(0.001, (
        assistant.reasoningEndedAt - (assistant.reasoningStartedAt || assistant.reasoningEndedAt)
      ) / 1000)
      : inferenceLiveSpeed(assistant, "reasoning");
    return `${tokens} tokens · ${speed.toFixed(1)} tok/s`;
  }

  function stopInferenceTicker() {
    if (inferenceTicker) clearInterval(inferenceTicker);
    inferenceTicker = null;
  }

  function startInferenceTicker(assistant, started, usage) {
    stopInferenceTicker();
    inferenceTicker = setInterval(() => {
      if (!assistant.streaming) return;
      assistant.meta = inferenceStatsText(started, assistant, usage, true);
      if (assistant.reasoning) assistant.reasoningStats = inferenceReasoningStats(assistant);
      renderInferenceMessages();
      $("inference-stats").textContent = assistant.meta;
    }, 100);
  }

  async function settleInferenceRuns() {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await loadInferenceRuns();
      const pending = inferenceRuns.some((run) => (
        run.session_id === inferenceSessionId && ["queued", "running"].includes(run.state)
      ));
      if (!pending) return;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  function parseSseLine(line, assistant, started, usage) {
    if (!line.startsWith("data:")) return false;
    const data = line.slice(5).trim();
    if (!data) return false;
    if (data === "[DONE]") return true;
    let payload;
    try {
      payload = JSON.parse(data);
    } catch (_) {
      return false;
    }
    const delta = payload.choices?.[0]?.delta || {};
    if (delta.reasoning_content) {
      if (!assistant.reasoning) assistant.reasoningOpen = true;
      assistant.reasoning = (assistant.reasoning || "") + delta.reasoning_content;
      noteInferenceTokens(assistant, delta.reasoning_content, "reasoning");
    }
    if (delta.content) {
      assistant.content += delta.content;
      noteInferenceTokens(assistant, delta.content, "content");
    }
    if (payload.usage) Object.assign(usage, payload.usage);
    return false;
  }

  function isImeConfirm(event) {
    return event.isComposing || event.keyCode === 229 || inferenceComposing;
  }

  async function sendInferenceMessage(event) {
    event?.preventDefault();
    if (inferenceGenerating) return;
    const input = $("inference-input");
    const model = $("inference-model").value;
    const modelRow = inferenceModels.find((item) => item.id === model);
    const text = input.value.trim();
    if (!model) {
      showToast("请先选择可用模型", "error");
      return;
    }
    if (modelRow?.available === false) {
      showToast(modelRow.reason || "模型不可用", "error");
      return;
    }
    if (!text) {
      showToast("请输入消息", "error");
      return;
    }
    const system = $("inference-system").value.trim();
    const messages = inferenceMessages
      .filter((item) => !item.error && item.role !== "system")
      .map((item) => ({ role: item.role, content: item.content }));
    messages.push({ role: "user", content: text });
    inferenceMessages.push({ role: "user", content: text });
    input.value = "";
    const assistant = { role: "assistant", content: "", reasoning: "", streaming: true, meta: "生成中" };
    inferenceMessages.push(assistant);
    renderInferenceMessages();

    const started = performance.now();
    const usage = {};
    inferenceAbort = new AbortController();
    inferenceGenerating = true;
    startInferenceTicker(assistant, started, usage);
    updateInferenceSendState();
    try {
      const reasoningEffort = $("inference-reasoning-effort")?.value || "high";
      const response = await fetch("/api/v1/inference/chat", {
        method: "POST",
        headers: Object.assign(
          { "Content-Type": "application/json" },
          token ? { Authorization: `Bearer ${token}` } : {},
        ),
        body: JSON.stringify({
          model,
          session_id: inferenceSessionId,
          messages,
          system,
          temperature: Number($("inference-temperature").value),
          top_p: Number($("inference-top-p").value),
          max_tokens: Number($("inference-max-tokens").value) || undefined,
          reasoning_effort: reasoningEffort === "off" ? "none" : reasoningEffort,
        }),
        signal: inferenceAbort.signal,
      });
      if (!response.ok) {
        let payload = {};
        try {
          payload = await response.json();
        } catch (_) {
          payload = {};
        }
        throw new Error(payload.message || `HTTP ${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          parseSseLine(line.trim(), assistant, started, usage);
        }
      }
      assistant.streaming = false;
      stopInferenceTicker();
      assistant.meta = inferenceStatsText(
        started,
        assistant,
        usage,
      );
      if (assistant.reasoning) {
        assistant.reasoningEndedAt ||= performance.now();
        assistant.reasoningStats = inferenceReasoningStats(assistant);
      }
    } catch (error) {
      assistant.streaming = false;
      stopInferenceTicker();
      if (error.name === "AbortError") {
        assistant.meta = `已停止 · ${inferenceStatsText(
          started,
          assistant,
          usage,
        )}`;
        if (assistant.reasoning) {
          assistant.reasoningEndedAt ||= performance.now();
          assistant.reasoningStats = inferenceReasoningStats(assistant);
        }
      } else {
        assistant.error = true;
        assistant.content = assistant.content || `请求失败：${error.message}`;
        assistant.meta = "请求失败";
      }
    } finally {
      stopInferenceTicker();
      inferenceGenerating = false;
      inferenceAbort = null;
      updateInferenceSendState();
      renderInferenceMessages();
      $("inference-stats").textContent = assistant.meta;
      await settleInferenceRuns();
      await loadInferenceModels();
    }
  }

  async function clearInference() {
    if (inferenceGenerating) {
      inferenceAbort?.abort();
      for (let attempt = 0; attempt < 40 && inferenceGenerating; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    inferenceMessages = [];
    renderInferenceMessages();
    $("inference-stats").textContent = "就绪";
    try {
      const response = await api(
        `/api/v1/inference/runs?session_id=${encodeURIComponent(inferenceSessionId)}`,
        { method: "DELETE", headers: { "X-Confirm": "true" } },
      );
      await loadInferenceRuns();
      const deleted = Number(response.data?.deleted || 0);
      showToast(deleted ? `已清理 ${deleted} 条对话记录` : "对话已清空", "success");
    } catch (error) {
      showToast(`清空失败：${error.message}`, "error");
      await loadInferenceRuns();
    }
  }

  function renderControlBar() {
    const enabled = controlSettings?.control_enabled;
    if ($("control-label")) {
      $("control-label").textContent = controlSettings == null
        ? "写操作状态加载中"
        : enabled ? "写操作已启用" : "只读保护中";
      $("control-hint").textContent = controlSettings == null
        ? "正在读取控制面状态"
        : enabled ? "启动/停止、任务提交与快照可用" : "启动/停止与任务提交已暂停";
      $("control-beacon").className = `control-beacon ${enabled ? "on" : "off"}`;
      const latest = controlSettings?.last_snapshot;
      $("snapshot-label").textContent = latest
        ? `最近快照 ${fmtTime(latest.created_at)}`
        : "尚无快照";
      $("control-toggle").disabled = controlSettings == null;
      $("control-toggle").textContent = enabled ? "切换只读" : "恢复控制";
    }
    updateTtsSubmitState();
  }

  let settingsOverview = null;
  let settingsPolicy = null;
  let settingsTab = "overview";
  let capabilityRows = [];
  let playgroundCapabilities = {};

  async function loadSettings() {
    try {
      const [settings, overview] = await Promise.all([
        api("/api/v1/settings"),
        api("/api/v1/admin/settings/overview"),
      ]);
      controlSettings = settings.data;
      settingsOverview = overview.data;
      renderControlBar();
      renderSettings();
      renderActiveList();
      if (settingsTab === "security") loadSettingsTokens();
    } catch (error) {
      controlSettings = null;
      showToast(`平台状态读取失败：${error.message}`, "error");
    }
  }

  function setSettingsTab(tab) {
    settingsTab = tab;
    document.querySelectorAll("[data-settings-tab]").forEach((button) => {
      button.classList.toggle("active", button.dataset.settingsTab === tab);
    });
    document.querySelectorAll(".settings-panel").forEach((panel) => {
      panel.hidden = panel.id !== `settings-${tab}-panel`;
    });
    if (tab === "policy") loadSettingsPolicy();
    if (tab === "capabilities") loadSettingsCapabilities();
    if (tab === "security") loadSettingsTokens();
    if (tab === "history") loadSettingsHistory();
  }

  function renderSettings() {
    if (!controlSettings || !settingsOverview) return;
    const enabled = controlSettings.control_enabled;
    const usedPct = settingsOverview.quota_mb
      ? (settingsOverview.artifact_bytes / (settingsOverview.quota_mb * 1024 * 1024)) * 100
      : 0;
    $("settings-health").dataset.tone = enabled ? "ok" : "warn";
    $("settings-health").querySelector("strong").textContent = enabled
      ? "平台运行正常"
      : "平台处于只读模式";
    $("settings-health").querySelector("p").textContent = enabled
      ? "配置由平台自动维护，常用操作已简化。"
      : "查看不受影响，新任务和启停操作会暂停。";
    $("settings-mode").textContent = enabled ? "允许写操作" : "只读";
    $("settings-mode-hint").textContent = enabled
      ? "可以启动服务、安装模型和提交任务"
      : "恢复写操作需要确认";
    $("settings-storage").textContent = fmtBytes(settingsOverview.artifact_bytes || 0);
    $("settings-storage-hint").textContent = `已用配额 ${usedPct.toFixed(0)}%，自动保留 ${settingsOverview.retention_days} 天`;
    $("settings-backup").textContent = controlSettings.last_snapshot ? "有可用备份" : "尚未备份";
    $("settings-backup-hint").textContent = controlSettings.last_snapshot
      ? `最近 ${fmtTime(controlSettings.last_snapshot.created_at)}`
      : "应用策略前会自动备份";
    $("settings-impact").textContent = settingsOverview.impact;
    $("settings-quota").textContent = fmtBytes((settingsOverview.quota_mb || 0) * 1024 * 1024);
    $("settings-token").textContent = settingsOverview.token_configured ? "已配置" : "未配置";
    $("settings-data-dir").textContent = controlSettings.data_dir || "—";
    $("settings-control").value = enabled ? "1" : "0";
    $("settings-snapshot").textContent = controlSettings.last_snapshot
      ? fmtTime(controlSettings.last_snapshot.created_at)
      : "尚无备份";
    $("settings-token-security").textContent = settingsOverview.token_configured ? "已配置" : "未配置";
  }

  async function loadSettingsPolicy() {
    try {
      const response = await api("/api/v1/admin/settings/policy");
      settingsPolicy = response.data;
      renderSettingsPolicy();
    } catch (error) {
      showToast(`策略读取失败：${error.message}`, "error");
    }
  }

  async function loadSettingsTokens() {
    try {
      const response = await api("/api/v1/admin/tokens");
      for (const id of [
        "settings-token-name",
        "settings-token-role",
        "settings-token-days",
        "settings-token-create",
      ]) $(id).disabled = false;
      renderSettingsTokens(response.data || []);
    } catch (error) {
      const adminOnly = error.code === "FORBIDDEN" || error.code === "HTTP_403";
      for (const id of [
        "settings-token-name",
        "settings-token-role",
        "settings-token-days",
        "settings-token-create",
      ]) $(id).disabled = adminOnly;
      $("settings-token-list").innerHTML = `<p class="empty">${escapeHtml(
        adminOnly ? "当前角色只读，仅管理员可管理令牌" : error.message
      )}</p>`;
    }
  }

  function renderSettingsTokens(rows) {
    const list = $("settings-token-list");
    if (!rows.length) {
      list.innerHTML = '<p class="empty">暂无访问令牌</p>';
      return;
    }
    const roleLabels = { viewer: "只读", operator: "操作员", admin: "管理员" };
    list.innerHTML = rows.map((row) => `
      <div class="settings-token-row ${row.active ? "" : "is-revoked"}">
        <div><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.token_prefix)}… · ${row.expires_at ? `到期 ${fmtTime(row.expires_at)}` : "长期有效"}</small></div>
        <span class="settings-token-role">${escapeHtml(roleLabels[row.role] || row.role)}</span>
        <span class="settings-token-state">${row.active ? "有效" : "已失效"}</span>
        <button class="btn btn-secondary btn-xs" data-token-revoke="${escapeHtml(row.id)}" type="button" ${row.active ? "" : "disabled"}>撤销</button>
      </div>`).join("");
  }

  async function createSettingsToken() {
    const name = $("settings-token-name").value.trim();
    if (!name) {
      showToast("请输入令牌名称", "info");
      $("settings-token-name").focus();
      return;
    }
    const button = $("settings-token-create");
    button.disabled = true;
    try {
      const response = await api("/api/v1/admin/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Confirm": "true" },
        body: JSON.stringify({
          name,
          role: $("settings-token-role").value,
          expires_in_days: Number($("settings-token-days").value || 0),
        }),
      });
      $("settings-token-value").textContent = response.data.token;
      $("settings-token-reveal").hidden = false;
      $("settings-token-name").value = "";
      showToast("令牌已签发，请立即复制", "success");
      await loadSettingsTokens();
    } catch (error) {
      showToast(`签发失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function revokeSettingsToken(id, button) {
    if (!(await confirmAction("撤销后使用该令牌的客户端会立即失效，继续？"))) return;
    button.disabled = true;
    try {
      await api(`/api/v1/admin/tokens/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "X-Confirm": "true" },
      });
      showToast("令牌已撤销", "success");
      await loadSettingsTokens();
    } catch (error) {
      showToast(`撤销失败：${error.message}`, "error");
      button.disabled = false;
    }
  }

  async function exportAudit(format) {
    const button = $(format === "csv" ? "settings-audit-csv" : "settings-audit-json");
    button.disabled = true;
    try {
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const response = await fetch(`/api/v1/audit/export?format=${format}`, { headers });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `smallmodels-audit-${new Date().toISOString().slice(0, 10)}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
      showToast(`审计已导出为 ${format.toUpperCase()}`, "success");
    } catch (error) {
      showToast(`导出失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function runDiagnostics() {
    const button = $("settings-diagnostics-run");
    button.disabled = true;
    try {
      const response = await api("/api/v1/admin/diagnostics");
      $("settings-diagnostics").textContent = JSON.stringify(response.data, null, 2);
      $("settings-diagnostics").hidden = false;
      showToast("诊断完成", "success");
    } catch (error) {
      showToast(`诊断失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  function renderSettingsPolicy() {
    if (!settingsPolicy) return;
    $("settings-presets").innerHTML = settingsPolicy.presets.map((preset) => `
      <button class="settings-preset ${preset.id === settingsPolicy.preset ? "active" : ""}" data-settings-preset="${escapeHtml(preset.id)}" type="button">
        <strong>${escapeHtml(preset.label)}</strong>
        <span>${escapeHtml(preset.description)}</span>
      </button>`).join("");
    $("settings-alert-service").checked = Boolean(settingsPolicy.alerts.service_offline);
    $("settings-alert-job").checked = Boolean(settingsPolicy.alerts.job_failed);
    $("settings-alert-disk").checked = Boolean(settingsPolicy.alerts.disk_low);
    $("settings-retention").value = settingsPolicy.retention_days;
    $("settings-policy-impact").textContent = settingsPolicy.impact;
    $("settings-idle-presets").innerHTML = settingsPolicy.idle.presets.map((preset) => `
      <button class="settings-preset ${preset.id === settingsPolicy.idle.preset ? "active" : ""}" data-settings-idle="${escapeHtml(preset.id)}" type="button">
        <strong>${escapeHtml(preset.label)}</strong>
        <span>${escapeHtml(preset.description)}</span>
      </button>`).join("");
    $("settings-idle-impact").textContent = settingsPolicy.idle.seconds
      ? `本地模型空闲 ${settingsPolicy.idle.label}后自动释放，使用时会自动拉起。`
      : "本地模型保持常驻，不自动释放。";
    renderIdleTargets();
  }

  function selectedSettingsPreset() {
    return document.querySelector("[data-settings-preset].active")?.dataset.settingsPreset || "standard";
  }

  function selectedIdlePreset() {
    return document.querySelector("[data-settings-idle].active")?.dataset.settingsIdle || "30m";
  }

  function idleStateText(idle) {
    return {
      running: "运行中",
      busy: idle.blocked_reason || "使用中",
      unloaded: "模型已移出",
      released: "已释放",
      due: "待释放",
      quit_due: "待退出应用",
      off: "保持常驻",
      kept: "常驻不释放",
      remote: "远程",
    }[idle.state] || idle.state;
  }

  function renderIdleTargets() {
    const targets = settingsPolicy?.idle?.targets || [];
    if (!targets.length) {
      $("settings-idle-targets").innerHTML = '<p class="empty">暂无运行中的本地模型或服务</p>';
      return;
    }
    $("settings-idle-targets").innerHTML = targets.map((item) => {
      const idle = item;
      const minutes = idle.release_at
        ? Math.max(0, Math.ceil((idle.release_at * 1000 - Date.now()) / 60000))
        : null;
      return `
        <article class="idle-target state-${escapeHtml(idle.state)}">
          <div><strong>${escapeHtml(item.name)}</strong><p>${escapeHtml(idleStateText(idle))}${minutes !== null && idle.state === "running" ? ` · 约 ${minutes} 分钟后释放` : ""}</p></div>
          <button class="btn btn-secondary btn-xs" data-idle-release="${escapeHtml(item.capability_id)}" type="button" ${idle.can_release ? "" : "disabled"}>立即释放</button>
        </article>`;
    }).join("");
  }

  async function releaseIdle(capabilityId) {
    try {
      const response = await api("/api/v1/admin/idle/release", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ capability_id: capabilityId }),
      });
      const state = response.data?.state;
      if (state === "busy") {
        showToast(`暂不可释放：${response.data.message || "使用中"}`, "info");
      } else if (state === "failed") {
        showToast(`释放失败：${response.data.message || "未知错误"}`, "error");
      } else if (state === "remote") {
        showToast("远程引擎不占本机内存", "info");
      } else {
        showToast("已开始释放本地模型", "success");
      }
      await Promise.all([loadSettingsPolicy(), loadSettingsCapabilities(), refresh()]);
    } catch (error) {
      showToast(`释放失败：${error.message}`, "error");
    }
  }

  function renderPolicyPreview() {
    const preset = settingsPolicy?.presets.find((item) => item.id === selectedSettingsPreset());
    if (!preset) return;
    $("settings-policy-impact").textContent = `${preset.label}模式：${preset.description}`;
  }

  async function saveSettings() {
    if (!settingsPolicy) return;
    const button = $("settings-submit");
    const retention = Number($("settings-retention").value);
    button.disabled = true;
    $("settings-state").textContent = "正在应用…";
    try {
      await api("/api/v1/admin/settings/policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          generation: settingsPolicy.generation,
          preset: selectedSettingsPreset(),
          idle_release: selectedIdlePreset(),
          retention_days: retention || undefined,
          alerts: {
            service_offline: $("settings-alert-service").checked,
            job_failed: $("settings-alert-job").checked,
            disk_low: $("settings-alert-disk").checked,
          },
        }),
      });
      $("settings-state").textContent = "已应用";
      showToast("运行策略已应用", "success");
      await loadSettings();
      await loadSettingsPolicy();
    } catch (error) {
      $("settings-state").textContent = error.message;
      showToast(`应用失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function loadSettingsCapabilities() {
    try {
      const response = await api("/api/v1/admin/capabilities");
      capabilityRows = response.data || [];
      renderSettingsCapabilities();
    } catch (error) {
      $("settings-capability-list").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  function capabilityLabel(name) {
    return {
      "tts.speak": "语音合成",
      "image.generate": "图片生成",
      "svg.image_to_svg": "图片转矢量",
      "ocr.image": "文字识别",
    }[name] || name;
  }

  function capabilityDisplay(item) {
    return item.label || item.ui?.label || item.model_id || capabilityLabel(item.name);
  }

  function renderSettingsCapabilities() {
    if (!capabilityRows.length) {
      $("settings-capability-list").innerHTML = '<p class="empty">暂无能力</p>';
      return;
    }
    $("settings-capability-list").innerHTML = capabilityRows.map((item) => `
      <article class="capability-setting-row state-${escapeHtml(item.state)}">
        <div class="capability-setting-main">
          <div><strong>${escapeHtml(capabilityDisplay(item))}</strong><span class="store-state-badge ${escapeHtml(item.state)}">${escapeHtml({
            active: "可用",
            disabled: "已停用",
            broken: "依赖异常",
            archived: "已归档",
            testing: "测试中",
            draft: "待测试",
          }[item.state] || item.state)}</span></div>
          <p>${escapeHtml(item.service_name || item.service_id)} · ${escapeHtml(item.reason || "依赖正常")}</p>
          ${item.requirement_details?.length ? `<div class="capability-requirements">${item.requirement_details.map((requirement) => `
            <span class="capability-requirement ${requirement.present ? "ready" : "missing"}">
              ${escapeHtml(requirement.name)}${requirement.present ? " · 就绪" : requirement.missing_weights ? ` · 缺 ${requirement.missing_weights} 个权重` : " · 未登记"}
            </span>`).join("")}</div>` : ""}
          ${item.engine_id ? `<div class="capability-requirements"><span class="capability-requirement ${item.model_loaded ? "ready" : "missing"}">${item.model_loaded ? `已加载${item.model_size ? ` · ${escapeHtml(fmtBytes(item.model_size))}` : ""}` : item.model_loading ? "加载中" : "未加载"}</span></div>` : ""}
          ${item.idle && item.idle.state !== "remote" ? `<div class="capability-requirements"><span class="capability-requirement ${item.idle.state === "released" || item.idle.state === "unloaded" ? "ready" : "missing"}">空闲释放 · ${escapeHtml(idleStateText(item.idle))}</span></div>` : ""}
        </div>
        <div class="capability-setting-actions">
          ${item.idle?.can_release ? `<button class="btn btn-secondary btn-xs" data-idle-release="${escapeHtml(item.idle.capability_id)}" type="button">立即释放</button>` : ""}
          ${item.engine_mode === "local" ? `<button class="btn btn-secondary btn-xs" data-capability-model-load="${escapeHtml(item.model_id)}" type="button" ${item.model_loaded || item.model_loading || item.available === false ? "disabled" : ""}>载入内存</button>` : ""}
          ${item.engine_mode === "local" ? `<button class="btn btn-secondary btn-xs" data-capability-model-unload="${escapeHtml(item.model_id)}" type="button" ${!item.model_loaded || item.model_loading || item.available === false ? "disabled" : ""}>移出内存</button>` : ""}
          ${item.available && item.panel_key ? `<button class="btn btn-primary btn-xs" data-capability-play="${escapeHtml(item.panel_key)}" type="button">打开试玩</button>` : ""}
          ${item.requirement_details?.some((requirement) => !requirement.present) ? `<button class="btn btn-secondary btn-xs" data-capability-install="${escapeHtml(item.requirement_details.find((requirement) => !requirement.present).id)}" type="button">去安装</button>` : ""}
          <button class="btn btn-secondary btn-xs" data-capability-link="${escapeHtml(item.model_id || item.service_id)}" type="button">${item.engine_id ? "查看模型" : "查看服务"}</button>
          ${item.state !== "archived" ? `<button class="btn btn-secondary btn-xs" data-capability-test="${escapeHtml(item.id)}" type="button">测试</button>` : ""}
          ${item.state === "disabled" ? `<button class="btn btn-primary btn-xs" data-capability-enable="${escapeHtml(item.id)}" type="button">启用</button>` : ""}
          ${item.state !== "disabled" && item.state !== "archived" ? `<button class="btn btn-secondary btn-xs" data-capability-disable="${escapeHtml(item.id)}" type="button">停用</button>` : ""}
          ${item.state === "disabled" || item.state === "broken" ? `<button class="btn btn-secondary btn-xs" data-capability-archive="${escapeHtml(item.id)}" type="button">归档</button>` : ""}
        </div>
      </article>`).join("");
  }

  async function capabilityAction(id, action) {
    const button = document.querySelector(`[data-capability-${action}="${CSS.escape(id)}"]`);
    if (button) button.disabled = true;
    try {
      const response = await api(`/api/v1/admin/capabilities/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (action === "test") {
        showToast("正在测试依赖", "info");
        await waitCapabilityProbe(response.data.probe_id);
      } else {
        showToast(action === "enable" ? "能力已启用" : action === "disable" ? "能力已停用" : "能力已归档", "success");
      }
      await Promise.all([loadSettingsCapabilities(), loadPublicCapabilities()]);
    } catch (error) {
      showToast(`操作失败：${error.message}`, "error");
      if (button) button.disabled = false;
    }
  }

  async function waitCapabilityProbe(probeId) {
    for (let attempt = 0; attempt < 180; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const response = await api(`/api/probes/${encodeURIComponent(probeId)}`);
      if (response.data.status === "running") continue;
      if (response.data.status === "ok") {
        showToast("能力测试通过", "success");
      } else {
        showToast(`能力测试失败：${response.data.detail || "未知原因"}`, "error");
      }
      return;
    }
    showToast("测试超时", "error");
  }

  async function loadPublicCapabilities() {
    try {
      const response = await api("/api/v1/capabilities");
      playgroundCapabilities = Object.fromEntries(
        (response.data || []).filter((item) => item.panel_key).map((item) => [item.panel_key, item])
      );
    } catch (_) {
      playgroundCapabilities = {};
    }
    renderPlaygroundCapabilityState();
  }

  function renderPlaygroundCapabilityState() {
    document.querySelectorAll("[data-playground-tab]").forEach((button) => {
      const key = button.dataset.playgroundTab;
      const item = playgroundCapabilities[key];
      if (!item) return;
      button.dataset.capabilityState = item.state;
      button.title = item.reason || "能力可用";
    });
  }

  async function toggleControl() {
    if (controlSettings == null) return;
    const enabled = !controlSettings.control_enabled;
    if (!(await confirmAction(enabled ? "恢复写控制？启停操作将可用。" : "切换为只读？已有操作可继续，新操作会被拒绝。"))) return;
    try {
      const response = await api("/api/v1/settings/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      controlSettings = response.data;
      renderControlBar();
      await loadSettings();
      renderActiveList();
      showToast(enabled ? "已恢复控制" : "已切换为只读", "success");
    } catch (error) {
      showToast(`切换失败：${error.message}`, "error");
    }
  }

  async function changeSettingsControl() {
    if (!controlSettings) return;
    const enabled = $("settings-control").value === "1";
    if (enabled === controlSettings.control_enabled) return;
    if (!(await confirmAction(enabled ? "恢复写操作？启停和任务提交将可用。" : "切换为只读？新任务和启停会暂停。"))) {
      $("settings-control").value = controlSettings.control_enabled ? "1" : "0";
      return;
    }
    try {
      const response = await api("/api/v1/settings/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      controlSettings = response.data;
      renderControlBar();
      await loadSettings();
      showToast(enabled ? "已恢复写操作" : "已切换为只读", "success");
    } catch (error) {
      $("settings-control").value = controlSettings.control_enabled ? "1" : "0";
      showToast(`切换失败：${error.message}`, "error");
    }
  }

  async function createSnapshot() {
    const button = $("snapshot-now");
    button.disabled = true;
    try {
      const response = await api("/api/v1/admin/snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "manual-ui" }),
      });
      showToast(`快照已创建：${response.data.id.slice(0, 24)}`, "success");
      await loadSettings();
    } catch (error) {
      showToast(`快照失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function runRestoreDrill() {
    const button = $("restore-drill");
    button.disabled = true;
    try {
      const response = await api("/api/v1/admin/restore-drill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      showToast(`恢复演练通过：完整性 ${response.data.integrity}`, "success");
    } catch (error) {
      showToast(`恢复演练失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function settingsSnapshot() {
    await settingsSnapshotFor("settings-snapshot-now");
  }

  async function settingsSnapshotFor(buttonId) {
    const button = $(buttonId);
    button.disabled = true;
    try {
      await api("/api/v1/admin/snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "settings-ui" }),
      });
      showToast("备份已创建", "success");
      await loadSettings();
    } catch (error) {
      showToast(`备份失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function settingsRestoreDrill() {
    const button = $("settings-restore-drill");
    button.disabled = true;
    try {
      const response = await api("/api/v1/admin/restore-drill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      showToast("备份检查通过", "success");
    } catch (error) {
      showToast(`备份检查失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function cleanupSettings() {
    if (!(await confirmAction("清理已过期产物？未过期产物不会删除。"))) return;
    const button = $("settings-cleanup");
    button.disabled = true;
    try {
      const response = await api("/api/v1/admin/artifacts/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      showToast(`已清理 ${response.data.removed} 项，释放 ${fmtBytes(response.data.freed_bytes)}`, "success");
      await loadSettings();
    } catch (error) {
      showToast(`清理失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function loadSettingsHistory() {
    try {
      const response = await api("/api/v1/admin/settings/revisions?limit=30");
      renderSettingsHistory(response.data || []);
    } catch (error) {
      $("settings-history").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  function renderSettingsHistory(rows) {
    if (!rows.length) {
      $("settings-history").innerHTML = '<p class="empty">暂无变更</p>';
      return;
    }
    $("settings-history").innerHTML = rows.map((row) => `
      <article class="settings-history-row">
        <div><strong>${escapeHtml(row.summary)}</strong><p>${fmtTime(row.created_at)} · ${escapeHtml(row.actor)} · ${row.source === "capability" ? "能力" : "运行策略"}</p></div>
        ${row.state === "applied" ? `<button class="btn btn-secondary btn-xs" data-settings-undo="${escapeHtml(row.id)}" data-settings-source="${escapeHtml(row.source || "policy")}" type="button">撤销</button>` : '<span class="badge">已撤销</span>'}
        <details><summary>技术详情</summary><pre>${escapeHtml(JSON.stringify({ before: row.before, after: row.after }, null, 2))}</pre></details>
      </article>`).join("");
  }

  async function undoSetting(revisionId, source = "policy") {
    if (!(await confirmAction("撤销这次变更？平台会恢复变更前的状态。"))) return;
    const endpoint = source === "capability"
      ? `/api/v1/admin/capabilities/revisions/${encodeURIComponent(revisionId)}/undo`
      : `/api/v1/admin/settings/revisions/${encodeURIComponent(revisionId)}/undo`;
    try {
      await api(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      showToast("变更已撤销", "success");
      const reloads = [loadSettings(), loadSettingsHistory()];
      if (source === "capability") reloads.push(loadSettingsCapabilities());
      await Promise.all(reloads);
    } catch (error) {
      showToast(`撤销失败：${error.message}`, "error");
    }
  }

  async function runControlAction(id, action, button) {
    if (!controlSettings?.control_enabled) {
      showToast("平台处于只读模式", "error");
      return;
    }
    const item = services.find((row) => row.id === id);
    const control = item?.control;
    if (!control) return;
    const actionLabel = { start: "启动", stop: "停止", restart: "重启" }[action] || action;
    controlStates[id] = { state: "preflight", message: "预检中" };
    button.disabled = true;
    renderActiveList();
    try {
      const preflight = await api(`/api/v1/services/${encodeURIComponent(id)}/preflight`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const failed = (preflight.data.checks || []).filter((row) => !row.ok);
      if (!preflight.data.ok) {
        controlStates[id] = { state: "failed", message: "预检失败" };
        renderActiveList();
        showToast(`${actionLabel}预检失败：${failed.map((row) => row.detail).join("；")}`, "error");
        return;
      }
      const checks = (preflight.data.checks || []).map((row) => `· ${row.detail}`).join("\n");
      if (!(await confirmAction(`确认${actionLabel} ${item.name}？\n\n${checks}`))) {
        delete controlStates[id];
        renderActiveList();
        return;
      }
      controlStates[id] = { state: "queued", message: "已提交" };
      renderActiveList();
      const response = await api(`/api/v1/services/${encodeURIComponent(id)}/operations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "If-Match": `"${control.generation}"`,
          "Idempotency-Key": `${id}-${action}-${Date.now()}`,
        },
        body: JSON.stringify({ action }),
      });
      const operationId = response.data.id;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const result = await api(`/api/v1/operations/${encodeURIComponent(operationId)}`);
        const state = result.data.state;
        controlStates[id] = {
          state,
          message: state === "running" ? "执行中" : state === "queued" ? "排队中" : state,
        };
        renderActiveList();
        if (!["queued", "running"].includes(state)) {
          showToast(
            state === "succeeded" ? `${actionLabel}完成` : `${actionLabel}失败：${result.data.detail || state}`,
            state === "succeeded" ? "success" : "error",
          );
          break;
        }
      }
      await refresh();
      await loadSettings();
    } catch (error) {
      controlStates[id] = { state: "failed", message: error.message };
      showToast(`${actionLabel}失败：${error.message}`, "error");
      renderActiveList();
    } finally {
      button.disabled = false;
    }
  }

  function renderAudit(rows) {
    const target = $("audit-list");
    if (!rows.length) {
      target.innerHTML = `<p class="empty">暂无审计记录</p>`;
      return;
    }
    const visible = rows.slice(0, pageLimits.audit);
    target.innerHTML = visible.map((row) => {
      const detail = row.detail || {};
      const summary = detail.error || detail.action
        || (detail.enabled == null ? "" : `enabled=${detail.enabled}`);
      return `
        <article class="audit-row">
          <time>${fmtTime(row.ts)}</time>
          <span class="audit-result ${escapeHtml(row.result)}">${escapeHtml(row.result)}</span>
          <div><strong>${escapeHtml(row.action)}</strong>
          <p>${escapeHtml(row.resource)} ${escapeHtml(summary || "")}</p></div>
        </article>`;
    }).join("") + loadMoreButton("audit", rows.length, visible.length);
  }

  async function loadAudit() {
    const params = new URLSearchParams({ limit: "100" });
    const actor = $("audit-actor")?.value.trim();
    const action = $("audit-action")?.value.trim();
    const result = $("audit-result")?.value;
    if (actor) params.set("actor_id", actor);
    if (action) params.set("action", action);
    if (result) params.set("result", result);
    try {
      const response = await api(`/api/v1/audit?${params}`);
      auditRows = response.data || [];
      renderAudit(auditRows);
    } catch (error) {
      $("audit-list").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  const jobLabels = {
    queued: "排队", starting: "准备", running: "运行中",
    succeeded: "完成", failed: "失败", cancelled: "已取消",
  };

  function artifactUrl(id, inline = false) {
    const params = new URLSearchParams();
    if (inline) params.set("inline", "1");
    if (token) params.set("token", token);
    return `/api/v1/artifacts/${encodeURIComponent(id)}/content?${params}`;
  }

  function cloneAudioUrl(id) {
    const params = new URLSearchParams();
    if (token) params.set("token", token);
    return `/api/v1/tts/clones/${encodeURIComponent(id)}/audio?${params}`;
  }

  function setPlaygroundTab(tab, focus = false) {
    const tabs = ["video", "image", "tts", "svg", "ocr"];
    playgroundTab = tabs.includes(tab) ? tab : "video";
    document.querySelectorAll("[data-playground-tab]").forEach((button) => {
      const active = button.dataset.playgroundTab === playgroundTab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
      if (active && focus) button.focus();
    });
    $("playground-video-panel").hidden = playgroundTab !== "video";
    $("playground-image-panel").hidden = playgroundTab !== "image";
    $("playground-tts-panel").hidden = playgroundTab !== "tts";
    $("playground-svg-panel").hidden = playgroundTab !== "svg";
    $("playground-ocr-panel").hidden = playgroundTab !== "ocr";
    if (playgroundTab === "video") {
      loadVideoStudio();
    } else if (playgroundTab === "image") {
      loadMediaStudio("image");
    } else if (playgroundTab === "tts") {
      loadTtsStudio();
      loadJobs();
    } else if (playgroundTab === "ocr") {
      loadMediaStudio("ocr");
    } else {
      loadMediaStudio("svg");
    }
  }

  function mediaState(tab) {
    if (tab === "image") {
      return { capability: imageCapability, service: imageService };
    }
    if (tab === "ocr") {
      return { capability: ocrCapability, service: ocrService };
    }
    return { capability: svgCapability, service: svgService };
  }

  function mediaDom(tab) {
    return {
      submit: `${tab}-submit`,
      state: `${tab}-form-state`,
      service: `${tab}-service-state`,
      jobs: `${tab}-job-list`,
      result: `${tab}-result`,
      subtitle: `${tab}-result-subtitle`,
    };
  }

  function updateMediaSubmitState(tab) {
    const isImage = tab === "image";
    const dom = mediaDom(tab);
    const button = $(dom.submit);
    const state = $(dom.state);
    const { capability, service } = mediaState(tab);
    if (!button || !state) return;
    if (!controlSettings?.control_enabled) {
      button.disabled = true;
      state.textContent = "平台处于只读模式";
      return;
    }
    if (!capability) {
      button.disabled = true;
      state.textContent = "能力已停用或不可用";
      return;
    }
    if (capability.available === false) {
      button.disabled = true;
      state.textContent = capability.reason || "能力已停用或不可用";
      return;
    }
    if (!service || service.status === "offline" || service.status === "disabled") {
      button.disabled = true;
      state.textContent = service?.status === "disabled" ? "服务已停用" : "本地服务离线";
      return;
    }
    const pending = tab === "ocr" ? ocrPendingFile : svgPendingFile;
    if (!isImage && !pending) {
      button.disabled = true;
      state.textContent = tab === "ocr" ? "上传图片后即可识别" : "上传图片后即可矢量化";
      return;
    }
    button.disabled = false;
    state.textContent = isImage
      ? "生成通常需要 30 秒到数分钟"
      : tab === "ocr"
        ? "将使用本地 OCR 模型读取"
        : "将使用本地 SVG 模型重绘";
  }

  function renderMediaService(tab, status) {
    const box = $(mediaDom(tab).service);
    if (!box) return;
    const service = mediaState(tab).service;
    if (!service) {
      box.className = "tts-service-state warn";
      box.innerHTML = '<span class="tts-service-dot" aria-hidden="true"></span><span>服务未登记</span>';
    } else if (service.status === "online" || service.status === "degraded") {
      box.className = "tts-service-state ok";
      box.innerHTML = `<span class="tts-service-dot" aria-hidden="true"></span><span>${escapeHtml(service.name)} · ${service.status === "online" ? "在线" : "异常"}</span>`;
    } else {
      box.className = "tts-service-state warn";
      box.innerHTML = `<span class="tts-service-dot" aria-hidden="true"></span><span>${escapeHtml(service.name)} · ${service.status === "disabled" ? "已停用" : "离线"}</span>`;
    }
    updateMediaSubmitState(tab);
  }

  function videoRefLabel(index) {
    if (index === 0) return "首帧";
    if (index === 1) return "尾帧";
    return `参考 ${index + 1}`;
  }

  function renderVideoRefs() {
    const list = $("video-ref-list");
    if (!list) return;
    $("video-ref-count").textContent = `${videoRefs.length} / 4`;
    list.innerHTML = videoRefs.map((ref, index) => `
      <span class="video-ref-item">
        <img src="${ref.dataUrl}" alt="">
        <span>${videoRefLabel(index)}</span>
        <button type="button" data-video-ref-remove="${index}" aria-label="移除${videoRefLabel(index)}">×</button>
      </span>`).join("");
  }

  function readVideoRef(file) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(32, Math.round(image.width * scale));
        canvas.height = Math.max(32, Math.round(image.height * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(image.src);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      image.onerror = (error) => {
        URL.revokeObjectURL(image.src);
        reject(error);
      };
      image.src = URL.createObjectURL(file);
    });
  }

  async function addVideoRefs(files) {
    for (const file of files) {
      if (videoRefs.length >= 4) break;
      if (!file.type.startsWith("image/")) continue;
      try {
        videoRefs.push({ name: file.name, dataUrl: await readVideoRef(file) });
      } catch (_) { /* 跳过无法读取的文件 */ }
    }
    renderVideoRefs();
  }

  function videoJobState(job) {
    const state = String(job.state || job.status || "queued");
    return {
      queued: "排队中",
      in_progress: "生成中",
      running: "生成中",
      completed: "完成",
      failed: "失败",
      cancelled: "已取消",
    }[state] || state;
  }

  function renderVideoJobs() {
    const target = $("video-job-list");
    if (!target) return;
    if (!videoJobs.length) {
      target.innerHTML = '<p class="empty">还没有视频生成记录</p>';
      return;
    }
    target.innerHTML = videoJobs.map((job) => `
      <article class="media-history-row${job.id === videoJobId ? " selected" : ""}" data-video-job="${escapeHtml(job.id)}">
        <span class="media-history-placeholder" aria-hidden="true">
          <svg viewBox="0 0 24 24"><rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg>
        </span>
        <span class="media-history-copy">
          <strong>${escapeHtml(job.prompt || "视频任务")}</strong>
          <span>${fmtTime(job.created_at)} · ${escapeHtml(videoJobState(job))}</span>
        </span>
        <span class="job-state ${escapeHtml(job.state || "")}">${escapeHtml(videoJobState(job))}</span>
        ${["queued", "in_progress", "running"].includes(job.state) ? "" : `<button class="media-history-delete" type="button" data-video-delete="${escapeHtml(job.id)}" title="删除记录" aria-label="删除记录">×</button>`}
      </article>`).join("");
  }

  async function loadVideoJobs() {
    try {
      const response = await api("/api/v1/videos");
      videoJobs = response.data || [];
      renderVideoJobs();
    } catch (_) {
      videoJobs = [];
      renderVideoJobs();
    }
  }

  async function openVideoJob(id) {
    videoJobId = id;
    renderVideoJobs();
    try {
      const job = await api(`/api/v1/videos/${encodeURIComponent(id)}`);
      renderVideoResult(job);
      if (["queued", "in_progress", "running"].includes(job.state)) pollVideo();
    } catch (error) {
      showToast(error.message || "读取记录失败", "error");
    }
  }

  async function deleteVideoJob(id) {
    try {
      await api(`/api/v1/videos/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "X-Confirm": "true" },
      });
      if (videoJobId === id) {
        videoJobId = "";
        $("video-result").innerHTML = '<div class="tts-result-empty"><strong>视频会出现在这里</strong><span>pi-H3 2 步用于快速预览，完成后可播放或下载</span></div>';
        $("video-result-subtitle").textContent = "等待提交";
      }
      await loadVideoJobs();
    } catch (error) {
      showToast(error.message || "删除失败", "error");
    }
  }

  async function clearVideoJobs() {
    if (!(await confirmAction("清空全部已结束的视频生成记录？"))) return;
    try {
      await api("/api/v1/videos", {
        method: "DELETE",
        headers: { "X-Confirm": "true" },
      });
      videoJobId = "";
      await loadVideoJobs();
    } catch (error) {
      showToast(error.message || "清空失败", "error");
    }
  }

  function videoServiceState(tone, text) {
    const box = $("video-service-state");
    if (!box) return;
    box.className = `tts-service-state ${tone}`;
    box.innerHTML = `<span class="tts-service-dot" aria-hidden="true"></span><span>${escapeHtml(text)}</span>`;
  }

  function updateVideoSubmitState() {
    const button = $("video-submit");
    if (!button) return;
    button.disabled = videoSubmitting || !$("video-prompt")?.value.trim();
  }

  async function loadVideoStudio() {
    renderVideoRefs();
    try {
      const response = await api("/api/services");
      const service = (response.data || []).find((item) => item.id === "pi-h3");
      if (!service) {
        videoServiceState("warn", "视频服务未配置");
      } else if (["online", "degraded"].includes(service.status)) {
        videoServiceState("", `pi-H3 在线 · 端口 ${service.port}`);
      } else {
        videoServiceState("warn", "pi-H3 离线，先检查 166");
      }
    } catch (error) {
      videoServiceState("warn", error.message || "视频服务不可用");
    }
    updateVideoSubmitState();
    await loadVideoJobs();
  }

  function renderVideoResult(job) {
    const box = $("video-result");
    const subtitle = $("video-result-subtitle");
    if (!box || !subtitle) return;
    const state = String(job.status || job.state || "queued");
    subtitle.textContent = state === "completed"
      ? `完成 · ${Number(job.elapsed_s || 0).toFixed(1)} s`
      : state === "failed" ? "生成失败" : "正在生成";
    if (state === "completed") {
      const url = `/api/v1/videos/${encodeURIComponent(job.id)}/content`;
      box.innerHTML = `
        <div class="media-video-frame"><video controls autoplay playsinline src="${escapeHtml(url)}"></video></div>
        <div class="media-result-actions">
          <a class="btn btn-secondary btn-xs" href="${escapeHtml(url)}" download="${escapeHtml(job.id)}.mp4">下载视频</a>
          <span class="tts-result-meta">${Number(job.width || 0)} × ${Number(job.height || 0)} · ${Number(job.frames || 0)} 帧</span>
        </div>`;
      return;
    }
    if (state === "failed") {
      box.innerHTML = `<div class="tts-result-empty"><strong>生成失败</strong><span>${escapeHtml(job.error || "服务返回失败")}</span></div>`;
      return;
    }
    const progress = Math.max(0, Math.min(100, Number(job.progress || 0)));
    box.innerHTML = `
      <div class="tts-result-empty">
        <strong>${progress ? `已生成 ${progress}%` : "已排队"}</strong>
        <span>${escapeHtml(String(job.size || ""))} · ${Number(job.frames || 0)} 帧 · 完成后自动播放</span>
      </div>
      <div class="store-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><span style="width:${progress}%"></span></div>`;
  }

  async function pollVideo() {
    clearTimeout(videoPollTimer);
    if (!videoJobId) return;
    try {
      const job = await api(`/api/v1/videos/${encodeURIComponent(videoJobId)}`);
      renderVideoResult(job);
      if (["queued", "in_progress", "running"].includes(String(job.status || job.state || ""))) {
        videoPollTimer = setTimeout(pollVideo, 1500);
      } else {
        $("video-form-state").textContent = job.status === "completed" ? "生成完成" : "生成结束";
        loadVideoJobs();
      }
    } catch (error) {
      $("video-form-state").textContent = error.message || "读取任务失败";
      videoPollTimer = setTimeout(pollVideo, 2500);
    }
  }

  async function submitVideo(event) {
    event.preventDefault();
    if (videoSubmitting) return;
    const prompt = $("video-prompt").value.trim();
    if (!prompt) return;
    const body = {
      prompt,
      size: $("video-size").value,
      frames: Number($("video-frames").value),
      audio: $("video-audio").value,
      images: videoRefs.map((ref) => ref.dataUrl),
    };
    const seed = $("video-seed").value.trim();
    if (seed) body.seed = Number(seed);
    videoSubmitting = true;
    updateVideoSubmitState();
    $("video-form-state").textContent = "正在提交";
    $("video-result-subtitle").textContent = "正在生成";
    $("video-result").innerHTML = `<div class="tts-result-empty"><strong>已提交</strong><span>pi-H3 2 步预热服务正在排队</span></div>`;
    try {
      const response = await api("/api/v1/videos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      videoJobId = response.data?.id || response.id || "";
      renderVideoResult(response.data || response);
      $("video-form-state").textContent = "生成中";
      loadVideoJobs();
      pollVideo();
    } catch (error) {
      $("video-form-state").textContent = error.message || "提交失败";
      $("video-result").innerHTML = `<div class="tts-result-empty"><strong>提交失败</strong><span>${escapeHtml(error.message || "视频服务不可用")}</span></div>`;
    } finally {
      videoSubmitting = false;
      updateVideoSubmitState();
    }
  }

  async function loadMediaStudio(tab) {
    try {
      const [capabilityResponse, serviceResponse] = await Promise.all([
        api("/api/v1/capabilities"),
        api("/api/services"),
      ]);
      const name = {
        image: "image.generate",
        svg: "svg.image_to_svg",
        ocr: "ocr.image",
      }[tab];
      const capability = (capabilityResponse.data || []).find((item) => item.name === name) || null;
      const service = (serviceResponse.data || []).find((item) => (
        item.id === capability?.service_id
        || item.kind === tab
      )) || null;
      if (tab === "image") {
        imageCapability = capability;
        imageService = service;
      } else if (tab === "ocr") {
        ocrCapability = capability;
        ocrService = service;
      } else {
        svgCapability = capability;
        svgService = service;
      }
      renderMediaService(tab);
      await loadMediaJobs(tab, true);
    } catch (error) {
      const box = $(mediaDom(tab).service);
      if (box) {
        box.className = "tts-service-state warn";
        box.innerHTML = `<span class="tts-service-dot" aria-hidden="true"></span><span>${escapeHtml(error.message)}</span>`;
      }
      updateMediaSubmitState(tab);
    }
  }

  function mediaJobsSignatureOf(rows) {
    return rows.map((job) => [
      job.id,
      job.state,
      job.finished_at || "",
      job.error || "",
      (job.artifacts || []).map((item) => `${item.id}:${item.bytes}`).join(","),
    ].join(":")).join("|");
  }

  function mediaArtifact(job) {
    return job.artifacts?.[0] || null;
  }

  function mediaJobPreview(job) {
    const artifact = mediaArtifact(job);
    if (!artifact || !String(artifact.mime || "").startsWith("image/")) return "";
    return artifactUrl(artifact.id, true);
  }

  function renderMediaJobs(tab, rows) {
    const target = $(mediaDom(tab).jobs);
    if (!target) return;
    if (!rows.length) {
      const label = { image: "出图", svg: "矢量化", ocr: "识别" }[tab];
      target.innerHTML = `<p class="empty">还没有${label}记录</p>`;
      return;
    }
    const activeId = {
      image: activeImageJobId,
      svg: activeSvgJobId,
      ocr: activeOcrJobId,
    }[tab];
    target.innerHTML = rows.slice(0, 30).map((job) => {
      const preview = mediaJobPreview(job);
      const title = tab === "image"
        ? String(job.params?.prompt || "生图任务")
        : tab === "ocr"
          ? `文字识别 · ${String(job.params?.task || "plain_ocr")}`
          : `SVG 矢量化 · 自由度 ${Number(job.params?.temperature || 0).toFixed(2)}`;
      return `
        <article class="media-history-row${job.id === activeId ? " selected" : ""}" data-media-job="${escapeHtml(job.id)}">
          ${preview ? `<img src="${escapeHtml(preview)}" alt="">` : '<span class="media-history-placeholder" aria-hidden="true"></span>'}
          <span class="media-history-copy">
            <strong>${escapeHtml(title)}</strong>
            <span>${fmtTime(job.created_at)} · ${escapeHtml(jobLabels[job.state] || job.state)}</span>
          </span>
          <span class="job-state ${escapeHtml(job.state)}">${escapeHtml(jobLabels[job.state] || job.state)}</span>
          ${["queued", "starting", "running"].includes(job.state) ? "" : `<button class="media-history-delete" type="button" data-media-delete="${escapeHtml(job.id)}" title="删除记录" aria-label="删除记录">×</button>`}
        </article>`;
    }).join("");
  }

  function PathName(value) {
    return String(value || "").split("/").pop() || "上传图片";
  }

  async function loadMediaJobs(tab, force = false) {
    try {
      const response = await api("/api/v1/jobs?limit=60");
      const name = {
        image: "image.generate",
        svg: "svg.image_to_svg",
        ocr: "ocr.image",
      }[tab];
      const rows = (response.data || []).filter((job) => job.capability_name === name);
      const signature = mediaJobsSignatureOf(rows);
      const previous = {
        image: imageJobsSignature,
        svg: svgJobsSignature,
        ocr: ocrJobsSignature,
      }[tab];
      if (!force && signature === previous) return;
      if (tab === "image") {
        imageJobsSignature = signature;
        imageJobs = rows;
      } else if (tab === "ocr") {
        ocrJobsSignature = signature;
        ocrJobs = rows;
      } else {
        svgJobsSignature = signature;
        svgJobs = rows;
      }
      renderMediaJobs(tab, rows);
    } catch (error) {
      const target = $(mediaDom(tab).jobs);
      if (target) target.innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function pollJob(jobId, onUpdate, interval = 1400) {
    let failures = 0;
    while (true) {
      try {
        const response = await api(`/api/v1/jobs/${encodeURIComponent(jobId)}`);
        failures = 0;
        onUpdate?.(response.data);
        if (["succeeded", "failed", "cancelled"].includes(response.data.state)) {
          return response.data;
        }
      } catch (error) {
        failures += 1;
        if (failures >= 4) throw error;
      }
      await delay(interval);
    }
  }

  function imageResultKeyOf(job) {
    return [
      job.id,
      job.state,
      job.finished_at || "",
      job.error || "",
      job.artifacts?.[0]?.id || "",
    ].join(":");
  }

  function renderImageResultEmpty(message = "等待提交") {
    imageResultKey = "";
    $("image-result-subtitle").textContent = message;
    $("image-result").innerHTML = `
      <div class="tts-result-empty">
        <span class="tts-result-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/></svg></span>
        <strong>图片会出现在这里</strong>
        <span>完成后可预览、下载或按原参数再生成</span>
      </div>`;
  }

  function renderImageResult(job, force = false) {
    const key = imageResultKeyOf(job);
    if (!force && key === imageResultKey) return;
    imageResultKey = key;
    const artifact = mediaArtifact(job);
    const prompt = String(job.params?.prompt || "");
    $("image-result-subtitle").textContent = `${jobLabels[job.state] || job.state} · ${fmtTime(job.created_at)}`;
    if (["queued", "starting", "running"].includes(job.state)) {
      $("image-result").innerHTML = `
        <div class="tts-result-pending">
          <span class="tts-pending-orbit" aria-hidden="true"></span>
          <strong>${escapeHtml(jobLabels[job.state] || job.state)}</strong>
          <span>${escapeHtml(prompt.slice(0, 54))}${prompt.length > 54 ? "…" : ""}</span>
          <button class="btn btn-secondary btn-xs" data-image-cancel type="button">取消生成</button>
        </div>`;
      return;
    }
    if (job.state === "failed" || job.state === "cancelled") {
      $("image-result").innerHTML = `
        <div class="tts-result-pending">
          <strong>${job.state === "failed" ? "生成失败" : "已取消"}</strong>
          <span>${escapeHtml(job.error || prompt.slice(0, 70))}</span>
          <button class="btn btn-secondary btn-xs" data-image-retry type="button">重新生成</button>
        </div>`;
      return;
    }
    if (!artifact) {
      renderImageResultEmpty("任务已完成，但产物已过期");
      return;
    }
    const url = artifactUrl(artifact.id, true);
    $("image-result").innerHTML = `
      <div class="media-image-frame"><img src="${escapeHtml(url)}" alt="${escapeHtml(prompt.slice(0, 80))}"></div>
      <div class="tts-result-meta">
        <span>${fmtBytes(artifact.bytes)}</span>
        <span>${escapeHtml(job.params?.width)} × ${escapeHtml(job.params?.height)}</span>
        <span>${escapeHtml(job.params?.steps)} 步</span>
        <span>${job.params?.seed != null ? `Seed ${escapeHtml(job.params.seed)}` : "随机 Seed"}</span>
      </div>
      <div class="media-result-actions">
        <a class="btn btn-primary btn-xs" href="${escapeHtml(artifactUrl(artifact.id))}">下载 PNG</a>
        <button class="btn btn-secondary btn-xs" data-image-retry type="button">再生成一版</button>
        <button class="btn btn-secondary btn-xs danger" data-image-delete type="button">删除记录</button>
        <button class="btn btn-secondary btn-xs" data-image-detail type="button">查看事件</button>
      </div>
      <div class="job-events" id="image-result-events" hidden></div>`;
  }

  function svgResultKeyOf(job) {
    return [
      job.id,
      job.state,
      job.finished_at || "",
      job.error || "",
      job.artifacts?.[0]?.id || "",
    ].join(":");
  }

  function renderSvgResultEmpty(message = "等待提交") {
    svgResultKey = "";
    $("svg-result-subtitle").textContent = message;
    $("svg-result").innerHTML = `
      <div class="tts-result-empty">
        <span class="tts-result-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 18c2-9 5-13 8-13s6 4 8 13"/><path d="M4 18h16"/></svg></span>
        <strong>矢量结果会出现在这里</strong>
        <span>可预览、下载 SVG，也可查看任务事件</span>
      </div>`;
  }

  function renderSvgResult(job, force = false) {
    const key = svgResultKeyOf(job);
    if (!force && key === svgResultKey) return;
    svgResultKey = key;
    const artifact = mediaArtifact(job);
    $("svg-result-subtitle").textContent = `${jobLabels[job.state] || job.state} · ${fmtTime(job.created_at)}`;
    if (["queued", "starting", "running"].includes(job.state)) {
      $("svg-result").innerHTML = `
        <div class="tts-result-pending">
          <span class="tts-pending-orbit" aria-hidden="true"></span>
          <strong>${escapeHtml(jobLabels[job.state] || job.state)}</strong>
          <span>${escapeHtml(PathName(job.params?.image))}</span>
          <button class="btn btn-secondary btn-xs" data-svg-cancel type="button">取消矢量化</button>
        </div>`;
      return;
    }
    if (job.state === "failed" || job.state === "cancelled") {
      $("svg-result").innerHTML = `
        <div class="tts-result-pending">
          <strong>${job.state === "failed" ? "矢量化失败" : "已取消"}</strong>
          <span>${escapeHtml(job.error || "任务未完成")}</span>
          <button class="btn btn-secondary btn-xs" data-svg-retry type="button">重新生成</button>
        </div>`;
      return;
    }
    if (!artifact) {
      renderSvgResultEmpty("任务已完成，但产物已过期");
      return;
    }
    $("svg-result").innerHTML = `
      <div class="media-svg-frame"><img src="${escapeHtml(artifactUrl(artifact.id, true))}" alt="矢量化结果"></div>
      <div class="tts-result-meta">
        <span>${fmtBytes(artifact.bytes)}</span>
        <span>${escapeHtml(job.params?.max_tokens)} token 上限</span>
        <span>自由度 ${Number(job.params?.temperature || 0).toFixed(2)}</span>
      </div>
      <div class="media-result-actions">
        <a class="btn btn-primary btn-xs" href="${escapeHtml(artifactUrl(artifact.id))}">下载 SVG</a>
        <button class="btn btn-secondary btn-xs" data-svg-copy type="button">复制源码</button>
        <button class="btn btn-secondary btn-xs" data-svg-retry type="button">再生成一版</button>
        <button class="btn btn-secondary btn-xs danger" data-svg-delete type="button">删除记录</button>
        <button class="btn btn-secondary btn-xs" data-svg-detail type="button">查看事件</button>
      </div>
      <div class="job-events" id="svg-result-events" hidden></div>`;
  }

  async function submitImage(event) {
    event.preventDefault();
    if (!controlSettings?.control_enabled) {
      showToast("平台处于只读模式", "error");
      return;
    }
    if (!imageCapability) {
      showToast("生图能力尚未注册", "error");
      return;
    }
    if (!imageService || imageService.status === "offline") {
      showToast("本地生图服务离线", "error");
      return;
    }
    const prompt = $("image-prompt").value.trim();
    if (!prompt) {
      showToast("请先描述画面", "error");
      $("image-prompt").focus();
      return;
    }
    const [width, height] = $("image-size").value.split("x").map(Number);
    const params = {
      prompt,
      width,
      height,
      steps: Number($("image-steps").value),
    };
    const negative = $("image-negative").value.trim();
    if (negative) params.negative = negative;
    const seed = $("image-seed").value.trim();
    if (seed) params.seed = Number(seed);
    const button = $("image-submit");
    button.disabled = true;
    $("image-form-state").textContent = "提交中";
    try {
      const response = await api(`/api/v1/capabilities/${encodeURIComponent(imageCapability.id)}/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      activeImageJobId = response.data.id;
      renderImageResult(response.data, true);
      await loadMediaJobs("image", true);
      showToast("生图任务已进入队列", "success");
      const finished = await pollJob(response.data.id, (job) => {
        renderImageResult(job);
        if (["succeeded", "failed", "cancelled"].includes(job.state)) loadMediaJobs("image", true);
      });
      showToast(finished.state === "succeeded" ? "图片生成完成" : `任务${jobLabels[finished.state] || finished.state}`, finished.state === "succeeded" ? "success" : "error");
    } catch (error) {
      $("image-form-state").textContent = error.message;
      showToast(`提交失败：${error.message}`, "error");
    } finally {
      updateMediaSubmitState("image");
    }
  }

  function clearSvgPending() {
    if (svgPendingUrl) URL.revokeObjectURL(svgPendingUrl);
    svgPendingFile = null;
    svgPendingUrl = null;
    $("svg-preview").hidden = true;
    $("svg-preview-image").removeAttribute("src");
    $("svg-file-input").value = "";
    updateMediaSubmitState("svg");
  }

  function inspectSvgFile(file) {
    if (!file) return;
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) {
      showToast("只支持 PNG、JPG 或 WEBP 图片", "error");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      showToast("图片不能超过 20 MB", "error");
      return;
    }
    clearSvgPending();
    svgPendingFile = file;
    svgPendingUrl = URL.createObjectURL(file);
    $("svg-preview-image").src = svgPendingUrl;
    $("svg-file-name").textContent = file.name;
    $("svg-file-size").textContent = fmtBytes(file.size);
    $("svg-preview").hidden = false;
    updateMediaSubmitState("svg");
  }

  async function submitSvg() {
    if (!controlSettings?.control_enabled) {
      showToast("平台处于只读模式", "error");
      return;
    }
    if (!svgCapability) {
      showToast("SVG 能力尚未注册", "error");
      return;
    }
    if (!svgService || svgService.status === "offline") {
      showToast("本地 SVG 服务离线", "error");
      return;
    }
    if (!svgPendingFile) {
      showToast("先选择一张图片", "error");
      return;
    }
    const button = $("svg-submit");
    button.disabled = true;
    $("svg-form-state").textContent = "上传图片";
    try {
      const image = await uploadFile(svgPendingFile);
      const params = {
        image,
        temperature: Number($("svg-temperature").value),
        max_tokens: Number($("svg-max-tokens").value),
      };
      $("svg-form-state").textContent = "提交中";
      const response = await api(`/api/v1/capabilities/${encodeURIComponent(svgCapability.id)}/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      activeSvgJobId = response.data.id;
      renderSvgResult(response.data, true);
      await loadMediaJobs("svg", true);
      showToast("矢量化任务已进入队列", "success");
      const finished = await pollJob(response.data.id, (job) => {
        renderSvgResult(job);
        if (["succeeded", "failed", "cancelled"].includes(job.state)) loadMediaJobs("svg", true);
      });
      showToast(finished.state === "succeeded" ? "SVG 生成完成" : `任务${jobLabels[finished.state] || finished.state}`, finished.state === "succeeded" ? "success" : "error");
    } catch (error) {
      $("svg-form-state").textContent = error.message;
      showToast(`提交失败：${error.message}`, "error");
    } finally {
      updateMediaSubmitState("svg");
    }
  }

  function ocrResultKeyOf(job) {
    return [
      job.id,
      job.state,
      job.finished_at || "",
      job.error || "",
      job.artifacts?.[0]?.id || "",
    ].join(":");
  }

  function renderOcrResultEmpty(message = "等待提交") {
    ocrResultKey = "";
    $("ocr-result-subtitle").textContent = message;
    $("ocr-result").innerHTML = `
      <div class="tts-result-empty">
        <span class="tts-result-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7V4h3M17 4h3v3M20 17v3h-3M7 20H4v-3"/><path d="M8 9h8M8 12h8M8 15h5"/></svg></span>
        <strong>识别文字会出现在这里</strong>
        <span>可复制或下载文本，也可查看任务事件</span>
      </div>`;
  }

  async function renderOcrResult(job, force = false) {
    const key = ocrResultKeyOf(job);
    if (!force && key === ocrResultKey) return;
    ocrResultKey = key;
    const artifact = mediaArtifact(job);
    $("ocr-result-subtitle").textContent = `${jobLabels[job.state] || job.state} · ${fmtTime(job.created_at)}`;
    if (["queued", "starting", "running"].includes(job.state)) {
      $("ocr-result").innerHTML = `
        <div class="tts-result-pending">
          <span class="tts-pending-orbit" aria-hidden="true"></span>
          <strong>${escapeHtml(jobLabels[job.state] || job.state)}</strong>
          <span>${escapeHtml(PathName(job.params?.image))}</span>
          <button class="btn btn-secondary btn-xs" data-ocr-cancel type="button">取消识别</button>
        </div>`;
      return;
    }
    if (job.state === "failed" || job.state === "cancelled") {
      $("ocr-result").innerHTML = `
        <div class="tts-result-pending">
          <strong>${job.state === "failed" ? "识别失败" : "已取消"}</strong>
          <span>${escapeHtml(job.error || "任务未完成")}</span>
          <button class="btn btn-secondary btn-xs" data-ocr-retry type="button">重新识别</button>
        </div>`;
      return;
    }
    if (!artifact) {
      renderOcrResultEmpty("任务已完成，但产物已过期");
      return;
    }
    $("ocr-result").innerHTML = `
      <pre class="media-ocr-text" id="ocr-result-text">正在读取识别结果…</pre>
      <div class="tts-result-meta">
        <span>${fmtBytes(artifact.bytes)}</span>
        <span>${escapeHtml(job.params?.task || "plain_ocr")}</span>
        <span>${escapeHtml(job.params?.language || "English")}</span>
      </div>
      <div class="media-result-actions">
        <a class="btn btn-primary btn-xs" href="${escapeHtml(artifactUrl(artifact.id))}">下载文本</a>
        <button class="btn btn-secondary btn-xs" data-ocr-copy type="button">复制文字</button>
        <button class="btn btn-secondary btn-xs" data-ocr-retry type="button">再识别一次</button>
        <button class="btn btn-secondary btn-xs danger" data-ocr-delete type="button">删除记录</button>
        <button class="btn btn-secondary btn-xs" data-ocr-detail type="button">查看事件</button>
      </div>
      <div class="job-events" id="ocr-result-events" hidden></div>`;
    try {
      const response = await fetch(artifactUrl(artifact.id, true));
      if (!response.ok) throw new Error("读取失败");
      $("ocr-result-text").textContent = await response.text();
    } catch (error) {
      $("ocr-result-text").textContent = error.message;
    }
  }

  function clearOcrPending() {
    if (ocrPendingUrl) URL.revokeObjectURL(ocrPendingUrl);
    ocrPendingFile = null;
    ocrPendingUrl = null;
    $("ocr-preview").hidden = true;
    $("ocr-preview-image").removeAttribute("src");
    $("ocr-file-input").value = "";
    updateMediaSubmitState("ocr");
  }

  function inspectOcrFile(file) {
    if (!file) return;
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) {
      showToast("只支持 PNG、JPG 或 WEBP 图片", "error");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      showToast("图片不能超过 20 MB", "error");
      return;
    }
    clearOcrPending();
    ocrPendingFile = file;
    ocrPendingUrl = URL.createObjectURL(file);
    $("ocr-preview-image").src = ocrPendingUrl;
    $("ocr-file-name").textContent = file.name;
    $("ocr-file-size").textContent = fmtBytes(file.size);
    $("ocr-preview").hidden = false;
    updateMediaSubmitState("ocr");
  }

  async function submitOcr() {
    if (!controlSettings?.control_enabled) {
      showToast("平台处于只读模式", "error");
      return;
    }
    if (!ocrCapability) {
      showToast("OCR 能力尚未注册", "error");
      return;
    }
    if (!ocrService || ocrService.status === "offline") {
      showToast("本地 OCR 服务离线", "error");
      return;
    }
    if (!ocrPendingFile) {
      showToast("先选择一张图片", "error");
      return;
    }
    const button = $("ocr-submit");
    button.disabled = true;
    $("ocr-form-state").textContent = "上传图片";
    try {
      const image = await uploadFile(ocrPendingFile);
      const params = {
        image,
        task: $("ocr-task").value,
        language: $("ocr-language").value,
      };
      $("ocr-form-state").textContent = "提交中";
      const response = await api(`/api/v1/capabilities/${encodeURIComponent(ocrCapability.id)}/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      activeOcrJobId = response.data.id;
      renderOcrResult(response.data, true);
      await loadMediaJobs("ocr", true);
      showToast("识别任务已进入队列", "success");
      const finished = await pollJob(response.data.id, (job) => {
        renderOcrResult(job);
        if (["succeeded", "failed", "cancelled"].includes(job.state)) loadMediaJobs("ocr", true);
      });
      showToast(finished.state === "succeeded" ? "文字识别完成" : `任务${jobLabels[finished.state] || finished.state}`, finished.state === "succeeded" ? "success" : "error");
    } catch (error) {
      $("ocr-form-state").textContent = error.message;
      showToast(`提交失败：${error.message}`, "error");
    } finally {
      updateMediaSubmitState("ocr");
    }
  }

  function setTtsMode(mode) {
    ttsMode = mode === "clone" ? "clone" : "library";
    document.querySelectorAll("[data-tts-mode]").forEach((button) => {
      const active = button.dataset.ttsMode === ttsMode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    $("tts-library-panel").hidden = ttsMode !== "library";
    $("tts-clone-panel").hidden = ttsMode !== "clone";
    updateTtsSubmitState();
  }

  function updateTtsCharCount() {
    const length = $("job-text")?.value.length || 0;
    if ($("tts-char-count")) $("tts-char-count").textContent = `${length} / 2000`;
  }

  function updateTtsSubmitState() {
    const button = $("job-submit");
    const state = $("job-form-state");
    if (!button || !state) return;
    if (!controlSettings?.control_enabled) {
      button.disabled = true;
      state.textContent = "平台处于只读模式";
      return;
    }
    if (!playgroundCapabilities.tts?.available) {
      button.disabled = true;
      state.textContent = playgroundCapabilities.tts?.reason || "语音合成能力已停用或不可用";
      return;
    }
    if (ttsMode === "clone" && !ttsSelectedClone) {
      button.disabled = true;
      state.textContent = "先上传或选择一个克隆音色";
      return;
    }
    if (ttsMode === "library" && !ttsSelectedVoice) {
      button.disabled = true;
      state.textContent = "选择一个音色后即可生成";
      return;
    }
    button.disabled = false;
    state.textContent = ttsMode === "clone"
      ? `使用克隆音色「${ttsSelectedClone.name}」`
      : `使用音色「${ttsVoices.find((voice) => voice.id === ttsSelectedVoice)?.name || ttsSelectedVoice}」`;
  }

  function renderTtsService(data) {
    const box = $("tts-service-state");
    if (!box) return;
    const status = data?.service?.status;
    if (data?.stale) {
      box.className = "tts-service-state warn";
      box.innerHTML = '<span class="tts-service-dot" aria-hidden="true"></span><span>服务离线 · 提交后自动拉起</span>';
    } else if (status === "online" || status === "degraded") {
      box.className = "tts-service-state ok";
      box.innerHTML = `<span class="tts-service-dot" aria-hidden="true"></span><span>${escapeHtml(data.service.name)} · ${status === "online" ? "在线" : "异常"}</span>`;
    } else {
      box.className = "tts-service-state";
      box.innerHTML = '<span class="tts-service-dot" aria-hidden="true"></span><span>服务状态未知</span>';
    }
  }

  function renderTtsSamples(samples) {
    $("tts-samples").innerHTML = samples.map((sample) => (
      `<button class="tts-sample" type="button" data-tts-sample="${escapeHtml(sample.text)}">${escapeHtml(sample.label)}</button>`
    )).join("");
  }

  function renderTtsVoices() {
    const grid = $("tts-voice-grid");
    if (!grid) return;
    const query = ttsVoiceQuery.trim().toLowerCase();
    const filtered = ttsVoices.filter((voice) => {
      if (ttsVoiceLanguage !== "all" && voice.language !== ttsVoiceLanguage) return false;
      if (ttsVoiceGender !== "all" && voice.gender !== ttsVoiceGender) return false;
      if (!query) return true;
      return `${voice.name} ${voice.id} ${voice.description}`.toLowerCase().includes(query);
    });
    $("tts-voice-total").textContent = `${filtered.length} / ${ttsVoices.length}`;
    if (!filtered.length) {
      grid.innerHTML = '<p class="empty">没有匹配的音色</p>';
      $("tts-voice-more").innerHTML = "";
      return;
    }
    const visible = filtered.slice(0, ttsVoiceLimit);
    grid.innerHTML = visible.map((voice) => `
      <button class="tts-voice-card${voice.id === ttsSelectedVoice ? " selected" : ""}" type="button" data-voice-id="${escapeHtml(voice.id)}" data-gender="${escapeHtml(voice.gender)}">
        <span class="tts-voice-check" aria-hidden="true">✓</span>
        <span class="tts-voice-card-head">
          <span class="tts-voice-avatar">${escapeHtml((voice.name || voice.id).slice(0, 1))}</span>
          <span class="tts-voice-name">${escapeHtml(voice.name)}</span>
        </span>
        <span class="tts-voice-tags">
          <span class="tts-voice-tag">${escapeHtml(voice.language_label)}</span>
          <span class="tts-voice-tag">${escapeHtml(voice.gender_label)}</span>
        </span>
        <span class="tts-voice-desc">${escapeHtml(voice.description || "本地音色")}</span>
      </button>
    `).join("");
    $("tts-voice-more").innerHTML = filtered.length > visible.length
      ? `<button class="load-more" id="tts-voice-more-btn" type="button">显示更多（剩余 ${filtered.length - visible.length} 个）</button>`
      : "";
  }

  function renderTtsSelectedVoice() {
    const box = $("tts-selected-voice");
    if (!box) return;
    if (!ttsSelectedVoice) {
      box.hidden = true;
      box.innerHTML = "";
      updateTtsSubmitState();
      return;
    }
    const voice = ttsVoices.find((item) => item.id === ttsSelectedVoice);
    box.hidden = false;
    box.innerHTML = `
      <span class="tts-selected-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg></span>
      <span class="tts-selected-copy">
        <strong>${escapeHtml(voice?.name || ttsSelectedVoice)}</strong>
        <small>${escapeHtml(voice?.language_label || "")} ${escapeHtml(voice?.gender_label || "")} · 参考情绪由音色样本决定</small>
      </span>
      <button class="btn btn-secondary btn-xs" id="tts-use-sample" type="button">填入示例</button>
    `;
    updateTtsSubmitState();
  }

  function selectTtsVoice(id) {
    ttsSelectedVoice = id;
    ttsSelectedClone = null;
    renderTtsVoices();
    renderTtsSelectedVoice();
    renderTtsClones();
    updateTtsSubmitState();
  }

  function selectTtsClone(id) {
    ttsSelectedClone = ttsClones.find((clone) => clone.id === id && clone.available) || null;
    if (ttsSelectedClone) setTtsMode("clone");
    renderTtsClones();
    renderTtsVoices();
    updateTtsSubmitState();
  }

  function renderTtsClones() {
    const list = $("tts-clone-list");
    if (!list) return;
    $("tts-clone-count").textContent = `${ttsClones.length} 个`;
    if (!ttsClones.length) {
      list.innerHTML = '<p class="empty">还没有保存的克隆音色</p>';
      return;
    }
    list.innerHTML = ttsClones.map((clone) => `
      <div class="tts-clone-item${clone.id === ttsSelectedClone?.id ? " selected" : ""}${clone.available ? "" : " is-missing"}" data-clone-id="${escapeHtml(clone.id)}">
        <span class="tts-voice-avatar">${escapeHtml(clone.name.slice(0, 1))}</span>
        <span class="tts-clone-item-name" title="${escapeHtml(clone.name)}">${escapeHtml(clone.name)}</span>
        ${clone.available ? `<audio controls preload="none" src="${escapeHtml(cloneAudioUrl(clone.id))}"></audio>` : '<span class="tts-voice-tag">文件失效</span>'}
        <button class="tts-clone-icon-btn" type="button" data-clone-use="${escapeHtml(clone.id)}" title="使用这个音色" aria-label="使用 ${escapeHtml(clone.name)}" ${clone.available ? "" : "disabled"}>
          <svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>
        </button>
        <button class="tts-clone-icon-btn danger" type="button" data-clone-delete="${escapeHtml(clone.id)}" title="删除" aria-label="删除 ${escapeHtml(clone.name)}">
          <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/></svg>
        </button>
      </div>
    `).join("");
  }

  async function loadTtsStudio() {
    const grid = $("tts-voice-grid");
    if (!grid) return;
    grid.innerHTML = '<p class="empty">正在读取音色库</p>';
    try {
      const response = await api("/api/v1/tts/studio");
      ttsStudio = response.data;
      ttsVoices = response.data.voices || [];
      ttsClones = response.data.clones || [];
      ttsSelectedVoice = ttsSelectedVoice || response.data.defaults?.voice || ttsVoices[0]?.id || null;
      ttsSelectedClone = ttsClones.find((clone) => clone.id === ttsSelectedClone?.id) || null;
      const language = $("tts-voice-language");
      language.innerHTML = '<option value="all">全部语言</option>' + (response.data.languages || []).map((item) => (
        `<option value="${escapeHtml(item.value)}">${escapeHtml(item.label)}</option>`
      )).join("");
      language.value = ttsVoiceLanguage;
      renderTtsService(response.data);
      renderTtsSamples(response.data.samples || []);
      renderTtsVoices();
      renderTtsSelectedVoice();
      renderTtsClones();
      if (!$("tts-duration").dataset.ready) {
        $("tts-duration").value = response.data.defaults?.duration_factor || 1;
        $("tts-duration-value").textContent = `${Number($("tts-duration").value).toFixed(1)}×`;
        $("tts-duration").dataset.ready = "1";
      }
      updateTtsSubmitState();
    } catch (error) {
      grid.innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
      $("tts-service-state").className = "tts-service-state warn";
      $("tts-service-state").innerHTML = '<span class="tts-service-dot" aria-hidden="true"></span><span>语音服务不可用</span>';
    }
  }

  function clearTtsPendingReference() {
    if (ttsPendingReference?.url) URL.revokeObjectURL(ttsPendingReference.url);
    ttsPendingReference = null;
    const preview = $("tts-clone-preview");
    if (preview) preview.hidden = true;
    $("tts-clone-input").value = "";
    $("tts-clone-name").value = "";
  }

  async function inspectTtsReference(file) {
    if (!file) return;
    if (!/\.(wav|flac)$/i.test(file.name)) {
      showToast("参考音频只支持 WAV 或 FLAC", "error");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      showToast("参考音频不能超过 20 MB", "error");
      return;
    }
    clearTtsPendingReference();
    const url = URL.createObjectURL(file);
    const audio = $("tts-clone-audio");
    audio.src = url;
    $("tts-clone-preview").hidden = false;
    const base = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    $("tts-clone-name").value = base.slice(0, 40) || "我的克隆音色";
    const duration = await new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(0), 2500);
      audio.onloadedmetadata = () => {
        clearTimeout(timeout);
        resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
      };
      audio.onerror = () => {
        clearTimeout(timeout);
        resolve(0);
      };
    });
    ttsPendingReference = { file, url, duration };
    $("tts-clone-hint").textContent = duration
      ? `${duration.toFixed(1)} 秒 · ${duration < 3 ? "偏短，建议 5–15 秒" : duration > 30 ? "偏长，建议 5–15 秒" : "时长合适"} · 参考音频同时决定音色和情绪`
      : "参考音频同时决定音色和情绪，请保持干净、单人、无背景音乐。";
  }

  async function saveTtsClone() {
    if (!ttsPendingReference) {
      showToast("先选择或录制参考音频", "error");
      return;
    }
    const name = $("tts-clone-name").value.trim();
    if (!name) {
      showToast("请填写音色名称", "error");
      $("tts-clone-name").focus();
      return;
    }
    const button = $("tts-clone-save");
    button.disabled = true;
    button.textContent = "上传中";
    try {
      const reference = await uploadReference(ttsPendingReference.file);
      const response = await api("/api/v1/tts/clones", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, reference }),
      });
      ttsClones.unshift(response.data);
      ttsSelectedClone = response.data;
      ttsSelectedVoice = null;
      clearTtsPendingReference();
      renderTtsClones();
      renderTtsSelectedVoice();
      renderTtsVoices();
      setTtsMode("clone");
      showToast("音色已保存并选用", "success");
    } catch (error) {
      showToast(`保存失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
      button.textContent = "保存并选用";
    }
  }

  async function deleteTtsClone(id) {
    try {
      await api(`/api/v1/tts/clones/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "X-Confirm": "true" },
      });
      ttsClones = ttsClones.filter((clone) => clone.id !== id);
      if (ttsSelectedClone?.id === id) ttsSelectedClone = null;
      renderTtsClones();
      updateTtsSubmitState();
      showToast("音色已删除", "success");
    } catch (error) {
      showToast(`删除失败：${error.message}`, "error");
    }
  }

  async function uploadFile(file) {
    const headers = { "Content-Type": "application/octet-stream" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(
      `/api/v1/uploads?filename=${encodeURIComponent(file.name)}`,
      { method: "POST", headers, body: file },
    );
    if (!response.ok) {
      let payload = {};
      try { payload = await response.json(); } catch (_) { payload = {}; }
      throw new Error(payload.message || `上传失败 HTTP ${response.status}`);
    }
    return (await response.json()).data.path;
  }

  async function uploadReference(file) {
    return uploadFile(file);
  }

  function audioBufferToWav(buffer) {
    const channels = buffer.numberOfChannels;
    const frames = buffer.length;
    const bytes = frames * channels * 2;
    const view = new DataView(new ArrayBuffer(44 + bytes));
    const write = (offset, text) => {
      for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
    };
    write(0, "RIFF");
    view.setUint32(4, 36 + bytes, true);
    write(8, "WAVE");
    write(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, buffer.sampleRate, true);
    view.setUint32(28, buffer.sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, bytes, true);
    const data = [];
    for (let channel = 0; channel < channels; channel += 1) data.push(buffer.getChannelData(channel));
    let offset = 44;
    for (let frame = 0; frame < frames; frame += 1) {
      for (let channel = 0; channel < channels; channel += 1) {
        const sample = Math.max(-1, Math.min(1, data[channel][frame]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }
    return new Blob([view], { type: "audio/wav" });
  }

  function formatRecordTime(milliseconds) {
    const seconds = Math.max(0, milliseconds) / 1000;
    const whole = Math.floor(seconds);
    const tenth = Math.floor((seconds - whole) * 10);
    return `00:${String(whole).padStart(2, "0")}.${tenth}`;
  }

  function teardownTtsRecordingUi() {
    clearInterval(ttsRecordInterval);
    clearTimeout(ttsRecordTimer);
    ttsRecordInterval = null;
    ttsRecordTimer = null;
    if (ttsRecordRaf) cancelAnimationFrame(ttsRecordRaf);
    ttsRecordRaf = null;
    ttsRecordAnalyser = null;
    if (ttsRecordAudioContext) {
      ttsRecordAudioContext.close().catch(() => {});
      ttsRecordAudioContext = null;
    }
    $("tts-record-panel").hidden = true;
    $("tts-dropzone").classList.remove("is-recording");
    $("tts-record").classList.remove("recording");
    $("tts-record").textContent = "麦克风录制";
    $("tts-record-level-fill").style.width = "0%";
  }

  function drawTtsRecordingWave() {
    const canvas = $("tts-record-wave");
    const analyser = ttsRecordAnalyser;
    if (!canvas || !analyser) return;
    const width = Math.max(180, canvas.clientWidth || 260);
    const height = 64;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(width * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const context = canvas.getContext("2d");
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const value of data) sum += ((value - 128) / 128) ** 2;
    const rms = Math.sqrt(sum / data.length);
    $("tts-record-level-fill").style.width = `${Math.min(100, rms * 280)}%`;
    context.lineWidth = 1.8;
    context.strokeStyle = "#d94b63";
    context.beginPath();
    const step = data.length / width;
    for (let x = 0; x < width; x += 1) {
      const sample = data[Math.floor(x * step)] || 128;
      const y = height / 2 + ((sample - 128) / 128) * (height * 0.42);
      if (x === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.stroke();
    context.strokeStyle = "rgba(15, 108, 189, .12)";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(0, height / 2);
    context.lineTo(width, height / 2);
    context.stroke();
    ttsRecordRaf = requestAnimationFrame(drawTtsRecordingWave);
  }

  async function stopTtsRecording() {
    if (!ttsRecorder) return;
    const recorder = ttsRecorder;
    const elapsed = performance.now() - ttsRecordStartedAt;
    ttsRecorder = null;
    teardownTtsRecordingUi();
    await new Promise((resolve) => {
      recorder.onstop = resolve;
      recorder.stop();
    });
    ttsRecordStream?.getTracks().forEach((track) => track.stop());
    ttsRecordStream = null;
    if (!ttsRecordChunks.length) return;
    try {
      const blob = new Blob(ttsRecordChunks, { type: recorder.mimeType || "audio/webm" });
      ttsRecordChunks = [];
      const buffer = await new AudioContext().decodeAudioData(await blob.arrayBuffer());
      const wav = audioBufferToWav(buffer);
      const stamp = new Date().toISOString().slice(5, 16).replace(/[-:T]/g, "");
      await inspectTtsReference(new File([wav], `录音-${stamp}.wav`, { type: "audio/wav" }));
      showToast(`录音完成（${(elapsed / 1000).toFixed(1)} 秒），确认名称后保存`, "success");
    } catch (error) {
      showToast(`录音处理失败：${error.message}`, "error");
    }
  }

  async function startTtsRecording() {
    if (ttsRecorder) {
      await stopTtsRecording();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showToast("当前浏览器不支持麦克风录制", "error");
      return;
    }
    try {
      ttsRecordStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      ttsRecordChunks = [];
      ttsRecorder = new MediaRecorder(ttsRecordStream);
      ttsRecorder.ondataavailable = (event) => {
        if (event.data.size) ttsRecordChunks.push(event.data);
      };
      ttsRecorder.onerror = (event) => {
        showToast(`录音出错：${event.error?.message || "未知错误"}`, "error");
        stopTtsRecording();
      };
      ttsRecorder.start(250);
      ttsRecordStartedAt = performance.now();
      $("tts-record-panel").hidden = false;
      $("tts-dropzone").classList.add("is-recording");
      $("tts-record").classList.add("recording");
      $("tts-record").textContent = "停止录制";
      $("tts-record-time").textContent = "00:00.0";
      ttsRecordAudioContext = new AudioContext();
      const source = ttsRecordAudioContext.createMediaStreamSource(ttsRecordStream);
      ttsRecordAnalyser = ttsRecordAudioContext.createAnalyser();
      ttsRecordAnalyser.fftSize = 2048;
      ttsRecordAnalyser.smoothingTimeConstant = 0.65;
      source.connect(ttsRecordAnalyser);
      drawTtsRecordingWave();
      ttsRecordInterval = setInterval(() => {
        const elapsed = performance.now() - ttsRecordStartedAt;
        $("tts-record-time").textContent = formatRecordTime(elapsed);
        if (elapsed >= 30000) stopTtsRecording();
      }, 100);
      ttsRecordTimer = setTimeout(() => stopTtsRecording(), 30000);
    } catch (error) {
      try {
        if (ttsRecorder && ttsRecorder.state !== "inactive") ttsRecorder.stop();
      } catch (_) {}
      ttsRecorder = null;
      ttsRecordStream?.getTracks().forEach((track) => track.stop());
      ttsRecordStream = null;
      teardownTtsRecordingUi();
      showToast(`无法打开麦克风：${error.message}`, "error");
    }
  }

  function renderTtsResultEmpty(message = "等待提交") {
    ttsResultKey = "";
    $("tts-result-subtitle").textContent = message;
    $("tts-result").innerHTML = `
      <div class="tts-result-empty">
        <span class="tts-result-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 14v-4M8 17V7M12 20V4M16 17V7M20 14v-4"/></svg></span>
        <strong>结果会出现在这里</strong>
        <span>可试听、下载，也可以固定参数再生成一版</span>
      </div>`;
  }

  async function drawTtsWaveform(canvas, url) {
    if (!canvas) return;
    const width = Math.max(240, canvas.clientWidth || 320);
    const height = 72;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const context = canvas.getContext("2d");
    context.scale(dpr, dpr);
    context.clearRect(0, 0, width, height);
    try {
      const response = await fetch(url);
      const buffer = await response.arrayBuffer();
      const audio = await new AudioContext().decodeAudioData(buffer);
      const channel = audio.getChannelData(0);
      const step = Math.max(1, Math.floor(channel.length / width));
      const peaks = [];
      let maxPeak = 0;
      for (let x = 0; x < width; x += 2) {
        let peak = 0;
        for (let index = 0; index < step; index += 8) {
          peak = Math.max(peak, Math.abs(channel[x * step + index] || 0));
        }
        peaks.push(peak);
        maxPeak = Math.max(maxPeak, peak);
      }
      const gradient = context.createLinearGradient(0, 0, 0, height);
      gradient.addColorStop(0, "#0f6cbd");
      gradient.addColorStop(1, "#57b9a7");
      context.fillStyle = gradient;
      peaks.forEach((peak, index) => {
        const x = index * 2;
        const normalized = maxPeak > 0 ? peak / maxPeak : 0;
        const bar = Math.max(2, normalized * height * 0.86);
        context.fillRect(x, (height - bar) / 2, 1, bar);
      });
    } catch (_) {
      context.fillStyle = "#b9c7d8";
      for (let x = 4; x < width; x += 5) {
        const bar = 8 + Math.abs(Math.sin(x * .17)) * 38;
        context.fillRect(x, (height - bar) / 2, 2, bar);
      }
    }
  }

  function ttsResultKeyOf(job) {
    const artifact = job.artifacts?.[0];
    return [
      job.id,
      job.state,
      job.attempt || 1,
      job.started_at || "",
      job.finished_at || "",
      job.error || "",
      artifact?.id || "",
      artifact?.bytes || "",
    ].join(":");
  }

  function renderTtsResult(job, force = false) {
    const key = ttsResultKeyOf(job);
    if (!force && key === ttsResultKey) return;
    ttsResultKey = key;
    const artifact = job.artifacts?.[0];
    const text = String(job.params?.text || "");
    const audioState = captureAudioState($("tts-result"));
    $("tts-result-subtitle").textContent = `${jobLabels[job.state] || job.state} · ${fmtTime(job.created_at)}`;
    if (["queued", "starting", "running"].includes(job.state)) {
      $("tts-result").innerHTML = `
        <div class="tts-result-pending">
          <span class="tts-pending-orbit" aria-hidden="true"></span>
          <strong>${escapeHtml(jobLabels[job.state] || job.state)}</strong>
          <span>${escapeHtml(text.slice(0, 42))}${text.length > 42 ? "…" : ""}</span>
          <button class="btn btn-secondary btn-xs" data-result-cancel type="button">取消生成</button>
        </div>`;
      restoreAudioState($("tts-result"), audioState);
      return;
    }
    if (job.state === "failed" || job.state === "cancelled") {
      $("tts-result").innerHTML = `
        <div class="tts-result-pending">
          <strong>${job.state === "failed" ? "生成失败" : "已取消"}</strong>
          <span>${escapeHtml(job.error || text.slice(0, 60))}</span>
          <button class="btn btn-secondary btn-xs" data-result-retry type="button">重新生成</button>
        </div>`;
      restoreAudioState($("tts-result"), audioState);
      return;
    }
    if (!artifact) {
      renderTtsResultEmpty("任务已完成，但产物已过期");
      return;
    }
    const url = artifactUrl(artifact.id, true);
    $("tts-result").innerHTML = `
      <div class="tts-result-head">
        <span class="job-state succeeded">已完成</span>
        <span class="tts-voice-tag">${escapeHtml(job.params?.clone_name || job.params?.voice || "克隆音色")}</span>
      </div>
      <canvas class="tts-result-wave" id="tts-result-wave" aria-label="音频波形"></canvas>
      <audio controls preload="metadata" src="${escapeHtml(url)}"></audio>
      <div class="tts-result-meta">
        <span>${fmtBytes(artifact.bytes)}</span>
        <span>${Number(artifact.duration_s || 0).toFixed(2)} s</span>
        <span>${job.params?.seed != null ? `Seed ${escapeHtml(job.params.seed)}` : "随机 Seed"}</span>
        <span>${Number(job.params?.duration_factor || 1).toFixed(2)}× 时长</span>
      </div>
      <div class="tts-result-actions">
        <a class="btn btn-primary btn-xs" href="${escapeHtml(artifactUrl(artifact.id))}">下载 WAV</a>
        <button class="btn btn-secondary btn-xs" data-result-retry type="button">再生成一版</button>
        <button class="btn btn-secondary btn-xs danger" data-result-delete type="button">删除记录</button>
        <button class="btn btn-secondary btn-xs" data-result-detail type="button">查看事件</button>
      </div>
      <div class="job-events" id="tts-result-events" hidden></div>`;
    drawTtsWaveform($("tts-result-wave"), url);
    restoreAudioState($("tts-result"), audioState);
  }

  function syncTtsResultFromJobs() {
    if (!activeTtsJobId) return;
    const job = jobs.find((item) => item.id === activeTtsJobId);
    if (!job) return;
    renderTtsResult(job);
  }

  function captureAudioState(root) {
    if (!root) return [];
    return [...root.querySelectorAll("audio")].map((audio) => {
      if (audio.dataset.restorePending) return audioPlayback.get(audio.src);
      rememberAudio(audio);
      return audioPlayback.get(audio.src);
    }).filter((state) => state?.src);
  }

  function restoreAudioState(root, states) {
    if (!root || !states.length) return;
    const saved = new Map(states.map((state) => [state.src, state]));
    root.querySelectorAll("audio").forEach((audio) => {
      const state = saved.get(audio.src);
      if (!state) return;
      audio.dataset.restorePending = "1";
      audio.volume = state.volume;
      audio.muted = state.muted;
      const apply = () => {
        if (Number.isFinite(state.time)) {
          audio.currentTime = Math.min(state.time, audio.duration || state.time);
        }
        delete audio.dataset.restorePending;
        if (state.playing) audio.play().catch(() => {});
      };
      if (audio.readyState >= 1) apply();
      else {
        audio.preload = "auto";
        audio.addEventListener("loadedmetadata", apply, { once: true });
        audio.load();
      }
    });
  }

  function rememberAudio(audio, overrides = {}) {
    if (!audio?.src) return;
    audioPlayback.set(audio.src, {
      src: audio.src,
      time: audio.currentTime,
      playing: !audio.paused && !audio.ended,
      volume: audio.volume,
      muted: audio.muted,
      ...overrides,
    });
    if (audioPlayback.size > 100) {
      audioPlayback.delete(audioPlayback.keys().next().value);
    }
  }

  function jobsSignatureOf(rows) {
    return rows.map((job) => [
      job.id,
      job.state,
      job.attempt || 1,
      job.created_at || "",
      job.started_at || "",
      job.finished_at || "",
      job.error || "",
      job.params?.voice || "",
      job.params?.clone_name || "",
      (job.artifacts || []).map((item) => `${item.id}:${item.bytes}`).join(","),
    ].join(":")).join("|");
  }

  function renderJobs(rows) {
    const target = $("job-list");
    const filtered = jobState === "all"
      ? rows
      : rows.filter((job) => job.state === jobState);
    $("job-count").textContent = `${filtered.length} 条`;
    if (!filtered.length) {
      target.innerHTML = `<p class="empty">暂无任务，提交第一条语音</p>`;
      return;
    }
    const visible = filtered.slice(0, pageLimits.jobs);
    const audioState = captureAudioState(target);
    target.innerHTML = visible.map((job) => {
      const artifacts = job.artifacts || [];
      const artifact = artifacts[0];
      const text = String(job.params?.text || "");
      const active = ["queued", "starting", "running"].includes(job.state);
      return `
        <article class="job-row${job.id === activeTtsJobId ? " selected" : ""}" data-job="${escapeHtml(job.id)}">
          <div class="job-head">
            <span class="job-state ${escapeHtml(job.state)}">${escapeHtml(jobLabels[job.state] || job.state)}</span>
            <time>${fmtTime(job.created_at)}</time>
            <span class="muted">尝试 ${Number(job.attempt || 1)}</span>
          </div>
          <p class="job-text">${escapeHtml(text)}</p>
          <p class="job-meta">${escapeHtml(job.params?.clone_name || (job.params?.reference ? "克隆音色" : job.params?.voice || ""))} · ${fmtMs(job.started_at ? (job.finished_at || Date.now() / 1000) - job.started_at : null)}</p>
          ${artifact ? `
            ${artifact.mime.startsWith("audio/") ? `<audio controls preload="none" src="${escapeHtml(artifactUrl(artifact.id, true))}"></audio>` : ""}
            <div class="job-artifact-meta">${fmtBytes(artifact.bytes)} · ${Number(artifact.duration_s || 0).toFixed(2)} s</div>
          ` : ""}
          ${job.error ? `<p class="job-error">${escapeHtml(job.error)}</p>` : ""}
          <div class="job-actions">
            ${active ? `<button class="btn btn-secondary btn-xs" data-job-cancel type="button">取消</button>` : ""}
            ${["failed", "cancelled"].includes(job.state) ? `<button class="btn btn-secondary btn-xs" data-job-retry type="button">重试</button>` : ""}
            ${artifact ? `<a class="btn btn-primary btn-xs" href="${escapeHtml(artifactUrl(artifact.id))}">下载</a>` : ""}
            ${!active ? `<button class="btn btn-secondary btn-xs danger" data-job-delete type="button">删除</button>` : ""}
            <button class="btn btn-secondary btn-xs" data-job-detail type="button">事件</button>
          </div>
          <div class="job-events" hidden></div>
        </article>`;
    }).join("") + loadMoreButton("jobs", filtered.length, visible.length);
    restoreAudioState(target, audioState);
  }

  async function loadJobs(force = false) {
    try {
      const response = await api("/api/v1/jobs?limit=50");
      const rows = (response.data || []).filter((job) => (
        job.capability_name === "tts.speak" || String(job.capability_id || "").includes("tts")
      ));
      const signature = jobsSignatureOf(rows);
      if (!force && signature === jobsSignature) return;
      jobsSignature = signature;
      jobs = rows;
      renderJobs(jobs);
      syncTtsResultFromJobs();
    } catch (error) {
      $("job-list").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  async function deleteJobRecord(jobId, tab = "tts") {
    if (!(await confirmAction("删除这条记录和它的产物？删除后不可恢复。"))) return;
    try {
      await api(`/api/v1/jobs/${encodeURIComponent(jobId)}`, {
        method: "DELETE",
        headers: { "X-Confirm": "true" },
      });
      if (tab === "tts") {
        if (activeTtsJobId === jobId) {
          activeTtsJobId = null;
          renderTtsResultEmpty("记录已删除");
        }
        await loadJobs(true);
      } else {
        if ({ image: activeImageJobId, svg: activeSvgJobId, ocr: activeOcrJobId }[tab] === jobId) {
          if (tab === "image") {
            activeImageJobId = null;
            renderImageResultEmpty("记录已删除");
          } else if (tab === "svg") {
            activeSvgJobId = null;
            renderSvgResultEmpty("记录已删除");
          } else {
            activeOcrJobId = null;
            renderOcrResultEmpty("记录已删除");
          }
        }
        await loadMediaJobs(tab, true);
      }
      showToast("记录已删除", "success");
    } catch (error) {
      showToast(`删除失败：${error.message}`, "error");
    }
  }

  async function clearJobRecords(tab = "tts") {
    const names = {
      tts: [ttsStudio?.capability_id || "tts.speak"],
      image: ["image.generate"],
      svg: ["svg.image_to_svg"],
      ocr: ["ocr.image"],
    }[tab];
    const label = { tts: "语音", image: "出图", svg: "矢量化", ocr: "识别" }[tab];
    if (!(await confirmAction(`清空全部已结束的${label}记录？运行中的任务会保留。`))) return;
    try {
      const query = encodeURIComponent(names.join(","));
      const response = await api(`/api/v1/jobs?capability=${query}`, {
        method: "DELETE",
        headers: { "X-Confirm": "true" },
      });
      if (tab === "tts") {
        activeTtsJobId = null;
        renderTtsResultEmpty("记录已清空");
        await loadJobs(true);
      } else {
        if (tab === "image") {
          activeImageJobId = null;
          renderImageResultEmpty("记录已清空");
        } else if (tab === "svg") {
          activeSvgJobId = null;
          renderSvgResultEmpty("记录已清空");
        } else {
          activeOcrJobId = null;
          renderOcrResultEmpty("记录已清空");
        }
        await loadMediaJobs(tab, true);
      }
      showToast(`已删除 ${Number(response.data?.deleted || 0)} 条记录`, "success");
    } catch (error) {
      showToast(`清空失败：${error.message}`, "error");
    }
  }

  async function submitTts(event) {
    event.preventDefault();
    if (!controlSettings?.control_enabled) {
      showToast("平台处于只读模式", "error");
      return;
    }
    const button = $("job-submit");
    const state = $("job-form-state");
    const text = $("job-text").value.trim();
    if (!text) {
      showToast("请输入要合成的文案", "error");
      $("job-text").focus();
      return;
    }
    if (ttsMode === "clone" && !ttsSelectedClone) {
      showToast("先选择一个克隆音色", "error");
      return;
    }
    if (ttsMode === "library" && !ttsSelectedVoice) {
      showToast("先选择一个音色", "error");
      return;
    }
    button.disabled = true;
    state.textContent = "提交中";
    try {
      const params = {
        text,
        voice: ttsSelectedVoice || ttsStudio?.defaults?.voice || "lan-chen",
        duration_factor: Number($("tts-duration").value),
      };
      if (ttsMode === "clone" && ttsSelectedClone) {
        params.reference = ttsSelectedClone.reference;
        params.clone_name = ttsSelectedClone.name;
      }
      const seed = $("job-seed").value.trim();
      if (seed) params.seed = Number(seed);
      const capability = ttsStudio?.capability_id || "tts.speak";
      const response = await api(`/api/v1/capabilities/${encodeURIComponent(capability)}/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      $("job-text").value = "";
      updateTtsCharCount();
      activeTtsJobId = response.data.id;
      renderTtsResult(response.data, true);
      state.textContent = `已提交 ${response.data.id.slice(0, 8)}`;
      showToast("任务已进入队列", "success");
      await loadJobs(true);
    } catch (error) {
      state.textContent = error.message;
      showToast(`提交失败：${error.message}`, "error");
    } finally {
      updateTtsSubmitState();
    }
  }

  async function cancelJob(id, tab = "tts") {
    try {
      await api(`/api/v1/jobs/${encodeURIComponent(id)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      showToast("已请求取消", "success");
      if (tab === "image") {
        activeImageJobId = id;
        await loadMediaJobs("image", true);
      } else if (tab === "svg") {
        activeSvgJobId = id;
        await loadMediaJobs("svg", true);
      } else if (tab === "ocr") {
        activeOcrJobId = id;
        await loadMediaJobs("ocr", true);
      } else {
        activeTtsJobId = id;
        await loadJobs(true);
      }
    } catch (error) {
      showToast(`取消失败：${error.message}`, "error");
    }
  }

  async function retryJob(id, tab = "tts") {
    try {
      const response = await api(`/api/v1/jobs/${encodeURIComponent(id)}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      showToast("已重新提交", "success");
      if (tab === "image") {
        activeImageJobId = response.data.id;
        renderImageResult(response.data, true);
        await loadMediaJobs("image", true);
        await pollJob(response.data.id, (job) => renderImageResult(job));
      } else if (tab === "svg") {
        activeSvgJobId = response.data.id;
        renderSvgResult(response.data, true);
        await loadMediaJobs("svg", true);
        await pollJob(response.data.id, (job) => renderSvgResult(job));
      } else if (tab === "ocr") {
        activeOcrJobId = response.data.id;
        renderOcrResult(response.data, true);
        await loadMediaJobs("ocr", true);
        await pollJob(response.data.id, (job) => renderOcrResult(job));
      } else {
        activeTtsJobId = response.data.id;
        renderTtsResult(response.data, true);
        await loadJobs(true);
      }
    } catch (error) {
      showToast(`重试失败：${error.message}`, "error");
    }
  }

  async function showJobEvents(id, container) {
    if (!container.hidden) {
      container.hidden = true;
      return;
    }
    try {
      const response = await api(`/api/v1/jobs/${encodeURIComponent(id)}/events`);
      container.innerHTML = (response.data || []).map((row) =>
        `<span>${fmtTime(row.ts)} ${escapeHtml(row.message || row.type)}</span>`).join("");
      container.hidden = false;
    } catch (error) {
      container.innerHTML = `<span>${escapeHtml(error.message)}</span>`;
      container.hidden = false;
    }
  }

  function renderAlerts() {
    if (!alerts.length) {
      $("alert-list").innerHTML = `<p class="empty">当前筛选下没有告警</p>`;
      return;
    }
    const visible = alerts.slice(0, pageLimits.alerts);
    $("alert-list").innerHTML = visible.map((item) => `
      <article class="alert-row ${escapeHtml(item.severity)}">
        <span class="alert-severity">${item.severity === "critical" ? "严重" : item.severity === "warning" ? "警告" : "提示"}</span>
        <div class="alert-main">
          <strong>${escapeHtml(item.title)}</strong>
          <p>${escapeHtml(item.detail || "—")}</p>
          <small>${fmtAgo(item.fired_at)} · 最近 ${fmtAgo(item.last_seen_at)} · ${escapeHtml(item.rule_type || "")}</small>
        </div>
        <div class="alert-side">
          <span class="alert-state ${item.state === "open" ? "open" : "resolved"}">${item.state === "open" ? (item.ack_at ? "已确认" : "打开") : "已恢复"}</span>
          ${item.state === "open" && !item.ack_at ? `<button class="btn btn-secondary btn-xs" data-alert-ack="${escapeHtml(item.id)}" type="button">确认</button>` : ""}
        </div>
      </article>`).join("") + loadMoreButton("alerts", alerts.length, visible.length);
  }

  async function loadAlerts() {
    const state = $("alert-state-filter").value;
    try {
      const response = await api(`/api/v1/alerts?limit=200${state === "all" ? "" : `&state=${encodeURIComponent(state)}`}`);
      alerts = response.data || [];
      $("alert-count").textContent = Number(response.summary?.open || 0);
      renderAlerts();
    } catch (error) {
      $("alert-list").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  async function ackAlert(id) {
    try {
      await api(`/api/v1/alerts/${encodeURIComponent(id)}/ack`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      showToast("告警已确认", "success");
      await loadAlerts();
    } catch (error) {
      showToast(`确认失败：${error.message}`, "error");
    }
  }

  function renderAlertRules(rows) {
    const target = $("alert-rule-list");
    if (!target) return;
    if (!rows.length) {
      target.innerHTML = `<p class="empty">没有规则</p>`;
      return;
    }
    target.innerHTML = rows.map((rule) => `
      <article class="alert-rule-row" data-rule="${escapeHtml(rule.id)}">
        <div>
          <strong>${escapeHtml(rule.title)}</strong>
          <small>${escapeHtml(rule.type)} · ${rule.threshold == null ? "事件触发" : `阈值 ${rule.threshold}%`}</small>
        </div>
        <label class="inline-field"><span>冷却秒</span><input type="number" min="0" max="86400" value="${Number(rule.cooldown_s)}"></label>
        <label class="switch-field"><input type="checkbox" ${rule.enabled ? "checked" : ""}> 启用</label>
        <button class="btn btn-secondary btn-xs" data-rule-save type="button">保存</button>
      </article>`).join("");
  }

  async function loadAlertRules() {
    try {
      const response = await api("/api/v1/alerts/rules");
      renderAlertRules(response.data || []);
    } catch (error) {
      const target = $("alert-rule-list");
      if (target) target.innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  async function saveAlertRule(row) {
    const id = row.dataset.rule;
    const button = row.querySelector("[data-rule-save]");
    const enabled = row.querySelector('input[type="checkbox"]').checked;
    const cooldown = Number(row.querySelector('input[type="number"]').value);
    button.disabled = true;
    try {
      await api(`/api/v1/alerts/rules/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, cooldown_s: cooldown }),
      });
      showToast("规则已更新", "success");
      await loadAlertRules();
    } catch (error) {
      showToast(`保存失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  function serviceColor(id) {
    const index = Math.max(0, services.findIndex((item) => item.id === id));
    return palette[index % palette.length];
  }

  function renderSummary(summary) {
    if (!$("sum-total")) return;
    const ratio = summary.total ? Math.round((summary.online / summary.total) * 100) : 0;
    $("sum-total").textContent = summary.total;
    $("sum-online").textContent = summary.online;
    $("sum-degraded").textContent = summary.degraded;
    $("sum-offline").textContent = summary.offline;
    $("sum-busy").textContent = summary.busy;
    $("sum-calls").textContent = summary.calls_5m;
    $("sum-p95").textContent = fmtMs(summary.p95_ms);
    $("online-ratio").textContent = `${ratio}%`;
    $("health-orbit").style.setProperty("--ratio", `${ratio}%`);
    $("health-orbit").dataset.tone = ratio === 100 ? "healthy" : ratio >= 70 ? "warning" : "danger";
  }

  function typeMetricPairs(item) {
    const metrics = item.kind_metrics || {};
    const rows = [];
    if (item.kind === "tts") {
      rows.push(["RTF", metrics.rtf == null ? "—" : Number(metrics.rtf).toFixed(3)]);
      rows.push(["首字延迟", fmtMs(metrics.ttfa_ms)]);
      rows.push(["最近音频", metrics.last_audio_seconds == null ? "—" : `${Number(metrics.last_audio_seconds).toFixed(2)} s`]);
      rows.push(["累计字符", metrics.chars_total == null ? "—" : Number(metrics.chars_total).toLocaleString()]);
    } else if (item.kind === "image") {
      rows.push(["最近生图", metrics.last_seconds == null ? "—" : `${Number(metrics.last_seconds).toFixed(1)} s`]);
      rows.push(["累计图片", metrics.images_total == null ? "—" : Number(metrics.images_total).toLocaleString()]);
    } else if (item.kind === "svg") {
      rows.push(["生成速度", metrics.generation_tps == null ? "—" : `${Number(metrics.generation_tps).toFixed(1)} tok/s`]);
      rows.push(["累计 tokens", metrics.generation_tokens_total == null ? "—" : Number(metrics.generation_tokens_total).toLocaleString()]);
      rows.push(["输出总量", metrics.output_bytes_total == null ? "—" : `${Number(metrics.output_bytes_total).toLocaleString()} B`]);
    } else if (item.kind === "ocr") {
      rows.push(["最近识别", metrics.last_seconds == null ? "—" : `${Number(metrics.last_seconds).toFixed(2)} s`]);
      rows.push(["峰值内存", metrics.peak_memory_gb == null ? "—" : `${Number(metrics.peak_memory_gb).toFixed(2)} GB`]);
    } else if (item.kind === "asr") {
      rows.push(["最近转写", metrics.last_seconds == null ? "—" : `${Number(metrics.last_seconds).toFixed(2)} s`]);
      rows.push(["累计音频", metrics.audio_seconds_total == null ? "—" : `${Number(metrics.audio_seconds_total).toFixed(1)} s`]);
    } else if (item.kind === "music") {
      rows.push(["最近生成", metrics.last_seconds == null ? "—" : `${Number(metrics.last_seconds).toFixed(2)} s`]);
      rows.push(["累计音频", metrics.audio_seconds_total == null ? "—" : `${Number(metrics.audio_seconds_total).toFixed(1)} s`]);
    } else if (item.kind === "model") {
      const present = Number(metrics.inventory_present || 0);
      const total = Number(metrics.inventory_total || 0);
      rows.push(["权重文件", `${present} / ${total}`]);
      rows.push(["占用空间", fmtBytes(metrics.inventory_bytes)]);
      rows.push(["缺失", metrics.inventory_missing == null ? "—" : String(metrics.inventory_missing)]);
    } else if (metrics.peak_memory_gb != null) {
      rows.push(["峰值内存", `${Number(metrics.peak_memory_gb).toFixed(2)} GB`]);
    }
    return rows;
  }

  function storePresent(item) {
    const pkg = item.store_package;
    if (pkg) return Boolean(pkg.installed);
    if (item.synthetic && item.inference?.available) return true;
    if (item.kind !== "model") return true;
    const metrics = item.kind_metrics || {};
    const total = Number(metrics.inventory_total || item.weight_total || 0);
    return total > 0 && Number(metrics.inventory_present || item.weight_present || 0) === total;
  }

  function storeState(item) {
    const pkg = item.store_package;
    if (pkg) {
      const job = pkg.job;
      if (job && ["queued", "running", "cancelling"].includes(job.state)) {
        const label = job.state === "cancelling"
          ? "正在取消"
          : job.state === "queued" ? "排队中" : "安装中";
        return { key: "installing", label };
      }
      if (pkg.installed) return { key: "installed", label: "已安装" };
      if (job?.state === "failed") return { key: "failed", label: "安装失败" };
      if (job?.state === "cancelled") return { key: "missing", label: "已取消" };
      if (Number(pkg.file_present || 0) > 0) {
        return { key: "missing", label: `待补 ${Number(pkg.file_present)}/${Number(pkg.file_total)}` };
      }
      return { key: "missing", label: "未安装" };
    }
    if (item.synthetic && item.inference) {
      if (item.inference.available === false) {
        return { key: "missing", label: item.inference.reason || "不可用" };
      }
      if (item.inference.loaded) return { key: "installed", label: "已加载" };
      return { key: "installed", label: "引擎可用" };
    }
    if (item.kind === "model") {
      return storePresent(item)
        ? { key: "installed", label: "权重就位" }
        : { key: "missing", label: "权重缺失" };
    }
    if (item.status === "disabled") return { key: "disabled", label: "已停用" };
    if (item.status === "online" || item.status === "degraded") {
      return { key: "installed", label: "已安装" };
    }
    return { key: "installed", label: "已安装 · 离线" };
  }

  function storeCardHtml(item) {
    const meta = storeMetaFor(item);
    const logo = meta.logo;
    const isModel = item.kind === "model";
    const present = storePresent(item);
    const state = storeState(item);
    const control = item.control;
    const controllable = Boolean(item.controllable && control);
    const operation = controlStates[item.id];
    const controlBusy = Boolean(operation && ["preflight", "queued", "running"].includes(operation.state));
    const controlDisabled = !controlSettings?.control_enabled || controlBusy;
    const desired = control?.desired_state || "stopped";
    const observed = control?.observed_state || "unknown";
    const probeState = probeStates[item.id] || "";
    const probeText = operation ? operation.message : probeState;
    const metrics = item.kind_metrics || {};
    const pkg = item.store_package;
    const installJob = pkg?.job;
    const installActive = Boolean(
      installJob && ["queued", "running", "cancelling"].includes(installJob.state)
    );
    const otherInstallActive = services.some((entry) => (
      entry.id !== item.id
      && ["queued", "running", "cancelling"].includes(entry.store_package?.job?.state)
    ));
    const installPercent = pkg?.total_bytes
      ? Math.min(100, Math.round((Number(installJob?.done_bytes || 0) / Number(pkg.total_bytes)) * 100))
      : 0;
    const inventoryPresent = Number(metrics.inventory_present || 0);
    const inventoryTotal = Number(metrics.inventory_total || 0);
    const size = isModel
      ? fmtBytes(metrics.inventory_bytes)
      : fmtBytes(Number(item.rss_mb || 0) * 1024 * 1024);
    const progressHtml = pkg && (installJob || installActive) ? `
      <div class="store-install-progress ${escapeHtml(installJob.state)}">
        <div class="store-progress-head" aria-live="polite">
          <span>${installJob.state === "failed"
            ? escapeHtml(installJob.error || "安装失败")
            : installJob.state === "cancelled"
              ? "安装已取消"
              : `${installPercent}% · ${fmtBytes(Number(installJob.done_bytes || 0))} / ${fmtBytes(Number(pkg.total_bytes || 0))}`}</span>
          <span>${escapeHtml(installJob.current_file || "")}</span>
        </div>
        <div class="store-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${installPercent}">
          <span style="width:${installPercent}%"></span>
        </div>
      </div>` : "";
    const statusHtml = isModel
      ? `<span>${present ? "权重就位" : "权重缺失"}</span><span>${inventoryPresent} / ${inventoryTotal} 文件</span><span>本地权重</span>`
      : `<span>${observed === "drifted" ? "状态漂移" : `观测 ${escapeHtml(observed)}`}</span><span>${fmtMs(item.health_latency_ms)}</span><span>${Number(item.calls_5m || 0)} 次 / 5 分钟</span>`;
    return `
      <article class="service-card store-card status-${escapeHtml(item.status || "unknown")}${isModel ? " model-card" : ""}" data-id="${escapeHtml(item.id)}" role="listitem" tabindex="0">
        <header class="store-card-head">
          <div class="service-cell">
            <span class="service-icon ${escapeHtml(item.kind)}${logo ? " has-logo" : ""}" aria-hidden="true">${logo
              ? `<img src="/logos/${escapeHtml(logo)}.svg?v=20261207a" alt="">`
              : escapeHtml(kindAbbr[item.kind] || "·")}</span>
            <span class="service-copy">
              <span class="service-kind">${escapeHtml(meta.type)}</span>
              <h3 class="service-name">${escapeHtml(item.name)}</h3>
              <p class="service-sub">${escapeHtml(item.description || "本机模型应用")}</p>
            </span>
          </div>
          <span class="store-state-badge ${escapeHtml(state.key)}">${escapeHtml(state.label)}</span>
        </header>
        <div class="store-tags">${meta.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>
        <div class="store-capability-refs">${item.capability_refs?.length
          ? item.capability_refs.map((ref) => `
            <button class="store-capability-ref ${escapeHtml(ref.state)}" data-capability-service="${escapeHtml(item.id)}" data-capability-id="${escapeHtml(ref.id)}" type="button" title="${escapeHtml(ref.reason || "能力可用")}">${escapeHtml(ref.label || capabilityLabel(ref.name))}</button>`).join("")
          : `<span class="store-capability-empty">基础模型</span>`}</div>
        <div class="store-resource-line">
          <span class="store-engine-chip"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v14H5zM9 9h6v6H9z"/></svg>${escapeHtml(meta.engine)}</span>
          <span>${escapeHtml(meta.resource)}</span>
          ${item.idle && item.idle.state !== "remote" ? `<span class="store-idle-chip state-${escapeHtml(item.idle.state)}">${escapeHtml(idleStateText(item.idle))}</span>` : ""}
          ${item.inference ? `<span class="store-resource-mode">${item.inference.loaded ? "已加载" : item.inference.engine_mode === "local" ? "未加载" : "远程引擎"}</span>` : ""}
          ${isModel
            ? pkg
              ? `<span class="store-resource-files">${fmtBytes(pkg.total_bytes)} · ${Number(pkg.file_total)} 文件</span>`
              : item.synthetic
                ? "<span>引擎托管</span>"
                : `<span class="store-resource-files">${Number(metrics.inventory_present || 0)} / ${Number(metrics.inventory_total || 0)} 文件</span>`
            : `<span class="store-resource-size">${size}</span>`}
        </div>
        <div class="store-meta-panel">
          ${progressHtml || `<div class="store-health-line">${statusHtml}</div>`}
        </div>
        <footer class="store-card-foot">
          ${probeText ? `<span class="row-probe-state">${escapeHtml(probeText)}</span>` : ""}
          <div class="store-card-actions">
            ${controllable ? `
              <button class="btn btn-secondary btn-xs" data-control="start" type="button" ${controlDisabled || (desired === "running" && observed === "ready") ? "disabled" : ""}>启动</button>
              <button class="btn btn-secondary btn-xs" data-control="stop" type="button" ${controlDisabled || (desired === "stopped" && observed === "stopped") ? "disabled" : ""}>停止</button>
            ` : ""}
            ${item.inference?.engine_mode === "local" ? `
              <button class="btn btn-secondary btn-xs" data-inference-load type="button" ${item.inference.loaded || item.inference.available === false ? "disabled" : ""}>载入内存</button>
              <button class="btn btn-secondary btn-xs" data-inference-unload type="button" ${!item.inference.loaded || item.inference.available === false ? "disabled" : ""}>移出内存</button>
            ` : ""}
            ${item.idle?.can_release ? `<button class="btn btn-secondary btn-xs" data-idle-release="${escapeHtml(item.idle.capability_id)}" type="button">立即释放</button>` : ""}
            ${isModel ? "" : `<button class="btn btn-secondary btn-xs" data-store-enabled="${item.enabled ? "0" : "1"}" type="button">${item.enabled ? "停用" : "启用"}</button>`}
            ${isModel && pkg ? (
              installActive
                ? `<button class="btn btn-secondary btn-xs" data-store-cancel="${escapeHtml(installJob.id)}" type="button" ${installJob.state === "cancelling" ? "disabled" : ""}>取消</button>`
                : `
                  ${pkg.installed ? `<button class="btn btn-secondary btn-xs" data-store-verify type="button">校验</button>` : `<button class="btn btn-primary btn-xs" data-store-install type="button" ${otherInstallActive ? 'disabled title="已有安装任务进行中"' : ""}>${installJob?.state === "failed" || installJob?.state === "cancelled" ? "重试" : "安装"}</button>`}
                  ${pkg.installed ? `<button class="btn btn-secondary btn-xs" data-store-uninstall type="button">卸载</button>` : ""}
                  ${pkg.installed ? `<button class="btn btn-primary btn-xs" data-store-use="${escapeHtml(meta.panel)}" data-store-model="${escapeHtml(item.inference_model_id || meta.modelId || "")}" data-store-engine="${escapeHtml(item.inference_engine_id || meta.engineId || "")}" type="button" ${item.inference && !item.inference.available ? `disabled title="${escapeHtml(item.inference.reason || "推理不可用")}"` : ""}>使用</button>` : ""}
                `
            ) : isModel ? (
              present ? `<button class="btn btn-primary btn-xs" data-store-use="${escapeHtml(meta.panel)}" data-store-model="${escapeHtml(item.inference_model_id || meta.modelId || "")}" data-store-engine="${escapeHtml(item.inference_engine_id || meta.engineId || "")}" type="button" ${item.inference && !item.inference.available ? `disabled title="${escapeHtml(item.inference.reason || "推理不可用")}"` : ""}>使用</button>` : ""
            ) : `
              <button class="btn btn-primary btn-xs" data-store-use="${escapeHtml(meta.panel)}" type="button" ${item.status === "online" || item.status === "degraded" ? "" : "disabled"}>试玩</button>
            `}
          </div>
        </footer>
      </article>`;
  }

  const modelPanel = { llm: "deepseek", video: "video", image: "image", tts: "tts", asr: "tts", music: "tts", sfx: "tts", ocr: "ocr", svg: "svg" };
  const modelLogo = { llm: "qwen", video: "tela", image: "qwen-image", asr: "whisper", ocr: "ocr", svg: "unlimitedsvg", tts: "indextts", music: "acestep", sfx: "woosh" };
  const modelKindLabel = { llm: "文本 / 多模态", video: "视频生成", image: "图像生成", asr: "语音识别", ocr: "文字识别", svg: "矢量生成", tts: "语音合成", music: "音乐生成", sfx: "音效生成" };
  const modelStepLabel = { preflight: "预检", engine: "引擎", runtime: "运行时", weights: "权重", config: "配置", register: "注册", start: "启动", health: "健康检查", ready: "就绪" };

  function modelState(item) {
    const job = storeModelJobs.get(item.id);
    if (job?.state === "cancelling" || item.job?.state === "cancelling") return { key: "installing", label: "取消中" };
    if (job && ["queued", "running"].includes(job.state)) return { key: "installing", label: "安装中" };
    if (item.state === "installing") return { key: "installing", label: "安装中" };
    if (job?.state === "failed" || item.state === "failed") return { key: "missing", label: "安装失败" };
    if (job?.state === "cancelled" || item.state === "cancelled") return { key: "missing", label: "已取消" };
    if (item.update_available && (item.ready || item.state === "installed")) {
      return { key: "update", label: "可更新" };
    }
    if (item.ready) return { key: "installed", label: "可用" };
    if (item.state === "installed") return { key: "installed", label: "已安装" };
    return { key: "missing", label: "未安装" };
  }

  function storeModelCardHtml(item) {
    const state = modelState(item);
    const job = storeModelJobs.get(item.id);
    const busy = Boolean(job && ["queued", "running", "cancelling"].includes(job.state)) || item.state === "installing";
    const otherInstallActive = storeModels.some((entry) => (
      entry.id !== item.id
      && (entry.state === "installing" || ["queued", "running", "cancelling"].includes(entry.job?.state))
    ));
    const updateLabel = item.update_kind === "both"
      ? "更新模型与引擎"
      : item.update_kind === "model" ? "更新模型" : "更新引擎";
    const engineName = item.engine?.name || "未绑定引擎";
    const engineVersion = item.engine?.installed_version || item.engine?.version || "未知";
    const modelInstalled = item.installation?.version || "未知";
    const updateDetail = item.update_kind === "both"
      ? `模型 ${modelInstalled} → ${item.version} · 引擎 ${engineVersion} → ${item.engine?.version || "最新"}`
      : item.update_kind === "model"
        ? `模型 ${modelInstalled} → ${item.version}`
        : `引擎 ${engineVersion} → ${item.engine?.version || "最新"}`;
    const steps = job?.steps || [];
    const progress = job?.total_bytes
      ? Math.min(100, Math.round((Number(job.done_bytes || 0) / Number(job.total_bytes)) * 100))
      : 0;
    const showSteps = steps.length > 0 && job?.state !== "succeeded";
    const stepHtml = showSteps ? `
      <div class="model-install-steps">
        ${steps.map((step) => `<span class="model-step ${escapeHtml(step.state)}" title="${escapeHtml(step.detail || "")}">${escapeHtml(modelStepLabel[step.step] || step.step)}</span>`).join("")}
      </div>
      ${job.total_bytes ? `<div class="store-progress-track"><span style="width:${progress}%"></span></div>` : ""}
      ${job.error ? `<p class="model-install-error">${escapeHtml(job.error)}</p>` : ""}` : "";
    return `
      <article class="service-card store-card model-card status-${item.ready ? "online" : "offline"}" data-model-id="${escapeHtml(item.id)}" role="listitem" tabindex="0">
        <header class="store-card-head">
          <div class="service-cell">
            <span class="service-icon ${escapeHtml(item.kind)} has-logo" aria-hidden="true"><img src="/logos/${escapeHtml(modelLogo[item.kind] || "qwen")}.svg?v=20261207a" alt=""></span>
            <span class="service-copy">
              <span class="service-kind">${escapeHtml(modelKindLabel[item.kind] || item.kind)}</span>
              <h3 class="service-name">${escapeHtml(item.name)}</h3>
              <p class="service-sub">${escapeHtml(item.description || "本机模型")}</p>
            </span>
          </div>
          <span class="store-state-badge ${escapeHtml(state.key)}">${escapeHtml(state.label)}</span>
        </header>
        <div class="store-tags">
          <span>${escapeHtml(item.version)}</span>
          <span>${escapeHtml(item.license || "未标注许可")}</span>
          <span class="store-engine-tag" title="推理引擎">引擎 ${escapeHtml(engineName)} ${escapeHtml(engineVersion)}</span>
        </div>
        <div class="store-capability-refs">
          ${(item.aliases || []).map((alias) => `<span class="store-capability-ref">${escapeHtml(alias)}</span>`).join("") || `<span class="store-capability-empty">${escapeHtml(item.capability)}</span>`}
        </div>
        <div class="store-resource-line">
          <span>${item.port ? `端口 ${Number(item.port)}` : "引擎内置"}</span>
          <span>${escapeHtml(item.capability)}</span>
        </div>
        <div class="store-meta-panel">
          ${stepHtml || `<div class="store-health-line"><span>${item.ready ? "已通过健康检查" : "安装后自动配置引擎、权重与启动项"}</span></div>`}
          ${!busy && item.update_available && (item.ready || item.state === "installed") ? `<div class="store-update-line"><span>${escapeHtml(updateLabel)}</span><strong>${escapeHtml(updateDetail)}</strong></div>` : ""}
        </div>
        <footer class="store-card-foot">
          <div class="store-card-actions">
            ${busy
              ? `<button class="btn btn-secondary btn-xs" type="button" disabled>${state.label}${job?.total_bytes ? ` ${progress}%` : ""}</button>${job?.id ? `<button class="btn btn-secondary btn-xs" data-model-cancel="${escapeHtml(job.id)}" type="button" ${job.state === "cancelling" ? "disabled" : ""}>取消</button>` : ""}`
              : item.ready
                ? `<button class="btn btn-primary btn-xs" data-model-use="${escapeHtml(modelPanel[item.kind] || "inference")}" data-model-id="${escapeHtml(item.inference_model_id || item.id)}" data-model-engine="${escapeHtml(item.inference_engine_id || "")}" type="button">使用</button>`
                : `<button class="btn btn-primary btn-xs" data-model-install="${escapeHtml(item.id)}" type="button">${state.label === "安装失败" ? "重试" : item.state === "installed" ? "启动" : "安装"}</button>`}
            ${!busy && (item.ready || item.state === "installed") && item.update_available
              ? `<button class="btn btn-secondary btn-xs store-update-button" data-model-install="${escapeHtml(item.id)}" type="button" ${otherInstallActive ? 'disabled title="已有安装任务进行中"' : ""}>${escapeHtml(updateLabel)}</button>`
              : ""}
          </div>
        </footer>
      </article>`;
  }

  function renderStoreModels({ force = false } = {}) {
    const query = serviceQuery.trim().toLowerCase();
    const rows = storeModels.filter((item) => {
      if (filter !== "all" && item.kind !== filter) return false;
      if (!query) return true;
      return [item.name, item.description, item.kind, item.capability, ...(item.aliases || []), item.engine?.name]
        .join(" ").toLowerCase().includes(query);
    });
    $("visible-count").textContent = `${rows.length} / ${storeModels.length}`;
    $("store-app-count").textContent = String(storeModels.length);
    $("store-running-count").textContent = String(storeModels.filter((item) => item.ready).length);
    $("store-weight-count").textContent = String(storeModels.filter((item) => item.ready || item.state === "installed").length);
    const cards = rows.map((item) => ({ id: item.id, html: storeModelCardHtml(item) }));
    const renderKey = `${rows.length}/${storeModels.length}|${cards.map((card) => card.html).join("\u0001")}`;
    if (!force && renderKey === storeRenderKey) return;
    storeRenderKey = renderKey;
    const container = $("service-table-body");
    if (!rows.length) {
      container.innerHTML = `<div class="empty-state">没有匹配的模型</div>`;
      return;
    }
    const existing = new Map();
    container.querySelectorAll("[data-model-id]").forEach((node) => {
      existing.set(node.dataset.modelId, node);
    });
    const next = document.createDocumentFragment();
    cards.forEach((card) => {
      const current = existing.get(card.id);
      if (current?.__storeHtml === card.html) {
        next.append(current);
        return;
      }
      const template = document.createElement("template");
      template.innerHTML = card.html;
      const node = template.content.firstElementChild;
      node.__storeHtml = card.html;
      next.append(node);
    });
    container.replaceChildren(next);
  }

  function renderActiveList() {
    if (currentView() === "models") renderStoreModels({ force: true });
    else renderServiceTable();
  }

  function renderServiceTable() {
    const query = serviceQuery.trim().toLowerCase();
    const statusRank = { offline: 0, degraded: 1, unknown: 2, online: 3, disabled: 4 };
    const allRows = services.filter((item) => {
      if (filter !== "all" && item.kind !== filter) return false;
      if (!query) return true;
      const meta = storeMetaFor(item);
      return [
        item.name,
        item.description,
        item.kind,
        kindLabels[item.kind],
        meta.engine,
        meta.type,
        ...meta.tags,
        ...(item.capability_refs || []).map((ref) => capabilityLabel(ref.name)),
      ].join(" ").toLowerCase().includes(query);
    });
    const rows = allRows.sort((left, right) => {
      const delta = (statusRank[left.status] ?? 9) - (statusRank[right.status] ?? 9);
      return delta || left.name.localeCompare(right.name, "zh-CN");
    });
    $("visible-count").textContent = `${rows.length} / ${services.length}`;
    $("store-app-count").textContent = String(services.length);
    $("store-running-count").textContent = String(services.filter((item) => item.kind !== "model" && ["online", "degraded"].includes(item.status)).length);
    const models = services.filter((item) => item.kind === "model");
    $("store-weight-count").textContent = `${models.filter(storePresent).length} / ${models.length}`;
    if (!rows.length) {
      $("service-table-body").innerHTML = `
        <div class="empty-state">
          没有匹配的模型
          <button class="btn btn-secondary btn-xs" data-clear-service type="button">清除筛选</button>
        </div>`;
      return;
    }
    $("service-table-body").innerHTML = rows.map((item) => storeCardHtml(item)).join("");
  }

  function metricValue(row, metric) {
    return Number(row[chartMetrics[metric].key]) || 0;
  }

  function drawMultiChart(svg, metric) {
    const width = 560, height = 180;
    const pad = { left: 38, right: 12, top: 12, bottom: 24 };
    const all = [];
    const series = services.filter((item) => item.kind !== "model").map((item) => ({
      item,
      color: serviceColor(item.id),
      points: (histories[item.id] || []).map((row) => ({
        x: Number(row.bucket),
        y: metricValue(row, metric),
      })),
    })).filter((row) => row.points.length);
    series.forEach((row) => all.push(...row.points));
    if (!all.length) {
      svg.innerHTML = `<text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="#94a3b8" font-size="11">暂无历史数据</text>`;
      return;
    }
    const minX = Math.min(...all.map((point) => point.x));
    const maxX = Math.max(...all.map((point) => point.x));
    const maxY = Math.max(1, ...all.map((point) => point.y)) * 1.15;
    const x = (value) => pad.left + ((value - minX) / Math.max(60, maxX - minX)) * (width - pad.left - pad.right);
    const y = (value) => height - pad.bottom - (value / maxY) * (height - pad.top - pad.bottom);
    const grid = [0, 0.33, 0.66, 1].map((part) => {
      const gy = pad.top + part * (height - pad.top - pad.bottom);
      return `<line x1="${pad.left}" y1="${gy.toFixed(1)}" x2="${width - pad.right}" y2="${gy.toFixed(1)}" stroke="#eef2f7"/>`;
    }).join("");
    const paths = series.map((row) => {
      const path = row.points.map((point, index) => `${index ? "L" : "M"}${x(point.x).toFixed(1)},${y(point.y).toFixed(1)}`).join(" ");
      if (row.points.length === 1) {
        const point = row.points[0];
        return `<circle cx="${x(point.x).toFixed(1)}" cy="${y(point.y).toFixed(1)}" r="2.5" fill="${row.color}"><title>${escapeHtml(row.item.name)}: ${point.y.toFixed(1)}</title></circle>`;
      }
      return `<path d="${path}" fill="none" stroke="${row.color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><title>${escapeHtml(row.item.name)}</title></path>`;
    }).join("");
    const unit = chartMetrics[metric].unit;
    svg.innerHTML = `
      ${grid}
      <text x="${pad.left}" y="10" fill="#94a3b8" font-size="9">${maxY.toFixed(0)} ${escapeHtml(unit)}</text>
      <text x="${pad.left}" y="${height - 7}" fill="#94a3b8" font-size="9">${fmtShortTime(minX / 1)}</text>
      <text x="${width - pad.right}" y="${height - 7}" text-anchor="end" fill="#94a3b8" font-size="9">${fmtShortTime(maxX)}</text>
      ${paths}`;
  }

  function renderCharts() {
    const legend = $("chart-legend");
    if (legend) legend.innerHTML = services.filter((item) => item.kind !== "model").map((item) => `
      <span><svg class="legend-dot" viewBox="0 0 8 8" aria-hidden="true"><circle cx="4" cy="4" r="4" fill="${serviceColor(item.id)}"/></svg>${escapeHtml(item.name)}</span>`).join("");
    document.querySelectorAll("[data-chart]").forEach((svg) => {
      drawMultiChart(svg, svg.dataset.chart);
    });
  }

  function renderEvents(rows, target, showService = false) {
    if (!rows.length) {
      target.innerHTML = `<p class="empty">暂无事件</p>`;
      return;
    }
    target.innerHTML = rows.map((row) => `
      <article class="event">
        <time>${fmtTime(row.ts)}</time>
        <p>${showService ? `<strong class="event-service">${escapeHtml(row.service_name || row.service || row.service_id || "")}</strong> ` : ""}
          ${escapeHtml(labels[row.from_status] || row.from_status)} → ${escapeHtml(labels[row.to_status] || row.to_status)}
          <span class="muted">${escapeHtml(row.reason || "")}</span></p>
      </article>`).join("");
  }

  function renderEventPage() {
    const rows = eventService === "all"
      ? events
      : events.filter((row) => row.service_id === eventService);
    $("event-count").textContent = `${rows.length} 条`;
    const visible = rows.slice(0, pageLimits.events);
    renderEvents(visible, $("event-list"), true);
    if (rows.length > visible.length) {
      $("event-list").insertAdjacentHTML(
        "beforeend",
        loadMoreButton("events", rows.length, visible.length),
      );
    }
  }

  function fillEventFilter() {
    const select = $("event-service-filter");
    const current = select.value;
    select.innerHTML = `<option value="all">全部服务</option>` + services.map((item) =>
      `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("");
    select.value = services.some((item) => item.id === current) ? current : "all";
  }

  function drawChart(rows) {
    const svg = $("history-chart");
    const width = 720, height = 220, pad = 30;
    svg.innerHTML = "";
    const points = rows.map((row) => ({ x: Number(row.bucket), y: Number(row.avg_latency_ms) || 0 }));
    if (points.length < 2) {
      svg.innerHTML = `<text x="360" y="110" text-anchor="middle" fill="#94a3b8" font-size="12">数据不足</text>`;
      return;
    }
    const minX = points[0].x, maxX = points[points.length - 1].x;
    const maxY = Math.max(100, ...points.map((point) => point.y)) * 1.15;
    const x = (value) => pad + ((value - minX) / Math.max(1, maxX - minX)) * (width - pad * 2);
    const y = (value) => height - pad - (value / maxY) * (height - pad * 2);
    const path = points.map((point, index) => `${index ? "L" : "M"}${x(point.x).toFixed(1)},${y(point.y).toFixed(1)}`).join(" ");
    svg.innerHTML = `
      <defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#2563eb" stop-opacity=".22"/><stop offset="1" stop-color="#2563eb" stop-opacity="0"/>
      </linearGradient></defs>
      <line x1="${pad}" y1="${height - pad}" x2="${width - pad}" y2="${height - pad}" stroke="#e2e8f0"/>
      <path d="${path} L${x(maxX)},${height - pad} L${x(minX)},${height - pad} Z" fill="url(#fill)"/>
      <path d="${path}" fill="none" stroke="#2563eb" stroke-width="2"/>
      <text x="${pad}" y="18" fill="#94a3b8" font-size="11">${fmtMs(maxY)}</text>`;
  }

  async function openDetail(id) {
    selected = services.find((item) => item.id === id);
    if (!selected) return;
    $("detail-kind").textContent = detailKindLabels[selected.kind] || "服务";
    $("detail-name").textContent = selected.name;
    const detailMeta = storeMetaFor(selected);
    const detailState = selected.kind === "model" ? modelState(selected) : storeState(selected);
    const detailEngine = selected.engine
      ? `${selected.engine.name} ${selected.engine.installed_version || selected.engine.version}`
      : detailMeta.engine;
    $("detail-status").innerHTML = `${selected.kind === "model" ? `<span class="store-state-badge ${escapeHtml(detailState.key)}">${escapeHtml(detailState.label)}</span>` : modelStatusBadge(selected.status || "unknown")} <span class="badge">${escapeHtml(detailEngine)}</span> <span class="muted">${escapeHtml(selected.description || "")}</span>`;
    $("probe-state").textContent = probeStates[selected.id] || "";
    $("run-probe").disabled = selected.kind === "model" || probeStates[selected.id] === "已提交" || probeStates[selected.id] === "执行中";
    $("run-probe").style.display = selected.kind === "model" ? "none" : "inline-flex";
    $("detail-chart-card").style.display = selected.kind === "model" ? "none" : "";
    $("drawer").classList.add("open");
    $("drawer").setAttribute("aria-hidden", "false");
    $("scrim").classList.add("show");
    FocusTrap.activate($("drawer"), closeDetail);
    await refreshDetail();
  }

  async function refreshDetail() {
    if (!selected) return;
    const item = services.find((row) => row.id === selected.id) || selected;
    const isModel = item.kind === "model";
    const metrics = item.kind_metrics || {};
    const pkg = item.store_package;
    $("detail-grid").innerHTML = `
      ${isModel ? `
        ${pkg ? `
          <article><span>清单文件</span><strong>${Number(pkg.file_present || 0)} / ${Number(pkg.file_total || 0)}</strong></article>
          <article><span>下载大小</span><strong>${fmtBytes(pkg.total_bytes)}</strong></article>
          <article><span>许可</span><strong>${escapeHtml(pkg.license || "—")}</strong></article>
          <article class="inventory-detail"><span>安装目录</span><small>${escapeHtml(pkg.install_dir || "")}</small></article>
          <article class="inventory-detail"><span>来源</span><small>${escapeHtml(pkg.source || "")}</small></article>
        ` : `
          <article><span>权重文件</span><strong>${Number(metrics.inventory_present || 0)} / ${Number(metrics.inventory_total || 0)}</strong></article>
          <article><span>占用空间</span><strong>${fmtBytes(metrics.inventory_bytes)}</strong></article>
          <article><span>缺失文件</span><strong>${Number(metrics.inventory_missing || 0)}</strong></article>
          <article><span>盘点状态</span><strong>${item.status === "online" ? "就位" : "缺失"}</strong></article>
        `}
      ` : `
        <article><span>健康延迟</span><strong>${fmtMs(item.health_latency_ms)}</strong></article>
        <article><span>P95</span><strong>${fmtMs(item.p95_ms)}</strong></article>
        <article><span>并发 / 排队</span><strong>${Number(item.in_flight || 0)} / ${Number(item.queue || 0)}</strong></article>
        <article><span>5 分钟调用</span><strong>${Number(item.calls_5m || 0)}</strong></article>
        <article><span>错误率</span><strong>${((Number(item.error_rate_5m) || 0) * 100).toFixed(1)}%</strong></article>
        <article><span>模型</span><strong>${escapeHtml(labels[item.model_state] || "—")}</strong></article>
      `}
      ${typeMetricPairs(item).map(([label, value]) => `<article class="type-detail"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></article>`).join("")}
      ${(item.inventory || []).map((row) => `<article class="inventory-detail ${row.present ? "present" : "missing"}"><span>${escapeHtml(row.label)}</span><strong>${row.present ? fmtBytes(row.bytes) : "缺失"}</strong><small>${escapeHtml(row.path)}</small></article>`).join("")}`;
    try {
      const [history, rows] = await Promise.all([
        api(`/api/services/${encodeURIComponent(selected.id)}/history?hours=24`),
        api(`/api/services/${encodeURIComponent(selected.id)}/events`),
      ]);
      drawChart(history.data || []);
      renderEvents(rows.data || [], $("detail-events"));
    } catch (error) {
      $("detail-events").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  function closeDetail() {
    selected = null;
    FocusTrap.deactivate($("drawer"));
    $("drawer").classList.remove("open");
    $("drawer").setAttribute("aria-hidden", "true");
    $("scrim").classList.remove("show");
  }

  async function runProbe(id, button, stateEl) {
    button.disabled = true;
    probeStates[id] = "已提交";
    if (stateEl) stateEl.textContent = probeStates[id];
    try {
      const response = await api(`/api/services/${encodeURIComponent(id)}/probe`, { method: "POST" });
      const probeId = response.data.id;
      for (let attempt = 0; attempt < 90; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const result = await api(`/api/probes/${encodeURIComponent(probeId)}`);
        if (result.data.status === "running") {
          probeStates[id] = "执行中";
          if (stateEl) stateEl.textContent = probeStates[id];
          continue;
        }
        probeStates[id] = result.data.status === "ok"
          ? `完成 ${fmtMs(result.data.latency_ms)}`
          : `失败 ${result.data.detail || ""}`;
        if (stateEl) stateEl.textContent = probeStates[id];
        break;
      }
    } catch (error) {
      probeStates[id] = `失败 ${error.message}`;
      if (stateEl) stateEl.textContent = probeStates[id];
    } finally {
      button.disabled = false;
      await refresh();
    }
  }

  async function loadHistory(force = false) {
    if (!force && currentView() !== "overview") return;
    if (historyInFlight) return;
    if (!force && Date.now() - historyLoadedAt < 60000) return;
    historyInFlight = true;
    try {
      const response = await api("/api/history?hours=24");
      histories = response.data || {};
      renderCharts();
      renderServiceTable();
    } catch (_) {
      renderCharts();
    } finally {
      historyLoadedAt = Date.now();
      historyInFlight = false;
    }
  }

  async function loadEvents() {
    try {
      const response = await api("/api/events?limit=200");
      events = response.data || [];
      renderEventPage();
    } catch (error) {
      $("event-list").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  async function refreshOverview() {
    try {
      const [summary, list] = await Promise.all([
        api("/api/summary"),
        api("/api/services"),
      ]);
      renderSummary(summary.data);
      services = list.data || [];
      fillEventFilter();
      renderServiceTable();
      scheduleInstallPolling();
      if (currentView() === "overview") renderCharts();
    } catch {}
    if (selected) await refreshDetail();
  }

  async function refreshModels() {
    if (modelsRefreshInFlight) return;
    modelsRefreshInFlight = true;
    try {
      await loadStoreModels();
      await loadGatewayConfig();
    } finally {
      modelsRefreshInFlight = false;
    }
    if (selected) await refreshDetail();
  }

  async function refresh({ force = false } = {}) {
    const view = currentView();
    if (view === "models") return refreshModels();
    if (view === "overview" || force) return refreshOverview();
    if (selected) await refreshDetail();
  }

  async function loadStoreModels() {
    try {
      const response = await api("/api/v1/store/models");
      storeModels = response.data || [];
      const modelIds = new Set(storeModels.map((item) => item.id));
      for (const modelId of storeModelJobs.keys()) {
        if (!modelIds.has(modelId)) storeModelJobs.delete(modelId);
      }
      storeModels.forEach((item) => {
        if (item.job?.id && ["queued", "running", "cancelling", "failed", "cancelled"].includes(item.job.state)) {
          storeModelJobs.set(item.id, item.job);
        } else {
          storeModelJobs.delete(item.id);
        }
      });
      renderStoreModels();
      scheduleStoreModelPolling();
    } catch (error) {
      if (!storeModels.length) {
        storeRenderKey = "";
        $("service-table-body").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
      }
    }
  }

  async function loadGatewayConfig(force = false) {
    if (!force && Date.now() - gatewayConfigLoadedAt < 60000) return;
    $("gateway-endpoint").textContent = `${location.origin}/v1`;
    try {
      const response = await api("/api/v1/admin/gateway");
      const data = response.data || {};
      gatewayConfigLoadedAt = Date.now();
      const keys = data.keys || [];
      $("gateway-key-list").innerHTML = keys.length
        ? keys.map((key) => `
          <div class="gateway-row">
            <span><strong>${escapeHtml(key.name)}</strong><code>${escapeHtml(key.prefix)}…</code></span>
            <span>${escapeHtml(gatewayList(key.scopes))} · ${escapeHtml(gatewayList(key.allowed_models))}</span>
            ${key.revoked_at ? `<em>已吊销</em>` : `<button class="btn btn-secondary btn-xs" data-gateway-revoke="${escapeHtml(key.id)}" type="button">吊销</button>`}
          </div>`).join("")
        : `<p class="empty">尚未创建 API Key</p>`;
      const aliases = data.aliases || [];
      $("gateway-alias-list").innerHTML = aliases.length
        ? aliases.map((alias) => `<div class="gateway-row"><span><strong>${escapeHtml(alias.alias)}</strong><code>${escapeHtml(alias.capability)}</code></span><span>${escapeHtml(alias.model_id)}</span><em>${alias.enabled ? "启用" : "停用"}</em></div>`).join("")
        : `<p class="empty">安装模型后自动注册别名</p>`;
    } catch (error) {
      $("gateway-key-list").innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    }
  }

  function gatewayList(value) {
    try {
      const list = JSON.parse(value || "[]");
      return Array.isArray(list) && list.length ? list.join(", ") : "—";
    } catch {
      return value || "—";
    }
  }

  function activeStoreJobs() {
    return [...storeModelJobs.entries()].filter(([, job]) => ["queued", "running", "cancelling"].includes(job.state));
  }

  function scheduleStoreModelPolling() {
    if (storeModelTimer || !activeStoreJobs().length) return;
    storeModelTimer = setInterval(pollStoreModelJobs, 1200);
  }

  async function pollStoreModelJobs() {
    const active = activeStoreJobs();
    if (!active.length) {
      clearInterval(storeModelTimer);
      storeModelTimer = null;
      return;
    }
    await Promise.all(active.map(async ([modelId, job]) => {
      try {
        const response = await api(`/api/v1/store/model-jobs/${encodeURIComponent(job.id)}`);
        storeModelJobs.set(modelId, response.data);
      } catch (_) {}
    }));
    renderStoreModels();
    if (!activeStoreJobs().length) {
      clearInterval(storeModelTimer);
      storeModelTimer = null;
      await loadStoreModels();
    }
  }

  function sidebarItemLabel(item) {
    return item.querySelector("span")?.textContent.trim() || "";
  }

  function applySidebarCollapsed() {
    const effective = sidebarCollapsed && window.innerWidth > 768;
    $("app")?.classList.toggle("sidebar-collapsed", effective);
    document.querySelectorAll(".nav-item").forEach((item) => {
      const label = sidebarItemLabel(item);
      if (effective && label) item.title = label;
      else item.removeAttribute("title");
    });
    const brand = document.querySelector(".brand");
    if (brand) {
      if (effective) brand.title = "小模型观测台";
      else brand.removeAttribute("title");
    }
    const toggle = $("sidebar-collapse-toggle");
    if (toggle) {
      const label = effective ? "展开侧边栏" : "收起侧边栏";
      toggle.title = label;
      toggle.setAttribute("aria-label", label);
      toggle.setAttribute("aria-expanded", String(!effective));
    }
  }

  function openSidebar() {
    if (window.innerWidth > 768) return;
    document.querySelector(".sidebar")?.classList.add("is-open");
    const overlay = $("sidebar-overlay");
    if (overlay) overlay.hidden = false;
    document.body.classList.add("sidebar-open");
    $("sidebar-menu-toggle")?.setAttribute("aria-expanded", "true");
  }

  function closeSidebar() {
    document.querySelector(".sidebar")?.classList.remove("is-open");
    const overlay = $("sidebar-overlay");
    if (overlay) overlay.hidden = true;
    document.body.classList.remove("sidebar-open");
    $("sidebar-menu-toggle")?.setAttribute("aria-expanded", "false");
  }

  function toggleSidebar() {
    if (document.querySelector(".sidebar")?.classList.contains("is-open")) closeSidebar();
    else openSidebar();
  }

  function animateView(view) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const element = $(`${view === "overview" ? "status" : view}-view`);
    if (!element || element.hidden) return;
    element.classList.remove("is-entering");
    void element.offsetWidth;
    element.classList.add("is-entering");
    const clear = (event) => {
      if (event && event.target !== element) return;
      element.classList.remove("is-entering");
    };
    element.addEventListener("animationend", clear, { once: true });
    setTimeout(() => clear(), 320);
  }

  function route() {
    const meta = {
      overview: "实时看板",
      nodes: "节点状态",
      "cluster-nodes": "节点纳管",
      events: "事件日志",
      alerts: "告警中心",
      playground: "试玩台",
      deepseek: "深度求索",
      memory: "记忆中心",
      models: "模型商店",
      dgx: "DGX 模型配置",
      docker: "Docker 管理",
      guard: "资源守卫",
      storage: "空间守卫",
      usage: "用量管理",
      settings: "平台设置",
    };
    const raw = location.hash.replace("#", "");
    const aliases = {
      inference: "playground",
      "playground-inference": "playground",
      "playground-video": "playground",
      "playground-image": "playground",
      "playground-tts": "playground",
      "playground-svg": "playground",
      "playground-ocr": "playground",
    };
    const requested = aliases[raw] || raw || "overview";
    const view = meta[requested] ? requested : "overview";
    window.__lastRoute = { raw, requested, view, guard: meta.guard };
    if (raw === "inference" || raw === "playground-inference") playgroundTab = "video";
    if (raw === "playground-video") playgroundTab = "video";
    if (raw === "playground-image") playgroundTab = "image";
    if (raw === "playground-tts") playgroundTab = "tts";
    if (raw === "playground-svg") playgroundTab = "svg";
    if (raw === "playground-ocr") playgroundTab = "ocr";
    if (view !== "overview") window.Realtime?.stop();
    if (view !== "nodes") window.NodeStatus?.stop();
    if (view !== "cluster-nodes") window.NodeManage?.stop();
    if (view !== "dgx") stopDgxHealthPoll();
    if (view !== "docker") {
      stopDockerStatsPoll();
      closeDockerNodeMenu();
    }
    if (view !== "guard") window.Guard?.stop();
    if (view !== "storage") window.StorageGuard?.stop();
    if (view !== "usage") window.UsagePage?.stop();
    if (view !== "memory") window.MemoryCenter?.stop();
    if (raw !== view) history.replaceState(null, "", `#${view}`);
    for (const name of Object.keys(meta)) {
      const element = $(`${name === "overview" ? "status" : name}-view`);
      if (element) element.hidden = name !== view;
    }
    document.body.classList.toggle("deepseek-active", view === "deepseek");
    document.querySelector(".content")?.classList.toggle("deepseek-active", view === "deepseek");
    animateView(view);
    $("page-title").textContent = meta[view];
    document.querySelectorAll("[data-view]").forEach((item) => {
      item.classList.toggle("active", item.dataset.view === view);
    });
    if (view === "events") {
      loadEvents();
      loadAudit();
    }
    if (view === "alerts") {
      loadAlerts();
      loadAlertRules();
    }
    if (view === "models") {
      renderStoreModels({ force: true });
      refreshModels();
    }
    if (view === "dgx") loadDgxPage();
    if (view === "docker") loadDockerPage();
    if (view === "guard") window.Guard?.start();
    if (view === "storage") window.StorageGuard?.start();
    if (view === "usage") window.UsagePage?.start();
    if (view === "settings") loadSettings();
    if (view === "memory") window.MemoryCenter?.start();
    if (view === "overview") {
      window.Realtime?.start();
    }
    if (view === "nodes") window.NodeStatus?.start();
    if (view === "cluster-nodes") window.NodeManage?.start();
    if (view === "playground") {
      loadPublicCapabilities();
      setPlaygroundTab(playgroundTab);
      loadJobs();
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-load-more]");
    if (!button) return;
    const key = button.dataset.loadMore;
    pageLimits[key] += pageLimits[key];
    if (key === "events") renderEventPage();
    if (key === "audit") renderAudit(auditRows);
    if (key === "jobs") renderJobs(jobs);
    if (key === "alerts") renderAlerts();
  });

  $("filters").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-filter]");
    if (!button) return;
    filter = button.dataset.filter;
    document.querySelectorAll("#filters button").forEach((item) => item.classList.toggle("active", item === button));
    if (currentView() === "models") renderStoreModels({ force: true });
    else renderServiceTable();
  });

  function activeInstallJobs() {
    return services.flatMap((item) => {
      const job = item.store_package?.job;
      if (!job || !["queued", "running", "cancelling"].includes(job.state)) return [];
      return [{ item, job }];
    });
  }

  function scheduleInstallPolling() {
    if (installTimer || !activeInstallJobs().length) return;
    installTimer = setInterval(pollInstallJobs, 1200);
  }

  async function pollInstallJobs() {
    const active = activeInstallJobs();
    if (!active.length) {
      clearInterval(installTimer);
      installTimer = null;
      return;
    }
    await Promise.all(active.map(async ({ item, job }) => {
      try {
        const response = await api(`/api/v1/store/install-jobs/${encodeURIComponent(job.id)}`);
        if (item.store_package) item.store_package.job = response.data;
      } catch (_) {
        return;
      }
    }));
    renderActiveList();
    if (!activeInstallJobs().length) {
      clearInterval(installTimer);
      installTimer = null;
      refresh();
    }
  }

  async function selectInferenceModel(modelId, engineId) {
    pendingInferenceModel = modelId || "";
    pendingInferenceEngine = engineId || "";
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const select = $("inference-model");
      if (select && !select.disabled && select.options.length) {
        let option = [...select.options].find((item) => item.value === modelId);
        if (!option && engineId) {
          const model = inferenceModels.find(
            (item) => item.engine_id === engineId && item.available !== false,
          );
          if (model) option = [...select.options].find((item) => item.value === model.id);
        }
        if (option && !option.disabled) {
          if (select.value !== option.value) {
            select.value = option.value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
          }
          pendingInferenceModel = "";
          pendingInferenceEngine = "";
          return true;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    pendingInferenceModel = "";
    pendingInferenceEngine = "";
    return false;
  }

  function openStoreApp(panel, modelId = "", engineId = "") {
    if (panel === "deepseek") {
      location.hash = "#deepseek";
      return;
    }
    location.hash = "#playground";
    setTimeout(async () => {
      setPlaygroundTab(panel || "video");
    }, 30);
  }

  async function handleStoreAction(event) {
    const modelCancel = event.target.closest("[data-model-cancel]");
    if (modelCancel) {
      const jobId = modelCancel.dataset.modelCancel;
      modelCancel.disabled = true;
      api(`/api/v1/store/model-jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).then((response) => {
        const entry = [...storeModelJobs.entries()].find(([, job]) => job.id === jobId);
        if (entry) storeModelJobs.set(entry[0], response.data);
        renderStoreModels();
        scheduleStoreModelPolling();
      }).catch((error) => {
        showToast(`取消失败：${error.message}`, "error");
        modelCancel.disabled = false;
      });
      return;
    }
    const modelInstall = event.target.closest("[data-model-install]");
    if (modelInstall) {
      const modelId = modelInstall.dataset.modelInstall;
      modelInstall.disabled = true;
      api(`/api/v1/store/models/${encodeURIComponent(modelId)}/install`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).then((response) => {
        storeModelJobs.set(modelId, response.data);
        showToast("已开始安装模型", "success");
        renderStoreModels();
        scheduleStoreModelPolling();
      }).catch((error) => {
        showToast(`安装失败：${error.message}`, "error");
        modelInstall.disabled = false;
      });
      return;
    }
    const modelUse = event.target.closest("[data-model-use]");
    if (modelUse) {
      openStoreApp(
        modelUse.dataset.modelUse,
        modelUse.dataset.modelId || "",
        modelUse.dataset.modelEngine || "",
      );
      return;
    }
    const idleButton = event.target.closest("[data-idle-release]");
    if (idleButton) {
      releaseIdle(idleButton.dataset.idleRelease);
      return;
    }
    if (event.target.closest("[data-clear-service]")) {
      serviceQuery = "";
      filter = "all";
      $("service-search").value = "";
      $("service-search-clear").hidden = true;
      document.querySelectorAll("#filters button").forEach((item) => {
        item.classList.toggle("active", item.dataset.filter === "all");
      });
      renderActiveList();
      return;
    }
    const inferenceAction = event.target.closest(
      "[data-inference-load], [data-inference-unload]"
    );
    if (inferenceAction) {
      const row = inferenceAction.closest("[data-id]");
      const action = inferenceAction.hasAttribute("data-inference-load")
        ? "load"
        : "unload";
      inferenceAction.disabled = true;
      api(`/api/v1/admin/inference/models/${encodeURIComponent(row.dataset.id)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).then(() => {
        showToast(action === "load" ? "模型已加载" : "模型已卸载", "success");
        refresh();
      }).catch((error) => {
        showToast(`${action === "load" ? "加载" : "卸载"}失败：${error.message}`, "error");
        inferenceAction.disabled = false;
      });
      return;
    }
    const useButton = event.target.closest("[data-store-use]");
    if (useButton) {
      openStoreApp(
        useButton.dataset.storeUse,
        useButton.dataset.storeModel || "",
        useButton.dataset.storeEngine || "",
      );
      return;
    }
    const capabilityRef = event.target.closest("[data-capability-id]");
    if (capabilityRef) {
      location.hash = "#settings";
      setTimeout(() => {
        setSettingsTab("capabilities");
        document.querySelector(
          `[data-capability-test="${CSS.escape(capabilityRef.dataset.capabilityId)}"]`
        )?.closest(".capability-setting-row")?.scrollIntoView({ block: "center" });
      }, 120);
      return;
    }
    const enabledButton = event.target.closest("[data-store-enabled]");
    if (enabledButton) {
      const row = enabledButton.closest("[data-id]");
      const enabled = enabledButton.dataset.storeEnabled === "1";
      enabledButton.disabled = true;
      api(`/api/v1/services/${encodeURIComponent(row.dataset.id)}/enabled`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      }).then(() => {
        showToast(enabled ? "应用已启用" : "应用已停用", "success");
        refresh();
      }).catch((error) => {
        showToast(`操作失败：${error.message}`, "error");
        enabledButton.disabled = false;
      });
      return;
    }
    const installButton = event.target.closest("[data-store-install]");
    if (installButton) {
      const row = installButton.closest("[data-id]");
      installButton.disabled = true;
      api(`/api/v1/store/packages/${encodeURIComponent(row.dataset.id)}/install`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).then((response) => {
        const item = services.find((entry) => entry.id === row.dataset.id);
        if (item?.store_package) item.store_package.job = response.data;
        showToast("已开始下载模型权重", "success");
        renderActiveList();
        scheduleInstallPolling();
      }).catch((error) => {
        showToast(`安装失败：${error.message}`, "error");
        installButton.disabled = false;
      });
      return;
    }
    const cancelButton = event.target.closest("[data-store-cancel]");
    if (cancelButton) {
      cancelButton.disabled = true;
      api(`/api/v1/store/install-jobs/${encodeURIComponent(cancelButton.dataset.storeCancel)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).then(() => {
        showToast("正在取消安装", "info");
        pollInstallJobs();
      }).catch((error) => {
        showToast(`取消失败：${error.message}`, "error");
        cancelButton.disabled = false;
      });
      return;
    }
    const verifyButton = event.target.closest("[data-store-verify]");
    if (verifyButton) {
      const row = verifyButton.closest("[data-id]");
      verifyButton.disabled = true;
      api(`/api/v1/store/packages/${encodeURIComponent(row.dataset.id)}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).then((response) => {
        const invalid = (response.data.files || []).filter((file) => !file.valid).length;
        showToast(
          response.data.valid ? "全部文件校验通过" : `校验未通过：${invalid} 个文件异常`,
          response.data.valid ? "success" : "error",
        );
      }).catch((error) => {
        showToast(`校验失败：${error.message}`, "error");
      }).finally(() => {
        verifyButton.disabled = false;
      });
      return;
    }
    const uninstallButton = event.target.closest("[data-store-uninstall]");
    if (uninstallButton) {
      const row = uninstallButton.closest("[data-id]");
      const item = services.find((entry) => entry.id === row.dataset.id);
      if (!(await confirmAction(`卸载 ${item?.name || row.dataset.id} 的本地权重文件？`))) return;
      uninstallButton.disabled = true;
      api(`/api/v1/store/packages/${encodeURIComponent(row.dataset.id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "X-Confirm": "true" },
      }).then(() => {
        showToast("模型权重已卸载", "success");
        refresh();
      }).catch((error) => {
        showToast(`卸载失败：${error.message}`, "error");
        uninstallButton.disabled = false;
      });
      return;
    }
    const row = event.target.closest("[data-id]");
    if (!row) return;
    const id = row.dataset.id;
    const controlButton = event.target.closest("[data-control]");
    if (controlButton) {
      runControlAction(id, controlButton.dataset.control, controlButton);
      return;
    }
    openDetail(id);
  }

  const renderServiceSearch = debounce(() => {
    if (currentView() === "models") renderStoreModels({ force: true });
    else renderServiceTable();
  });
  $("service-search").addEventListener("input", (event) => {
    serviceQuery = event.target.value;
    $("service-search-clear").hidden = !serviceQuery;
    renderServiceSearch();
  });
  $("service-search-clear").addEventListener("click", () => {
    serviceQuery = "";
    $("service-search").value = "";
    $("service-search-clear").hidden = true;
    if (currentView() === "models") renderStoreModels({ force: true });
    else renderServiceTable();
  });

  $("service-table-body").addEventListener("click", handleStoreAction);

  $("gateway-key-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const scopes = String(form.get("scopes") || "*").split(",").map((item) => item.trim()).filter(Boolean);
    const models = String(form.get("models") || "*").split(",").map((item) => item.trim()).filter(Boolean);
    api("/api/v1/admin/gateway/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.get("name"),
        scopes,
        allowed_models: models,
        daily_quota: Number(form.get("quota") || 1000),
      }),
    }).then((response) => {
      $("gateway-secret").hidden = false;
      $("gateway-secret").textContent = `新 Key（只显示一次）：${response.data.key}`;
      event.target.reset();
      loadGatewayConfig(true);
    }).catch((error) => showToast(`创建失败：${error.message}`, "error"));
  });

  $("gateway-alias-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    api("/api/v1/admin/gateway/aliases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        alias: form.get("alias"),
        model_id: form.get("model_id"),
        capability: form.get("capability"),
        enabled: true,
      }),
    }).then(() => {
      showToast("别名已保存", "success");
      event.target.reset();
      loadGatewayConfig(true);
    }).catch((error) => showToast(`保存失败：${error.message}`, "error"));
  });

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-gateway-revoke]");
    if (!button) return;
    api(`/api/v1/admin/gateway/keys/${encodeURIComponent(button.dataset.gatewayRevoke)}`, {
      method: "DELETE",
      headers: { "X-Confirm": "true" },
    }).then(() => loadGatewayConfig(true)).catch((error) => showToast(`吊销失败：${error.message}`, "error"));
  });

  $("service-table-body").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.target.closest("button")) return;
    const row = event.target.closest("[data-id]");
    if (!row) return;
    event.preventDefault();
    openDetail(row.dataset.id);
  });
  $("event-service-filter").addEventListener("change", (event) => {
    eventService = event.target.value;
    pageLimits.events = 30;
    renderEventPage();
  });

  $("close-drawer").addEventListener("click", closeDetail);
  $("scrim").addEventListener("click", closeDetail);
  $("run-probe").addEventListener("click", () => {
    if (selected) runProbe(selected.id, $("run-probe"), $("probe-state"));
  });
  $("dgx-add").addEventListener("click", () => openDgxDialog());
  $("dgx-close").addEventListener("click", () => $("dgx-dialog").close());
  $("dgx-cancel").addEventListener("click", () => $("dgx-dialog").close());
  $("dgx-form").addEventListener("submit", saveDgxModel);
  $("dgx-tags").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== ",") return;
    event.preventDefault();
    addDgxTags($("dgx-tags").value);
    $("dgx-tags").value = dgxTagList().join(",");
  });
  $("dgx-tags").addEventListener("input", () => {
    if ($("dgx-tags").value.includes(",")) {
      addDgxTags($("dgx-tags").value);
      $("dgx-tags").value = dgxTagList().join(",");
    }
  });
  $("dgx-tags-list").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-tag]");
    if (!chip) return;
    $("dgx-tags").value = dgxTagList().filter((tag) => tag !== chip.dataset.tag).join(",");
    renderDgxTags();
  });
  $("dgx-tags-list").parentElement.addEventListener("click", (event) => {
    if (event.target === $("dgx-tags-list")) $("dgx-tags").focus();
  });
  $("dgx-deploy").addEventListener("change", dgxToggleDeploy);
  $("dgx-node").addEventListener("change", async () => {
    const nodeId = Number($("dgx-node").value) || 0;
    const node = dgxNodeItems.find((item) => item.id === nodeId);
    $("dgx-run-node-hint").textContent = nodeId
      ? `实例将运行在 ${node?.name || "所选节点"}；「模型路径」候选为该节点上的本地模型`
      : "实例将运行在平台本机；「模型路径」候选为平台本机上的本地模型";
    await Promise.all([dgxLoadEngines(nodeId), dgxLoadPaths(nodeId)]);
  });
  $("dgx-model-list").addEventListener("click", (event) => {
    const group = event.target.closest("[data-dgx-group]");
    if (group) {
      const key = group.dataset.dgxGroup;
      dgxCollapsed[key] = !dgxCollapsed[key];
      renderDgxModels();
      return;
    }
    const button = event.target.closest("[data-dgx-action]");
    if (!button) return;
    const card = button.closest("[data-id]");
    const model = dgxModels.find((item) => String(item.id) === card?.dataset.id);
    if (model) dgxAction(model, button.dataset.dgxAction);
  });
  $("dgx-model-list").addEventListener("keydown", (event) => {
    const group = event.target.closest("[data-dgx-group]");
    if (!group || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    const key = group.dataset.dgxGroup;
    dgxCollapsed[key] = !dgxCollapsed[key];
    renderDgxModels();
  });
  $("dgx-model-list").addEventListener("pointerover", (event) => {
    const name = event.target.closest(".dgx-name[data-model-id]");
    if (name) showDgxHover(name);
  });
  $("dgx-model-list").addEventListener("pointerout", (event) => {
    const name = event.target.closest(".dgx-name[data-model-id]");
    if (name && !name.contains(event.relatedTarget)) hideDgxHover();
  });
  $("dgx-model-list").addEventListener("focusin", (event) => {
    const name = event.target.closest(".dgx-name[data-model-id]");
    if (name) showDgxHover(name);
  });
  $("dgx-model-list").addEventListener("focusout", hideDgxHover);
  document.querySelector(".dgx-table-wrapper")?.addEventListener("scroll", hideDgxHover);
  document.querySelectorAll("[data-dgx-tab]").forEach((button) => {
    button.addEventListener("click", () => setDgxTab(button.dataset.dgxTab));
  });
  $("dgx-stop-engines").addEventListener("click", () => runDgxBulk(
    "/api/dgx/nodes/stop-inference-engines",
    "关闭所有节点推理引擎",
    "所有推理服务将立即不可用，进行中的请求会中断。",
  ));
  $("dgx-clean-swap").addEventListener("click", () => runDgxBulk(
    "/api/dgx/nodes/clean-swap",
    "清理所有节点 Swap",
    "将执行 swapoff -a && swapon -a，请确认节点内存充足。",
  ));
  $("dgx-engine-add").addEventListener("click", () => openDgxEngineDialog());
  $("dgx-engine-close").addEventListener("click", () => $("dgx-engine-dialog").close());
  $("dgx-engine-cancel").addEventListener("click", () => $("dgx-engine-dialog").close());
  $("dgx-engine-form").addEventListener("submit", saveDgxEngine);
  $("dgx-engine-node-trigger").addEventListener("click", () => {
    const switchBox = $("dgx-node-switch");
    const open = !switchBox.classList.contains("is-open");
    switchBox.classList.toggle("is-open", open);
    $("dgx-engine-node-trigger").setAttribute("aria-expanded", String(open));
    $("dgx-engine-node-menu").hidden = !open;
  });
  $("dgx-engine-node-list").addEventListener("click", async (event) => {
    const item = event.target.closest("[data-node-id]");
    if (!item) return;
    setDgxEngineNode(item.dataset.nodeId);
    await loadDgxEngineList();
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#dgx-node-switch")) closeDgxNodeMenu();
    if (!event.target.closest(".dgx-name[data-model-id]")) hideDgxHover();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeDgxNodeMenu();
      hideDgxHover();
    }
  });
  $("dgx-engine-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-engine-action]");
    if (!button) return;
    const card = button.closest("[data-engine-id]");
    const engine = dgxEngines.find((item) => String(item.id) === card?.dataset.engineId);
    if (engine) dgxEngineAction(engine, button.dataset.engineAction);
  });
  $("dgx-log-close").addEventListener("click", closeDgxLogs);
  $("dgx-log-refresh").addEventListener("click", loadDgxLogs);
  $("dgx-result-close").addEventListener("click", () => $("dgx-result-dialog").close());
  $("dgx-result-ok").addEventListener("click", () => $("dgx-result-dialog").close());
  $("dk-node-trigger").addEventListener("click", () => {
    const box = $("dk-node-switch");
    const open = !box.classList.contains("is-open");
    box.classList.toggle("is-open", open);
    $("dk-node-trigger").setAttribute("aria-expanded", String(open));
    $("dk-node-menu").hidden = !open;
  });
  $("dk-node-list").addEventListener("click", async (event) => {
    const item = event.target.closest("[data-node-id]");
    if (!item || item.disabled) return;
    await setDockerNode(item.dataset.nodeId);
  });
  document.querySelectorAll("[data-docker-tab]").forEach((button) => {
    button.addEventListener("click", () => setDockerTab(button.dataset.dockerTab));
  });
  $("dk-refresh").addEventListener("click", loadDockerContainers);
  $("dk-images-refresh").addEventListener("click", loadDockerImages);
  $("dk-create").addEventListener("click", openDockerCreate);
  $("dk-create-close").addEventListener("click", () => $("dk-create-dialog").close());
  $("dk-create-cancel").addEventListener("click", () => $("dk-create-dialog").close());
  $("dk-create-form").addEventListener("submit", saveDockerContainer);
  $("dk-container-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-dk-action]");
    if (!button) return;
    const action = button.dataset.dkAction;
    if (action === "create") return openDockerCreate();
    if (action === "clear-ctr") {
      dockerCtrKw = "";
      dockerCtrMode = "all";
      $("dk-ctr-kw").value = "";
      $("dk-ctr-mode").value = "all";
      renderDockerContainers();
      return;
    }
    const id = button.dataset.id;
    if (action === "detail") return openDockerDetail(id);
    if (action === "logs") return openDockerLogs(id);
    dockerContainerAction(action, id);
  });
  $("dk-ctr-kw").addEventListener("input", () => {
    dockerCtrKw = $("dk-ctr-kw").value;
    renderDockerContainers();
  });
  $("dk-ctr-mode").addEventListener("change", () => {
    dockerCtrMode = $("dk-ctr-mode").value;
    renderDockerContainers();
  });
  $("dk-kw").addEventListener("input", () => {
    dockerImageKw = $("dk-kw").value;
    renderDockerImages();
  });
  $("dk-mode").addEventListener("change", () => {
    dockerImageMode = $("dk-mode").value;
    renderDockerImages();
  });
  $("dk-pull").addEventListener("click", openDockerPull);
  $("dk-pull-close").addEventListener("click", () => $("dk-pull-dialog").close());
  $("dk-pull-cancel").addEventListener("click", () => $("dk-pull-dialog").close());
  $("dk-pull-form").addEventListener("submit", saveDockerPull);
  $("dk-image-list").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-dk-action]");
    if (!button) return;
    const action = button.dataset.dkAction;
    if (action === "clear-img") {
      dockerImageKw = "";
      dockerImageMode = "all";
      $("dk-kw").value = "";
      $("dk-mode").value = "all";
      renderDockerImages();
      return;
    }
    if (action === "copy") {
      try {
        await navigator.clipboard.writeText(button.dataset.short || "");
        showToast(`已复制镜像 ID：${button.dataset.short || ""}`);
      } catch (_) {
        showToast("复制失败，请手动选择", "warning");
      }
      return;
    }
    if (action === "tags") return openDockerTags(Number(button.dataset.index));
    if (action === "delete-image") return openDockerImageDelete(Number(button.dataset.index));
  });
  $("dk-tags-close").addEventListener("click", () => $("dk-tags-dialog").close());
  $("dk-tags-cancel").addEventListener("click", () => $("dk-tags-dialog").close());
  $("dk-tags-form").addEventListener("submit", saveDockerTags);
  $("dk-tag-list").addEventListener("click", (event) => {
    const button = event.target.closest(".dk-tag-del");
    if (!button) return;
    const row = button.closest(".dk-tag-row");
    const removed = row.classList.toggle("is-removed");
    button.innerHTML = dkIcon(removed ? "refresh" : "x");
    button.dataset.tip = removed ? "撤销删除" : "删除该标签";
    updateDockerTagSummary();
  });
  $("dk-tag-list").addEventListener("input", updateDockerTagSummary);
  $("dk-tag-add").addEventListener("click", () => {
    const rows = [...$("dk-tag-list").querySelectorAll(".dk-tag-row:not(.is-removed)")];
    const lastRepo = rows.length ? rows[rows.length - 1].querySelector(".dk-tag-repo").value.trim() : "";
    const repo = lastRepo || dockerTagsGroup?.refs[0]?.repository || "";
    $("dk-tag-list").insertAdjacentHTML("beforeend", `<div class="dk-tag-row is-new"><input class="dk-tag-repo" value="${escapeHtml(repo)}" placeholder="仓库名"><span class="dk-tag-sep">:</span><input class="dk-tag-value" value="" placeholder="标签"><button class="dk-tag-del" type="button" data-tip="删除该标签">${dkIcon("x")}</button></div>`);
    $("dk-tag-list").lastElementChild.querySelector(".dk-tag-value").focus();
    updateDockerTagSummary();
  });
  $("dk-confirm-close").addEventListener("click", () => $("dk-confirm-dialog").close());
  $("dk-confirm-cancel").addEventListener("click", () => $("dk-confirm-dialog").close());
  $("dk-confirm-ok").addEventListener("click", () => dockerConfirmAction?.());
  $("dk-detail-close").addEventListener("click", () => $("dk-detail-dialog").close());
  $("dk-detail-ok").addEventListener("click", () => $("dk-detail-dialog").close());
  $("dk-logs-close").addEventListener("click", () => $("dk-logs-dialog").close());
  $("dk-logs-ok").addEventListener("click", () => $("dk-logs-dialog").close());
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#dk-node-switch")) closeDockerNodeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeDockerNodeMenu();
  });
  $("refresh-now").addEventListener("click", () => {
    if (location.hash === "#deepseek") $("deepseek-frame")?.contentWindow?.location.reload();
    if (location.hash === "#models") refreshModels();
    else refresh();
    if (location.hash === "#overview") {
      window.Realtime?.refresh();
    }
    if (location.hash === "#nodes") window.NodeStatus?.refresh();
    if (location.hash === "#playground") {
      if (playgroundTab === "image") loadMediaStudio("image");
      else if (playgroundTab === "tts") loadTtsStudio();
      else if (playgroundTab === "ocr") loadMediaStudio("ocr");
      else loadMediaStudio("svg");
    }
    if (location.hash === "#events") {
      loadEvents();
      loadAudit();
    }
    if (location.hash === "#alerts") {
      loadAlerts();
      loadAlertRules();
    }
    if (location.hash === "#dgx") loadDgxPage();
    if (location.hash === "#docker") refreshDockerTab();
    if (location.hash === "#settings") {
      loadSettings();
    }
    if (location.hash === "#playground") loadJobs(true);
  });
  $("playground-tabs").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-playground-tab]");
    if (tab) setPlaygroundTab(tab.dataset.playgroundTab);
  });
  $("playground-tabs").addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const tabs = ["video", "image", "tts", "svg", "ocr"];
    const index = tabs.indexOf(playgroundTab);
    const next = event.key === "ArrowRight"
      ? (index + 1) % tabs.length
      : (index - 1 + tabs.length) % tabs.length;
    setPlaygroundTab(tabs[next], true);
  });
  $("video-prompt").addEventListener("input", (event) => {
    $("video-prompt-count").textContent = `${event.target.value.length} / 2000`;
    updateVideoSubmitState();
  });
  $("video-samples").addEventListener("click", (event) => {
    const sample = event.target.closest("[data-video-sample]");
    if (!sample) return;
    $("video-prompt").value = sample.dataset.videoSample;
    $("video-prompt-count").textContent = `${sample.dataset.videoSample.length} / 2000`;
    updateVideoSubmitState();
    $("video-prompt").focus();
  });
  $("video-seed-random").addEventListener("click", () => {
    $("video-seed").value = String(Math.floor(Math.random() * 1_000_000_000));
  });
  $("video-ref-input").addEventListener("change", async (event) => {
    await addVideoRefs([...event.target.files || []]);
    event.target.value = "";
  });
  $("video-ref-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-video-ref-remove]");
    if (!button) return;
    videoRefs.splice(Number(button.dataset.videoRefRemove), 1);
    renderVideoRefs();
  });
  $("video-size").addEventListener("change", (event) => {
    const option = event.target.selectedOptions[0];
    const frames = Number(option?.dataset.frames || 73);
    $("video-frames").value = String(frames);
    $("video-frames-hint").textContent = `当前尺寸建议 ${frames} 帧，可手动调整`;
  });
  $("video-job-list").addEventListener("click", (event) => {
    const remove = event.target.closest("[data-video-delete]");
    if (remove) {
      deleteVideoJob(remove.dataset.videoDelete);
      return;
    }
    const row = event.target.closest("[data-video-job]");
    if (row) openVideoJob(row.dataset.videoJob);
  });
  $("video-job-clear").addEventListener("click", clearVideoJobs);
  $("video-form").addEventListener("submit", submitVideo);
  $("image-prompt").addEventListener("input", (event) => {
    $("image-prompt-count").textContent = `${event.target.value.length} / 4000`;
  });
  $("image-samples").addEventListener("click", (event) => {
    const sample = event.target.closest("[data-image-sample]");
    if (!sample) return;
    $("image-prompt").value = sample.dataset.imageSample;
    $("image-prompt-count").textContent = `${sample.dataset.imageSample.length} / 4000`;
    $("image-prompt").focus();
  });
  $("image-steps").addEventListener("input", (event) => {
    $("image-steps-value").textContent = event.target.value;
  });
  $("image-seed-random").addEventListener("click", () => {
    $("image-seed").value = String(Math.floor(Math.random() * 1_000_000_000));
  });
  $("image-form").addEventListener("submit", submitImage);
  $("image-result").addEventListener("click", (event) => {
    if (event.target.closest("[data-image-cancel]") && activeImageJobId) cancelJob(activeImageJobId, "image");
    if (event.target.closest("[data-image-retry]") && activeImageJobId) retryJob(activeImageJobId, "image");
    if (event.target.closest("[data-image-delete]") && activeImageJobId) {
      deleteJobRecord(activeImageJobId, "image");
    }
    if (event.target.closest("[data-image-detail]") && activeImageJobId) {
      showJobEvents(activeImageJobId, $("image-result-events"));
    }
  });
  $("image-job-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-media-job]");
    if (!row) return;
    if (event.target.closest("[data-media-delete]")) {
      deleteJobRecord(row.dataset.mediaJob, "image");
      return;
    }
    const job = imageJobs.find((item) => item.id === row.dataset.mediaJob);
    if (!job) return;
    activeImageJobId = job.id;
    renderImageResult(job, true);
    renderMediaJobs("image", imageJobs);
  });
  $("svg-dropzone").addEventListener("click", () => $("svg-file-input").click());
  $("svg-dropzone").addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      $("svg-file-input").click();
    }
  });
  $("svg-file-input").addEventListener("change", (event) => inspectSvgFile(event.target.files[0]));
  $("svg-dropzone").addEventListener("dragover", (event) => {
    event.preventDefault();
    $("svg-dropzone").classList.add("dragging");
  });
  $("svg-dropzone").addEventListener("dragleave", () => $("svg-dropzone").classList.remove("dragging"));
  $("svg-dropzone").addEventListener("drop", (event) => {
    event.preventDefault();
    $("svg-dropzone").classList.remove("dragging");
    inspectSvgFile(event.dataTransfer.files[0]);
  });
  $("svg-file-remove").addEventListener("click", clearSvgPending);
  $("svg-temperature").addEventListener("input", (event) => {
    $("svg-temperature-value").textContent = Number(event.target.value).toFixed(2);
  });
  $("svg-submit").addEventListener("click", submitSvg);
  $("svg-result").addEventListener("click", async (event) => {
    if (event.target.closest("[data-svg-cancel]") && activeSvgJobId) cancelJob(activeSvgJobId, "svg");
    if (event.target.closest("[data-svg-retry]") && activeSvgJobId) retryJob(activeSvgJobId, "svg");
    if (event.target.closest("[data-svg-delete]") && activeSvgJobId) {
      deleteJobRecord(activeSvgJobId, "svg");
    }
    if (event.target.closest("[data-svg-detail]") && activeSvgJobId) {
      showJobEvents(activeSvgJobId, $("svg-result-events"));
    }
    if (event.target.closest("[data-svg-copy]")) {
      const job = svgJobs.find((item) => item.id === activeSvgJobId);
      const artifact = mediaArtifact(job || {});
      if (!artifact) return;
      try {
        const response = await fetch(artifactUrl(artifact.id));
        await copyText(await response.text(), "SVG 源码已复制");
      } catch (error) {
        showToast(`复制失败：${error.message}`, "error");
      }
    }
  });
  $("svg-job-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-media-job]");
    if (!row) return;
    if (event.target.closest("[data-media-delete]")) {
      deleteJobRecord(row.dataset.mediaJob, "svg");
      return;
    }
    const job = svgJobs.find((item) => item.id === row.dataset.mediaJob);
    if (!job) return;
    activeSvgJobId = job.id;
    renderSvgResult(job, true);
    renderMediaJobs("svg", svgJobs);
  });
  $("ocr-dropzone").addEventListener("click", () => $("ocr-file-input").click());
  $("ocr-dropzone").addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      $("ocr-file-input").click();
    }
  });
  $("ocr-file-input").addEventListener("change", (event) => inspectOcrFile(event.target.files[0]));
  $("ocr-dropzone").addEventListener("dragover", (event) => {
    event.preventDefault();
    $("ocr-dropzone").classList.add("dragging");
  });
  $("ocr-dropzone").addEventListener("dragleave", () => $("ocr-dropzone").classList.remove("dragging"));
  $("ocr-dropzone").addEventListener("drop", (event) => {
    event.preventDefault();
    $("ocr-dropzone").classList.remove("dragging");
    inspectOcrFile(event.dataTransfer.files[0]);
  });
  $("ocr-file-remove").addEventListener("click", clearOcrPending);
  $("ocr-submit").addEventListener("click", submitOcr);
  $("ocr-result").addEventListener("click", async (event) => {
    if (event.target.closest("[data-ocr-cancel]") && activeOcrJobId) cancelJob(activeOcrJobId, "ocr");
    if (event.target.closest("[data-ocr-retry]") && activeOcrJobId) retryJob(activeOcrJobId, "ocr");
    if (event.target.closest("[data-ocr-delete]") && activeOcrJobId) {
      deleteJobRecord(activeOcrJobId, "ocr");
    }
    if (event.target.closest("[data-ocr-detail]") && activeOcrJobId) {
      showJobEvents(activeOcrJobId, $("ocr-result-events"));
    }
    if (event.target.closest("[data-ocr-copy]")) {
      const text = $("ocr-result-text")?.textContent || "";
      if (!text) return;
      try {
        await copyText(text, "识别文字已复制");
      } catch (error) {
        showToast(`复制失败：${error.message}`, "error");
      }
    }
  });
  $("ocr-job-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-media-job]");
    if (!row) return;
    if (event.target.closest("[data-media-delete]")) {
      deleteJobRecord(row.dataset.mediaJob, "ocr");
      return;
    }
    const job = ocrJobs.find((item) => item.id === row.dataset.mediaJob);
    if (!job) return;
    activeOcrJobId = job.id;
    renderOcrResult(job, true);
    renderMediaJobs("ocr", ocrJobs);
  });
  document.querySelectorAll("[data-tts-mode]").forEach((button) => {
    button.addEventListener("click", () => setTtsMode(button.dataset.ttsMode));
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const next = ttsMode === "library" ? "clone" : "library";
      setTtsMode(next);
      $(next === "library" ? "tts-mode-library" : "tts-mode-clone").focus();
    });
  });
  $("tts-voice-search").addEventListener("input", (event) => {
    ttsVoiceQuery = event.target.value;
    ttsVoiceLimit = 12;
    renderTtsVoices();
  });
  $("tts-voice-language").addEventListener("change", (event) => {
    ttsVoiceLanguage = event.target.value;
    ttsVoiceLimit = 12;
    renderTtsVoices();
  });
  $("tts-voice-gender").addEventListener("change", (event) => {
    ttsVoiceGender = event.target.value;
    ttsVoiceLimit = 12;
    renderTtsVoices();
  });
  $("tts-voice-grid").addEventListener("click", (event) => {
    const card = event.target.closest("[data-voice-id]");
    if (card) selectTtsVoice(card.dataset.voiceId);
  });
  $("tts-voice-more").addEventListener("click", (event) => {
    if (!event.target.closest("#tts-voice-more-btn")) return;
    ttsVoiceLimit += 12;
    renderTtsVoices();
  });
  $("tts-selected-voice").addEventListener("click", (event) => {
    if (!event.target.closest("#tts-use-sample")) return;
    $("job-text").value = "你好 很高兴认识你 这是一段本地合成的声音";
    updateTtsCharCount();
    $("job-text").focus();
  });
  $("tts-samples").addEventListener("click", (event) => {
    const sample = event.target.closest("[data-tts-sample]");
    if (!sample) return;
    $("job-text").value = sample.dataset.ttsSample;
    updateTtsCharCount();
    $("job-text").focus();
  });
  $("job-text").addEventListener("input", updateTtsCharCount);
  $("tts-duration").addEventListener("input", (event) => {
    $("tts-duration-value").textContent = `${Number(event.target.value).toFixed(1)}×`;
  });
  $("tts-seed-random").addEventListener("click", () => {
    $("job-seed").value = String(Math.floor(Math.random() * 1_000_000));
  });
  $("tts-clone-input").addEventListener("change", (event) => inspectTtsReference(event.target.files[0]));
  $("tts-dropzone").addEventListener("dragover", (event) => {
    event.preventDefault();
    $("tts-dropzone").classList.add("dragging");
  });
  $("tts-dropzone").addEventListener("dragleave", () => $("tts-dropzone").classList.remove("dragging"));
  $("tts-dropzone").addEventListener("drop", (event) => {
    event.preventDefault();
    $("tts-dropzone").classList.remove("dragging");
    inspectTtsReference(event.dataTransfer.files[0]);
  });
  $("tts-record").addEventListener("click", startTtsRecording);
  $("tts-clone-save").addEventListener("click", saveTtsClone);
  $("tts-clone-discard").addEventListener("click", clearTtsPendingReference);
  $("tts-clone-list").addEventListener("click", (event) => {
    const use = event.target.closest("[data-clone-use]");
    const remove = event.target.closest("[data-clone-delete]");
    if (use) selectTtsClone(use.dataset.cloneUse);
    if (remove) deleteTtsClone(remove.dataset.cloneDelete);
  });
  $("tts-result").addEventListener("click", (event) => {
    if (event.target.closest("[data-result-cancel]") && activeTtsJobId) cancelJob(activeTtsJobId);
    if (event.target.closest("[data-result-retry]") && activeTtsJobId) retryJob(activeTtsJobId);
    if (event.target.closest("[data-result-delete]") && activeTtsJobId) {
      deleteJobRecord(activeTtsJobId, "tts");
    }
    if (event.target.closest("[data-result-detail]") && activeTtsJobId) {
      showJobEvents(activeTtsJobId, $("tts-result-events"));
    }
  });
  $("job-form").addEventListener("submit", submitTts);
  $("image-job-clear").addEventListener("click", () => clearJobRecords("image"));
  $("svg-job-clear").addEventListener("click", () => clearJobRecords("svg"));
  $("ocr-job-clear").addEventListener("click", () => clearJobRecords("ocr"));
  $("job-clear").addEventListener("click", () => clearJobRecords("tts"));
  ["play", "pause", "timeupdate", "seeked", "volumechange", "ended"].forEach((name) => {
    document.addEventListener(name, (event) => {
      if (
        event.target instanceof HTMLAudioElement
        && event.target.isConnected
        && !event.target.dataset.restorePending
      ) {
        rememberAudio(
          event.target,
          name === "ended" ? { playing: false } : undefined,
        );
      }
    }, true);
  });
  $("job-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-job]");
    if (!row) return;
    if (event.target.closest("audio")) return;
    if (event.target.closest("[data-job-cancel]")) {
      cancelJob(row.dataset.job);
    } else if (event.target.closest("[data-job-delete]")) {
      deleteJobRecord(row.dataset.job, "tts");
    } else if (event.target.closest("[data-job-retry]")) {
      retryJob(row.dataset.job);
    } else if (event.target.closest("[data-job-detail]")) {
      showJobEvents(row.dataset.job, row.querySelector(".job-events"));
    } else {
      const job = jobs.find((item) => item.id === row.dataset.job);
      if (!job) return;
      activeTtsJobId = job.id;
      renderTtsResult(job, true);
      document.querySelectorAll("[data-job]").forEach((item) => {
        item.classList.toggle("selected", item.dataset.job === job.id);
      });
    }
  });
  $("alert-state-filter").addEventListener("change", () => {
    pageLimits.alerts = 20;
    loadAlerts();
  });
  $("job-state-filter").addEventListener("change", (event) => {
    jobState = event.target.value;
    pageLimits.jobs = 20;
    renderJobs(jobs);
  });
  $("alert-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-alert-ack]");
    if (button) ackAlert(button.dataset.alertAck);
  });
  $("alert-rule-list")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-rule-save]");
    if (button) saveAlertRule(button.closest(".alert-rule-row"));
  });
  $("settings-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-settings-tab]");
    if (button) setSettingsTab(button.dataset.settingsTab);
  });
  $("settings-presets").addEventListener("click", (event) => {
    const button = event.target.closest("[data-settings-preset]");
    if (!button) return;
    document.querySelectorAll("[data-settings-preset]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
    const preset = settingsPolicy?.presets.find((item) => item.id === button.dataset.settingsPreset);
    if (preset) $("settings-retention").value = preset.retention_days;
    renderPolicyPreview();
  });
  $("settings-idle-presets").addEventListener("click", (event) => {
    const button = event.target.closest("[data-settings-idle]");
    if (!button) return;
    document.querySelectorAll("[data-settings-idle]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
    const preset = settingsPolicy?.idle?.presets.find((item) => item.id === button.dataset.settingsIdle);
    if (preset) {
      $("settings-idle-impact").textContent = preset.seconds
        ? `本地模型空闲 ${preset.label}后自动释放，使用时会自动拉起。`
        : "本地模型保持常驻，不自动释放。";
    }
  });
  $("settings-idle-targets").addEventListener("click", (event) => {
    const button = event.target.closest("[data-idle-release]");
    if (button) releaseIdle(button.dataset.idleRelease);
  });
  $("settings-submit").addEventListener("click", saveSettings);
  $("settings-cleanup").addEventListener("click", cleanupSettings);
  $("settings-control").addEventListener("change", changeSettingsControl);
  $("settings-history").addEventListener("click", (event) => {
    const button = event.target.closest("[data-settings-undo]");
    if (button) undoSetting(button.dataset.settingsUndo, button.dataset.settingsSource);
  });
  $("settings-capability-list").addEventListener("click", (event) => {
    const idleRelease = event.target.closest("[data-idle-release]");
    if (idleRelease) {
      releaseIdle(idleRelease.dataset.idleRelease);
      return;
    }
    const modelAction = event.target.closest(
      "[data-capability-model-load], [data-capability-model-unload]"
    );
    if (modelAction) {
      const action = modelAction.hasAttribute("data-capability-model-load")
        ? "load"
        : "unload";
      const modelId = modelAction.dataset[
        action === "load" ? "capabilityModelLoad" : "capabilityModelUnload"
      ];
      modelAction.disabled = true;
      api(`/api/v1/admin/inference/models/${encodeURIComponent(modelId)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).then(() => {
        showToast(action === "load" ? "模型已加载" : "模型已卸载", "success");
        loadSettingsCapabilities();
        loadPublicCapabilities();
      }).catch((error) => {
        showToast(`${action === "load" ? "加载" : "卸载"}失败：${error.message}`, "error");
        modelAction.disabled = false;
      });
      return;
    }
    const play = event.target.closest("[data-capability-play]");
    if (play) {
      location.hash = "#playground";
      setTimeout(() => setPlaygroundTab(play.dataset.capabilityPlay), 50);
      return;
    }
    const install = event.target.closest("[data-capability-install]");
    if (install) {
      location.hash = "#models";
      setTimeout(() => openDetail(install.dataset.capabilityInstall), 300);
      return;
    }
    const link = event.target.closest("[data-capability-link]");
    if (link) {
      location.hash = "#models";
      setTimeout(() => openDetail(link.dataset.capabilityLink), 500);
      return;
    }
    for (const action of ["enable", "disable", "archive", "test"]) {
      const button = event.target.closest(`[data-capability-${action}]`);
      if (button) {
        capabilityAction(button.dataset[`capability${action[0].toUpperCase()}${action.slice(1)}`], action);
        return;
      }
    }
  });
  $("settings-snapshot-now").addEventListener("click", settingsSnapshot);
  $("settings-snapshot-now-security").addEventListener("click", () => settingsSnapshotFor("settings-snapshot-now-security"));
  $("settings-restore-drill").addEventListener("click", settingsRestoreDrill);
  $("settings-token-create").addEventListener("click", createSettingsToken);
  $("settings-token-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-token-revoke]");
    if (button) revokeSettingsToken(button.dataset.tokenRevoke, button);
  });
  $("settings-token-copy").addEventListener("click", () => {
    copyText($("settings-token-value").textContent, "令牌已复制");
  });
  $("settings-audit-csv").addEventListener("click", () => exportAudit("csv"));
  $("settings-audit-json").addEventListener("click", () => exportAudit("json"));
  $("settings-diagnostics-run").addEventListener("click", runDiagnostics);
  $("audit-filter-form").addEventListener("submit", (event) => {
    event.preventDefault();
    loadAudit();
  });
  $("audit-filter-reset").addEventListener("click", () => {
    $("audit-actor").value = "";
    $("audit-action").value = "";
    $("audit-result").value = "";
    loadAudit();
  });
  $("control-toggle")?.addEventListener("click", toggleControl);
  $("snapshot-now")?.addEventListener("click", createSnapshot);
  $("restore-drill")?.addEventListener("click", runRestoreDrill);
  $("sidebar-collapse-toggle")?.addEventListener("click", () => {
    sidebarCollapsed = !sidebarCollapsed;
    try {
      localStorage.setItem(SIDEBAR_COLLAPSE_KEY, sidebarCollapsed ? "1" : "0");
    } catch (_) {
      /* storage may be unavailable */
    }
    applySidebarCollapsed();
  });
  $("sidebar-menu-toggle")?.addEventListener("click", toggleSidebar);
  $("sidebar-close")?.addEventListener("click", closeSidebar);
  $("sidebar-overlay")?.addEventListener("click", closeSidebar);
  document.querySelectorAll(".nav-item, .brand").forEach((item) => {
    item.addEventListener("click", () => {
      if (window.innerWidth <= 768) closeSidebar();
    });
  });
  window.addEventListener("resize", () => {
    applySidebarCollapsed();
    if (window.innerWidth > 768) closeSidebar();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeDetail();
      closeSidebar();
    }
  });
  window.addEventListener("hashchange", route);
  window.addEventListener("beforeunload", () => {
    clearInterval(timer);
    clearInterval(historyTimer);
    clearInterval(modelTimer);
    clearInterval(eventTimer);
    clearInterval(jobTimer);
    clearInterval(alertTimer);
    clearInterval(dgxLogTimer);
    clearInterval(dgxHealthTimer);
    clearInterval(dockerStatsTimer);
    Object.values(dockerPullTimers).forEach((timer) => clearInterval(timer));
    teardownTtsRecordingUi();
    ttsRecordStream?.getTracks().forEach((track) => track.stop());
    window.Realtime?.stop();
    window.NodeStatus?.stop();
    window.Guard?.stop();
    window.StorageGuard?.stop();
    window.UsagePage?.stop();
  });

  async function boot() {
    route();
    await loadSettings();
    await refresh({ force: true });
    if (currentView() === "overview") await loadHistory(true);
    if (location.hash === "#events") {
      await loadEvents();
      await loadAudit();
    }
    if (location.hash === "#alerts") {
      await loadAlerts();
      await loadAlertRules();
    }
    timer = setInterval(() => {
      if (document.hidden) return;
      const view = currentView();
      if (view === "overview") refreshOverview();
    }, OVERVIEW_REFRESH_INTERVAL);
    modelTimer = setInterval(() => {
      if (document.hidden) return;
      if (currentView() === "models") refreshModels();
    }, MODEL_REFRESH_INTERVAL);
    historyTimer = setInterval(() => {
      if (!document.hidden && currentView() === "overview") loadHistory();
    }, 60000);
    eventTimer = setInterval(() => {
      if (document.hidden) return;
      if (location.hash === "#events") loadEvents();
      if (location.hash === "#events") loadAudit();
    }, 10000);
    jobTimer = setInterval(() => {
      if (document.hidden) return;
      if (location.hash !== "#playground") return;
      if (
        playgroundTab === "tts"
        && jobs.some((job) => ["queued", "starting", "running"].includes(job.state))
      ) {
        loadJobs();
      }
      if (
        playgroundTab === "image"
        && imageJobs.some((job) => ["queued", "starting", "running"].includes(job.state))
      ) {
        loadMediaJobs("image");
      }
      if (
        playgroundTab === "svg"
        && svgJobs.some((job) => ["queued", "starting", "running"].includes(job.state))
      ) {
        loadMediaJobs("svg");
      }
      if (
        playgroundTab === "ocr"
        && ocrJobs.some((job) => ["queued", "starting", "running"].includes(job.state))
      ) {
        loadMediaJobs("ocr");
      }
    }, 2000);
    alertTimer = setInterval(() => {
      if (document.hidden) return;
      if (location.hash === "#alerts") loadAlerts();
    }, 10000);
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      const view = currentView();
      if (view === "overview") refreshOverview();
      if (view === "models") refreshModels();
      if (view === "overview") {
        loadHistory();
        window.Realtime?.refresh();
      }
      if (view === "nodes") {
        window.NodeStatus?.refresh();
      }
      if (view === "cluster-nodes") {
        window.NodeManage?.refresh();
      }
    }
  });

  applySidebarCollapsed();
  boot();
})();
