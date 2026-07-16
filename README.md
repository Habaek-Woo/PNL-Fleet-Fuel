# PNL Fleet Fuel

Fuel-monitoring dashboard for PNL / Phil National Lines. Vessels send daily fuel/engine
reports to a Telegram group → a webhook parses them → an AI pass judges each report →
the dashboard surfaces consumption, idle/off-hire burn, anomalies, and GPS cross-checks.

## Documentation — where to look

| I want to… | Read |
|---|---|
| Understand the whole system | this **README** (below) |
| Deploy, fix an incident, find secrets | **[DEVELOPER.md](DEVELOPER.md)** — the maintainer runbook |
| Teach a staff member to use the dashboard | **[docs/PNL-Fleet-Fuel-User-Manual.pdf](docs/PNL-Fleet-Fuel-User-Manual.pdf)** (source: `docs/user-manual.html`) |
| Know the config keys | **`.env.example`** |
| See the licence / ownership | **[LICENSE](LICENSE)** |
| See the database schema | `ops/migration-schema.sql` (tables), `ops/live-views.sql` (views), `ops/live-fks.sql` (keys) |
| Read the frontend logic | `js/app.js` — heavily commented; `js/theme.js` (theme animation) |
| Read the ingest/AI logic | `supabase/functions/telegram-webhook/` (parse) · `interpret-report/` (AI) |
| See what changed & when | the in-app **Updates** panel (the `UPDATES` array in `js/app.js`) |

## Stack

- **Frontend** — static `index.html` + `js/app.js` + `css/styles.css` (no build step). Chart.js + Leaflet via CDN. Installable PWA (`manifest.webmanifest` + `sw.js`).
- **Backend** — Supabase project `strnxevodpylqjpbpwsw`: Postgres tables + views, and Edge Functions (Deno). The frontend calls the functions with a `pw` (and admin `k`) query param; functions use the service-role key server-side.
- **Ingest** — `telegram-webhook` function parses group messages into `fuel_msg_raw` + `fuel_daily_log`, then calls `interpret-report` (Claude Haiku) for AI status/summary.

### Edge functions (deployed on Supabase, not in this repo)
`fuel-portal` (read, drives the dashboard) · `fuel-prices` · `charters` · `fuel-data` (soundings) ·
`interpret-report` (AI + rule book) · `telegram-webhook` (ingest) · `tracksolid-gps` (GPS proxy).

## What was added (this work)

- **Migrated everything off the old Supabase project onto the new one** — schema, ~1.3k fuel rows, all `vw_*` views, foreign keys, and all 7 edge functions; repointed the Telegram webhook; verified read+write parity. Old project retired.
- **Analytics panels** — 🔁 Repeat offenders, ⛽ Fuel per voyage (GPS distance → L/nm), 📡 Reporting compliance, 📈 Vessel anomaly trend, 🎯 Fleet health, ✏️ Edit monitor.
- **Login / accounts** — Create account (Supabase Auth + password strength meter & live rules), change password, forgot-password & resend-confirmation (inline), "stay logged in", show/hide password (eye icon), admin login.
- **UX** — light/dark theme (animated sun/moon), PNL logo + favicon, footer (`v 0.001`), loading state on submit, mobile cockpit nav.
- **Correctness/perf** — date-weighted fuel cost (price effective on each report's date), debounce/throttle on hot handlers, single-poll refresh, deferred CDN scripts.
- **Profile photos** — upload from the user badge (drag/drop, cover-cropped to 128px); stored in `user_metadata` + shown beside charter edits.
- **Charter audit** — every charter period records who last edited it (name + photo + timestamp), shown in a "Last edit" column. Deleted charters no longer resurrect (dropped `charter_periods` from the OLD→NEW sync).
- **Role visibility** — peso prices/values hidden from operations & cadet (server + screen); role-gated ✨ Updates changelog (cadet/ops see their own, admin sees all); cadet Fleet-status & Reporting-compliance paginate 5/page.
- **Icon perf** — tab icons are 2 KB transparent PNG posters (was **9.2 MB** of animated gifs loaded on every device); the gif is fetched only on hover, so phones/tablets never download it.
- **Data-pipeline resilience** — the raw→report parse step could silently stop (it did: a dropped `id` default made every `fuel_daily_log` insert fail, freezing the dashboard for 19 days while reports kept arriving as raw). Fixes: restored the `id` default; a scheduled parser (`ops/parse-raw-to-daily.mjs`, ports the webhook parser, idempotent) converts any un-parsed `fuel_msg_raw` into reports every 5 min; a **stale alarm** shows a loud banner + red dot (and optionally pushes to Telegram via `ops/stale-alert.mjs`) when the fleet goes silent >18h, so a stall is seen in hours, not weeks.

## Run locally

```bash
npx serve -l 5000 .
```
Open http://localhost:5000 (http, not file:// — PWA/service-worker needs it).
Log in with your Supabase account (email + password). Admin is granted server-side via
`app_metadata.role = 'admin'` — there is no shared password any more.

## Config

Secrets live in `.env` (gitignored; see `.env.example`). Edge-function secrets
(`SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, TrackSolid creds, webhook secret)
are set in Supabase → Edge Functions → Secrets, **not** in this repo.

**Scheduled task** — a Windows Task (`PNL-fuel-sync`, every 5 min) runs three steps in order:
`sync-from-old.mjs` (OLD→NEW row sync) → `ops/parse-raw-to-daily.mjs --commit` (raw→report parse) →
`ops/stale-alert.mjs` (freshness alarm). Optional `TG_BOT_TOKEN` in `.env` activates the Telegram
push; without it the alarm is banner-only. Tuning knobs: `STALE_H` (default 18h), `RESEND_H` (6h).

> **Deploy is a full-folder drag to Netlify** (repo not linked), which ignores `.gitignore` and
> uploads `.env`. `netlify.toml` force-404s `.env`, `ops/*`, `supabase/*`, `old-db-backup/*`,
> `.claude/*` and the root `.mjs` — keep it in the drop. Any new root-level secret file needs its
> own redirect line (Netlify splats only match trailing path segments).

## Next / TODO

- [x] **Real auth** — the shared `pw`/`k` gate is gone; every function in this repo validates a Supabase user JWT.
- [ ] **GPS function** — `swift-processor` (deployed, source not in this repo) is the last `pw=` caller. Port it to `verifyUser`, then delete `PW` from `js/app.js`.
- [ ] **Move function secrets to env** — `telegram-webhook` SECRET, TrackSolid creds → `Deno.env.get()` + Supabase Secrets.
- [ ] **Finish secret rotation** — legacy `service_role` JWT, `sbp_` access token, TrackSolid app-secret + user password, Anthropic key.
- [ ] **Add Anthropic billing credits** — AI interpretation is wired but returns "credit balance too low" until funded.
- [ ] Migrate to Tailwind build step (currently plain CSS) — optional.
- [ ] Tune the new analytics heuristics (compliance assumes 1 report/day; fleet-health weights).
- [ ] Clean up orphan function slugs (`hyper-processor`, `quick-service`, `smooth-endpoint`).
