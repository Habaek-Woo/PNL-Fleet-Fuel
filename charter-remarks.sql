-- Internal remarks on a charter period. Separate from `note` (which shows in the charter table);
-- `remarks` is captured in the form + stored, but never rendered in any table. Run once in the NEW project SQL editor.
ALTER TABLE public.charter_periods ADD COLUMN IF NOT EXISTS remarks text;
