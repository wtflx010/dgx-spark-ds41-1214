(() => {
  "use strict";

  const MIN_BUSY_MS = 220;
  const PROGRESS_AFTER_MS = 650;
  const SETTLE_MS = 140;
  const MAX_BUSY_MS = 20000;
  const PASSIVE_IDS = new Set([
    "sidebar-close",
    "sidebar-menu-toggle",
    "sidebar-collapse-toggle",
    "close-drawer",
    "dgx-close",
    "dgx-cancel",
    "dgx-engine-close",
    "dgx-engine-cancel",
    "dgx-log-close",
    "dgx-result-close",
    "dgx-result-ok",
    "dk-confirm-close",
    "dk-confirm-cancel",
    "dk-create-close",
    "dk-create-cancel",
    "dk-pull-close",
    "dk-pull-cancel",
    "dk-tags-close",
    "dk-tags-cancel",
    "dk-detail-close",
    "dk-detail-ok",
    "dk-logs-close",
    "dk-logs-ok",
    "ns-detail-close",
    "ns-detail-ok",
    "ns-confirm-close",
    "ns-confirm-cancel",
    "ns-terminal-close",
    "guard-detail-close",
    "guard-confirm-close",
    "guard-confirm-cancel",
    "guard-result-close",
    "guard-result-ok",
    "svg-file-remove",
    "ocr-file-remove",
    "tts-clone-discard",
  ]);
  const TAB_SELECTOR = [
    '[role="tab"]',
    "[data-dgx-tab]",
    "[data-docker-tab]",
    "[data-playground-tab]",
    "[data-settings-tab]",
    "[data-tts-mode]",
  ].join(",");
  const FILTER_SELECTOR = "[data-filter], [data-guard-filter]";
  const SAMPLE_SELECTOR = "#image-samples button, #tts-samples button";
  const ID_MESSAGES = {
    "dgx-add": "已打开添加模型实例",
    "dgx-engine-add": "已打开添加引擎",
    "dk-create": "已打开新增容器",
    "dk-pull": "已打开拉取镜像",
    "run-probe": "已发起探测",
    "inference-runs-refresh": "已刷新运行记录",
  };
  const nativeFetch = window.fetch.bind(window);
  const nativeConfirm = window.confirm.bind(window);
  let action = null;
  let toastObserver = null;

  function toastElement() {
    return document.getElementById("toast");
  }

  function showToast(message, tone = "info") {
    if (typeof window.showToast === "function") {
      window.showToast(message, tone);
      return;
    }
    const element = toastElement();
    if (!element) return;
    element.textContent = message;
    element.className = `toast ${tone}`;
    element.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      element.hidden = true;
    }, 4200);
  }

  function startToastObserver() {
    const element = toastElement();
    if (!element || toastObserver) return;
    toastObserver = new MutationObserver(() => {
      if (!action || action.done || action.progressToast) return;
      if (!element.hidden && element.textContent.trim()) action.handlerToast = true;
    });
    toastObserver.observe(element, {
      attributes: true,
      attributeFilter: ["hidden", "class"],
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  function labelFor(button) {
    const label = button.dataset.feedbackLabel
      || button.getAttribute("aria-label")
      || button.dataset.tip
      || button.getAttribute("title")
      || button.textContent
      || "操作";
    return label.replace(/\s+/g, " ").trim().slice(0, 32) || "操作";
  }

  function isPassive(button) {
    if (button.dataset.feedback === "none" || button.hasAttribute("data-no-feedback")) return true;
    if (PASSIVE_IDS.has(button.id)) return true;
    return /-(close|cancel|ok|discard)$/.test(button.id);
  }

  function messageFor(button, label) {
    if (button.dataset.feedbackDone) return button.dataset.feedbackDone;
    if (ID_MESSAGES[button.id]) return ID_MESSAGES[button.id];
    if (button.matches(FILTER_SELECTOR)) return `已筛选：${label}`;
    if (button.matches(TAB_SELECTOR)) return `已切换至 ${label}`;
    if (button.matches(SAMPLE_SELECTOR)) return "已填入示例";
    if (button.matches("[data-load-more]")) return "已加载更多";
    if (/随机/.test(label)) return "已随机生成";
    if (/复制/.test(label)) return "已复制";
    if (/刷新|重新扫描|重新探测/.test(label)) return "已刷新";
    if (/^[+＋]/.test(label) || /^(新增|添加)/.test(label)) {
      return `已打开${label.replace(/^[+＋]\s*/, "")}`;
    }
    if (/^(打开|查看)/.test(label)) return `已打开${label}`;
    return `已完成：${label}`;
  }

  function clearTimers(item) {
    clearTimeout(item.probeTimer);
    clearTimeout(item.settleTimer);
    clearTimeout(item.progressTimer);
    clearTimeout(item.maxTimer);
  }

  function finish(ok, silent = false) {
    const item = action;
    if (!item || item.done) return;
    item.done = true;
    action = null;
    clearTimers(item);
    const { button } = item;
    if (button?.isConnected) {
      button.removeAttribute("aria-busy");
      button.classList.remove("is-busy", "is-busy-text");
    }
    if (silent || item.passive || item.handlerToast) return;
    if (item.cancelled) {
      showToast(`已取消：${item.label}`, "info");
      return;
    }
    const succeeded = ok && !item.failed;
    showToast(
      succeeded ? messageFor(button, item.label) : `操作失败：${item.label}`,
      succeeded ? "success" : "error",
    );
  }

  function scheduleSettle(item) {
    clearTimeout(item.settleTimer);
    item.settleTimer = setTimeout(() => finish(!item.failed), SETTLE_MS);
  }

  window.fetch = function feedbackFetch(...args) {
    const item = action;
    if (!item || item.done) return nativeFetch(...args);
    item.pending += 1;
    clearTimeout(item.probeTimer);
    clearTimeout(item.settleTimer);
    return nativeFetch(...args)
      .then((response) => {
        if (!response.ok) item.failed = true;
        return response;
      })
      .catch((error) => {
        item.failed = true;
        throw error;
      })
      .finally(() => {
        item.pending = Math.max(0, item.pending - 1);
        if (item.pending === 0) scheduleSettle(item);
      });
  };

  window.confirm = function feedbackConfirm(message) {
    const confirmed = nativeConfirm(message);
    if (action && !action.done && !confirmed) action.cancelled = true;
    return confirmed;
  };

  document.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    if (button.getAttribute("aria-busy") === "true") {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (action) finish(!action.failed, true);
    startToastObserver();
    const item = {
      button,
      label: labelFor(button),
      passive: isPassive(button),
      pending: 0,
      failed: false,
      cancelled: false,
      handlerToast: false,
      progressToast: false,
      done: false,
      probeTimer: null,
      settleTimer: null,
      progressTimer: null,
      maxTimer: null,
    };
    action = item;
    button.setAttribute("aria-busy", "true");
    button.classList.add("is-busy");
    if (!button.querySelector("svg")) button.classList.add("is-busy-text");
    item.probeTimer = setTimeout(() => {
      if (!item.pending) finish(true);
    }, MIN_BUSY_MS);
    item.progressTimer = setTimeout(() => {
      if (item.done || item.handlerToast || item.passive) return;
      item.progressToast = true;
      showToast(`正在${item.label}…`, "info");
      setTimeout(() => {
        item.progressToast = false;
      }, 40);
    }, PROGRESS_AFTER_MS);
    item.maxTimer = setTimeout(() => finish(!item.failed), MAX_BUSY_MS);
  }, { capture: true });

  window.addEventListener("unhandledrejection", () => {
    if (action && !action.done) {
      action.failed = true;
      finish(false);
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startToastObserver, { once: true });
  } else {
    startToastObserver();
  }

  window.__actionFeedback = {
    get current() {
      return action;
    },
  };
})();
