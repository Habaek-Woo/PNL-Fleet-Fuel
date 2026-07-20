-- Append-only audit trail for report corrections.  RUN ON NEW.
--
-- Why this exists: fuel_daily_log.corrected_by/corrected_at only ever hold the LAST edit, the old
-- value is overwritten, and corrected_by was whatever string the client posted. This app is used to
-- decide whether fuel went missing, so the edit history is evidence — it has to be unforgeable and
-- it has to keep the before-value.
--
-- Nothing here changes existing columns. corrected_by/corrected_at stay as the denormalised
-- "last edited by" so every current read site keeps working.

CREATE TABLE IF NOT EXISTS public.report_edits (
  id            bigserial PRIMARY KEY,
  row_id        uuid        NOT NULL,           -- fuel_daily_log.id
  vessel        text,                           -- denormalised so the log survives a vessel rename
  edited_at     timestamptz NOT NULL DEFAULT now(),
  -- actor_* come from the verified JWT and cannot be set by the client.
  actor_id      uuid,
  actor_email   text,
  actor_role    text,
  -- attributed_to is the officer the editor picked in the Fix dialog. Kept separate on purpose:
  -- it is a claim, actor_email is the fact. When they disagree, that disagreement is the finding.
  attributed_to text,
  changes       jsonb       NOT NULL,           -- {"rob":{"from":24414,"to":24441}, ...}
  note          text
);

CREATE INDEX IF NOT EXISTS report_edits_row_idx ON public.report_edits (row_id, edited_at DESC);
CREATE INDEX IF NOT EXISTS report_edits_at_idx  ON public.report_edits (edited_at DESC);

-- Append-only: no UPDATE, no DELETE, for anyone except the service role.
-- The edge function uses the service key, so it still inserts fine.
ALTER TABLE public.report_edits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS report_edits_no_write ON public.report_edits;
CREATE POLICY report_edits_no_write ON public.report_edits
  FOR ALL TO anon, authenticated
  USING (false) WITH CHECK (false);

-- Belt and braces: revoke the grants outright so a future permissive policy can't reopen it.
REVOKE UPDATE, DELETE ON public.report_edits FROM anon, authenticated;
