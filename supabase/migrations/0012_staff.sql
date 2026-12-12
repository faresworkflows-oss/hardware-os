-- =====================================================================
-- 0012_staff.sql — staff management for owners and managers.
-- Rules: managers add and change cashiers, storekeepers, drivers and
-- accountants in their own branch; only the owner adds or changes
-- managers; nobody changes the owner or their own access here.
-- Deactivating keeps all history; the person loses access at once.
-- =====================================================================

-- the people list, with whether each person has accepted their invite
create or replace function public.list_staff(p_tenant uuid)
returns table (member_id uuid, user_id uuid, full_name text, email text, phone text, role member_role,
               branch_id uuid, branch_name text, active boolean, invited_at timestamptz,
               accepted boolean, last_sign_in_at timestamptz, is_me boolean, can_edit boolean)
language plpgsql stable security definer set search_path = public, app, auth, extensions as $$
declare c memberships;
begin
  c := app.require_role(p_tenant, array['manager']::member_role[]);
  return query
    select m.id, m.user_id, m.full_name, u.email::text, m.phone, m.role, m.branch_id, b.name, m.active,
           coalesce(u.invited_at, u.created_at), (u.email_confirmed_at is not null or u.last_sign_in_at is not null),
           u.last_sign_in_at, m.user_id = auth.uid(),
           m.user_id <> auth.uid() and m.role <> 'owner'
             and (c.role = 'owner' or (m.role not in ('owner','manager') and (c.branch_id is null or m.branch_id = c.branch_id)))
      from memberships m
      join auth.users u on u.id = m.user_id
      left join branches b on b.id = m.branch_id
     where m.tenant_id = p_tenant
       and (c.role = 'owner' or c.branch_id is null or m.branch_id = c.branch_id or m.branch_id is null or m.role = 'owner')
     order by m.active desc, case m.role when 'owner' then 0 when 'manager' then 1 when 'accountant' then 2
              when 'cashier' then 3 when 'storekeeper' then 4 else 5 end, m.full_name;
end $$;

-- adding: also brings back someone who was deactivated earlier
create or replace function public.add_member(
  p_tenant uuid, p_user uuid, p_role member_role, p_full_name text,
  p_phone text default null, p_branch uuid default null)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare c memberships; old memberships; id_ uuid; v_branch uuid := p_branch;
begin
  c := app.require_role(p_tenant, array['manager']::member_role[], p_branch);
  if p_role = 'owner' then raise exception 'a business has one owner'; end if;
  if p_role = 'manager' and c.role <> 'owner' then raise exception 'only the owner can add managers'; end if;
  if c.role = 'manager' and c.branch_id is not null then v_branch := c.branch_id; end if;
  if v_branch is not null and not exists (select 1 from branches where id = v_branch and tenant_id = p_tenant) then
    raise exception 'branch not found';
  end if;
  if coalesce(trim(p_full_name), '') = '' then raise exception 'enter their name'; end if;

  select * into old from memberships where tenant_id = p_tenant and user_id = p_user;
  if found and old.active then raise exception '% is already on the team', old.full_name; end if;
  if found then
    update memberships set active = true, role = p_role, branch_id = v_branch, full_name = p_full_name,
                           phone = coalesce(p_phone, phone)
     where id = old.id returning id into id_;
  else
    insert into memberships (tenant_id, user_id, role, full_name, phone, branch_id)
    values (p_tenant, p_user, p_role, p_full_name, p_phone, v_branch) returning id into id_;
  end if;
  return id_;
end $$;

-- change role, branch, name or phone, or deactivate / reactivate
-- p = { role?, branch_id? (null = all branches, owner only), full_name?, phone?, active? }
create or replace function public.update_member(p_member uuid, p jsonb)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
declare t memberships; c memberships; v_role member_role; v_branch uuid; v_active boolean;
begin
  select * into t from memberships where id = p_member for update;
  if not found then raise exception 'person not found'; end if;
  c := app.require_role(t.tenant_id, array['manager']::member_role[]);
  if t.user_id = auth.uid() then raise exception 'you can''t change your own access'; end if;
  if t.role = 'owner' then raise exception 'the owner can''t be changed here'; end if;

  v_role   := coalesce((p->>'role')::member_role, t.role);
  v_branch := case when p ? 'branch_id' then nullif(p->>'branch_id', '')::uuid else t.branch_id end;
  v_active := coalesce((p->>'active')::boolean, t.active);

  if v_role = 'owner' then raise exception 'a business has one owner'; end if;
  if c.role = 'manager' then
    if t.role = 'manager' or v_role = 'manager' then raise exception 'only the owner can change managers'; end if;
    if c.branch_id is not null and (t.branch_id is distinct from c.branch_id or v_branch is distinct from c.branch_id) then
      raise exception 'you can only manage staff in your own branch';
    end if;
  end if;
  if v_branch is not null and not exists (select 1 from branches where id = v_branch and tenant_id = t.tenant_id) then
    raise exception 'branch not found';
  end if;

  update memberships
     set role = v_role, branch_id = v_branch, active = v_active,
         full_name = coalesce(nullif(trim(p->>'full_name'), ''), full_name),
         phone = case when p ? 'phone' then nullif(trim(p->>'phone'), '') else phone end
   where id = t.id;
end $$;

-- only active staff can set a sign-off PIN
create or replace function public.set_my_pin(p_tenant uuid, p_pin text)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
begin
  if p_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN must be 4-6 digits'; end if;
  update memberships set pin_hash = crypt(p_pin, gen_salt('bf'))
   where tenant_id = p_tenant and user_id = auth.uid() and active;
  if not found then raise exception 'not a member of this business' using errcode = '42501'; end if;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.list_staff(uuid) from public, anon;
    revoke execute on function public.update_member(uuid, jsonb) from public, anon;
    revoke execute on function public.add_member(uuid, uuid, member_role, text, text, uuid) from public, anon;
    grant execute on function public.list_staff(uuid) to authenticated;
    grant execute on function public.update_member(uuid, jsonb) to authenticated;
    grant execute on function public.add_member(uuid, uuid, member_role, text, text, uuid) to authenticated;
  end if;
end $$;
