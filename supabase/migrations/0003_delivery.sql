-- =====================================================================
-- 0003_delivery.sql — delivery notes, trips, sign-offs, OTP, exceptions, SMS
-- Goods on a lorry sit in that vehicle's stock location until the customer
-- signs for them or the storekeeper counts them back in.
-- =====================================================================
create type public.dn_status      as enum ('pending','assigned','loaded','partially_delivered','delivered','cancelled');
create type public.trip_status    as enum ('planned','loading','in_transit','closed','cancelled');
create type public.signoff_kind   as enum ('loading','delivery','return');
create type public.exception_kind as enum ('short_loaded','short_delivered','damaged','rejected','missing_on_return','no_otp','other');

create table public.trips (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  branch_id      uuid not null references public.branches(id),
  trip_no        text not null,
  vehicle_id     uuid not null references public.vehicles(id),
  driver_id      uuid not null,
  status         public.trip_status not null default 'planned',
  planned_for    date not null default current_date,
  loaded_by      uuid,           -- storekeeper who counted the load
  departed_at    timestamptz,
  closed_at      timestamptz,
  odometer_start integer,
  odometer_end   integer,
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  unique (tenant_id, trip_no)
);
create unique index one_active_trip_per_vehicle
  on public.trips (vehicle_id) where status in ('loading','in_transit');

create table public.delivery_notes (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  branch_id          uuid not null references public.branches(id),
  sale_id            uuid not null unique references public.sales(id),
  dn_no              text not null,
  source_location_id uuid not null references public.locations(id),
  customer_name      text not null,
  customer_phone     text not null,
  site_address       text,
  site_lat           double precision,
  site_lng           double precision,
  distance_km        numeric(8,1),
  distance_source    text check (distance_source in ('gps','manual')),
  distance_override_reason text,
  delivery_fee       numeric(14,2) not null default 0,
  status             public.dn_status not null default 'pending',
  trip_id            uuid references public.trips(id),
  stop_seq           integer,
  created_at         timestamptz not null default now(),
  delivered_at       timestamptz,
  unique (tenant_id, dn_no)
);

create table public.delivery_note_items (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  dn_id         uuid not null references public.delivery_notes(id) on delete cascade,
  sale_item_id  uuid not null references public.sale_items(id),
  product_id    uuid not null references public.products(id),
  qty_base      numeric(14,3) not null check (qty_base > 0),  -- ordered
  qty_delivered numeric(14,3) not null default 0             -- cumulative across trips
);

-- what went on a specific trip (a DN can need more than one trip)
create table public.trip_items (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  trip_id       uuid not null references public.trips(id) on delete cascade,
  dn_id         uuid not null references public.delivery_notes(id),
  dn_item_id    uuid not null references public.delivery_note_items(id),
  product_id    uuid not null references public.products(id),
  qty_loaded    numeric(14,3) not null default 0 check (qty_loaded >= 0),
  qty_delivered numeric(14,3) not null default 0 check (qty_delivered >= 0),
  qty_returned  numeric(14,3) not null default 0 check (qty_returned >= 0),
  qty_missing   numeric(14,3) not null default 0 check (qty_missing >= 0),
  unique (trip_id, dn_item_id),
  check (qty_delivered + qty_returned + qty_missing <= qty_loaded)
);

-- one row per handover. Immutable; payload_hash fingerprints the quantities signed for.
create table public.signoffs (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  branch_id           uuid not null references public.branches(id),
  trip_id             uuid not null references public.trips(id),
  dn_id               uuid references public.delivery_notes(id),
  kind                public.signoff_kind not null,
  signer_user_id      uuid,           -- staff signer (driver / storekeeper)
  signer_name         text not null,
  signer_phone        text,
  counterpart_user_id uuid,           -- the other side of the handover
  signature_path      text not null,  -- Supabase Storage path
  photo_paths         text[] not null default '{}',
  lat                 double precision,
  lng                 double precision,
  device_id           text,
  otp_verified        boolean not null default false,
  captured_at         timestamptz not null,           -- device time (works offline)
  received_at         timestamptz not null default now(),
  payload             jsonb not null,
  payload_hash        text not null
);
create trigger signoffs_immutable
  before update or delete on public.signoffs
  for each row execute function app.forbid_change();

create table public.delivery_otps (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  dn_id       uuid not null references public.delivery_notes(id) on delete cascade,
  code_hash   text not null,
  sent_to     text not null,
  expires_at  timestamptz not null,
  attempts    integer not null default 0,
  verified_at timestamptz,
  created_at  timestamptz not null default now()
);

create table public.delivery_exceptions (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id),
  trip_id     uuid not null references public.trips(id),
  dn_id       uuid references public.delivery_notes(id),
  trip_item_id uuid references public.trip_items(id),
  kind        public.exception_kind not null,
  qty_base    numeric(14,3),
  value       numeric(14,2),
  notes       text,
  photo_paths text[] not null default '{}',
  reported_by uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolution  text
);

-- SMS outbox: an Edge Function / n8n worker sends these via the provider.
-- No member can read it (it can hold OTP codes) — service role only.
create table public.sms_messages (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  to_phone     text not null,
  body         text not null,
  purpose      text not null,
  ref_id       uuid,
  status       text not null default 'queued' check (status in ('queued','sent','failed')),
  provider     text,
  provider_ref text,
  cost         numeric(10,2),
  error        text,
  created_at   timestamptz not null default now(),
  sent_at      timestamptz
);
create index on public.sms_messages (status, created_at);

alter table public.expenses
  add constraint expenses_trip_fk foreign key (trip_id) references public.trips(id);
