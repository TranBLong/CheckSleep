(function () {
  var key = "dg-theme";

  function current() {
    return document.documentElement.dataset.theme === "light" ? "light" : "dark";
  }

  function paint(theme) {
    document.querySelectorAll("[data-theme-toggle]").forEach(function (button) {
      var dark = theme === "dark";
      button.setAttribute("aria-pressed", dark ? "true" : "false");
      button.setAttribute("aria-label", dark ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối");
      var label = button.querySelector("[data-theme-label]");
      if (label) label.textContent = dark ? "Tối" : "Sáng";
    });
  }

  function apply(theme, persist) {
    document.documentElement.dataset.theme = theme;
    if (persist) {
      try { localStorage.setItem(key, theme); } catch (error) { /* Bộ nhớ có thể bị trình duyệt chặn. */ }
    }
    paint(theme);
    document.dispatchEvent(new CustomEvent("dg-theme", { detail: theme }));
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest("[data-theme-toggle]");
    if (button) apply(current() === "dark" ? "light" : "dark", true);
  });

  apply(current(), false);
})();
