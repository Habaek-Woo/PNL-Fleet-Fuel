-- Run before deploying rapid-service. Adds defaults only; historical rows stay intact.
-- Applied to production on 2026-12-11.
BEGIN;
LOCK TABLE public.fuel_msg_raw IN SHARE ROW EXCLUSIVE MODE;
CREATE SEQUENCE IF NOT EXISTS public.fuel_msg_raw_id_seq OWNED BY public.fuel_msg_raw.id;
SELECT setval('public.fuel_msg_raw_id_seq', GREATEST(
  (SELECT COALESCE(MAX(id), 0) FROM public.fuel_msg_raw),
  (SELECT last_value FROM public.fuel_msg_raw_id_seq), 1
));
ALTER TABLE public.fuel_msg_raw ALTER COLUMN id SET DEFAULT nextval('public.fuel_msg_raw_id_seq');
ALTER TABLE public.fuel_msg_raw ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE public.fuel_daily_log ALTER COLUMN created_at SET DEFAULT now();
COMMIT;
