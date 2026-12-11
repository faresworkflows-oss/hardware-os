-- =====================================================================
-- 0001_core.sql — tenancy, catalogue, stock ledger
-- Multi-tenant: every business row carries tenant_id.
-- Stock is NEVER edited directly: it is derived from stock_movements.
-- =====================================================================
create extension if not exists pgcrypto;
create schema if not exists app;

create type public.member_role   as enum ('owner','manager','cashier','storekeeper','driver','accountant');
create type public.location_kind as enum ('shop','yard','vehicle');
create type public.movement_type as enum (
  'opening',          -- opening balance when onboarding
  'purchase_receipt', -- goods received from supplier (GRN)
  'sale',             -- counter sale (customer carries goods)
  'sale_return',      -- void / return of a counter sale
  'transfer_out','transfer_in', -- between branches
  'load',             -- yard -> vehicle (pair of movements)
  'deliver',          -- vehicle -> customer
  'unload_return',    -- vehicle -> yard (undelivered goods)
  'adjustment',       -- manual correction / missing on trip
  'stocktake',        -- variance from a stock count
  'damage'            -- write-off
);

-- ---------------------------------------------------------------- tenancy
create table public.tenants (
  id                         uuid primary key default gen_random_uuid(),
  name                       text not null,
  slug                       text not null unique,
  phone                      text,
  currency                   text not null default 'KES',
  sms_sender_id              text,
  allow_negative_stock       boolean not null default false,
  cashier_discount_limit_pct numeric(5,2) not null default 0,
  plan                       text not null default 'trial',
  active                     boolean not null default true,
  created_at                 timestamptz not null default now()
);

create table public.branches (
  id                      uuid primary key default gen_random_uuid(),
  tenant_id               uuid not null references public.tenants(id) on delete cascade,
  name                    text not null,
  code                    text not null,              -- short code used in document numbers
  address                 text,
  phone                   text,
  lat                     double precision,
  lng                     double precision,
  mpesa_shortcode         text,
  -- delivery pricing: free within radius, then per km beyond it
  free_delivery_radius_km numeric(8,2)  not null default 0,
  delivery_rate_per_km    numeric(12,2) not null default 0,
  delivery_min_fee        numeric(12,2) not null default 0,
  road_factor             numeric(4,2)  not null default 1.30, -- straight line -> road distance
  active                  boolean not null default true,
  created_at              timestamptz not null default now(),
  unique (tenant_id, code)
);

create table public.memberships (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       public.member_role not null,
  branch_id  uuid references public.branches(id),   -- null = all branches
  full_name  text not null,
  phone      text,
  pin_hash   text,                                   -- sign-off PIN (bcrypt)
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, user_id)
);

-- staff use their own phones: each device is registered and approved
create table public.user_devices (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  device_id   text not null,
  label       text,
  approved    boolean not null default false,
  approved_by uuid,
  last_seen   timestamptz,
  created_at  timestamptz not null default now(),
  unique (tenant_id, user_id, device_id)
);

create table public.vehicles (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  branch_id    uuid not null references public.branches(id),
  reg_no       text not null,
  description  text,
  capacity_kg  numeric(10,2),
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  unique (tenant_id, reg_no)
);

create table public.locations (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  name       text not null,
  kind       public.location_kind not null,
  vehicle_id uuid unique references public.vehicles(id),
  active     boolean not null default true,
  unique (branch_id, name)
);

-- ---------------------------------------------------------------- catalogue
create table public.units (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name      text not null,
  symbol    text not null,
  unique (tenant_id, symbol)
);

create table public.categories (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name      text not null,
  unique (tenant_id, name)
);

create table public.products (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  sku           text not null,
  name          text not null,
  category_id   uuid references public.categories(id),
  base_unit_id  uuid not null references public.units(id),  -- stock is counted in this unit
  reorder_level numeric(14,3) not null default 0,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (tenant_id, sku)
);

-- how many BASE units one of this unit holds.
-- e.g. nails base=kg: box(25kg) factor 25; iron sheet base=piece: bundle factor 10
create table public.product_units (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  unit_id    uuid not null references public.units(id),
  factor     numeric(14,4) not null check (factor > 0),
  barcode    text,
  unique (product_id, unit_id)
);

