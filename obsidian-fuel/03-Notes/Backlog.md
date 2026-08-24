# Backlog

## Current priorities
- Finish secure auth migration
- Review GPS function migration
- Clean up remaining secrets and key rotation
- Add additional operational notes for repeated issues
- Keep README and runbook synchronized

## Cleanup found in the 2026-08-24 review
Nothing here is broken — this is dead weight, safe to leave until the file is being touched anyway.
Biggest item (the 50KB changelog) is already done, see [[Decision Log]].

- `js/app.js` L64,91,96,879,1144 — five local `esc` closures shadow the global `esc()` at L31, each a
  weaker subset of it. Not a live XSS (checked: the untrusted bot/Telegram path uses the global one),
  but a drift hazard the day someone adds an attribute-context use under the wrong local copy. -5 lines.
- `js/app.js` L900,990,1143,1278,1351 — the same `var doing={sea:…,standby:…}` label map five times.
  One module-level `const DOING`. -4 lines.
- `js/app.js` ~L1286,L1292 — fleet-row preamble (`hs/hc/mv/voy`) computed twice, once per branch of the
  mobile/desktop `if`. Compute once above it. -6 lines.
- `js/app.js` ~L1329,L1349 — `var D=` date formatter defined twice, 20 lines apart. Hoist one. -1 line.
- `ops/*.sql` — 16 files, 11 headed "run this once" and already applied. Git history keeps them.
- `docs/PNL-Fleet-Fuel-User-Manual.pdf` — 196KB of generated output of `user-manual.html`. Keep the source.
- This vault: Project Overview and System Architecture restate README.md and DEVELOPER.md. Link them
  instead — [[Recommended Flow]] already says this vault should not duplicate the codebase.

## Ideas
- Better monthly review summaries
- Improve vessel anomaly explanations
- Capture root cause notes for recurring parser issues
- Create decision log for architecture changes
