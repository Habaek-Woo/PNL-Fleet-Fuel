# Decision Log

## Purpose
This is the place to record major decisions, rationale, and follow-up actions for the project.

## Template
### Decision
- 

### Why
- 

### Result
- 

### Follow-up
- 

## Entries

### 2026-12-11 — Repository identity and contributor attribution

**Decision:** Use John Renzo G. Dacer, GitHub account Habaek-Woo, and
`66733005+Habaek-Woo@users.noreply.github.com` for the owner's Git author and committer identity.
Do not add AI author, committer, co-author, contributor, or generated-by credits.

**Why:** The owner requested consistent identity and no AI contributor attribution.

**Follow-up:** Apply [[Repository Ownership]] to future commits and pull requests. Preserve
other human contributors. Keep the repository instructions aligned with this preference.

### 2026-08-24 — No server-side rendering for the dashboard
**Decision:** Keep the dashboard as static HTML + vanilla JS. Do not move to Next.js or any SSR framework.

**Why:** Every byte on the dashboard is behind a login and specific to the signed-in user's role, so a
server has nothing it can render before auth. There is no SEO to win — the app is not public — and no
build step to hook into. SSR would mean porting ~200KB of working DOM code for no measurable gain.

**Result:** Asked and answered on 2026-08-24. The real cause of slow first load was different (see below).

**Follow-up:** If this comes up again, the answer is still no — point at this entry rather than re-deciding.
See [[System Architecture]] for what the frontend actually is.

### 2026-08-24 — What's new changelog moved out of the app bundle
**Decision:** The `UPDATES` array moved from `js/app.js` to `updates.json` at the repo root, fetched the
first time someone opens the Updates panel.

**Why:** 143 entries, ~50KB of prose — a fifth of app.js — was downloaded and parsed on every single
visit, for a panel behind a button most people never open. Nothing reads it before that click.

**Result:** app.js 250KB → 201KB. Commit `d0a380a`. `ops/test-updates-json.mjs` guards the entry shape,
the newest-first ordering, and that the file stays out of both the bundle and the service worker precache.

**Follow-up:** House rule updated — new changelog entries go in `updates.json`, not app.js. See DEVELOPER.md §6.

### OPEN — One database, or keep the OLD → NEW sync?
**Decision:** Not made yet. Recorded here so it stops being invisible.

**Why it matters:** The project currently runs two Supabase projects held together by `sync-from-old.mjs`
on a five-minute Windows scheduled task, plus `sync-check.mjs` for row-level audit and
`ops/old-realtime-webhooks.sql`. That machinery exists for one reason: the boss still enters data on the
old site. `sync-from-old.mjs:3` already names the fix — "one DB, no sync" — but nothing records the
decision or what would retire it.

**Result:** —

**Follow-up:** Decide what has to be true before the old site can be switched off, and write it here.
Until then this stays the largest source of moving parts in the project. See [[Operations Runbook]].
