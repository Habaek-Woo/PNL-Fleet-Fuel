# PNL Fleet Fuel

Repository: [Habaek-Woo/PNL-Fleet-Fuel](https://github.com/Habaek-Woo/PNL-Fleet-Fuel), branch `main`.

Fuel monitoring for the PNL / Phil National Lines fleet. Vessels post a daily fuel and engine
report into a Telegram group; a webhook parses it into Postgres; the dashboard turns it into
consumption, anomalies, charter compliance, and GPS cross-checks.

Static frontend on Vercel, Supabase (Postgres + Deno edge functions) behind it. No build step.

```
Vessels ──Telegram──► telegram-webhook ──► Postgres (fuel_daily_log)
                            │                    ▲
                            └► interpret-report   │  (Claude: status + summary)
                                                  │
Dashboard (Vercel) ──► fuel-portal / charters / fuel-data / tracksolid-gps
Scheduled task (5 min) ──► sync · re-parse stuck reports · stale alarm
```

## Repo layout

| Path | What |
|---|---|
| `index.html` · `js/app.js` · `css/styles.css` | the whole frontend. No bundler, no framework. `app.js` is heavily commented. |
| `updates.json` | the in-app changelog. Fetched on demand, deliberately **not** in the bundle. |
| `supabase/functions/` | the edge functions. In git, but `git push` does **not** deploy them. |
| `supabase/functions/_shared/parser.js` | the report parser. **One** definition, imported by the webhook (Deno) and the re-parser (Node). |
| `ops/*.sql` | one-time data repairs. Each file's header says whether it has already been run. The schema dumps are gitignored. |
| `ops/*.mjs` | the scheduled pipeline plus every test. |
| `docs/` | the end-user manual (PDF + HTML source). |

## Run it

```bash
npx serve -l 5000 .
```

`http://localhost:5000` — over http, not `file://`, or the service worker won't register.
Sign in with a Supabase account; admin comes from `app_metadata.role`, server-side.

## Tests

No package.json, no dependencies — every test is Node builtins and runs standalone.
CI runs all of this on each push ([.github/workflows/test.yml](.github/workflows/test.yml)).

```bash
node ops/parse-raw-to-daily.mjs --selftest   # the parser, and the drift guards
for f in ops/test-*.mjs; do node "$f"; done  # dashboard render, export, speed, webhook wiring
```

The drift guards are the load-bearing part. The parser used to exist twice, kept in step by
`KEEP IN SYNC` comments, and the copies disagreed about what a crew's message said. Now there is
one copy and the selftest fails the build if anything re-declares it — including the date handling,
which lived outside the shared file long enough to file every 0600H report a day early.

## Deploying

Frontend and edge functions deploy **separately**, and a `git push` only does the first one.
Both procedures, the secret locations, and the incident playbook are in
**[DEVELOPER.md](DEVELOPER.md)** — the maintainer runbook. Read it before touching production.

Secrets live in `.env` (gitignored) for local scripts, and in Supabase → Edge Functions → Secrets
for the functions. None are in this repo; `.env.example` lists the names.

## Where to look

| I want to… | Read |
|---|---|
| Deploy, fix an incident, find a secret | [DEVELOPER.md](DEVELOPER.md) |
| Teach someone to use the dashboard | [docs/PNL-Fleet-Fuel-User-Manual.pdf](docs/PNL-Fleet-Fuel-User-Manual.pdf) |
| Know the config keys | `.env.example` |
| See the schema | `ops/migration-schema.sql`, `ops/live-views.sql`, `ops/live-fks.sql` — **not in git**, gitignored as sensitive. Ask the maintainer, or read them off Supabase. |
| See what changed and when | the in-app **Updates** panel, or `git log` |
| See ownership / licence | [LICENSE](LICENSE) |

## Open items

- **`swift-processor`** (deployed, source not in this repo) is the last `pw=` caller. Port it to
  `verifyUser`, then delete `PW` from `js/app.js`.
- **Secret rotation** unfinished: legacy `service_role` JWT, `sbp_` token, TrackSolid credentials.
- **Anthropic billing** — AI interpretation is wired but returns "credit balance too low" unfunded.
- **First load** fetches the entire report history, and ~200KB of CDN JavaScript loads before the
  sign-in screen. Both are known, neither is fixed.
- **Tune the analytics heuristics** — compliance assumes one report per day; fleet-health weights
  are a first guess.

## Licence

See [LICENSE](LICENSE). Built and maintained by John Renzo G. Dacer, IT — Phil National Lines Inc.
