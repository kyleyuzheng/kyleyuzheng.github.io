/* =============================================================================
 * preview.js — /preview/: see an Obsidian note exactly as a post on this blog.
 * =============================================================================
 * Open a single note, or your whole vault folder (so [[links]] and ![[images]]
 * resolve the way the exporter would resolve them). In Chromium-based browsers
 * the preview re-renders whenever you save the note in Obsidian.
 *
 * PRIVACY: files are read locally with the File System Access / File APIs and
 * never leave the browser — nothing is uploaded, stored on a server, or sent
 * anywhere. Rendered HTML is sanitised (DOMPurify) and the page runs under a
 * strict Content-Security-Policy, so a hostile note can't run code here.
 * ========================================================================== */
(function () {
  "use strict";

  var privacy = window.SitePreviewPrivacy;
  if (!privacy || !privacy.isLoopback(window.location.hostname)) {
    var notice = document.querySelector('[data-role="privacy-notice"]');
    if (notice) notice.textContent = "Private file preview is available only on localhost. Start bin/serve locally, then open /preview/ there.";
    document.querySelectorAll("button[data-action], input, select, textarea").forEach(function (el) { el.disabled = true; });
    return;
  }

  var api = window.ObsidianRender.create({
    markdownit: window.markdownit,
    footnote: window.markdownitFootnote,
    yaml: window.jsyaml
  });

  var $ = function (sel) { return document.querySelector(sel); };
  var els = {
    status: $('[data-role="status"]'),
    dot: $(".live-dot"),
    dropzone: $('[data-role="dropzone"]'),
    paste: $('[data-role="paste-panel"]'),
    pasteInput: $('[data-role="paste-input"]'),
    picker: $('[data-role="picker"]'),
    pickerList: $('[data-role="picker-list"]'),
    pickerFilter: $('[data-role="picker-filter"]'),
    output: $('[data-role="output"]'),
    lint: $('[data-role="lint"]'),
    exportSelect: $('[data-role="export-mode"]'),
    fileInput: $('[data-role="file-input"]'),
    folderInput: $('[data-role="folder-input"]'),
    article: {
      root: $('[data-role="article"]'),
      kicker: $('[data-role="kicker"]'),
      title: $('[data-role="title"]'),
      summary: $('[data-role="summary"]'),
      date: $('[data-role="date"]'),
      minutes: $('[data-role="minutes"]'),
      topics: $('[data-role="topics"]'),
      draft: $('[data-role="draft"]'),
      body: $('[data-role="body"]')
    }
  };

  var SKIP_DIRS = /^(\.|node_modules$|_site$)/;
  var state = {
    note: null,      // { name, path, read: () => Promise<File>, live: bool }
    vault: null,     // { notes: {lower: entry}, files: {lower path|basename: [entry]} , count }
    lastModified: 0,
    objectUrls: [],
    generation: 0,
    renderRevision: 0,
    timer: null,
    pasteTimer: null
  };

  // --- Status line -----------------------------------------------------------------
  function setStatus(text, live) {
    els.status.textContent = text;
    els.dot.classList.toggle("is-live", !!live);
  }

  function timeNow() {
    return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  // --- Vault indexing --------------------------------------------------------------
  function entryFromFile(file, path) {
    return { name: file.name, path: path || file.webkitRelativePath || file.name, read: function () { return Promise.resolve(file); }, live: false };
  }

  function entryFromHandle(handle, path) {
    return { name: handle.name, path: path, handle: handle, read: function () { return handle.getFile(); }, live: true };
  }

  async function walkHandle(dir, prefix, out) {
    for await (var pair of dir.entries()) {
      var name = pair[0];
      var handle = pair[1];
      if (SKIP_DIRS.test(name)) continue;
      var path = prefix ? prefix + "/" + name : name;
      if (handle.kind === "directory") await walkHandle(handle, path, out);
      else out.push(entryFromHandle(handle, path));
    }
    return out;
  }

  function walkEntry(entry, out) {
    return new Promise(function (resolve) {
      if (entry.isFile) {
        entry.file(function (file) { out.push(entryFromFile(file, entry.fullPath.replace(/^\//, ""))); resolve(out); }, function () { resolve(out); });
        return;
      }
      if (SKIP_DIRS.test(entry.name) && entry.fullPath !== "/" + entry.name) { resolve(out); return; }
      var reader = entry.createReader();
      var children = [];
      (function readBatch() {
        reader.readEntries(function (batch) {
          if (!batch.length) {
            Promise.all(children.filter(function (c) { return !SKIP_DIRS.test(c.name); }).map(function (c) { return walkEntry(c, out); }))
              .then(function () { resolve(out); });
            return;
          }
          children = children.concat(Array.prototype.slice.call(batch));
          readBatch();
        }, function () { resolve(out); });
      })();
    });
  }

  function isMarkdown(name) {
    return /\.(md|markdown)$/i.test(name);
  }

  async function buildVault(entries, generation) {
    var notes = {};
    var files = {};
    var list = [];
    var mdEntries = entries.filter(function (e) { return isMarkdown(e.name); });
    entries.forEach(function (e) {
      if (isMarkdown(e.name)) return;
      var lowerPath = e.path.toLowerCase();
      var lowerName = e.name.toLowerCase();
      (files[lowerPath] = files[lowerPath] || []).push(e);
      if (lowerName !== lowerPath) (files[lowerName] = files[lowerName] || []).push(e);
    });
    var done = 0;
    for (var i = 0; i < mdEntries.length; i++) {
      if (generation !== state.generation) return null;
      var entry = mdEntries[i];
      var fm = {};
      try {
        var file = await entry.read();
        fm = window.ObsidianRender.splitFrontmatter(await file.text(), window.jsyaml).data || {};
      } catch (e) { /* unreadable: treat as private */ }
      var stem = entry.name.replace(/\.(md|markdown)$/i, "");
      var title = typeof fm.public_title === "string" ? fm.public_title.trim() : "";
      var published = fm.publish === true && fm.public_status === "published" && !!title;
      var slug = published ? window.ObsidianRender.slugify(fm.public_slug || title) : "";
      var record = published
        ? { url: "/blog/" + slug + "/", title: title, published: true, entry: entry, stem: stem }
        : { private: true, published: false, entry: entry, stem: stem, title: stem };
      notes[stem.toLowerCase()] = notes[stem.toLowerCase()] || record;
      if (title) notes[title.toLowerCase()] = notes[title.toLowerCase()] || record;
      list.push(record);
      done += 1;
      if (done % 50 === 0) setStatus("Indexing vault… " + done + " / " + mdEntries.length, false);
    }
    list.sort(function (a, b) {
      if (a.published !== b.published) return a.published ? -1 : 1;
      return a.entry.path.localeCompare(b.entry.path);
    });
    return { notes: notes, files: files, list: list, count: mdEntries.length };
  }

  function showPicker(vault) {
    els.picker.hidden = false;
    renderPickerList("");
    setStatus(vault.count + " notes indexed · " + vault.list.filter(function (n) { return n.published; }).length + " opted in (publish: true)", false);
  }

  function renderPickerList(filter) {
    var q = filter.trim().toLowerCase();
    els.pickerList.innerHTML = "";
    state.vault.list.filter(function (n) {
      return !q || n.entry.path.toLowerCase().indexOf(q) !== -1 || String(n.title).toLowerCase().indexOf(q) !== -1;
    }).slice(0, 300).forEach(function (n) {
      var li = document.createElement("li");
      var button = document.createElement("button");
      button.type = "button";
      button.textContent = n.published ? n.title : n.stem;
      var small = document.createElement("small");
      small.textContent = n.published ? "publish: true" : n.entry.path;
      button.appendChild(small);
      button.addEventListener("click", function () { openNote(n.entry); });
      li.appendChild(button);
      els.pickerList.appendChild(li);
    });
  }

  // --- Opening things ---------------------------------------------------------------
  async function openNote(entry) {
    var generation = ++state.generation;
    state.renderRevision += 1;
    state.note = entry;
    state.lastModified = 0;
    els.paste.hidden = true;
    await refresh(true);
    if (generation !== state.generation) return;
    els.output.hidden = false;
    els.dropzone.hidden = true;
    startWatching();
    els.output.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function openEntries(entries, rootName) {
    var generation = ++state.generation;
    var notes = entries.filter(function (e) { return isMarkdown(e.name); });
    if (!notes.length) { setStatus("No Markdown notes found there.", false); return; }
    if (notes.length === 1 && entries.length <= 1 + 20 && !rootName) {
      var smallVault = entries.length > 1 ? await buildVault(entries, generation) : null;
      if (generation !== state.generation) return;
      state.vault = smallVault;
      openNote(notes[0]);
      return;
    }
    var vault = await buildVault(entries, generation);
    if (generation !== state.generation || !vault) return;
    state.vault = vault;
    showPicker(state.vault);
    if (notes.length === 1) openNote(notes[0]);
  }

  async function pickFile() {
    if (window.showOpenFilePicker) {
      try {
        var handles = await window.showOpenFilePicker({ types: [{ description: "Markdown", accept: { "text/markdown": [".md", ".markdown"] } }] });
        openNote(entryFromHandle(handles[0], handles[0].name));
      } catch (e) { /* cancelled */ }
      return;
    }
    els.fileInput.click();
  }

  async function pickFolder() {
    if (window.showDirectoryPicker) {
      try {
        var dir = await window.showDirectoryPicker({ mode: "read" });
        setStatus("Indexing vault…", false);
        await openEntries(await walkHandle(dir, "", []), dir.name);
      } catch (e) { /* cancelled */ }
      return;
    }
    els.folderInput.click();
  }

  // Drag & drop: files, folders, or a mix. Chromium hands us live handles.
  async function onDrop(event) {
    event.preventDefault();
    document.body.classList.remove("is-dragging");
    var items = Array.prototype.slice.call(event.dataTransfer.items || []);
    var entries = [];
    var rootName = null;
    var handles = await Promise.all(items.map(function (item) {
      return item.getAsFileSystemHandle ? item.getAsFileSystemHandle().catch(function () { return null; }) : Promise.resolve(null);
    }));
    if (handles.length && handles.every(Boolean)) {
      for (var i = 0; i < handles.length; i++) {
        if (handles[i].kind === "directory") { rootName = handles[i].name; await walkHandle(handles[i], handles[i].name, entries); }
        else entries.push(entryFromHandle(handles[i], handles[i].name));
      }
    } else {
      var fsEntries = items.map(function (item) { return item.webkitGetAsEntry && item.webkitGetAsEntry(); }).filter(Boolean);
      if (fsEntries.length) {
        for (var j = 0; j < fsEntries.length; j++) {
          if (fsEntries[j].isDirectory) rootName = fsEntries[j].name;
          await walkEntry(fsEntries[j], entries);
        }
      } else {
        Array.prototype.forEach.call(event.dataTransfer.files || [], function (f) { entries.push(entryFromFile(f)); });
      }
    }
    openEntries(entries, rootName);
  }

  // --- Rendering ---------------------------------------------------------------------
  function exportModeOption() {
    var v = els.exportSelect.value;
    return v === "auto" ? undefined : v === "on";
  }

  function resolver() {
    if (!state.vault) return undefined;
    return function (name) {
      var hit = state.vault.notes[String(name).toLowerCase().replace(/\.md$/, "")];
      return hit || null;
    };
  }

  function findFile(ref) {
    if (!state.vault) return null;
    var key;
    try { key = decodeURIComponent(String(ref)).replace(/^\.?\//, "").toLowerCase(); }
    catch (e) { return null; }
    var hits = state.vault.files[key] || state.vault.files[key.split("/").pop()];
    return hits && hits.length ? hits[0] : null;
  }

  async function prepareAssets(source, revision) {
    state.objectUrls.forEach(function (u) { URL.revokeObjectURL(u); });
    state.objectUrls = [];
    var map = {};
    if (!state.vault) return map;
    var refs = [];
    source.replace(/!\[\[([^\]|#\n]+)/g, function (all, ref) { refs.push(ref.trim()); return all; });
    source.replace(/!\[[^\]]*\]\(([^)\s]+)/g, function (all, ref) { if (!/^[a-z]+:|^\//i.test(ref)) refs.push(ref); return all; });
    for (var i = 0; i < refs.length; i++) {
      if (revision !== state.renderRevision) return null;
      var entry = findFile(refs[i]);
      if (!entry || map[refs[i].toLowerCase()]) continue;
      try {
        var url = URL.createObjectURL(await entry.read());
        if (revision !== state.renderRevision) { URL.revokeObjectURL(url); return null; }
        state.objectUrls.push(url);
        map[refs[i].toLowerCase()] = url;
        map[entry.name.toLowerCase()] = url;
      } catch (e) { /* unreadable attachment */ }
    }
    return map;
  }

  function renderSource(text, info) {
    var revision = ++state.renderRevision;
    return prepareAssets(text, revision).then(function (assets) {
      if (!assets || revision !== state.renderRevision) return null;
      var result = api.render(text, {
        exportMode: exportModeOption(),
        resolveNote: resolver(),
        assetUrl: function (ref) { return assets[String(ref).toLowerCase()] || assets[String(ref).split("/").pop().toLowerCase()] || null; },
        fileName: info.name ? info.name.replace(/\.(md|markdown)$/i, "") : "Untitled",
        lastModified: info.lastModified ? new Date(info.lastModified) : null
      });
      show(result, assets);
      return result;
    });
  }

  function show(result, assets) {
    var a = els.article;
    var meta = result.meta;
    a.kicker.textContent = "Blog" + (meta.section && meta.section !== "notes" ? " / " + String(meta.section).replace(/-/g, " ") : "") + " · preview";
    a.title.textContent = meta.title;
    a.summary.textContent = meta.summary;
    a.summary.hidden = !meta.summary;
    a.date.textContent = meta.date ? meta.date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "No date";
    a.minutes.textContent = meta.minutes + " min read";
    a.topics.textContent = meta.topics.length ? "Filed under " + meta.topics.join(", ") + "." : "";
    a.topics.hidden = !meta.topics.length;
    a.draft.hidden = !meta.draft;

    // Sanitize and map local attachments before inserting anything into the live
    // document, so remote images cannot start a request while being rewritten.
    a.body.innerHTML = privacy.sanitizeHtml(window.DOMPurify, result.html, state.objectUrls, assets);
    if (window.siteEnhance) window.siteEnhance(a.body);
    if (result.flags.math) loadKatex().then(function () { window.siteRenderMath(a.body); });
    if (result.flags.mermaid && window.siteRenderMermaid) window.siteRenderMermaid(a.body);
    showLint(result);
  }

  function showLint(result) {
    var lint = els.lint;
    if (!result.exportMode) {
      lint.hidden = true;
      return;
    }
    lint.hidden = false;
    var fails = result.lint.filter(function (l) { return l.level === "fail"; }).length;
    var warns = result.lint.filter(function (l) { return l.level === "warn"; }).length;
    var summary = lint.querySelector("summary span");
    summary.textContent = fails
      ? "Export check: " + fails + " problem" + (fails > 1 ? "s" : "") + " — the exporter would refuse this note"
      : "Export check: ready" + (warns ? " (" + warns + " thing" + (warns > 1 ? "s" : "") + " will be stripped)" : "");
    var list = lint.querySelector("ul");
    list.innerHTML = "";
    result.lint.forEach(function (item) {
      var li = document.createElement("li");
      li.className = "lint__" + item.level;
      li.textContent = item.text;
      list.appendChild(li);
    });
    if (!result.lint.length) {
      var ok = document.createElement("li");
      ok.className = "lint__ok";
      ok.textContent = "Nothing to strip, nothing refused.";
      list.appendChild(ok);
    }
    lint.open = fails > 0;
  }

  var katexPromise = null;
  function loadKatex() {
    if (window.renderMathInElement) return Promise.resolve();
    if (katexPromise) return katexPromise;
    var base = els.output.getAttribute("data-vendor") || "";
    katexPromise = new Promise(function (resolve) {
      var css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = base + "/katex/katex.min.css";
      document.head.appendChild(css);
      var s1 = document.createElement("script");
      s1.src = base + "/katex/katex.min.js";
      s1.onload = function () {
        var s2 = document.createElement("script");
        s2.src = base + "/katex/auto-render.min.js";
        s2.onload = resolve;
        s2.onerror = resolve;
        document.head.appendChild(s2);
      };
      s1.onerror = resolve;
      document.head.appendChild(s1);
    });
    return katexPromise;
  }

  async function refresh(force) {
    if (!state.note) return;
    var entry = state.note;
    var generation = state.generation;
    try {
      var file = await entry.read();
      if (generation !== state.generation) return;
      if (!force && file.lastModified === state.lastModified) return;
      state.lastModified = file.lastModified;
      var text = await file.text();
      if (generation !== state.generation) return;
      var result = await renderSource(text, { name: entry.name, lastModified: file.lastModified });
      if (!result || generation !== state.generation) return;
      setStatus((entry.live ? "Live · " : "") + entry.path + " · rendered " + timeNow(), entry.live);
    } catch (e) {
      if (generation === state.generation) setStatus("Couldn't read " + entry.name + " (" + e.message + ")", false);
    }
  }

  function startWatching() {
    window.clearInterval(state.timer);
    if (state.note && state.note.live) {
      state.timer = window.setInterval(function () { if (!document.hidden) refresh(false); }, 1000);
    }
  }

  // --- Paste mode ----------------------------------------------------------------------
  function openPaste(text) {
    state.generation += 1;
    window.clearInterval(state.timer);
    state.note = null;
    els.paste.hidden = false;
    els.dropzone.hidden = true;
    els.output.hidden = false;
    if (typeof text === "string") els.pasteInput.value = text;
    els.pasteInput.focus();
    return renderPaste();
  }

  function renderPaste() {
    return renderSource(els.pasteInput.value, { name: "Pasted note" }).then(function (result) {
      if (!result) return;
      setStatus("Pasted text · rendered " + timeNow(), false);
    });
  }

  // Handles are session-only. Remove the old version's saved handle database.
  function clearLegacyHandles() {
    if (!window.indexedDB) return;
    var request = window.indexedDB.deleteDatabase("site-preview");
    request.onblocked = function () { setStatus("Close older preview tabs to clear their saved file access.", false); };
    request.onerror = function () { setStatus("Could not clear old saved file access; clear this site's storage in browser settings.", false); };
  }

  function forget() {
    state.generation += 1;
    state.renderRevision += 1;
    window.clearInterval(state.timer);
    window.clearTimeout(state.pasteTimer);
    state.note = null;
    state.vault = null;
    state.lastModified = 0;
    state.objectUrls.forEach(function (url) { URL.revokeObjectURL(url); });
    state.objectUrls = [];
    els.fileInput.value = "";
    els.folderInput.value = "";
    els.pasteInput.value = "";
    els.pickerFilter.value = "";
    els.pickerList.textContent = "";
    Object.keys(els.article).forEach(function (key) { if (key !== "root") els.article[key].textContent = ""; });
    els.paste.hidden = true;
    els.picker.hidden = true;
    els.output.hidden = true;
    els.dropzone.hidden = false;
    clearLegacyHandles();
    setStatus("No note open · opened files forgotten", false);
  }

  // --- Wiring ---------------------------------------------------------------------------
  document.addEventListener("click", function (event) {
    var action = event.target.closest("[data-action]");
    if (!action) return;
    var name = action.getAttribute("data-action");
    if (name === "open-file") pickFile();
    else if (name === "open-folder") pickFolder();
    else if (name === "paste") openPaste();
    else if (name === "sample") openPaste(document.getElementById("sample-note").textContent.replace(/^\n/, ""));
    else if (name === "forget") forget();
    else if (name === "rescan" && state.vault) pickFolder();
  });

  els.fileInput.addEventListener("change", function () {
    var files = Array.prototype.slice.call(els.fileInput.files || []);
    if (files.length) openEntries(files.map(function (f) { return entryFromFile(f); }), null);
  });

  els.folderInput.addEventListener("change", function () {
    var files = Array.prototype.slice.call(els.folderInput.files || []);
    var entries = files.filter(function (f) { return !/(^|\/)\./.test(f.webkitRelativePath); }).map(function (f) { return entryFromFile(f); });
    setStatus("Indexing vault…", false);
    openEntries(entries, "vault");
  });

  els.pickerFilter.addEventListener("input", function () { renderPickerList(els.pickerFilter.value); });
  els.exportSelect.addEventListener("change", function () {
    if (state.note) refresh(true);
    else if (!els.paste.hidden) renderPaste();
  });
  els.pasteInput.addEventListener("input", function () {
    window.clearTimeout(state.pasteTimer);
    state.pasteTimer = window.setTimeout(renderPaste, 200);
  });

  ["dragenter", "dragover"].forEach(function (type) {
    document.addEventListener(type, function (event) {
      if (event.dataTransfer && Array.prototype.indexOf.call(event.dataTransfer.types || [], "Files") !== -1) {
        event.preventDefault();
        document.body.classList.add("is-dragging");
      }
    });
  });
  document.addEventListener("dragleave", function (event) {
    if (!event.relatedTarget) document.body.classList.remove("is-dragging");
  });
  document.addEventListener("drop", onDrop);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(false); });

  if (!window.showOpenFilePicker) {
    setStatus("Live reload needs Chrome, Edge or Arc — other browsers: re-open the note after saving.", false);
  }
  clearLegacyHandles();

  // Exposed for automated tests (test/e2e) — renders a string as if pasted.
  window.sitePreview = { renderText: function (text) { return openPaste(text); }, forget: forget };
})();
