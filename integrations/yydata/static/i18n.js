// YYDATA language runtime: Chinese (default) <-> English.
// Translations are applied at the DOM level so both static HTML and dynamically
// rendered UI are covered. Keys with {0}/{1} placeholders match rendered values.
(function () {
  "use strict";

  var STORAGE_KEY = "yydata-language";
  var DICT = Object.assign({}, window.__YY_I18N_DICT__ || {});
  var EXACT = new Map();
  var PATTERNS = [];
  var lang = readLanguage();
  var applying = false;
  var textOriginals = new WeakMap();
  var attrOriginals = new WeakMap();
  var SKIP_SELECTOR = "script,style,noscript,textarea,code,pre,canvas,template,[data-i18n-ignore],[translate='no']";
  var SKIP_ATTR_SELECTOR = "script,style,noscript,code,pre,canvas,template,[data-i18n-ignore],[translate='no']";
  var ATTRS = ["title", "placeholder", "aria-label", "alt", "data-tip", "data-tooltip"];

  function readLanguage() {
    try {
      var value = localStorage.getItem(STORAGE_KEY);
      if (value === "en" || value === "zh") return value;
    } catch (_) {}
    return "zh";
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function compile() {
    EXACT.clear();
    PATTERNS.length = 0;
    for (var entry of Object.entries(DICT)) {
      var key = entry[0];
      var value = entry[1];
      if (!key || typeof value !== "string") continue;
      if (/\{\d+\}/.test(key)) {
        var parts = key.split(/(\{\d+\})/g);
        var source = "^";
        var order = [];
        for (var part of parts) {
          var m = part.match(/^\{(\d+)\}$/);
          if (m) {
            source += "([\\s\\S]+?)";
            order.push(Number(m[1]));
          } else {
            source += escapeRegExp(part);
          }
        }
        source += "$";
        PATTERNS.push({
          re: new RegExp(source),
          order: order,
          value: value,
          literalLength: key.replace(/\{\d+\}/g, "").length,
        });
      } else {
        EXACT.set(key, value);
      }
    }
    PATTERNS.sort(function (a, b) { return b.literalLength - a.literalLength; });
  }

  function lookup(raw) {
    if (raw == null) return null;
    var key = String(raw).trim();
    if (!key) return null;
    if (EXACT.has(key)) return EXACT.get(key);
    for (var i = 0; i < PATTERNS.length; i++) {
      var pattern = PATTERNS[i];
      var match = pattern.re.exec(key);
      if (match) {
        return pattern.value.replace(/\{(\d+)\}/g, function (token, index) {
          var position = pattern.order.indexOf(Number(index));
          if (position < 0) return "";
          var captured = match[position + 1];
          var capturedParts = String(captured).match(/^(\s*)([\s\S]*?)(\s*)$/);
          var capturedKey = capturedParts ? capturedParts[2] : String(captured).trim();
          if (EXACT.has(capturedKey)) {
            return (capturedParts ? capturedParts[1] : "") + EXACT.get(capturedKey) + (capturedParts ? capturedParts[3] : "");
          }
          return captured;
        });
      }
    }
    return null;
  }

  function t(value) {
    if (lang !== "en") return value;
    var translated = lookup(value);
    return translated == null ? value : translated;
  }

  function tf(value) {
    var args = Array.prototype.slice.call(arguments, 1);
    var translated = t(value);
    return String(translated).replace(/\{(\d+)\}/g, function (token, index) {
      return args[Number(index)] == null ? token : args[Number(index)];
    });
  }

  function shouldSkip(node) {
    var element = node.nodeType === 1 ? node : node.parentElement;
    if (!element || !element.closest) return true;
    return !!element.closest(SKIP_SELECTOR);
  }

  function translateTextNode(node) {
    if (shouldSkip(node)) return;
    var raw = node.nodeValue;
    if (!raw || !/\S/.test(raw)) return;
    var match = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    var core = match ? match[2] : raw;
    var translated = lookup(core);
    if (translated == null) return;
    textOriginals.set(node, raw);
    applying = true;
    try {
      node.nodeValue = (match ? match[1] : "") + translated + (match ? match[3] : "");
    } finally {
      applying = false;
    }
  }

  function translateElementAttrs(element) {
    if (!element || element.nodeType !== 1) return;
    if (element.closest && element.closest(SKIP_ATTR_SELECTOR)) return;
    var originals = attrOriginals.get(element);
    if (!originals) {
      originals = new Map();
      attrOriginals.set(element, originals);
    }
    for (var attr of ATTRS) {
      if (!element.hasAttribute(attr)) continue;
      var current = element.getAttribute(attr);
      if (!current || !/\S/.test(current)) continue;
      if (lang === "en") {
        var translated = lookup(current);
        if (translated == null) continue;
        originals.set(attr, current);
        if (current !== translated) {
          applying = true;
          try { element.setAttribute(attr, translated); } finally { applying = false; }
        }
      }
    }
  }

  function translateTree(root) {
    if (!root) return;
    if (root.nodeType === 3) { translateTextNode(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) translateElementAttrs(root);
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: function (node) {
        if (node.nodeType === 1 && shouldSkip(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    var nodes = [];
    var node;
    while ((node = walker.nextNode())) nodes.push(node);
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].nodeType === 3) translateTextNode(nodes[i]);
      else translateElementAttrs(nodes[i]);
    }
    var attrElements = root.querySelectorAll ? root.querySelectorAll("[title],[placeholder],[aria-label],[alt],[data-tip],[data-tooltip]") : [];
    for (var j = 0; j < attrElements.length; j++) translateElementAttrs(attrElements[j]);
    if (root === document.body || root === document) {
      if (!document.documentElement.hasAttribute("data-i18n-title")) {
        document.documentElement.setAttribute("data-i18n-title", document.title);
      }
      if (lang === "en") {
        var title = lookup(document.documentElement.getAttribute("data-i18n-title"));
        if (title != null) document.title = title;
      } else {
        document.title = document.documentElement.getAttribute("data-i18n-title") || document.title;
      }
    }
  }

  function restoreTree(root) {
    if (!root) return;
    if (root.nodeType === 1) {
      var rootOriginals = attrOriginals.get(root);
      if (rootOriginals) {
        applying = true;
        try { rootOriginals.forEach(function (value, attr) { root.setAttribute(attr, value); }); } finally { applying = false; }
        attrOriginals.delete(root);
      }
    }
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: function (node) {
        if (node.nodeType === 1 && shouldSkip(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    var nodes = [];
    var node;
    while ((node = walker.nextNode())) nodes.push(node);
    for (var i = 0; i < nodes.length; i++) {
      var item = nodes[i];
      if (item.nodeType === 3) {
        if (textOriginals.has(item)) {
          applying = true;
          try { item.nodeValue = textOriginals.get(item); } finally { applying = false; }
          textOriginals.delete(item);
        }
      } else if (item.nodeType === 1) {
        var originals = attrOriginals.get(item);
        if (originals) {
          applying = true;
          try {
            originals.forEach(function (value, attr) { item.setAttribute(attr, value); });
          } finally { applying = false; }
          attrOriginals.delete(item);
        }
      }
    }
    var restoreElements = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (var j = 0; j < restoreElements.length; j++) {
      var restoreOriginals = attrOriginals.get(restoreElements[j]);
      if (restoreOriginals) {
        applying = true;
        try { restoreOriginals.forEach(function (value, attr) { restoreElements[j].setAttribute(attr, value); }); } finally { applying = false; }
        attrOriginals.delete(restoreElements[j]);
      }
    }
    if (root === document.body || root === document) {
      var title = document.documentElement.getAttribute("data-i18n-title");
      if (title != null) document.title = title;
    }
  }

  function setLanguage(next) {
    if (next !== "en" && next !== "zh") next = "zh";
    lang = next;
    try { localStorage.setItem(STORAGE_KEY, lang); } catch (_) {}
    document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
    if (document.body) {
      if (lang === "en") translateTree(document.body);
      else restoreTree(document.body);
    }
    document.dispatchEvent(new CustomEvent("yydata:languagechange", { detail: { language: lang } }));
  }

  function extend(entries) {
    if (!entries || typeof entries !== "object") return;
    Object.assign(DICT, entries);
    compile();
    if (lang === "en" && document.body) translateTree(document.body);
  }

  function startObserver() {
    if (!document.body || !window.MutationObserver) return;
    var observer = new MutationObserver(function (mutations) {
      if (applying) return;
      for (var i = 0; i < mutations.length; i++) {
        var mutation = mutations[i];
        if (mutation.type === "characterData") {
          var node = mutation.target;
          if (lang === "en" && !shouldSkip(node)) {
            translateTextNode(node);
          }
        } else if (mutation.type === "attributes") {
          if (lang === "en") {
            var element = mutation.target;
            translateElementAttrs(element);
          }
        } else if (mutation.type === "childList") {
          for (var j = 0; j < mutation.addedNodes.length; j++) {
            var added = mutation.addedNodes[j];
            if (added.nodeType === 3) {
              if (lang === "en") translateTextNode(added);
            } else if (added.nodeType === 1) {
              if (lang === "en") translateTree(added);
            }
          }
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS,
    });
  }

  function boot() {
    document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
    if (lang === "en") translateTree(document.body);
    startObserver();
    document.dispatchEvent(new CustomEvent("yydata:languagechange", { detail: { language: lang } }));
  }

  compile();
  window.I18N = {
    t: t,
    tf: tf,
    extend: extend,
    lookup: lookup,
    getLanguage: function () { return lang; },
    setLanguage: setLanguage,
    translateTree: translateTree,
    restoreTree: restoreTree,
    dictionary: DICT,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
