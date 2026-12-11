-- =====================================================================
-- 0010_sms_schedule.sql — run the sms-worker Edge Function every minute.
-- The worker secret is generated here and kept in Supabase Vault; pg_cron
-- sends it in a header, and the worker checks it via worker_secret_ok().
-- Run once per project after deploying functions:
--   select app.schedule_sms_worker('https://<ref>.supabase.co');
-- (Supabase-only: skipped by the local PGlite test.)
-- =====================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'sms_worker_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'sms_worker_secret',
                                'Shared secret between pg_cron and the sms-worker Edge Function');
  end if;
end $$;

-- service role only: the worker asks the database whether the header is right
create or replace function public.worker_secret_ok(p_secret text)
returns boolean language sql stable security definer set search_path = public, extensions as $$
  select exists (select 1 from vault.decrypted_secrets
                  where name = 'sms_worker_secret' and decrypted_secret = p_secret)
$$;
revoke execute on function public.worker_secret_ok(text) from public, anon, authenticated;
grant execute on function public.worker_secret_ok(text) to service_role;

create or replace function app.schedule_sms_worker(p_project_url text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'sms-worker';
  perform cron.schedule('sms-worker', '* * * * *', format($job$
    select net.http_post(
      url := %L,
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sms_worker_secret')),
      body := '{}'::jsonb)
    where exists (select 1 from public.sms_messages where status = 'queued')
  $job$, p_project_url || '/functions/v1/sms-worker'));
end $$;
revoke execute on function app.schedule_sms_worker(text) from public;
