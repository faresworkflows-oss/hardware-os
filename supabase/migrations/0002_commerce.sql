-- =====================================================================
-- 0002_commerce.sql — suppliers, purchasing, sales, payments, shifts,
-- expenses, stock takes, transfers. No credit: every sale is paid in full.
-- =====================================================================
create type public.sale_status    as enum ('completed','voided');
create type public.payment_method as enum ('cash','mpesa','bank','card');
create type public.shift_status   as enum ('open','closed');
create type public.po_status      as enum ('draft','sent','partially_received','received','cancelled');

-- ---------------------------------------------------------------- purchasing
create table public.suppliers (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  name       text not null,
  phone      text,
  kra_pin    text,
  notes      text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.purchase_orders (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  branch_id     uuid not null references public.branches(id),
  supplier_id   uuid not null references public.suppliers(id),
  po_no         text not null,
  status        public.po_status not null default 'draft',
  expected_date date,
  notes         text,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  unique (tenant_id, po_no)
);

create table public.purchase_order_items (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  po_id      uuid not null references public.purchase_orders(id) on delete cascade,
  product_id uuid not null references public.products(id),
  unit_id    uuid not null references public.units(id),
  qty        numeric(14,3) not null check (qty > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0)
);

-- Goods Received Note. landed_costs (transport in, offloading) are spread
-- over the lines by value, so the real cost of each item is known.
create table public.goods_receipts (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  branch_id           uuid not null references public.branches(id),
  supplier_id         uuid not null references public.suppliers(id),
  po_id               uuid references public.purchase_orders(id),
  grn_no              text not null,
  supplier_invoice_no text,
  landed_costs        numeric(14,2) not null default 0 check (landed_costs >= 0),
  notes               text,
  received_at         timestamptz not null default now(),
  received_by         uuid default auth.uid(),
  posted              boolean not null default false,
  posted_at           timestamptz,
  posted_by           uuid,
  unique (tenant_id, grn_no)
);

create table public.goods_receipt_items (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  grn_id      uuid not null references public.goods_receipts(id) on delete cascade,
  product_id  uuid not null references public.products(id),
  unit_id     uuid not null references public.units(id),
  location_id uuid not null references public.locations(id),
  qty         numeric(14,3) not null check (qty > 0),
  unit_price  numeric(14,2) not null check (unit_price >= 0)
);

-- ---------------------------------------------------------------- customers
create table public.customers (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  name       text not null,
  phone      text not null,
  notes      text,
  created_at timestamptz not null default now(),
  unique (tenant_id, phone)
);

-- ---------------------------------------------------------------- shifts / till
create table public.shifts (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  branch_id     uuid not null references public.branches(id),
  cashier_id    uuid not null,
  status        public.shift_status not null default 'open',
  opening_float numeric(14,2) not null default 0,
  opened_at     timestamptz not null default now(),
  closed_at     timestamptz,
  expected_cash numeric(14,2),
  counted_cash  numeric(14,2),
  variance      numeric(14,2) generated always as (counted_cash - expected_cash) stored,
  notes         text
);
create unique index one_open_shift_per_cashier
  on public.shifts (tenant_id, cashier_id) where status = 'open';

-- ---------------------------------------------------------------- sales
create table public.sales (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  branch_id         uuid not null references public.branches(id),
  sale_no           text not null,
  client_uuid       uuid not null,     -- generated on the POS: makes offline sync idempotent
  shift_id          uuid not null references public.shifts(id),
  cashier_id        uuid not null,
  customer_id       uuid references public.customers(id),
  status            public.sale_status not null default 'completed',
  requires_delivery boolean not null default false,
  subtotal          numeric(14,2) not null default 0,  -- after line discounts
  discount          numeric(14,2) not null default 0,  -- sale-level discount
  delivery_fee      numeric(14,2) not null default 0,
  total             numeric(14,2) not null default 0,
  sold_at           timestamptz not null default now(),
  voided_at         timestamptz,
  voided_by         uuid,
  void_reason       text,
  unique (tenant_id, client_uuid),
  unique (tenant_id, sale_no)
);
create index on public.sales (tenant_id, branch_id, sold_at);

create table public.sale_items (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  sale_id        uuid not null references public.sales(id) on delete cascade,
  product_id     uuid not null references public.products(id),
  unit_id        uuid not null references public.units(id),
  qty            numeric(14,3) not null check (qty > 0),
  unit_factor    numeric(14,4) not null check (unit_factor > 0),
  list_price     numeric(14,2) not null,
  unit_price     numeric(14,2) not null,
  discount       numeric(14,2) not null default 0 check (discount >= 0),
  unit_cost_base numeric(14,4) not null default 0,    -- cost snapshot at sale time
  line_total     numeric(14,2) generated always as (round(qty * unit_price - discount, 2)) stored,
  cogs           numeric(14,2) generated always as (round(qty * unit_factor * unit_cost_base, 2)) stored
);
create index on public.sale_items (sale_id);

-- M-Pesa transactions arrive from Daraja (C2B confirmation / STK callback)
create table public.mpesa_transactions (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  branch_id  uuid references public.branches(id),
  trans_id   text not null unique,        -- M-Pesa receipt e.g. SLK4H7XXXX
  msisdn     text,
  payer_name text,
  amount     numeric(14,2) not null,
  bill_ref   text,
  trans_time timestamptz not null,
  raw        jsonb,
  status     text not null default 'unmatched' check (status in ('unmatched','matched','ignored')),
  matched_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.mpesa_transactions (tenant_id, status, trans_time);

create table public.payments (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  sale_id               uuid not null references public.sales(id) on delete cascade,
  method                public.payment_method not null,
  amount                numeric(14,2) not null check (amount > 0),
  reference             text,
  mpesa_transaction_id  uuid unique references public.mpesa_transactions(id),
  received_by           uuid default auth.uid(),
  received_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------- expenses
create table public.expense_categories (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  name             text not null,
  is_delivery_cost boolean not null default false,
  unique (tenant_id, name)
);

create table public.expenses (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  branch_id    uuid not null references public.branches(id),
  category_id  uuid not null references public.expense_categories(id),
  amount       numeric(14,2) not null check (amount > 0),
  description  text,
  spent_on     date not null default current_date,
  shift_id     uuid references public.shifts(id),  -- set when paid from the till
  trip_id      uuid,                               -- FK added in 0003
  receipt_path text,
  recorded_by  uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
create trigger audit after insert or update or delete on public.expenses
  for each row execute function app.audit();

-- ---------------------------------------------------------------- stock takes
create table public.stock_takes (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id),
  location_id uuid not null references public.locations(id),
  status      text not null default 'counting' check (status in ('counting','posted','cancelled')),
  started_by  uuid default auth.uid(),
  started_at  timestamptz not null default now(),
  posted_by   uuid,
  posted_at   timestamptz
);

create table public.stock_take_lines (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  stock_take_id uuid not null references public.stock_takes(id) on delete cascade,
  product_id    uuid not null references public.products(id),
  counted_qty   numeric(14,3) not null check (counted_qty >= 0),  -- base units
  system_qty    numeric(14,3),                                   -- filled when posted
  unique (stock_take_id, product_id)
);

-- ---------------------------------------------------------------- transfers
create table public.transfers (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  transfer_no      text not null,
  from_location_id uuid not null references public.locations(id),
  to_location_id   uuid not null references public.locations(id),
  notes            text,
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  check (from_location_id <> to_location_id)
);

create table public.transfer_items (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  transfer_id uuid not null references public.transfers(id) on delete cascade,
  product_id  uuid not null references public.products(id),
  qty_base    numeric(14,3) not null check (qty_base > 0)
);
