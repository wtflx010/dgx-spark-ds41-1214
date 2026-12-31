export const $ = (id) => document.getElementById(id);

export const FocusTrap = (() => {
  const active = new Map();
  const selector = [
    "a[href]", "button:not([disabled])", "input:not([disabled])",
    "select:not([disabled])", "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");

  function activate(element, close, restoreTarget) {
    if (!element || active.has(element)) return;
    const previous = restoreTarget || document.activeElement;
    active.set(element, { previous, close });
    const app = $("app");
    if (app) app.inert = true;
    const onKeydown = (event) => {
      if (event.key === "Escape" && close) {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== "Tab") return;
      const nodes = [...element.querySelectorAll(selector)]
        .filter((node) => node.offsetParent !== null);
      if (!nodes.length) {
        event.preventDefault();
        element.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    element.addEventListener("keydown", onKeydown);
    active.get(element).onKeydown = onKeydown;
    requestAnimationFrame(() => {
      const target = element.querySelector(selector) || element;
      target.focus();
    });
  }

  function deactivate(element) {
    const state = active.get(element);
    if (!state) return;
    element.removeEventListener("keydown", state.onKeydown);
    active.delete(element);
    if (!active.size) {
      const app = $("app");
      if (app) app.inert = false;
    }
    if (state.previous instanceof HTMLElement) state.previous.focus();
  }

  return { activate, deactivate };
})();

export function debounce(fn, wait = 120) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function createApi(getToken) {
  return async function api(path, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(path, Object.assign({}, options, { headers }));
    if (!response.ok) {
      let payload = {};
      try {
        payload = await response.json();
      } catch {
        payload = {};
      }
      const error = new Error(payload.message || `HTTP ${response.status}`);
      error.code = payload.code || `HTTP_${response.status}`;
      error.detail = payload.detail;
      throw error;
    }
    return response.json();
  };
}

export function createToast() {
  let timer = null;
  return function showToast(message, tone = "info") {
    const toast = $("toast");
    toast.textContent = message;
    toast.className = `toast ${tone}`;
    toast.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      toast.hidden = true;
    }, 4200);
  };
}

export function createConfirm() {
  const dialog = $("confirm-dialog");
  const message = $("confirm-message");
  let resolveCurrent = null;

  function settle(value) {
    if (!resolveCurrent) return;
    const resolve = resolveCurrent;
    resolveCurrent = null;
    if (dialog?.open) dialog.close();
    resolve(value);
  }

  $("confirm-ok")?.addEventListener("click", () => settle(true));
  $("confirm-cancel")?.addEventListener("click", () => settle(false));
  $("confirm-close")?.addEventListener("click", () => settle(false));
  dialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    settle(false);
  });
  dialog?.addEventListener("close", () => {
    if (resolveCurrent) settle(false);
  });

  return function confirmAction(text) {
    if (!dialog || !message) return Promise.resolve(window.confirm(text));
    if (resolveCurrent) settle(false);
    message.textContent = text;
    return new Promise((resolve) => {
      resolveCurrent = resolve;
      dialog.showModal();
      $("confirm-cancel")?.focus();
    });
  };
}

export async function copyText(text, successMessage, showToast) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    document.execCommand("copy");
    field.remove();
  }
  (showToast || window.showToast)?.(successMessage, "success");
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[char]));
}
