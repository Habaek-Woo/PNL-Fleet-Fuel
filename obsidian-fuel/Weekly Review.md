# Weekly Review

## Wins
- Re-parsed the ledger: 110 rows moved to the right day, 433 null-fills, 35 reports recovered that
  had never become rows. Converged to 0/0.
- Fixed the 0600H wrong-day bug and moved the PH-day clamp into `_shared/parser.js`, so both
  runtimes file a report under the same date. Drift guard added.
- Changelog out of the bundle: `js/app.js` 250KB → 201KB, a fifth off every page load (`d0a380a`).
- One shared parser landed and CI now runs the drift guards on every push (`29d2a01`, `a15d45a`).

## Problems / blockers
- ~~🐛 **The 0600H report is stored on the wrong day.**~~ Fixed 2026-08-25. `telegram-webhook/index.ts:63` compares the
  crew's PH date against the message's UTC date, so any report sent 00:00–07:59 PH — the daily 0600H
  report — is written back a day. Wrong `log_date`, wrong ROB delta, and a collision with the
  previous day's slot. Same bug was fixed in `ops/parse-raw-to-daily.mjs` months ago; the webhook
  never got it. Reproduction and one-line fix in [[2026-08-25]].
- 🐛 **Litres labelled KL.** Gindara writes `27,075 KL` meaning litres; the parser multiplied by
  1000 and put 16 rows of 3.7M-37M L in the ledger. Parser now refuses a conversion over 1,000,000 L.
  History repaired 2026-08-25 — ledger max ROB is now 54,545 L.
- 🐛 **The collision alarm swallowed its own backlog** — state was saved even when no token meant
  nothing was sent. Fixed; 23 rejected reports now waiting for TG_BOT_TOKEN.
- Still open: the dashboard fetches the entire report history on every load — the multi-second wait
  the loading screen exists to cover.
- Still open: ~200KB gzipped of CDN JavaScript downloads before the sign-in screen appears.

## Decisions made
- No SSR. Reasoning in [[Decision Log]].
- Data that only a button opens does not belong in the main bundle.

## Learnings
- The shared parser killed drift in everything it covers. This bug lived in the ~5 lines *outside*
  it that both runtimes duplicate, which is exactly why the guards never saw it. Date/time
  normalisation belongs in `_shared/parser.js` with the rest of the spec.
- A bug the re-parser silently repairs is a bug nobody reports. Self-healing hid this for months.
- Running the repair found two more bugs than the repair itself fixed. A dry run that gets *read*
  is worth more than the run — the 27M-litre ROB was in the output all along.
- Crews write units they do not mean. The unit label is an input to sanity-check, not to trust.

## Next week
- Confirm the deployed webhook on tomorrow's 0600H batch: dry-run the re-parser, expect `date-move=0`.
- Set TG_BOT_TOKEN — 23 discarded reports are queued behind it and nobody has been told.
- Decide the one-database question in [[Decision Log]] — largest open item in the project.
