// YYDATA appearance preferences: language (zh/en) and theme (light/dark).
(function () {
  "use strict";

  var THEME_KEY = "yydata-theme";
  var THEME_LABELS = {
    "夜间模式": "Dark mode",
    "日间模式": "Light mode",
    "切换到夜间模式": "Switch to dark mode",
    "切换到日间模式": "Switch to light mode",
    "切换到英文": "Switch to English",
    "切换到中文": "Switch to Chinese",
  };

  if (window.I18N && typeof window.I18N.extend === "function") {
    window.I18N.extend(THEME_LABELS);
  }

  function readTheme() {
    try {
      var value = localStorage.getItem(THEME_KEY);
      if (value === "dark" || value === "light") return value;
    } catch (_) {}
    return "light";
  }

  function t(value) {
    return window.I18N ? window.I18N.t(value) : value;
  }

  function applyTheme(theme, persist) {
    if (theme !== "dark" && theme !== "light") theme = "light";
    document.documentElement.setAttribute("data-theme", theme);
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "dark" : "light");
    if (persist) {
      try { localStorage.setItem(THEME_KEY, theme); } catch (_) {}
    }
    var button = document.getElementById("theme-toggle");
    if (button) {
      var label = t(theme === "dark" ? "切换到日间模式" : "切换到夜间模式");
      button.title = label;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
    }
    document.dispatchEvent(new CustomEvent("yydata:themechange", { detail: { theme: theme } }));
    return theme;
  }

  function updateLanguageButton() {
    var button = document.getElementById("language-toggle");
    if (!button) return;
    var language = window.I18N ? window.I18N.getLanguage() : "zh";
    var label = document.getElementById("language-toggle-label");
    if (label) label.textContent = language === "en" ? "中" : "EN";
    var title = t(language === "en" ? "切换到中文" : "切换到英文");
    button.title = title;
    button.setAttribute("aria-label", title);
    button.setAttribute("data-language", language);
  }

  function setLanguage(language) {
    if (!window.I18N) return;
    window.I18N.setLanguage(language);
  }

  function bind() {
    applyTheme(readTheme(), false);
    updateLanguageButton();
    var themeButton = document.getElementById("theme-toggle");
    if (themeButton && !themeButton.dataset.bound) {
      themeButton.dataset.bound = "1";
      themeButton.addEventListener("click", function () {
        var current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
        applyTheme(current === "dark" ? "light" : "dark", true);
      });
    }
    var languageButton = document.getElementById("language-toggle");
    if (languageButton && !languageButton.dataset.bound) {
      languageButton.dataset.bound = "1";
      languageButton.addEventListener("click", function () {
        var current = window.I18N ? window.I18N.getLanguage() : "zh";
        setLanguage(current === "en" ? "zh" : "en");
      });
    }
  }

  document.addEventListener("yydata:languagechange", function () {
    updateLanguageButton();
    var theme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    applyTheme(theme, false);
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind, { once: true });
  } else {
    bind();
  }
})();
