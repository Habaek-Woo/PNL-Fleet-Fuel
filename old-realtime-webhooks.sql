-- Real-time OLD -> NEW replication. Run this on the OLD project (SQL editor).
-- Fires supabase_functions.http_request on every insert/update/delete, which POSTs the row to NEW's sync-hook.
-- Async: pg_net queues the request, so a slow NEW never blocks a write on OLD (and never blocks the Telegram bot).
--
-- charter_periods is deliberately absent: it is edited on the NEW dashboard, and replaying OLD's copy resurrects
-- rows the cadet deleted. Same reason sync-from-old.mjs skips it.
--
-- The service-role key is baked into the trigger definition, readable by anyone who can read pg_trigger on OLD
-- (i.e. the DB owner). That is the same trust level as the key already sitting in OLD's own edge functions.
-- ponytail: no supabase_vault indirection — add it if a non-owner ever gets SQL access to OLD.

create extension if not exists pg_net;

do $$
declare
  t text;
  hook_url text := 'https://strnxevodpylqjpbpwsw.supabase.co/functions/v1/sync-hook';
  svc_key  text := 'PASTE_NEW_SERVICE_ROLE_KEY';  -- <-- the only thing to fill in
  tables text[] := array[
    'vessels','voyages','fuel_msg_raw','fin_config','fuel_prices','ai_rules','tracksolid_token',
    'fuel_daily_log','vessel_status_log','tank_soundings','report_log','fuel_bunkering','fuel_engine_log'
  ];
begin
  -- Shape check, not a literal compare: a replace-all would otherwise overwrite the placeholder here too and this
  -- guard would fire on the real key. Service-role keys are a JWT (eyJ…) or the newer sb_secret_… form.
  if svc_key !~ '^(eyJ|sb_secret_)' then
    raise exception 'svc_key is not a service-role key — paste NEW project''s key (starts with eyJ or sb_secret_).';
  end if;

  foreach t in array tables loop
    execute format('drop trigger if exists sync_to_new on public.%I', t);
    execute format($f$
      create trigger sync_to_new
      after insert or update or delete on public.%I
      for each row execute function supabase_functions.http_request(
        %L, 'POST', '{"Content-Type":"application/json","Authorization":"Bearer %s"}', '{}', '5000'
      )
    $f$, t, hook_url, svc_key);
  end loop;
end $$;

-- Verify: 39 rows, all named sync_to_new — information_schema lists one row per EVENT, and each trigger covers
-- insert + update + delete, so 13 tables x 3 = 39. Anything less means a table missed out.
select event_object_table as tbl, trigger_name
from information_schema.triggers
where trigger_name = 'sync_to_new'
order by 1;

-- Did a delivery fail? pg_net logs every response:
--   select created, status_code, content from net._http_response order by created desc limit 20;