create table public.branch_prices (
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  unit_id    uuid not null references public.units(id),
  price      numeric(14,2) not null check (price >= 0),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (branch_id, product_id, unit_id)
);

-- ---------------------------------------------------------------- stock
-- weighted average cost + qty per branch (maintained by trigger)
create table public.product_costs (
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  branch_id     uuid not null references public.branches(id) on delete cascade,
  product_id    uuid not null references public.products(id) on delete cascade,
  avg_cost_base numeric(14,4) not null default 0,
  qty_on_hand   numeric(14,3) not null default 0,
  updated_at    timestamptz not null default now(),
  primary key (branch_id, product_id)
);

-- qty per physical location (shop, yard, each vehicle) — maintained by trigger
create table public.location_stock (
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  product_id  uuid not null references public.products(id) on delete cascade,
  qty         numeric(14,3) not null default 0,
  primary key (location_id, product_id)
);

create table public.stock_movements (
  id             bigint generated always as identity primary key,
  tenant_id      uuid not null references public.tenants(id),
  branch_id      uuid not null references public.branches(id),
  location_id    uuid not null references public.locations(id),
  product_id     uuid not null references public.products(id),
  qty_base       numeric(14,3) not null check (qty_base <> 0),   -- signed
  unit_cost_base numeric(14,4) not null default 0,               -- cost at the time
  movement_type  public.movement_type not null,
  ref_table      text,
  ref_id         uuid,
  reason         text,
  created_by     uuid default auth.uid(),
  occurred_at    timestamptz not null default now(),
  created_at     timestamptz not null default now()
);
create index on public.stock_movements (tenant_id, branch_id, occurred_at);
create index on public.stock_movements (ref_table, ref_id);
create index on public.stock_movements (product_id, location_id);

-- Applies a movement: keeps location_stock, branch qty and weighted average cost.
-- Inflows that carry a real cost (purchases, transfers in, opening) move the average;
-- every other movement is valued at the current average.
create or replace function app.apply_stock_movement() returns trigger
language plpgsql as $$
declare
  pc      public.product_costs;
  new_qty numeric;
  new_avg numeric;
begin
  insert into public.product_costs (tenant_id, branch_id, product_id)
  values (new.tenant_id, new.branch_id, new.product_id)
  on conflict (branch_id, product_id) do nothing;

  select * into pc from public.product_costs
   where branch_id = new.branch_id and product_id = new.product_id
   for update;

  new_qty := pc.qty_on_hand + new.qty_base;

  if new.movement_type in ('opening','purchase_receipt','transfer_in') and new.qty_base > 0 then
    if pc.qty_on_hand <= 0 or new_qty <= 0 then
      new_avg := new.unit_cost_base;
    else
      new_avg := (pc.qty_on_hand * pc.avg_cost_base + new.qty_base * new.unit_cost_base) / new_qty;
    end if;
  else
    new_avg := pc.avg_cost_base;
    new.unit_cost_base := pc.avg_cost_base;
  end if;

  update public.product_costs
     set qty_on_hand = new_qty, avg_cost_base = new_avg, updated_at = now()
   where branch_id = new.branch_id and product_id = new.product_id;

  insert into public.location_stock (tenant_id, branch_id, location_id, product_id, qty)
  values (new.tenant_id, new.branch_id, new.location_id, new.product_id, new.qty_base)
  on conflict (location_id, product_id) do update
     set qty = public.location_stock.qty + excluded.qty;

  return new;
end $$;

create trigger stock_movements_apply
  before insert on public.stock_movements
  for each row execute function app.apply_stock_movement();

-- append-only guard (used on ledger, sign-offs, audit log)
create or replace function app.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only: post a correcting entry instead', tg_table_name;
end $$;

create trigger stock_movements_immutable
  before update or delete on public.stock_movements
  for each row execute function app.forbid_change();

-- every vehicle gets its own stock location ("in transit")
create or replace function app.vehicle_location() returns trigger
language plpgsql as $$
begin
  insert into public.locations (tenant_id, branch_id, name, kind, vehicle_id)
  values (new.tenant_id, new.branch_id, 'Vehicle ' || new.reg_no, 'vehicle', new.id);
  return new;
