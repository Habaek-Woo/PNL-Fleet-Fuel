-- Phase 3: the six discharging points ops asked for.
-- Run once in the Supabase SQL editor: https://supabase.com/dashboard/project/strnxevodpylqjpbpwsw/sql
-- Run this BEFORE deploying telegram-webhook, or the insert will 400 on unknown columns.
--
-- The six map 1:1 to the list from ops:
--   cargo pump & engine used            -> dis_pump_used
--   cargo pump fuel used                -> dis_pump_fuel
--   pump & engine spare, last used      -> dis_spare_last
--   in-transit figures before discharge -> dis_rob_before
--   manifold pressure                   -> dis_manifold
--   discharge rate                      -> dis_rate
--
-- ponytail: all TEXT, stored exactly as the crew wrote it. "4.5 BAR" and "350 M3/HR" carry units the
-- crews are not consistent about, and a wrong unit guess silently corrupts a figure that is a
-- contract matter. Nothing charts these yet, so a number buys nothing today. When something needs to
-- compare a rate against an FN figure, add numeric columns and backfill them from these strings —
-- that direction is safe; guessing units on the way in is not.

ALTER TABLE public.fuel_daily_log
  ADD COLUMN IF NOT EXISTS dis_pump_used  text,
  ADD COLUMN IF NOT EXISTS dis_pump_fuel  text,
  ADD COLUMN IF NOT EXISTS dis_spare_last text,
  ADD COLUMN IF NOT EXISTS dis_rob_before text,
  ADD COLUMN IF NOT EXISTS dis_manifold   text,
  ADD COLUMN IF NOT EXISTS dis_rate       text;

-- The dashboard reads vw_fuel_rows, not the table, and the view lists its columns explicitly — so
-- new columns are invisible until the view carries them. Verbatim copy of the definition in
-- live-setup.sql with the six appended; appending at the end is what CREATE OR REPLACE allows.
CREATE OR REPLACE VIEW public.vw_fuel_rows AS
 SELECT v.name AS vessel,
    v.company,
    COALESCE(( SELECT p.price FROM fuel_prices p
          WHERE p.fuel_type = 'FO'::text AND p.effective_from <= f.report_ts::date
          ORDER BY p.effective_from DESC LIMIT 1), fc.fuel_price, 0::numeric) AS price,
    f.report_ts, f.leg_status, 'FO'::text AS fuel_type, f.rob, f.total_cons,
    f.me_hours, f.aux_hours, f.pump_hours, f.location,
    COALESCE(( SELECT cp.status FROM charter_periods cp
          WHERE cp.vessel_id = f.vessel_id AND cp.start_date <= f.report_ts::date AND (cp.end_date IS NULL OR cp.end_date >= f.report_ts::date)
          ORDER BY cp.start_date DESC LIMIT 1),
        CASE
            WHEN f.ai_status = 'drydock'::text OR f.location ~* '(ship\s?yard|dry\s?dock|drydock)'::text THEN 'drydock'::text
            WHEN f.ai_status = ANY (ARRAY['sailing'::text, 'maneuvering'::text, 'loading'::text, 'discharging'::text]) THEN 'on_hire'::text
            WHEN f.leg_status = ANY (ARRAY['discharging'::text, 'loading'::text]) THEN 'on_hire'::text
            WHEN f.location ~* '(navotas|naic|cavite)'::text AND COALESCE(f.leg_status, ''::text) <> 'sea'::text AND f.location !~* '(bound|underway|proceed|approach|en ?route|sail|depart|aweigh|weighing| to )'::text THEN 'off_hire'::text
            ELSE ( SELECT s.hire_status FROM vessel_status_log s
              WHERE s.vessel_id = f.vessel_id AND s.status_date <= f.report_ts::date
              ORDER BY s.status_date DESC LIMIT 1)
        END) AS hire_status,
    COALESCE(( SELECT cp.charter_type FROM charter_periods cp
          WHERE cp.vessel_id = f.vessel_id AND cp.start_date <= f.report_ts::date AND (cp.end_date IS NULL OR cp.end_date >= f.report_ts::date)
          ORDER BY cp.start_date DESC LIMIT 1), ( SELECT s.charter_type FROM vessel_status_log s
          WHERE s.vessel_id = f.vessel_id AND s.status_date <= f.report_ts::date
          ORDER BY s.status_date DESC LIMIT 1)) AS charter_type,
    f.parsed_by, f.created_at, f.voyage, f.reported_by, f.corrected_by, f.id,
    mr.raw_text, mr.sender AS raw_sender,
    f.ai_status, f.ai_me_running, f.ai_me_justified, f.ai_concern, f.ai_summary, f.ai_confidence,
    ( SELECT cp.charterer FROM charter_periods cp
          WHERE cp.vessel_id = f.vessel_id AND cp.start_date <= f.report_ts::date AND (cp.end_date IS NULL OR cp.end_date >= f.report_ts::date)
          ORDER BY cp.start_date DESC LIMIT 1) AS charterer,
    f.corrected_at, f.handled_note, f.me_fc, f.ae_fc, f.pump_fc,
    f.dis_pump_used, f.dis_spare_last, f.dis_rob_before, f.dis_manifold, f.dis_rate,
    -- dis_pump_fuel is LAST, not next to dis_pump_used where it belongs by meaning. CREATE OR REPLACE
    -- VIEW matches columns by POSITION: inserting it at slot 4 reads as renaming dis_spare_last and
    -- fails with 42P16. New view columns only ever go on the end.
    f.dis_pump_fuel
   FROM fuel_daily_log f
     JOIN vessels v ON v.id = f.vessel_id
     LEFT JOIN fin_config fc ON fc.company = v.company
     LEFT JOIN fuel_msg_raw mr ON mr.id = f.raw_id
  WHERE f.rob IS NOT NULL
  ORDER BY v.name, f.report_ts;

