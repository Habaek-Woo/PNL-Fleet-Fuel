# PNL Fleet Fuel — Developer Runbook

**For whoever maintains this while John Renzo G. Dacer is unavailable.**
Read `README.md` first for the architecture. This file is the *operations* guide:
how to deploy, where the secrets are, and how to fix the things that break.

- **Developer:** John Renzo G. Dacer — IT, Phil National Lines Inc — https://github.com/Habaek-Woo
- **Live site:** https://pnl-fleet-fuel.vercel.app
- **Repo:** https://github.com/Habaek-Woo/PNL-Fleet-Fuel — branch **`main`**
- **Backend:** Supabase project **`strnxevodpylqjpbpwsw`**

---

## 1. The 30-second mental model

```
Vessels → Telegram group → telegram-webhook (parse) → Postgres (fuel_daily_log)
                                     │
                                     └→ interpret-report (Claude AI: status/summary)
Dashboard (Vercel static site) → fuel-portal / charters / fuel-data / tracksolid-gps → Postgres
Windows Task "PNL-fuel-sync" (every 5 min) → sync old data + re-parse stuck reports + stale alarm
```

Two moving parts deploy **separately**:
1. **Frontend** (`index.html`, `js/`, `css/`) → Vercel, via `git push`.
2. **Edge functions** (`supabase/functions/*`) → Supabase, via the CLI. These **are** in git, but a `git push` does not deploy them — you must run the deploy command yourself.

---

## 2. How to deploy

### Frontend (the dashboard)
```bash
git add <files>
git commit -m "…"
git push origin main
```
For frontend auto-deployments, connect Vercel to `Habaek-Woo/PNL-Fleet-Fuel` and select `main`.
Changing the Git remote does not update Vercel's repository connection. Watch builds at
vercel.com → project → Deployments.
After it goes green, **hard-refresh** the site (Ctrl+Shift+R) — it's a PWA and the service worker
(`sw.js`) caches the old files.

### Edge functions (the bot, AI, data APIs)
Changing anything in `supabase/functions/*` needs a **manual deploy** — a `git push` does nothing for these.

**Use the CLI.** No install needed — `npx` fetches it, and `--project-ref` replaces `link`:
```bash
npx supabase login                                                    # once per machine
npx supabase functions deploy telegram-webhook --project-ref strnxevodpylqjpbpwsw
```
Run it from the repo root. It uploads the function **and** anything it imports (`_shared/auth.ts`),
which is the part that makes it safe. `WARNING: Docker is not running` is expected and harmless.

Useful with the same `--project-ref`: `functions list` (slugs, versions, last deploy),
`functions download <slug>` (read back what is actually live), `secrets list` (names + digests).

**Do not paste into the dashboard.** It cannot carry `_shared/auth.ts`, and a paste once introduced
invisible Unicode into a regex that took hours to find. → https://supabase.com/dashboard/project/strnxevodpylqjpbpwsw/functions
is for reading logs and invocation counts, not for editing code.

Functions: `fuel-portal` (dashboard read) · `fuel-prices` · `charters` · `fuel-data` (soundings) ·
`interpret-report` (AI) · `telegram-webhook` (ingest) · `tracksolid-gps` (GPS).

---

## 3. Where the secrets live

**Nothing sensitive is in the repo.** Two places:

