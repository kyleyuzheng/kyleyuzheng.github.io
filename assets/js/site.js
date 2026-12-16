/* =============================================================================
 * site.js — small progressive enhancements. The site works without it.
 * =============================================================================
 *  theme      light/dark toggle (remembers the choice)
 *  mascot     click/tap/Enter on the footer mascot: hop + wave
 *  filters    publication + blog filters (?topic=… preselects a topic)
 *  toggles    Abstract / BibTeX panels, copy buttons, print button
 *  posts      heading anchors (§), code copy buttons
 *  math       KaTeX (vendored; loaded only on pages with math)
 *  mermaid    diagram source (kept offline; no third-party code is loaded)
 * ========================================================================== */
(function () {
  "use strict";

  var root = document.documentElement;

  function $$(selector, scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(selector));
  }

  // --- Theme ------------------------------------------------------------------
  function currentTheme() {
    var explicit = root.getAttribute("data-theme");
    if (explicit === "light" || explicit === "dark") return explicit;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function setTheme(next) {
    root.setAttribute("data-theme", next);
    try {
      localStorage.setItem("theme-preference", next);
    } catch (e) {
      /* private mode: the choice just won't persist */
    }
    $$(".theme-toggle").forEach(function (button) {
      button.setAttribute("aria-label", next === "dark" ? "Switch to light mode" : "Switch to dark mode");
    });
    document.dispatchEvent(new CustomEvent("site:theme", { detail: next }));
  }

  function initTheme() {
    $$(".theme-toggle").forEach(function (button) {
      button.setAttribute("aria-label", currentTheme() === "dark" ? "Switch to light mode" : "Switch to dark mode");
      button.addEventListener("click", function () {
        setTheme(currentTheme() === "dark" ? "light" : "dark");
      });
    });
  }

  // --- Mascot ------------------------------------------------------------------------
  function initMascot() {
    $$("[data-mascot]").forEach(function (button) {
      var svg = button.querySelector(".mascot");
      if (!svg) return;
      var hops = 0;
      button.addEventListener("click", function () {
        svg.classList.remove("is-hopping", "is-waving");
        void svg.getBoundingClientRect(); // restart the animations
        svg.classList.add("is-hopping", "is-waving");
        hops += 1;
        if (hops === 5) button.setAttribute("aria-label", "The mascot is very happy to see you");
      });
      svg.addEventListener("animationend", function (event) {
        if (event.animationName === "mascot-hop") svg.classList.remove("is-hopping");
        if (event.animationName === "mascot-wave") svg.classList.remove("is-waving");
      });
    });
  }

  // --- Filters -----------------------------------------------------------------------
  function matches(item, filter) {
    if (filter === "all") return true;
    if (filter === "selected") return item.getAttribute("data-selected") === "true";
    if (filter.indexOf("source:") === 0) return item.getAttribute("data-source") === filter.slice(7);
    if (filter.indexOf("topic:") === 0) {
      var topics = (item.getAttribute("data-topics") || "").split("|");
      return topics.indexOf(filter.slice(6)) !== -1;
    }
    return item.getAttribute("data-type") === filter;
  }

  function applyFilter(group, filter) {
    var list = document.querySelector('[data-list="' + group.getAttribute("data-filters") + '"]');
    if (!list) return;
    $$("[data-filter]", group).forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.getAttribute("data-filter") === filter));
    });
    $$(".pub, .post-row", list).forEach(function (item) {
      item.classList.toggle("is-filtered-out", !matches(item, filter));
    });
    $$("[data-group]", list).forEach(function (section) {
      var visible = section.querySelector(".pub:not(.is-filtered-out), .post-row:not(.is-filtered-out)");
      section.hidden = !visible;
    });
  }

  function initFilters() {
    $$("[data-filters]").forEach(function (group) {
      group.addEventListener("click", function (event) {
        var button = event.target.closest("[data-filter]");
        if (button) applyFilter(group, button.getAttribute("data-filter"));
      });
    });
    var topic = new URLSearchParams(window.location.search).get("topic");
    if (topic) {
      var posts = document.querySelector('[data-filters="posts"]');
      if (posts && posts.querySelector('[data-filter="topic:' + CSS.escape(topic) + '"]')) {
        applyFilter(posts, "topic:" + topic);
      }
    }
  }

  // --- Toggles, copy, print -------------------------------------------------------------
  function flash(button, text) {
    var original = button.getAttribute("data-label") || button.innerHTML;
    button.setAttribute("data-label", original);
    button.textContent = text;
    window.setTimeout(function () { button.innerHTML = original; }, 1400);
  }

  function copyText(text, button) {
    var done = function () { flash(button, "Copied"); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, function () { flash(button, "Press Ctrl+C"); });
    } else {
      var area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try { document.execCommand("copy"); done(); } catch (e) { flash(button, "Press Ctrl+C"); }
      area.remove();
    }
  }

  function initToggles() {
    $$("[data-panel]").forEach(function (panel) { panel.hidden = true; });
    document.addEventListener("click", function (event) {
      var toggle = event.target.closest("[data-toggle]");
      if (toggle) {
        var panel = document.getElementById(toggle.getAttribute("aria-controls"));
        if (!panel) return;
        var open = toggle.getAttribute("aria-expanded") !== "true";
        toggle.setAttribute("aria-expanded", String(open));
        panel.hidden = !open;
        return;
      }
      var copy = event.target.closest("[data-copy]");
      if (copy) {
        var source = document.querySelector(copy.getAttribute("data-copy"));
        if (source) copyText(source.textContent, copy);
        return;
      }
      if (event.target.closest("[data-print]")) window.print();
    });
  }

  // --- Posts ------------------------------------------------------------------------------
  function initHeadingAnchors(scope) {
    $$(".post-body h2[id], .post-body h3[id]", scope).forEach(function (heading) {
      if (heading.querySelector(".heading-anchor")) return;
      var link = document.createElement("a");
      link.className = "heading-anchor";
      link.href = "#" + heading.id;
      link.setAttribute("aria-label", "Link to this section");
      link.textContent = "§";
      heading.appendChild(link);
    });
  }

  function initCodeCopy(scope) {
    // kramdown wraps fenced code in div.highlighter-rouge; the previewer in div.code-block.
    $$(".prose div.highlighter-rouge, .prose div.code-block", scope).forEach(function (block) {
      var pre = block.querySelector("pre");
      if (!pre || block.querySelector(".code-copy") || block.classList.contains("language-mermaid")) return;
      block.classList.add("has-copy");
      var button = document.createElement("button");
      button.type = "button";
      button.className = "code-copy";
      button.textContent = "Copy";
      button.addEventListener("click", function () { copyText(pre.textContent, button); });
      block.appendChild(button);
    });
  }

  // --- Math (KaTeX) ---------------------------------------------------------------------------
  window.siteRenderMath = function (scope) {
    if (typeof window.renderMathInElement !== "function") return;
    $$(".math", scope).forEach(function (el) {
      if (el.getAttribute("data-rendered")) return;
      window.renderMathInElement(el, {
        delimiters: [
          { left: "\\[", right: "\\]", display: true },
          { left: "\\(", right: "\\)", display: false }
        ],
        throwOnError: false
      });
      el.setAttribute("data-rendered", "true");
    });
  };

  // --- Mermaid ---------------------------------------------------------------------------------
  window.siteRenderMermaid = function (scope) {
    var blocks = $$("code.language-mermaid", scope).filter(function (code) {
      return !code.getAttribute("data-offline-diagram");
    });
    blocks.forEach(function (code) {
      code.setAttribute("data-offline-diagram", "true");
      var host = code.closest("div.highlighter-rouge") || code.closest("pre");
      if (!host) return;
      var note = document.createElement("p");
      note.className = "preview-privacy";
      note.textContent = "Mermaid source is shown offline. No diagram service or external script is contacted.";
      host.parentNode.insertBefore(note, host);
    });
    return Promise.resolve();
  };

  // Re-run per-content enhancements on freshly inserted HTML (used by /preview/).
  window.siteEnhance = function (scope) {
    var root = scope && scope.closest ? (scope.closest(".post-body") ? scope.parentNode : scope) : document;
    initHeadingAnchors(root);
    initCodeCopy(root);
  };

  function init() {
    initTheme();
    initMascot();
    initFilters();
    initToggles();
    initHeadingAnchors();
    initCodeCopy();
    window.siteRenderMermaid();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