-- Verify. ONE query, not two: the SQL editor only shows the LAST statement's result, so a script
-- whose ALTER succeeded and whose CREATE OR REPLACE VIEW did not looks identical to a clean run.
-- That half-applied state is the failure this check exists for — the columns exist, the dashboard
-- silently never sees them. Expect TWO rows, both with dis_cols = 6 and identical names.
SELECT table_name, count(*) AS dis_cols, string_agg(column_name, ', ' ORDER BY column_name) AS names
FROM information_schema.columns
WHERE table_schema='public' AND table_name IN ('fuel_daily_log','vw_fuel_rows')
  AND column_name LIKE 'dis\_%'
GROUP BY table_name ORDER BY table_name;

-- ============================================================================================
-- THE CREW TEMPLATE. These labels are the parser's contract. There is no longer a copy to keep in
-- sync: DIS_FORM and DIS_FIELDS both live in supabase/functions/_shared/parser.js, and the selftest
-- re-parses DIS_FORM through discharge(), so a label that drifts fails the build. This block is what
-- Phase 4 pins in each vessel's Telegram group, and /discharge hands out the same thing.
--
-- CARGO PUMP FUEL USED is written in FC notation on purpose ("CPE1 FC = 599 L"): it is the figure
-- FS-2 was missing when 599 L showed as unexplained loss. It is stored for the dashboard and NOT
-- summed into total_cons — the FUEL CONSUMPTION section owns burn, and counting both would double it.
--
--   DISCHARGING REPORT
--   CARGO PUMP & ENGINE USED:        CP#1 / A/E#2
--   CARGO PUMP FUEL USED:            CPE1 FC = 599 L
--   SPARE PUMP & ENGINE LAST USED:   CP#2 / A/E#1 - 05 AUG 2026
--   ROB BEFORE DISCHARGING:          FO 24,414 L
--   MANIFOLD PRESSURE:               4.5 BAR
--   DISCHARGE RATE:                  350 M3/HR
--
-- A label with nothing after it is read as "not stated" and stored NULL — never a blank string, so
-- an unanswered point stays visibly unanswered instead of looking like it was reported empty.
-- ============================================================================================
