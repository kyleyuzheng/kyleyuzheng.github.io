/* Private previews use only files explicitly opened in this browser tab. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SitePreviewPrivacy = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function isLoopback(hostname) {
    return ["localhost", "127.0.0.1", "::1", "[::1]"].indexOf(String(hostname).toLowerCase()) !== -1;
  }

  // Even same-origin note URLs could put private text in a server's access log.
  // Only in-document links and object URLs created from opened files survive.
  function allowedLink(value, objectUrls) {
    return /^#/.test(value) || objectUrls.indexOf(value) !== -1;
  }

  function sanitizeHtml(purify, html, objectUrls, assets) {
    var localFiles = objectUrls || [];
    purify.addHook("uponSanitizeAttribute", function (node, data) {
      var name = data.attrName.toLowerCase();
      if (["src", "poster", "background"].indexOf(name) !== -1) {
        var ref = data.attrValue;
        try { ref = decodeURIComponent(ref).toLowerCase(); } catch (e) { /* invalid URI: not a local file */ }
        var replacement = assets && (assets[ref] || assets[ref.split("/").pop()]);
        if (replacement && localFiles.indexOf(replacement) !== -1) data.attrValue = replacement;
        data.keepAttr = localFiles.indexOf(data.attrValue) !== -1;
      } else if (name === "href" || name === "xlink:href") {
        data.keepAttr = node.nodeName.toLowerCase() === "a" && allowedLink(data.attrValue, localFiles);
      }
    });
    try {
      return purify.sanitize(html, {
        USE_PROFILES: { html: true },
        ADD_ATTR: ["open", "loading"],
        FORBID_TAGS: ["style", "link", "meta", "base", "iframe", "object", "embed", "form", "script"],
        FORBID_ATTR: ["style", "srcset", "srcdoc", "ping", "action", "formaction", "target"],
        ALLOWED_URI_REGEXP: /^(?:#|blob:)/i
      });
    } finally {
      purify.removeHook("uponSanitizeAttribute");
    }
  }

  return { isLoopback: isLoopback, allowedLink: allowedLink, sanitizeHtml: sanitizeHtml };
});
