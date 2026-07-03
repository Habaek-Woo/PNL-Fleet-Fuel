-- Audit trail for charter periods: who last edited + when.
-- Run once on the NEW project (SQL editor). Backfills existing rows' updated_at from created_at.
ALTER TABLE public.charter_periods
  ADD COLUMN IF NOT EXISTS updated_by text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_avatar text;  -- editor's photo (small base64 data URL) shown in "Last edit"

UPDATE public.charter_periods SET updated_at = created_at WHERE updated_at IS NULL;
