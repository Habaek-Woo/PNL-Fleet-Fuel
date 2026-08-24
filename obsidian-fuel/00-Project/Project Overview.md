# Project Overview

## Mission
PNL Fleet Fuel is a fleet monitoring dashboard that helps track fuel consumption, reporting compliance, anomalies, and vessel performance.

## Stack
- Frontend: static HTML, JavaScript, CSS
- Backend: Supabase Postgres + Edge Functions
- Ingest: Telegram webhook + parser
- AI: Claude-based interpretation for reports
- Hosting: Vercel for dashboard

## Primary sources of truth
- Project repo: [README.md](../README.md)
- Operations guide: [DEVELOPER.md](../DEVELOPER.md)
- App logic: [js/app.js](../js/app.js)
- Edge functions: [supabase/functions](../supabase/functions)

## Important business context
- Vessels send daily fuel and engine reports through Telegram.
- Reports are parsed and stored in Postgres.
- AI checks each report and summarizes the vessel status.
- The dashboard surfaces trends, anomalies, and compliance.

## Known priorities
- Keep the data pipeline reliable.
- Preserve auditability and incident notes.
- Keep deployment and secrets documentation current.
- Maintain a simple operational runbook for staff handoff.

## Notes
Use this note as the top-level summary. Link more specific notes here as the project grows.
