-- =====================================================================
-- 0007_integrations.sql — M-Pesa (Daraja) credentials & STK requests,
-- helpers used by Edge Functions. Secrets are service-role only.
-- =====================================================================
create table public.mpesa_credentials (
  branch_id        uuid primary key references public.branches(id) on delete cascade,
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  environment      text not null default 'sandbox' check (environment in ('sandbox','production')),
  shortcode        text not null,   -- Paybill, or the Till's head-office/store number
  till_number      text,            -- Buy Goods till (PartyB for STK)
  transaction_type text not null default 'CustomerPayBillOnline'
                   check (transaction_type in ('CustomerPayBillOnline','CustomerBuyGoodsOnline')),
  consumer_key     text not null,
  consumer_secret  text not null,
  passkey          text not null,
  callback_token   text not null default encode(gen_random_bytes(24), 'hex'),
  updated_at       timestamptz not null default now()
);
alter table public.mpesa_credentials enable row level security;  -- no policies: service role only

create table public.mpesa_stk_requests (
  checkout_request_id  text primary key,
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  branch_id            uuid not null references public.branches(id),
  phone                text not null,
  amount               numeric(14,2) not null,
  account_ref          text,
  requested_by         uuid,
  status               text not null default 'pending' check (status in ('pending','success','failed')),
  result_desc          text,
  mpesa_transaction_id uuid references public.mpesa_transactions(id),
  created_at           timestamptz not null default now(),
  completed_at         timestamptz
);
select app.make_policies('mpesa_stk_requests', '{owner,manager,accountant,cashier}', null, true);

-- owner saves Daraja keys for a branch; returns the callback token for the C2B/STK URLs
create or replace function public.set_mpesa_credentials(p_branch uuid, p jsonb)
returns text language plpgsql security definer set search_path = public, app, extensions as $$
declare b branches; v_token text;
begin
  select * into b from branches where id = p_branch;
  if not found then raise exception 'branch not found'; end if;
  perform app.require_role(b.tenant_id, array['owner']::member_role[]);

  insert into mpesa_credentials (branch_id, tenant_id, environment, shortcode, till_number,
                                 transaction_type, consumer_key, consumer_secret, passkey)
  values (b.id, b.tenant_id, coalesce(p->>'environment', 'sandbox'), p->>'shortcode', nullif(p->>'till_number', ''),
          coalesce(p->>'transaction_type', 'CustomerPayBillOnline'),
          p->>'consumer_key', p->>'consumer_secret', p->>'passkey')
  on conflict (branch_id) do update
     set environment = excluded.environment, shortcode = excluded.shortcode,
         till_number = excluded.till_number, transaction_type = excluded.transaction_type,
         consumer_key = excluded.consumer_key, consumer_secret = excluded.consumer_secret,
         passkey = excluded.passkey, updated_at = now()
  returning callback_token into v_token;

  update branches set mpesa_shortcode = coalesce(nullif(p->>'till_number', ''), p->>'shortcode') where id = b.id;
  return v_token;
end $$;

-- safe status for the settings screen (no secrets)
create or replace function public.mpesa_status(p_branch uuid)
returns jsonb language plpgsql stable security definer set search_path = public, app, extensions as $$
declare b branches; c mpesa_credentials;
begin
  select * into b from branches where id = p_branch;
  perform app.require_role(b.tenant_id, array['manager']::member_role[], p_branch);
  select * into c from mpesa_credentials where branch_id = p_branch;
  if not found then return jsonb_build_object('configured', false); end if;
  return jsonb_build_object('configured', true, 'environment', c.environment, 'shortcode', c.shortcode,
                            'till_number', c.till_number, 'transaction_type', c.transaction_type);
end $$;

-- Edge Function helper: find an existing auth user when inviting staff
create or replace function public.user_id_by_contact(p_email text, p_phone text)
returns uuid language sql stable security definer set search_path = public, auth, extensions as $$
  select id from auth.users
   where (p_email is not null and lower(email) = lower(p_email))
      or (p_phone is not null and phone = p_phone)
   limit 1
$$;
revoke execute on function public.user_id_by_contact(text, text) from public;

-- storekeepers need the driver list to plan trips (they cannot read memberships)
create or replace function public.list_drivers(p_branch uuid)
returns table (user_id uuid, full_name text, phone text)
language plpgsql stable security definer set search_path = public, app, extensions as $$
declare b branches;
begin
  select * into b from branches where id = p_branch;
  perform app.require_role(b.tenant_id, array['manager','storekeeper']::member_role[], p_branch);
  return query select m.user_id, m.full_name, m.phone from memberships m
    where m.tenant_id = b.tenant_id and m.role = 'driver' and m.active
      and (m.branch_id is null or m.branch_id = p_branch)
    order by m.full_name;
end $$;
