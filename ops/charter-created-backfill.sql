-- Legacy charter_periods rows created before the edge function began stamping
-- created_at on INSERT have created_at = NULL, so the charter table's "Created"
-- column renders "—". Backfill with the closest real timestamp we have
-- (updated_at is set on every write; fall back to start_date), and add a DB
-- default so any future insert path can't reintroduce a null.

UPDATE charter_periods
SET created_at = COALESCE(updated_at, start_date::timestamptz)
WHERE created_at IS NULL;

ALTER TABLE charter_periods ALTER COLUMN created_at SET DEFAULT now();
