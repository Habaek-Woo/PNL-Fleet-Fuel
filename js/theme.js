// Animated black/white theme flip using the View Transitions API.
// Wraps the global theme setters defined in app.js (setTheme / toggleTheme) so the Light/Dark
// segmented control plays a circular mask wipe (CSS in css/styles.css). Where the browser lacks
// startViewTransition (older Safari/Firefox), the theme still switches — just instantly.
// Must load AFTER app.js; both are `defer`, so document order guarantees it.
(function () {
  function animate(fn) {
    return function () {
      if (!document.startViewTransition) return fn.apply(this, arguments);
      var self = this, args = arguments;
      document.startViewTransition(function () { fn.apply(self, args); });
    };
  }
  if (typeof window.setTheme === "function") window.setTheme = animate(window.setTheme);
  if (typeof window.toggleTheme === "function") window.toggleTheme = animate(window.toggleTheme);
})();
