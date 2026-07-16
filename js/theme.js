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
      var vt = document.startViewTransition(function () { fn.apply(self, args); });
      // A skipped transition (rapid re-toggle, reduced-motion, or another transition starting) rejects
      // ready/finished with AbortError. The theme still switched — swallow it so it isn't an uncaught
      // promise rejection in the console.
      if (vt) { if (vt.ready) vt.ready.catch(function () {}); if (vt.finished) vt.finished.catch(function () {}); }
    };
  }
  if (typeof window.setTheme === "function") window.setTheme = animate(window.setTheme);
  if (typeof window.toggleTheme === "function") window.toggleTheme = animate(window.toggleTheme);

  // Developer signature — hidden from the page, visible only in the browser console (DevTools).
  // The PNL logo renders via the console's CSS background trick (Chromium/Edge; harmless no-op elsewhere).
  try {
    // Logo inlined as a small (~3KB) data URI: Chrome's console paints background images only from data:
    // URIs, not URLs (a plain /asset URL showed a blank white box). Box sized by padding; size matches.
    var logo = "data:image/webp;base64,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";
    console.log("%c ", "font-size:1px;padding:31px 44px;background:#fff url(" + logo + ") center/88px 62px no-repeat;border-radius:6px");
    console.log("%cPNL Fleet Fuel", "font:700 15px Inter,sans-serif;color:#5b93d6");
      console.log("%cBuilt by John Renzo G. Dacer — IT PNL", "color:#8a8f98");
  console.log("https://github.com/Habaek-Woo");
    
  } catch (e) {}
})();
