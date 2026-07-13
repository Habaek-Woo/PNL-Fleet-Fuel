-- Fix: charter_periods & fuel_prices had bigint PK "id" with NO default.
-- Migration imported rows with explicit ids, so app INSERTs (which send no id)
-- fail with: null value in column "id" ... violates not-null constraint (SQLSTATE 23502).
-- This attaches an auto-increment sequence to each, seeded past the current max id.
-- Idempotent: safe to run more than once.

-- charter_periods
CREATE SEQUENCE IF NOT EXISTS charter_periods_id_seq OWNED BY charter_periods.id;
SELECT setval('charter_periods_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM charter_periods), 1));
ALTER TABLE charter_periods ALTER COLUMN id SET DEFAULT nextval('charter_periods_id_seq');

-- fuel_prices
CREATE SEQUENCE IF NOT EXISTS fuel_prices_id_seq OWNED BY fuel_prices.id;
SELECT setval('fuel_prices_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM fuel_prices), 1));
ALTER TABLE fuel_prices ALTER COLUMN id SET DEFAULT nextval('fuel_prices_id_seq');

-- fuel_daily_log UNIQUE (RUN ON *NEW*) — one report per vessel per timestamp.
-- Without this, concurrent parser runs (manual + the 5-min task) inserted the same report
-- twice, so the dashboard's report count fluctuated on every refresh. This index makes a
-- duplicate impossible and lets the parser UPSERT (a re-parse / correction updates in place).
-- The DELETE first removes any existing dupes (keeping one per group by ctid) so the index
-- can't fail on a straggler — CREATE UNIQUE INDEX aborts if even one duplicate exists.
DELETE FROM fuel_daily_log a USING fuel_daily_log b
 WHERE a.vessel_id = b.vessel_id AND a.report_ts = b.report_ts AND a.ctid < b.ctid;
CREATE UNIQUE INDEX IF NOT EXISTS fuel_daily_log_vessel_ts_uniq ON fuel_daily_log (vessel_id, report_ts);

-- fuel_daily_log  (RUN ON *NEW* ONLY — OLD already has this default)
-- id is uuid, not bigint. NEW lost its default (the Jun 24 bulk import recreated the
-- table without it), so every webhook/sync INSERT that omits id fails 23502 and the
-- report silently never lands. This is what froze the dashboard Jun 24 -> Jul 12.
-- The scheduled parser (ops/parse-raw-to-daily.mjs) supplies its own uuid so it works
-- regardless, but restoring the default unbreaks the edge-function + sync insert paths.
-- Idempotent.
ALTER TABLE fuel_daily_log ALTER COLUMN id SET DEFAULT gen_random_uuid();
