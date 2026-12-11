-- =====================================================================
-- 0009_hardening.sql — function privileges and fixed search paths.
-- Supabase grants EXECUTE on new public functions to anon/authenticated
-- by default; signed-out visitors get nothing, and the account lookup
-- used by the invite Edge Function is service-role only.
-- =====================================================================
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f'
              and exists (select 1 from pg_roles where rolname = 'anon') loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke execute on function public.user_id_by_contact(text, text) from authenticated;
  end if;
end $$;

alter function app.apply_stock_movement()                    set search_path = public, extensions;
alter function app.forbid_change()                           set search_path = public, extensions;
alter function app.vehicle_location()                        set search_path = public, extensions;
alter function app.next_doc_no(uuid, uuid, text)             set search_path = public, extensions;
alter function app.haversine_km(float8, float8, float8, float8) set search_path = public, extensions;
alter function app.delivery_fee(uuid, numeric)               set search_path = public, extensions;
alter function app.queue_sms(uuid, text, text, text, uuid)   set search_path = public, extensions;
alter function app.make_policies(text, text[], text[], boolean, text[]) set search_path = public, extensions;
alter function app.freeze_posted_grn()                       set search_path = public, extensions;
alter function app.freeze_posted_grn_items()                 set search_path = public, extensions;
