-- Phase 2: the warranted speed from the Fixture Note, per charter period.
-- Run once in the Supabase SQL editor: https://supabase.com/dashboard/project/strnxevodpylqjpbpwsw/sql
--
-- Why here and not on vessels: vessels.speed is the vessel's own SERVICE speed — a physical property
-- of the hull, three flat tiers across the fleet, the same whoever is chartering it. The warranted
-- speed is a promise made in one fixture; the same vessel can carry a different figure on the next
-- one. So it belongs to the charter period, and the dashboard says "Below contract" only when it is
-- judging against this column. With no figure here it falls back to service speed and says
-- "Below service speed" instead — a slower vessel, not a breach.
--
-- speed_tol_kn is the FN's allowance (the "about" clause). Leave it NULL to use the 0.5 kn default.
-- Safe to re-run: IF NOT EXISTS, nullable columns only, no rewrite, no existing value touched.

ALTER TABLE public.charter_periods
  ADD COLUMN IF NOT EXISTS speed_kn     numeric,   -- warranted speed from the Fixture Note (knots)
  ADD COLUMN IF NOT EXISTS speed_tol_kn numeric;   -- allowable shortfall (knots); NULL = 0.5 default

-- Verify: expect exactly two rows back. None means the ALTER did not apply.
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'charter_periods'
  AND column_name IN ('speed_kn', 'speed_tol_kn')
ORDER BY column_name;

-- Nothing to backfill. Set the figures per period in the Charter / hire status panel on the
-- dashboard — the two new boxes are "Warranted speed (kn)" and "Allowance (kn)".
