-- Run this once in the NEW project's SQL editor (Supabase → SQL Editor → New query → Run).
-- Then re-run:  node sync-from-old.mjs
--
-- Why: OLD's fuel_daily_log carries three columns the NEW project never got. sync-from-old.mjs
-- projects rows onto NEW's columns to keep the sync alive, and warns:
--     fuel_daily_log  ⚠ dropped (not in NEW): destination,lat,lng
-- That is real data going nowhere — in OLD today: 270 rows have destination, 222 have lat/lng.
-- Adding the columns makes the warning disappear and the values carry over on the next sync.
--
-- Safe to run twice (IF NOT EXISTS). Adds nullable columns only: no rewrite, no lock of consequence,
-- no existing row or value is touched. Types match OLD's schema exactly.
-- This is the ONLY schema change outstanding — every other synced table matches OLD column-for-column.

ALTER TABLE public.fuel_daily_log
  ADD COLUMN IF NOT EXISTS destination text,
  ADD COLUMN IF NOT EXISTS lat numeric,
  ADD COLUMN IF NOT EXISTS lng numeric;

-- Verify: expect exactly three rows back. If you get none, the ALTER did not apply.
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'fuel_daily_log'
  AND column_name IN ('destination', 'lat', 'lng')
ORDER BY column_name;
