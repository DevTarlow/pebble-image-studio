(function () {
  try {
    var pref = window.localStorage.getItem("color-scheme");
    if (pref === "light" || pref === "dark") {
      var meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) {
        meta.setAttribute("content", pref);
      }
      document.documentElement.style.backgroundColor =
        pref === "dark" ? "#14171a" : "#f3f5f7";
    }
  } catch (_err) {
    // Storage may be unavailable; fall back to default system color-scheme.
  }
})();
