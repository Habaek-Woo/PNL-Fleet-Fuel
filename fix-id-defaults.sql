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