end $$;

create trigger vehicles_location
  after insert on public.vehicles
  for each row execute function app.vehicle_location();

-- ---------------------------------------------------------------- numbering
create table public.doc_counters (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  doc_type  text not null,
  next_no   bigint not null default 1,
  primary key (tenant_id, branch_id, doc_type)
);

create or replace function app.next_doc_no(p_tenant uuid, p_branch uuid, p_type text)
returns text language plpgsql as $$
declare n bigint; c text;
begin
  insert into public.doc_counters (tenant_id, branch_id, doc_type, next_no)
  values (p_tenant, p_branch, p_type, 2)
  on conflict (tenant_id, branch_id, doc_type)
  do update set next_no = public.doc_counters.next_no + 1
  returning next_no - 1 into n;
  select code into c from public.branches where id = p_branch;
  return p_type || '-' || c || '-' || lpad(n::text, 6, '0');
end $$;

-- ---------------------------------------------------------------- audit
create table public.audit_log (
  id         bigint generated always as identity primary key,
  tenant_id  uuid,
  user_id    uuid,
  action     text not null,
  table_name text not null,
  row_id     text,
  old_data   jsonb,
  new_data   jsonb,
  at         timestamptz not null default now()
);
create index on public.audit_log (tenant_id, at);

create trigger audit_log_immutable
  before update or delete on public.audit_log
  for each row execute function app.forbid_change();

create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  o jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end;
  n jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end;
  r jsonb := coalesce(n, o);
begin
  insert into public.audit_log (tenant_id, user_id, action, table_name, row_id, old_data, new_data)
  values ((r->>'tenant_id')::uuid, auth.uid(), tg_op, tg_table_name, r->>'id', o, n);
  return coalesce(new, old);
end $$;

create trigger audit after insert or update or delete on public.branch_prices for each row execute function app.audit();
create trigger audit after insert or update or delete on public.products      for each row execute function app.audit();
create trigger audit after insert or update or delete on public.product_units for each row execute function app.audit();
create trigger audit after insert or update or delete on public.memberships   for each row execute function app.audit();
create trigger audit after insert or update or delete on public.branches      for each row execute function app.audit();
create trigger audit after insert or update or delete on public.vehicles      for each row execute function app.audit();
create trigger audit after update on public.tenants for each row execute function app.audit();

-- ---------------------------------------------------------------- auth helpers
create or replace function app.require_role(p_tenant uuid, p_roles public.member_role[], p_branch uuid default null)
returns public.memberships
language plpgsql stable security definer set search_path = public, extensions as $$
declare m public.memberships;
begin
  select * into m from public.memberships
   where tenant_id = p_tenant and user_id = auth.uid() and active;
  if not found then
    raise exception 'not a member of this business' using errcode = '42501';
  end if;
  if m.role <> 'owner' and not (m.role = any (p_roles)) then
    raise exception 'role % is not allowed to do this', m.role using errcode = '42501';
  end if;
  if p_branch is not null and m.branch_id is not null and m.branch_id <> p_branch then
    raise exception 'no access to this branch' using errcode = '42501';
  end if;
  return m;
end $$;

-- used by row level security policies and report views
create or replace function app.my_role(p_tenant uuid)
returns text language sql stable security definer set search_path = public, extensions as $$
  select role::text from public.memberships
   where tenant_id = p_tenant and user_id = auth.uid() and active
$$;

create or replace function app.branch_ok(p_tenant uuid, p_branch uuid)
returns boolean language sql stable security definer set search_path = public, extensions as $$
  select exists (select 1 from public.memberships
                  where tenant_id = p_tenant and user_id = auth.uid() and active
                    and (branch_id is null or p_branch is null or branch_id = p_branch))
$$;

create or replace function app.check_pin(m public.memberships, p_pin text)
returns void language plpgsql set search_path = public, extensions as $$
begin
  if m.pin_hash is not null and (p_pin is null or crypt(p_pin, m.pin_hash) <> m.pin_hash) then
    raise exception 'wrong PIN' using errcode = '28P01';
  end if;
end $$;
