# System Architecture

## High-level flow

```text
Vessel / crew sends report
        ↓
Telegram group
        ↓
telegram-webhook
        ↓
parser + normalization
        ↓
Postgres tables and views
        ↓
fuel-portal + dashboard UI
        ↓
operators and admins review insights
```

## Main components
### Frontend
- dashboard served from the repo root
- built from static assets and JavaScript
- focuses on reporting, compliance, vessel health, and anomalies

### Backend
- Supabase powers database storage and server-side functions
- Edge functions are the main API surface for report and dashboard access

### Data pipeline
- raw Telegram messages are ingested
- parser converts raw messages to structured daily-log records
- AI interpretation adds summary and status output

### Monitoring and operations
- stale checks flag silent fleets
- scheduled sync tasks keep data fresh
- operational tasks help repair drift and stale data

## Key files to reference
- [README.md](../README.md)
- [DEVELOPER.md](../DEVELOPER.md)
- [ops/parse-raw-to-daily.mjs](../ops/parse-raw-to-daily.mjs)
- [supabase/functions/telegram-webhook/index.ts](../supabase/functions/telegram-webhook/index.ts)
- [supabase/functions/interpret-report/index.ts](../supabase/functions/interpret-report/index.ts)

## Design principle
This project should be readable by both engineers and operations staff. Notes should explain not only what exists, but why it exists.
