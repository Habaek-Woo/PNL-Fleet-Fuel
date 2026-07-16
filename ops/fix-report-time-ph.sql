-- Report TIME was 8 hours ahead (a "1230H" report showed as 8:30 PM instead of 12:30 PM).
-- Cause: report_ts stored the crew's Philippine local clock reading labeled as UTC
-- (12:30 -> 2026-..T12:30:00+00:00), and the dashboard then added +8 for PH display.
-- Fix: shift every report_ts back 8 hours ONCE so it is the correct instant (12:30 PH = 04:30 UTC),
-- which the dashboard renders back to 12:30 PM. The parser now emits +08:00 instants, so new rows
-- are already correct and this only corrects the existing history.
--
-- The unique index checks each row AS it updates, so a plain bulk UPDATE fails 23505 when a
-- shifted row transiently lands on another row's not-yet-shifted slot. Drop the index, shift,
-- recreate — a uniform shift can't create a REAL duplicate (distinct times stay distinct), so the
-- index rebuilds cleanly. Wrapped in a txn so a failure rolls back entirely. log_date is the crew's
-- stated calendar date and stays as-is.
--
-- ⚠ RUN EXACTLY ONCE. Running it twice double-shifts. (Do it with the PNL-fuel-sync task paused.)
-- History: the -8h version below was accidentally run twice (whole table ended 16h behind, i.e.
-- 8h behind correct). If that happens, the fix is a ONE-TIME +8h with the same drop/recreate wrap.
BEGIN;
DROP INDEX IF EXISTS fuel_daily_log_vessel_ts_uniq;
UPDATE fuel_daily_log SET report_ts = report_ts - interval '8 hours';
CREATE UNIQUE INDEX fuel_daily_log_vessel_ts_uniq ON fuel_daily_log (vessel_id, report_ts);
COMMIT;
