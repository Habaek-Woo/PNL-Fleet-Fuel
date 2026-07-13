-- Run on NEW (Supabase SQL editor) to stop sync-from-old dropping vessel data.
-- sync-from-old.mjs warns: "dropped (not in NEW): classification,year_built,flag,capacity,demurrage_day_rate"
-- because NEW's vessels table lacks these 5 columns, so the sync strips them to avoid PGRST204 killing the batch.
-- Types match OLD exactly (introspected from OLD's PostgREST): capacity is TEXT, not numeric — don't "fix" it to numeric.
-- IF NOT EXISTS = safe to re-run. After this, the next sync copies these columns and the warning disappears.
alter table public.vessels
  add column if not exists classification     text,
  add column if not exists year_built         integer,
  add column if not exists flag               text,
  add column if not exists capacity           text,
  add column if not exists demurrage_day_rate numeric;
