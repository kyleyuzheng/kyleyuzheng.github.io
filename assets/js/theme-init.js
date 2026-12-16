/* Runs before first paint, including on pages with a self-only script CSP. */
(function () {
  var root = document.documentElement;
  root.classList.add("js");
  try {
    var saved = localStorage.getItem("theme-preference");
    if (saved === "light" || saved === "dark") root.setAttribute("data-theme", saved);
  } catch (e) { /* The theme still follows the system when storage is unavailable. */ }
})();
