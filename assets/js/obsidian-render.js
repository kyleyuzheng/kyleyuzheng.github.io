/* =============================================================================
 * obsidian-render.js — Obsidian note -> this site's blog-post HTML, in-browser.
 * =============================================================================
 * Used by /preview/ (assets/js/preview.js) and by test/js/*.test.mjs.
 *
 * Rendering mirrors _plugins/obsidian_markdown.rb (callouts, ==highlights==,
 * $math$, [[wikilinks]], ![[embeds]], %% comments %%, #tags, ^block-ids,
 * Obsidian line breaks). Kramdown and markdown-it differ in small ways, so
 * `bin/preview` (real Jekyll) remains the pixel-exact check.
 *
 * "Export mode" applies an APPROXIMATION of tools/obsidian_export's rules
 * (tools/obsidian_export/src/obsidian_export/rules.py) and reports what the
 * exporter would strip, skip or refuse. The Python exporter is authoritative.
 *
 *   var api = ObsidianRender.create({ markdownit, footnote, yaml });
 *   var out = api.render(text, { exportMode: true, vault: index, assetUrl: fn });
 *   // out.html, out.meta {title, summary, topics, date, draft}, out.lint, out.flags
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ObsidianRender = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var CALLOUT_TYPES = ["note", "abstract", "info", "todo", "tip", "success", "question", "warning",
    "failure", "danger", "bug", "example", "quote"];
  var CALLOUT_ALIASES = {
    summary: "abstract", tldr: "abstract", hint: "tip", important: "tip", check: "success",
    done: "success", help: "question", faq: "question", caution: "warning", attention: "warning",
    fail: "failure", missing: "failure", error: "danger", cite: "quote"
  };
  var IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp"];
  var AUDIO_EXT = ["mp3", "wav", "ogg", "oga", "m4a", "flac"];
  var VIDEO_EXT = ["mp4", "webm", "mov", "ogv", "m4v"];

  var CALLOUT_START = /^[ \t]{0,3}>[ \t]*\[!([A-Za-z][\w-]*)\]([+-]?)[ \t]*(.*)$/;
  var BLOCKQUOTE_LINE = /^[ \t]{0,3}>/;
  var FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})(.*)$/;
  var INLINE_CODE = /(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
  var HTML_TAG = /<\/?[A-Za-z][^<>\n]*>/g;
  var LINK_DEST = /\]\((?:[^()\s]|\([^()\s]*\))*(?:[ \t]+"[^"\n]*")?\)/g;
  var KRAMDOWN_IAL = /\{[:#][^}\n]*\}/g;
  var DISPLAY_MATH = /(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g;
  var INLINE_MATH = /(?<![\\$\w])\$(?=[^\s$])((?:\\.|[^$\\\n])+?)(?<=[^\s\\])\$(?![\d$])/g;
  var HIGHLIGHT = /==(?=[^\s=])(.+?)(?<=[^\s=])==/g;
  var EMBED = /!\[\[([^\[\]\n]+?)\]\]/g;
  var WIKILINK = /\[\[([^\[\]\n]+?)\]\]/g;
  var TAG = /(^|\s)#([A-Za-z_][\w\/-]*)/g;
  var BLOCK_ID = /(^|[ \t])\^([A-Za-z0-9-]+)([ \t]*)$/;
  var BLOCK_LINE = new RegExp(
    "^(?:\\s*(?:[-*+]|\\d+[.)])\\s|\\s{0,3}(?:#{1,6}(?:\\s|$)|>|\\||\\$\\$|\\[\\^?[^\\]]+\\]:|\\{:|" +
    "(?:=+|-+|\\*{3,}|_{3,})\\s*$|</?(?:div|details|summary|p|ul|ol|li|table|thead|tbody|tr|t[dh]|" +
    "figure|figcaption|section|aside|blockquote|pre|hr|h[1-6]|iframe|video|audio)\\b))");

  // --- Small helpers -------------------------------------------------------------
  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // Heading anchor exactly as kramdown's GFM parser generates it.
  function headingId(text) {
    return String(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- \t]/gu, "").replace(/[ \t]/g, "-");
  }

  // Same as tools/obsidian_export rules.slugify.
  function slugify(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  function splitLink(inner) {
    var parts = inner.split(/\\?\|/);
    var target = (parts.shift() || "").trim();
    var hash = target.indexOf("#");
    var path = hash === -1 ? target : target.slice(0, hash);
    var heading = hash === -1 ? null : target.slice(hash + 1).trim();
    return { path: path.trim(), heading: heading || null, options: parts.map(function (p) { return p.trim(); }) };
  }

  function extname(name) {
    var m = /\.([A-Za-z0-9]+)$/.exec(name);
    return m ? m[1].toLowerCase() : "";
  }

  function basename(path) {
    return String(path).split(/[\\/]/).pop();
  }

  function fenceOpen(line) {
    var m = FENCE_OPEN.exec(line);
    if (!m) return null;
    if (m[1][0] === "`" && m[2].indexOf("`") !== -1) return null;
    return m;
  }

  function fenceCloses(line, opener) {
    var ch = opener[1][0] === "`" ? "`" : "~";
    return new RegExp("^[ \\t]*\\" + ch + "{" + opener[1].length + ",}[ \\t]*$").test(line);
  }

  // --- Front matter ----------------------------------------------------------------
  function splitFrontmatter(text, yaml) {
    var normalized = String(text).replace(/\r\n?/g, "\n");
    var m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
    if (!m) {
      if (/^---\n/.test(normalized)) return { data: {}, body: normalized, error: "front matter is not closed with ---" };
      return { data: {}, body: normalized, error: null };
    }
    var data = {};
    var error = null;
    try {
      data = yaml ? yaml.load(m[1]) || {} : {};
      if (typeof data !== "object" || Array.isArray(data)) {
        data = {};
        error = "front matter is not a key: value mapping";
      }
    } catch (e) {
      data = {};
      error = "front matter is not valid YAML (" + String(e.reason || e.message).split("\n")[0] + ")";
    }
    return { data: data, body: normalized.slice(m[0].length), error: error };
  }

  // --- Comments (outside code), the way Obsidian hides them ----------------------------
  function stripComments(text) {
    var out = [];
    var fence = null;
    var closer = null;
    text.split("\n").forEach(function (line) {
      if (!closer && fence) {
        out.push(line);
        if (fenceCloses(line, fence)) fence = null;
        return;
      }
      if (!closer) {
        var opener = fenceOpen(line);
        if (opener) { fence = opener; out.push(line); return; }
      }
      var res = stripLineComments(line, closer);
      closer = res.closer;
      if (res.kept !== null) out.push(res.kept);
    });
    return out.join("\n");
  }

  function stripLineComments(line, closer) {
    var result = "";
    var rest = line;
    var touched = !!closer;
    for (;;) {
      if (closer) {
        var idx = rest.indexOf(closer);
        if (idx === -1) return { kept: touched && !result.trim() ? null : result, closer: closer };
        rest = rest.slice(idx + closer.length);
        closer = null;
      }
      var masked = rest.replace(INLINE_CODE, function (code) { return "\u0000".repeat(code.length); });
      var pct = masked.indexOf("%%");
      var html = masked.indexOf("<!--");
      var starts = [pct, html].filter(function (i) { return i !== -1; });
      if (!starts.length) {
        result += rest;
        return { kept: touched && !result.trim() ? null : result, closer: null };
      }
      var start = Math.min.apply(null, starts);
      touched = true;
      result += rest.slice(0, start);
      if (start === pct) { closer = "%%"; rest = rest.slice(start + 2); }
      else { closer = "-->"; rest = rest.slice(start + 4); }
    }
  }

  // --- Export rules (approximation of tools/obsidian_export/rules.py) ------------------
  var TASK_LINE = /^\s*[-*]\s*\[.?\]\s.*$/;
  var ABSOLUTE_PATH = /(?<![\w:/])\/(?:[\w.\-]+\/)+[\w.\-]+/;
  var WINDOWS_PATH = /(?<![\w])(?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\)[^\s]*/;
  var HOME_PATH = /(?<![\w])~\/[\w.\-/]+/;
  var INLINE_DATAVIEW = /`=\s*[^`]+`/;
  var HASHTAG = /(?<![\p{L}\p{N}_])#([\p{L}\p{N}_][\p{L}\p{N}_\/-]*)/gu;

  function exportStrip(body, publicTags) {
    var findings = [];
    var tags = publicTags || [];
    if (((body.match(/%%/g) || []).length) % 2 !== 0) {
      findings.push({ level: "fail", text: "An unclosed %% comment hides the rest of the note — the exporter refuses notes like this." });
    }
    var from = 0;
    for (;;) {
      var open = body.indexOf("<!--", from);
      if (open === -1) break;
      var close = body.indexOf("-->", open + 4);
      if (close === -1) {
        findings.push({ level: "fail", text: "An unclosed <!-- comment hides the rest of the note — the exporter refuses notes like this." });
        break;
      }
      from = close + 3;
    }

    // Whole ```dataview / ```tasks blocks go.
    var out = [];
    var skipping = null;
    var dropped = { dataview: 0, task: 0, todo: 0, path: 0, tags: [] };
    body.split("\n").forEach(function (line) {
      var m = /^\s*(`{3,}|~{3,})\s*([A-Za-z0-9_-]*)/.exec(line);
      if (m) {
        var lang = m[2].toLowerCase();
        if (!skipping && (lang === "dataview" || lang === "tasks")) { skipping = m[1][0]; dropped.dataview += 1; return; }
        if (skipping && m[1][0] === skipping) { skipping = null; return; }
      }
      if (!skipping) out.push(line);
    });
    var text = out.join("\n").replace(/<!--[\s\S]*?-->/g, "").replace(/%%[\s\S]*?%%/g, "");

    var kept = [];
    var fence = null;
    text.split("\n").forEach(function (line) {
      var opener = /^\s*(`{3,}|~{3,})/.exec(line);
      if (opener) {
        if (!fence) fence = opener[1];
        else if (opener[1] === fence) fence = null;
        kept.push(line);
        return;
      }
      if (fence) { kept.push(line); return; }
      if (TASK_LINE.test(line)) { dropped.task += 1; return; }
      if (line.indexOf("TODO") !== -1 || line.indexOf("FIXME") !== -1) { dropped.todo += 1; return; }
      if (ABSOLUTE_PATH.test(line) || WINDOWS_PATH.test(line) || HOME_PATH.test(line)) { dropped.path += 1; return; }
      kept.push(line);
    });
    text = kept.join("\n");
    if (INLINE_DATAVIEW.test(text.replace(/```[\s\S]*?```/g, ""))) {
      findings.push({ level: "fail", text: "Inline Dataview (`=…`) can't be proven public — the exporter refuses the note." });
    }
    text = text.replace(HASHTAG, function (all, tag) {
      var head = tag.split("/")[0];
      if (tags.indexOf(tag) !== -1 || tags.indexOf(head) !== -1) return all;
      dropped.tags.push("#" + tag);
      return "";
    }).replace(/[ \t]{2,}/g, " ");
    text = text.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");

    if (dropped.dataview) findings.push({ level: "warn", text: dropped.dataview + " Dataview/Tasks block(s) removed." });
    if (dropped.task) findings.push({ level: "warn", text: dropped.task + " task line(s) (- [ ] …) removed." });
    if (dropped.todo) findings.push({ level: "warn", text: dropped.todo + " line(s) containing TODO/FIXME removed." });
    if (dropped.path) findings.push({ level: "warn", text: dropped.path + " line(s) with a filesystem path removed." });
    if (dropped.tags.length) findings.push({ level: "warn", text: "Tags removed (not in --public-tags): " + dropped.tags.slice(0, 8).join(", ") + (dropped.tags.length > 8 ? "…" : "") });
    return { body: text, findings: findings };
  }

  function exportFrontmatter(data) {
    var findings = [];
    var refPattern = /\[\[|\]\(|!\[/;
    if (data.publish !== true) {
      findings.push({ level: "info", text: "No `publish: true` — the exporter will SKIP this note; it stays private." });
    }
    var title = data.public_title;
    if (typeof title !== "string" || !title.trim()) {
      findings.push({ level: "fail", text: "Missing `public_title` — the exporter refuses to publish without it." });
    }
    ["public_title", "public_slug", "public_section", "public_status", "public_summary"].forEach(function (key) {
      if (typeof data[key] === "string" && refPattern.test(data[key])) {
        findings.push({ level: "fail", text: "`" + key + "` contains a link; public front matter must be plain text." });
      }
    });
    if (typeof data.public_section === "string" && data.public_section.trim() && !/^[A-Za-z0-9_-]+$/.test(data.public_section.trim())) {
      findings.push({ level: "fail", text: "`public_section` must be letters, digits, - or _ only." });
    }
    if (!data.public_slug && typeof title === "string" && title.trim()) {
      findings.push({ level: "info", text: "No `public_slug`; the URL will be /blog/" + slugify(title) + "/." });
    }
    var status = data.public_status;
    if (status === "draft") {
      findings.push({ level: "info", text: "Draft: visible only with the local preview export; production requires exact `public_status: published`." });
    } else if (status !== "published") {
      findings.push({ level: "fail", text: "Production requires exact `public_status: published`; use `draft` only for local previews. Missing or unrecognized statuses stay private." });
    }
    var known = ["publish", "public_title", "public_slug", "public_section", "public_status", "public_summary",
      "public_topics", "public_assets", "created", "updated"];
    var dropped = Object.keys(data).filter(function (k) { return known.indexOf(k) === -1; });
    if (dropped.length) {
      findings.push({ level: "ok", text: "Dropped on export (never published): " + dropped.join(", ") + "." });
    }
    return findings;
  }

  // --- Transformer (mirror of SiteObsidian::Transformer) -------------------------------
  function Transformer(md, options) {
    this.md = md;
    this.opts = options || {};
    this.tokens = {};
    this.keep = {};
    this.seq = 0;
    this.flags = { math: false, mermaid: false };
    this.lint = [];
  }

  Transformer.prototype.token = function (kind) {
    this.seq += 1;
    return "ZQ" + kind + String(this.seq).padStart(4, "0") + "QZ";
  };

  Transformer.prototype.protect = function (text, pattern) {
    var self = this;
    return text.replace(pattern, function (span) {
      var tok = self.token("KEEP");
      self.keep[tok] = span;
      return tok;
    });
  };

  Transformer.prototype.restoreKeep = function (text) {
    var self = this;
    for (var i = 0; i < 4 && /ZQKEEP\d{4}QZ/.test(text); i++) {
      text = text.replace(/ZQKEEP\d{4}QZ/g, function (tok) { return self.keep[tok] !== undefined ? self.keep[tok] : tok; });
    }
    return text;
  };

  Transformer.prototype.html = function (markup) {
    var tok = this.token("HTML");
    this.tokens[tok] = markup;
    return tok;
  };

  Transformer.prototype.block = function (markup) {
    var tok = this.token("BLOCK");
    this.tokens[tok] = markup;
    return "\n\n" + tok + "\n\n";
  };

  Transformer.prototype.restore = function (html) {
    var self = this;
    for (var i = 0; i < 4 && /ZQ(?:BLOCK|HTML|MATH[IBD])\d{4}QZ/.test(html); i++) {
      html = html
        .replace(/<p>\s*(ZQ(?:BLOCK|MATHB)\d{4}QZ)\s*<\/p>/g, function (all, tok) { return self.tokens[tok] !== undefined ? self.tokens[tok] : all; })
        .replace(/ZQ(?:BLOCK|HTML|MATH[IBD])\d{4}QZ/g, function (tok) { return self.tokens[tok] !== undefined ? self.tokens[tok] : tok; });
    }
    return html;
  };

  Transformer.prototype.blocks = function (text) {
    var lines = text.split("\n");
    var out = [];
    var prose = [];
    for (var i = 0; i < lines.length;) {
      var opener = fenceOpen(lines[i]);
      if (opener) {
        if (prose.length) { out.push(this.prose(prose.join("\n"))); prose = []; }
        if (/^mermaid/i.test(opener[2].trim())) this.flags.mermaid = true;
        var fence = [lines[i]];
        i += 1;
        while (i < lines.length) {
          fence.push(lines[i]);
          i += 1;
          if (fenceCloses(fence[fence.length - 1], opener)) break;
        }
        out.push(fence.join("\n"));
      } else {
        prose.push(lines[i]);
        i += 1;
      }
    }
    if (prose.length) out.push(this.prose(prose.join("\n")));
    return out.join("\n");
  };

  Transformer.prototype.prose = function (text) {
    var lines = text.split("\n");
    var out = [];
    var plain = [];
    for (var i = 0; i < lines.length;) {
      var m = CALLOUT_START.exec(lines[i]);
      if (m) {
        if (plain.length) { out.push(this.plain(plain.join("\n"))); plain = []; }
        var j = i + 1;
        while (j < lines.length && BLOCKQUOTE_LINE.test(lines[j])) j += 1;
        var body = lines.slice(i + 1, j).map(function (l) { return l.replace(/^[ \t]{0,3}>[ \t]?/, ""); });
        out.push(this.callout(m[1], m[2], m[3], body.join("\n")));
        i = j;
      } else {
        plain.push(lines[i]);
        i += 1;
      }
    }
    if (plain.length) out.push(this.plain(plain.join("\n")));
    return out.join("\n");
  };

  // The wrapper tags are emitted as CommonMark HTML blocks with blank lines
  // around the body, so the body is parsed as part of the main document (like
  // kramdown's markdown="1"): footnotes, nested callouts and lists just work.
  Transformer.prototype.callout = function (rawType, fold, title, body) {
    var kind = rawType.toLowerCase();
    kind = CALLOUT_ALIASES[kind] || kind;
    if (CALLOUT_TYPES.indexOf(kind) === -1) kind = "note";
    var label = title.trim()
      ? this.md.renderInline(this.restoreKeep(this.plain(title.trim())))
      : escapeHtml(rawType.charAt(0).toUpperCase() + rawType.slice(1).toLowerCase());
    label = this.html(label);
    var inner = body.trim() ? this.blocks(body) : "";
    var open, close;
    if (!fold) {
      open = '<div class="callout" data-callout="' + kind + '"><div class="callout__title">' + label + "</div>";
      close = "</div>";
    } else {
      open = '<details class="callout" data-callout="' + kind + '"' + (fold === "+" ? " open" : "") +
        '><summary class="callout__title">' + label + "</summary>";
      close = "</details>";
    }
    if (!inner) return "\n\n" + open + close + "\n\n";
    return "\n\n" + open + '<div class="callout__body">\n\n' + inner + "\n\n</div>" + close + "\n\n";
  };

  Transformer.prototype.hardBreaks = function (text) {
    var lines = text.split("\n");
    var inMath = false;
    return lines.map(function (line, i) {
      var trimmed = line.trim();
      if (trimmed.indexOf("$$") === 0 && (trimmed.match(/\$\$/g) || []).length % 2 === 1) {
        inMath = !inMath;
        return line;
      }
      var next = lines[i + 1];
      if (inMath || next === undefined || !trimmed || !next.trim()) return line;
      if (/(  |\\)$/.test(line) || BLOCK_LINE.test(line) || BLOCK_LINE.test(next)) return line;
      return line + "  ";
    }).join("\n");
  };

  Transformer.prototype.plain = function (text) {
    var self = this;
    if (this.opts.lineBreaks !== false) text = this.hardBreaks(text);
    text = this.protect(text, INLINE_CODE);
    text = this.protect(text, LINK_DEST);
    text = this.math(text);
    text = this.protect(text, HTML_TAG);
    text = this.protect(text, KRAMDOWN_IAL);
    text = text.replace(HIGHLIGHT, "<mark>$1</mark>");
    text = text.replace(EMBED, function (all, inner) { return self.html(self.embed(inner)); });
    text = text.replace(WIKILINK, function (all, inner) { return self.html(self.wikilink(inner)); });
    return text.split("\n").map(function (line) {
      line = line.replace(BLOCK_ID, function (all, lead, id, trail) {
        return (lead ? " " : "") + self.html('<span class="block-anchor" id="^' + escapeHtml(id) + '"></span>') + trail;
      });
      return line.replace(TAG, function (all, lead, tag) {
        return lead + self.html('<span class="hashtag">#' + escapeHtml(tag) + "</span>");
      });
    }).join("\n");
  };

  Transformer.prototype.math = function (text) {
    var self = this;
    text = text.replace(DISPLAY_MATH, function (all, tex, offset, whole) {
      self.flags.math = true;
      var lineStart = whole.lastIndexOf("\n", offset - 1) + 1;
      var before = whole.slice(lineStart, offset);
      var lineEnd = whole.indexOf("\n", offset + all.length);
      var after = whole.slice(offset + all.length, lineEnd === -1 ? whole.length : lineEnd);
      var markup = "\\[" + escapeHtml(tex.trim()) + "\\]";
      if (!before.trim() && !after.trim()) {
        var tok = self.token("MATHB");
        self.tokens[tok] = '<div class="math math--display">' + markup + "</div>";
        return "\n\n" + before + tok + "\n\n";
      }
      var dtok = self.token("MATHD");
      self.tokens[dtok] = '<span class="math math--display">' + markup + "</span>";
      return dtok;
    });
    return text.replace(INLINE_MATH, function (all, tex) {
      self.flags.math = true;
      var tok = self.token("MATHI");
      self.tokens[tok] = '<span class="math math--inline">\\(' + escapeHtml(tex) + "\\)</span>";
      return tok;
    });
  };

  Transformer.prototype.wikilink = function (inner) {
    var link = splitLink(this.restoreKeep(inner));
    var label = link.options.length && link.options[link.options.length - 1] ? link.options[link.options.length - 1] : null;
    var heading = link.heading;
    var anchor = heading ? "#" + (heading.charAt(0) === "^" ? heading : headingId(heading)) : "";
    if (!link.path) {
      return '<a class="wikilink" href="' + escapeHtml(anchor) + '">' + escapeHtml(label || (heading || "").replace(/^\^/, "")) + "</a>";
    }
    var text = label || (heading ? link.path + " › " + heading.replace(/^\^/, "") : link.path);
    var target = this.opts.resolveNote ? this.opts.resolveNote(link.path) : undefined;
    if (target && target.url) {
      return '<a class="wikilink" href="' + escapeHtml(target.url + (this.opts.exportMode ? "" : anchor)) + '">' + escapeHtml(text) + "</a>";
    }
    if (target && target.private) {
      this.lint.push({ level: "fail", text: "[[" + link.path + "]] links to a private note — the exporter refuses this (or renders plain text with --downgrade-private-links)." });
    } else if (target === null) {
      this.lint.push({ level: "fail", text: "[[" + link.path + "]] doesn't match any note in the vault — the exporter refuses dangling links." });
    } else if (this.opts.exportMode) {
      this.lint.push({ level: "warn", text: "[[" + link.path + "]] can't be checked — open the vault folder to verify it's published." });
    }
    return '<span class="wikilink wikilink--missing" title="Not published (yet)">' + escapeHtml(text) + "</span>";
  };

  Transformer.prototype.embed = function (inner) {
    var link = splitLink(this.restoreKeep(inner));
    var ext = extname(link.path);
    var name = basename(link.path);
    if (!ext || ext === "md") {
      var note = this.opts.resolveNote ? this.opts.resolveNote(link.path) : undefined;
      if (note && note.url) {
        return '<a class="embed embed--note" href="' + escapeHtml(note.url) + '"><span class="embed__kicker">Embedded note</span> ' + escapeHtml(note.title || link.path) + "</a>";
      }
      return '<span class="wikilink wikilink--missing" title="Not published (yet)">' + escapeHtml(link.path) + "</span>";
    }
    if (this.opts.exportMode && this.opts.allowedAssets && this.opts.allowedAssets.indexOf(name) === -1) {
      this.lint.push({ level: "warn", text: "![[" + name + "]] is not in this note's `public_assets` — the exporter refuses it unless it's on the global allowlist." });
    }
    var url = this.opts.assetUrl ? this.opts.assetUrl(link.path) : null;
    if (!url) {
      return '<span class="embed-missing" title="Attachment not found">' + escapeHtml(name) + "</span>";
    }
    var src = escapeHtml(url);
    if (IMAGE_EXT.indexOf(ext) !== -1) {
      var width = "";
      var height = "";
      var alt = name.replace(/\.[^.]+$/, "").replace(/[-_]/g, " ");
      link.options.forEach(function (opt) {
        var m = /^(\d+)(?:x(\d+))?$/.exec(opt);
        if (m) { width = m[1]; height = m[2] || ""; } else if (opt) { alt = opt; }
      });
      return '<img class="embed embed--image" src="' + src + '" alt="' + escapeHtml(alt) + '" loading="lazy"' +
        (width ? ' width="' + width + '"' : "") + (height ? ' height="' + height + '"' : "") + ">";
    }
    if (AUDIO_EXT.indexOf(ext) !== -1) return '<audio class="embed embed--audio" controls preload="metadata" src="' + src + '"></audio>';
    if (VIDEO_EXT.indexOf(ext) !== -1) return '<video class="embed embed--video" controls preload="metadata" src="' + src + '"></video>';
    return '<a class="embed embed--file" href="' + src + '">' + escapeHtml(name) + "</a>";
  };

  // --- markdown-it additions ---------------------------------------------------------
  function headingIds(state) {
    var used = {};
    state.tokens.forEach(function (token, i) {
      if (token.type !== "heading_open") return;
      var inline = state.tokens[i + 1];
      var text = inline && inline.children ? inline.children.filter(function (t) {
        return t.type === "text" || t.type === "code_inline";
      }).map(function (t) { return t.content; }).join("") : "";
      var id = headingId(text) || "section";
      if (Object.prototype.hasOwnProperty.call(used, id)) { used[id] += 1; id += "-" + used[id]; } else { used[id] = 0; }
      token.attrSet("id", id);
    });
  }

  function taskLists(html) {
    return html.replace(/<li>(<p>)?\[([ xX])\]\s?/g, function (all, p, mark) {
      return '<li class="task-list-item">' + (p || "") + '<input type="checkbox" class="task-list-item-checkbox" disabled' +
        (mark === " " ? "" : " checked") + "> ";
    });
  }

  function wrapCode(html) {
    return html.replace(/<pre><code( class="language-([^"]+)")?>/g, function (all, cls, lang) {
      return '<div class="code-block' + (lang ? " language-" + lang : "") + '"><pre><code' + (cls || "") + ">";
    }).replace(/<\/code><\/pre>/g, "</code></pre></div>");
  }

  // --- Public API ---------------------------------------------------------------------
  function create(deps) {
    var md = deps.markdownit({ html: true, linkify: true, typographer: true });
    if (deps.footnote) {
      md.use(deps.footnote);
      // Like kramdown: plain numbers, no [brackets].
      md.renderer.rules.footnote_caption = function (tokens, idx) {
        var n = String(tokens[idx].meta.id + 1);
        return tokens[idx].meta.subId > 0 ? n + ":" + tokens[idx].meta.subId : n;
      };
    }
    md.core.ruler.push("site_heading_ids", headingIds);

    function toDate(value) {
      if (value instanceof Date && !isNaN(value)) return value;
      if (typeof value === "string" && value.trim()) {
        var d = new Date(value.trim().length <= 10 ? value.trim() + "T12:00:00" : value.trim());
        if (!isNaN(d)) return d;
      }
      return null;
    }

    function words(text) {
      return (String(text).replace(/```[\s\S]*?```/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
    }

    function render(source, options) {
      var opts = options || {};
      var parsed = splitFrontmatter(source, deps.yaml);
      var data = parsed.data;
      var exportMode = opts.exportMode !== undefined ? opts.exportMode : Object.prototype.hasOwnProperty.call(data, "publish");
      var lint = [];
      if (parsed.error) lint.push({ level: "fail", text: "Front matter: " + parsed.error + "." });

      var body = parsed.body;
      if (exportMode) {
        lint = lint.concat(exportFrontmatter(data));
        var stripped = exportStrip(body, opts.publicTags);
        body = stripped.body;
        lint = lint.concat(stripped.findings);
      } else {
        body = stripComments(body);
      }

      var assets = Array.isArray(data.public_assets) ? data.public_assets.map(String) : [];
      var t = new Transformer(md, {
        exportMode: exportMode,
        lineBreaks: data.line_breaks !== false,
        resolveNote: opts.resolveNote,
        assetUrl: opts.assetUrl,
        allowedAssets: exportMode ? assets.concat(opts.globalAssets || []) : null
      });
      var markdown = t.restoreKeep(t.blocks(body));
      var html = wrapCode(taskLists(t.restore(md.render(markdown))));
      lint = lint.concat(t.lint);

      var title = exportMode ? data.public_title : data.title;
      var topics = exportMode ? data.public_topics : (data.topics || data.tags);
      var status = String((exportMode ? data.public_status : data.status) || (exportMode ? "draft" : "")).trim();
      return {
        html: html,
        flags: t.flags,
        lint: lint,
        exportMode: exportMode,
        frontmatter: data,
        meta: {
          title: title || opts.fileName || "Untitled",
          summary: (exportMode ? data.public_summary : data.summary) || "",
          topics: Array.isArray(topics) ? topics.map(String) : (topics ? [String(topics)] : []),
          section: exportMode ? (data.public_section || "notes") : data.section,
          date: toDate(data.created) || toDate(data.date) || toDate(data.updated) || opts.lastModified || null,
          draft: status === "draft" || data.draft === true,
          minutes: Math.max(1, Math.ceil(words(body) / 230)),
          slug: exportMode ? slugify(data.public_slug || data.public_title || "") : slugify(title || "")
        }
      };
    }

    return { render: render, markdown: md };
  }

  return {
    create: create,
    headingId: headingId,
    slugify: slugify,
    splitFrontmatter: splitFrontmatter,
    stripComments: stripComments,
    exportStrip: exportStrip,
    exportFrontmatter: exportFrontmatter,
    escapeHtml: escapeHtml
  };
});