- **Edge-function secrets** → Supabase → Edge Functions → **Secrets**:
  `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, `TG_WEBHOOK_SECRET`, `TRACKSOLID_*`,
  and two optional ones for the bot:
  - `TG_BOT_TOKEN` — from BotFather. **Unset means the bot never replies**: `/discharge` returns
    nothing and no crew acknowledgement is sent, silently, because `reply()` is a no-op without it.
  - `TG_TEST_GROUP_ID` — a private group to test ingestion in. Messages from it are parsed and
    answered exactly as the live group's are, but **nothing is written** to any table. Unset = no test
    group. Get the id by adding the bot and reading `chat.id` from the function logs.
- **Local scripts** (`sync-from-old.mjs`, `ops/*`) → a local **`.env`** (gitignored).
  `.env.example` lists every key.

Deploying code never touches secrets — you only edit these when a key rotates.

> **Never delete or rename a `SUPABASE_*` secret.** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
> `SUPABASE_ANON_KEY` and friends are injected by the platform and read at **module scope** by all
> eight functions, so a missing one throws before any request is handled. Every function 500s at
> once, which reads exactly like a code bug and sent us hunting through the wrong files for several
> rounds. They are safe to leave alone even when rotating your own keys — rotate `TG_*`,
> `ANTHROPIC_API_KEY` and `TRACKSOLID_*` freely, and leave the `SUPABASE_*` block untouched.
> `npx supabase secrets list --project-ref strnxevodpylqjpbpwsw` shows names and digests (never
> values) if you need to confirm one is still there.

---

## 4. Current ingestion and the legacy recovery task

As checked on **2026-12-11**, Telegram calls **`rapid-service`**, the Operations forwarder.
Its source is now tracked in `supabase/functions/rapid-service/index.ts`; it imports the shared
parser. The older `telegram-webhook` accepts only the former single reporting group and is not
the active Telegram endpoint. Deploying that older function will not repair current ingestion.

The repair connects `rapid-service` to `fuel_msg_raw` and `fuel_daily_log` before it
forwards evidence. Database failures return 503 for Telegram retry. Existing vessel/time slots
are never overwritten, and conflicting raw messages remain flagged for review.

Applied on **2026-12-11**: schema defaults restored, **`rapid-service` version 5** deployed,
and **7 retained reports** recovered with their original arrival times and raw evidence.
The dashboard view exposes all seven; Telegram's endpoint is unchanged. A fresh report arriving
after deployment is still needed to confirm the live ingestion path end to end.

Repair commands (recovery skips existing vessel/time slots):

```powershell
supabase.cmd db query --linked --project-ref strnxevodpylqjpbpwsw --file ops/restore-fuel-ingestion-defaults.sql
supabase.cmd functions deploy rapid-service --project-ref strnxevodpylqjpbpwsw --no-verify-jwt
supabase.cmd db query --linked --project-ref strnxevodpylqjpbpwsw --file ops/recover-forwarder-reports.sql
```

The SQL restores the missing raw-message ID sequence and arrival-time defaults. Recovery imports
only retained snapshots with original text and arrival times; it cannot recreate all reports since
November 27. Test the handler offline with `node ops/test-forwarder.mjs`. Do not replace Telegram's
webhook registration or its `TG_OPS_WEBHOOK_SECRET` with the legacy webhook secret.

### Legacy Windows task

A **Windows Task Scheduler** job `PNL-fuel-sync` runs **every 5 min** on the office machine and does
three things in order:
1. `sync-from-old.mjs` — pulls rows from the OLD Supabase into the new one.
2. `ops/parse-raw-to-daily.mjs --commit` — turns any un-parsed `fuel_msg_raw` into `fuel_daily_log` rows.
3. `ops/stale-alert.mjs` — raises the "fleet silent" alarm.

This task was absent on the inspected computer on 2026-12-11. Healthy live ingestion writes parsed
reports directly, so a missing Windows task alone does not explain a fleet-wide reporting stop.
It removes the legacy recovery and alarm jobs. The operations forwarder's summary and silence jobs
run separately in Supabase Cron and do not populate the fuel dashboard tables.

---

## 5. Common incidents → fixes

| Symptom | Likely cause | Fix |
|---|---|---|
| Red dot + "No new reports fleet-wide in Xh" banner | Pipeline stalled (office PC off, or parser erroring) | Check the `PNL-fuel-sync` task ran. Run `node ops/parse-raw-to-daily.mjs --commit` manually. |
| A vessel's report parsed wrong (time/ROB/vessel) | Crew wrote it in an unusual format | Parser is `supabase/functions/_shared/parser.js` — **one** definition, used by both the live bot and the re-parse script. Add a case to the selftest first (`node ops/parse-raw-to-daily.mjs --selftest`), fix the regex, **redeploy telegram-webhook** (§2), then `node ops/parse-raw-to-daily.mjs --commit` to re-parse. Do not copy parser code into the webhook — the selftest fails if you do. |
| AI summary says "credit balance too low" | Anthropic account unfunded | Add credits at console.anthropic.com; key is `ANTHROPIC_API_KEY` in Supabase Secrets. |
| Dashboard change pushed but users don't see it | Vercel not built yet, or PWA cache | Wait for green build, then hard-refresh (Ctrl+Shift+R). |
| GPS map empty / "GPS feed unavailable" | TrackSolid creds expired | Update `TRACKSOLID_*` in Supabase Secrets; redeploy `tracksolid-gps`. |
| Login broken for everyone | Supabase Auth issue | Check Supabase → Authentication; confirm the project isn't paused. |

---

## 6. Routine tasks

**Add a "What's new" changelog entry** (do this for every user-facing change — house rule):
add a line to **`updates.json`** (repo root). Newest entry goes **first** (renders top of the list),
one JSON object per line so adding one stays a one-line diff. Shape:
```json
{"date":"2026-07-16","t":"fix|up|new","title":"Short title","roles":["all|admin|ops|cadet"],"note":"Plain-English what & why."}
```
`node ops/test-updates-json.mjs` checks the shape, the ordering and that the file stays out of the
app bundle — it is fetched only when someone opens the Updates panel, not on every page load.

**Roles:** `admin` sees everything incl. peso prices; `ops` and `cadet` never see prices (enforced
server-side *and* client-side). Admin is granted via `app_metadata.role = 'admin'` in Supabase — there
is no shared password.

---

## 7. Known TODO / watch-outs (from README)

- `swift-processor` (GPS, deployed but **source not in this repo**) still uses the old `pw=` gate — the
  last thing to migrate to JWT auth.
- Secret rotation not fully done: legacy `service_role` JWT, TrackSolid creds, Anthropic key.
- `README.md` mentions a Netlify drag-deploy — that's the **legacy** path. The live host is **Vercel**
  (git-push, above). Don't follow the Netlify section unless you're deliberately moving hosts.

---

## 8. If you're truly stuck

- Architecture & history: `README.md`.
- The parser has a self-check: `node ops/parse-raw-to-daily.mjs` (dry run, no `--commit`).
- IT Staff Contact: John Renzo G. Dacer — IT, Phil National Lines Inc.
