-- =====================================================================
-- 0011_realtime.sql — live updates for the dispatch board and driver app.
-- Supabase Realtime applies each subscriber's row level security, so
-- people only receive changes to rows they can already read.
-- (Supabase-only: skipped by the local PGlite test.)
-- =====================================================================
do $$
declare t text;
begin
  foreach t in array array['trips', 'delivery_notes', 'delivery_exceptions'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
