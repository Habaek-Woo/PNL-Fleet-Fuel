-- Contract speed per vessel — feeds "Speed vs contract — underway" on the dashboard.
-- Run in the Supabase SQL editor: https://supabase.com/dashboard/project/strnxevodpylqjpbpwsw/sql
--
-- STATUS as of 2026-08-10: public.vessels.speed is ALREADY POPULATED for 22 of 25 vessels, carried
-- over from the OLD project. Nothing to ALTER, and no bulk UPDATE to run. Only three rows are NULL.
--
-- ⚠ UNCONFIRMED SEMANTICS. The existing values fall into three flat tiers — 5.5 kn on sixteen
-- vessels, 7.5 on four, 9.0 on one. That pattern looks like a DESIGN / SERVICE speed set per vessel
-- class, not a warranted speed taken from each vessel's Fixture Note. The dashboard labels a
-- shortfall "Below contract", so if these are design speeds that label is making a charter claim the
-- data does not support. Confirm with ops which one it is before anyone acts on the panel.
-- If they turn out to be design speeds, the FN figures belong on charter_periods (Phase 2) and this
-- column stays what it is.

-- 1. What is there now.
SELECT name, speed FROM public.vessels ORDER BY name;

-- 2. The only three missing. Fill in the real figures and uncomment — leave them NULL and the
--    dashboard simply shows their actual speed without passing judgement, which is the safe default.
-- UPDATE public.vessels SET speed = v.kn
-- FROM (VALUES
--   ('Amelia',    0.0),
--   ('Ramona',    0.0),
--   ('Rosalinda', 0.0)
-- ) AS v(name, kn)
-- WHERE public.vessels.name = v.name;

-- 3. Verify — expect no rows once all three are set.
SELECT name FROM public.vessels WHERE speed IS NULL OR speed <= 0 ORDER BY name;

-- The dashboard picks up any change on the next refresh — no deploy, no restart.
