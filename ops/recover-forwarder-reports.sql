-- Recover only the latest snapshots still retained by the operations forwarder.
-- Applied on 2026-12-11: 7 reports recovered, preserving original message text and arrival times.
-- Run restore-fuel-ingestion-defaults.sql first. This cannot reconstruct the missing two-week history.
-- Re-running skips existing vessel/time slots; existing and manually corrected reports win.
BEGIN;
WITH candidates AS (
  SELECT value AS report,
         (value->>'vessel_id')::uuid AS vessel_id,
         (value->>'report_ts')::timestamptz AS report_ts,
         (value->>'received_at')::timestamptz AS received_at
  FROM public.telegram_forward_routes
  WHERE key LIKE 'report:%'
    AND value->>'raw_text' IS NOT NULL
    AND value->>'source_chat_id' IS NOT NULL
    AND value->>'received_at' IS NOT NULL
    AND value->>'rob' IS NOT NULL
), missing AS (
  SELECT c.* FROM candidates c
  WHERE NOT EXISTS (
    SELECT 1 FROM public.fuel_daily_log f
    WHERE f.vessel_id = c.vessel_id AND f.report_ts = c.report_ts
  )
), evidence AS (
  INSERT INTO public.fuel_msg_raw (chat_id, raw_text, msg_ts, created_at, processed, parsed_by)
  SELECT report->>'source_chat_id', report->>'raw_text', received_at, received_at, false, 'ops-backfill'
  FROM missing
  RETURNING id, chat_id, raw_text, msg_ts
), recovered AS (
  INSERT INTO public.fuel_daily_log (
    vessel_id, log_date, report_ts, created_at, rob, fuel_type, total_cons,
    location, voyage, leg_status, raw_id, unit, parsed_by
  )
  SELECT m.vessel_id, (m.report_ts AT TIME ZONE 'Asia/Manila')::date,
         m.report_ts, m.received_at, (m.report->>'rob')::numeric,
         m.report->>'fuel_type', (m.report->>'total_cons')::numeric,
         m.report->>'location', m.report->>'voyage', m.report->>'leg_status',
         e.id, 'L', 'ops-backfill'
  FROM missing m JOIN evidence e ON e.chat_id = m.report->>'source_chat_id'
    AND e.msg_ts = m.received_at AND e.raw_text = m.report->>'raw_text'
  ON CONFLICT (vessel_id, report_ts) DO NOTHING
  RETURNING raw_id
)
-- Evidence inserted by this statement remains unprocessed until an actual ledger row refers to it.
SELECT count(*) AS recovered_reports FROM recovered;
UPDATE public.fuel_msg_raw r SET processed = true
WHERE r.parsed_by = 'ops-backfill' AND r.processed = false
  AND EXISTS (SELECT 1 FROM public.fuel_daily_log f WHERE f.raw_id = r.id);
COMMIT;
