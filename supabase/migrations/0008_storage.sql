-- =====================================================================
-- 0008_storage.sql — private bucket for signatures and delivery photos.
-- Path convention: <tenant_id>/<trip_id>/<file>. Files cannot be changed
-- or deleted by app users (no update/delete policies).
-- (Supabase-only: skipped by the local PGlite test.)
-- =====================================================================
insert into storage.buckets (id, name, public)
values ('signoffs', 'signoffs', false)
on conflict (id) do nothing;

create policy "signoffs: members upload into their business folder"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'signoffs'
              and app.my_role(((storage.foldername(name))[1])::uuid) is not null);

create policy "signoffs: managers and uploader can view"
  on storage.objects for select to authenticated
  using (bucket_id = 'signoffs'
         and (app.my_role(((storage.foldername(name))[1])::uuid) = any ('{owner,manager,accountant,storekeeper}'::text[])
              or owner_id = auth.uid()::text));
