-- =====================================================================
-- 0004_functions.sql — business operations as RPCs.
-- All writes to the ledger, sales, trips and sign-offs go through these
-- SECURITY DEFINER functions; clients have no direct insert rights there.
-- =====================================================================

-- ---------------------------------------------------------------- helpers
create or replace function app.haversine_km(lat1 float8, lng1 float8, lat2 float8, lng2 float8)
returns numeric language sql immutable as $$
  select (2 * 6371 * asin(sqrt(
           power(sin(radians(lat2 - lat1) / 2), 2) +
           cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
         )))::numeric
$$;

create or replace function app.delivery_fee(p_branch uuid, p_km numeric)
returns numeric language sql stable as $$
  select case
           when p_km is null or p_km <= b.free_delivery_radius_km then 0
           else greatest(b.delivery_min_fee,
                         round((p_km - b.free_delivery_radius_km) * b.delivery_rate_per_km))
         end
    from public.branches b where b.id = p_branch
$$;

create or replace function app.queue_sms(p_tenant uuid, p_to text, p_body text, p_purpose text, p_ref uuid)
returns void language sql as $$
  insert into public.sms_messages (tenant_id, to_phone, body, purpose, ref_id)
  values (p_tenant, p_to, p_body, p_purpose, p_ref)
$$;

create or replace function app.hash_payload(p jsonb)
returns text language sql immutable set search_path = public, extensions as $$
  select encode(digest(p::text, 'sha256'), 'hex')
$$;

-- ---------------------------------------------------------------- onboarding
-- Called by a newly signed-up user: creates the business, first branch,
-- default locations, units and expense categories; caller becomes owner.
create or replace function public.create_tenant(
  p_name text, p_slug text, p_owner_name text, p_branch_name text, p_branch_code text,
  p_phone text default null)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare t uuid; b uuid;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;

  insert into tenants (name, slug, phone) values (p_name, lower(p_slug), p_phone) returning id into t;
  insert into branches (tenant_id, name, code, phone)
  values (t, p_branch_name, upper(p_branch_code), p_phone) returning id into b;
  insert into memberships (tenant_id, user_id, role, full_name, phone)
  values (t, auth.uid(), 'owner', p_owner_name, p_phone);
  insert into locations (tenant_id, branch_id, name, kind)
  values (t, b, 'Shop floor', 'shop'), (t, b, 'Yard', 'yard');

  insert into units (tenant_id, name, symbol) values
    (t,'Piece','pc'),(t,'Kilogram','kg'),(t,'Bag','bag'),(t,'Metre','m'),(t,'Litre','L'),
    (t,'Box','box'),(t,'Bundle','bdl'),(t,'Roll','roll'),(t,'Length','len'),(t,'Tonne','t'),
    (t,'Tin','tin'),(t,'Packet','pkt');

  insert into expense_categories (tenant_id, name, is_delivery_cost) values
    (t,'Fuel',true),(t,'Driver allowance',true),(t,'Vehicle repairs & service',true),
    (t,'Turnboys / offloading',true),(t,'Rent',false),(t,'Salaries',false),
    (t,'Electricity & water',false),(t,'Licences & permits',false),(t,'Other',false);
  return t;
end $$;

create or replace function public.create_branch(
  p_tenant uuid, p_name text, p_code text, p_lat float8 default null, p_lng float8 default null)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare b uuid;
begin
  perform app.require_role(p_tenant, array['owner']::member_role[]);
  insert into branches (tenant_id, name, code, lat, lng)
  values (p_tenant, p_name, upper(p_code), p_lat, p_lng) returning id into b;
  insert into locations (tenant_id, branch_id, name, kind)
  values (p_tenant, b, 'Shop floor', 'shop'), (p_tenant, b, 'Yard', 'yard');
  return b;
end $$;

-- staff accounts are created by an Edge Function (auth admin invite), which then calls this
create or replace function public.add_member(
  p_tenant uuid, p_user uuid, p_role member_role, p_full_name text,
  p_phone text default null, p_branch uuid default null)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare m memberships; id_ uuid;
begin
  m := app.require_role(p_tenant, array['manager']::member_role[], p_branch);
  if p_role in ('owner','manager') and m.role <> 'owner' then
    raise exception 'only the owner can add managers';
  end if;
  insert into memberships (tenant_id, user_id, role, full_name, phone, branch_id)
  values (p_tenant, p_user, p_role, p_full_name, p_phone, p_branch) returning id into id_;
  return id_;
end $$;

create or replace function public.set_my_pin(p_tenant uuid, p_pin text)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
begin
  if p_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN must be 4-6 digits'; end if;
  update memberships set pin_hash = crypt(p_pin, gen_salt('bf'))
   where tenant_id = p_tenant and user_id = auth.uid();
end $$;

-- opening balances when a shop starts using the system
create or replace function public.post_opening_stock(p_location uuid, p_lines jsonb)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
declare l locations; line jsonb;
begin
  select * into l from locations where id = p_location;
  if not found then raise exception 'location not found'; end if;
  perform app.require_role(l.tenant_id, array['manager']::member_role[], l.branch_id);
  for line in select * from jsonb_array_elements(p_lines) loop
    insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                 unit_cost_base, movement_type, reason)
    values (l.tenant_id, l.branch_id, l.id, (line->>'product_id')::uuid,
            (line->>'qty_base')::numeric, (line->>'unit_cost_base')::numeric, 'opening', 'Opening stock');
  end loop;
end $$;

-- ---------------------------------------------------------------- shifts
create or replace function public.open_shift(p_branch uuid, p_float numeric)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare b branches; s uuid;
begin
  select * into b from branches where id = p_branch;
  perform app.require_role(b.tenant_id, array['cashier','manager']::member_role[], p_branch);
  insert into shifts (tenant_id, branch_id, cashier_id, opening_float)
  values (b.tenant_id, p_branch, auth.uid(), coalesce(p_float, 0)) returning id into s;
  return s;
end $$;

create or replace function public.close_shift(p_shift uuid, p_counted_cash numeric, p_notes text default null)
returns public.shifts language plpgsql security definer set search_path = public, app, extensions as $$
declare s shifts; v_expected numeric;
begin
  select * into s from shifts where id = p_shift for update;
  if not found or s.status <> 'open' then raise exception 'shift is not open'; end if;
  if s.cashier_id <> auth.uid() then
    perform app.require_role(s.tenant_id, array['manager']::member_role[], s.branch_id);
  end if;

  select s.opening_float
       + coalesce((select sum(p.amount) from payments p join sales x on x.id = p.sale_id
                    where x.shift_id = s.id and x.status = 'completed' and p.method = 'cash'), 0)
       - coalesce((select sum(e.amount) from expenses e where e.shift_id = s.id), 0)
    into v_expected;

  update shifts set status = 'closed', closed_at = now(), expected_cash = v_expected,
                    counted_cash = p_counted_cash, notes = p_notes
   where id = s.id returning * into s;
  return s;
end $$;

-- ---------------------------------------------------------------- purchasing
create or replace function public.post_goods_receipt(p_grn uuid)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
declare g goods_receipts; v_total numeric; r record; v_alloc numeric;
begin
  select * into g from goods_receipts where id = p_grn for update;
  if not found then raise exception 'GRN not found'; end if;
  perform app.require_role(g.tenant_id, array['manager','storekeeper']::member_role[], g.branch_id);
  if g.posted then raise exception 'GRN already posted'; end if;

  if exists (select 1 from goods_receipt_items gi
              left join product_units pu on pu.product_id = gi.product_id and pu.unit_id = gi.unit_id
             where gi.grn_id = p_grn and pu.id is null) then
    raise exception 'a GRN line uses a unit not set up for that product';
  end if;

  select coalesce(sum(qty * unit_price), 0) into v_total from goods_receipt_items where grn_id = p_grn;
  if v_total = 0 and not exists (select 1 from goods_receipt_items where grn_id = p_grn) then
    raise exception 'GRN has no lines';
  end if;

  for r in select gi.*, pu.factor from goods_receipt_items gi
             join product_units pu on pu.product_id = gi.product_id and pu.unit_id = gi.unit_id
            where gi.grn_id = p_grn loop
    v_alloc := case when v_total > 0 then g.landed_costs * (r.qty * r.unit_price) / v_total else 0 end;
    insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                 unit_cost_base, movement_type, ref_table, ref_id)
    values (g.tenant_id, g.branch_id, r.location_id, r.product_id, r.qty * r.factor,
            (r.qty * r.unit_price + v_alloc) / (r.qty * r.factor),
            'purchase_receipt', 'goods_receipts', g.id);
  end loop;

  update goods_receipts set posted = true, posted_at = now(), posted_by = auth.uid() where id = p_grn;
  if g.po_id is not null then
    update purchase_orders set status = 'received' where id = g.po_id;
  end if;
end $$;

-- ---------------------------------------------------------------- sales
-- p = {
--   client_uuid, branch_id, shift_id, location_id?, sold_at?,
--   customer: {name, phone}?, discount?,
--   requires_delivery?, delivery: {site_address, lat, lng} | {distance_km, override_reason},
--   items:    [{product_id, unit_id, qty, unit_price?, discount?}],
--   payments: [{method, amount, reference?, mpesa_transaction_id?}]
-- }
create or replace function public.post_sale(p jsonb)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare
  b          branches;
  tn         tenants;
  m          memberships;
  v_sale     uuid;
  v_shift    shifts;
  v_loc      uuid    := nullif(p->>'location_id','')::uuid;
  v_delivery boolean := coalesce((p->>'requires_delivery')::boolean, false);
  v_discount numeric := coalesce((p->>'discount')::numeric, 0);
  it         jsonb;
  pay        jsonb;
  v_pid      uuid;
  v_uid      uuid;
  v_qty      numeric;
  v_factor   numeric;
  v_list     numeric;
  v_price    numeric;
  v_ldisc    numeric;
  v_cost     numeric;
  v_name     text;
  v_gross    numeric := 0;
  v_subtotal numeric := 0;
  v_disc_all numeric := 0;
  v_fee      numeric := 0;
  v_total    numeric;
  v_paid     numeric := 0;
  v_amt      numeric;
  v_km       numeric;
  v_src      text;
  v_customer uuid;
  v_cname    text;
  v_cphone   text;
  v_dn       uuid;
  v_si       uuid;
  v_mp       uuid;
begin
  select * into b from branches where id = (p->>'branch_id')::uuid and active;
  if not found then raise exception 'unknown branch'; end if;
  select * into tn from tenants where id = b.tenant_id;
  m := app.require_role(b.tenant_id, array['cashier','manager']::member_role[], b.id);

  -- idempotent: a POS that retries after going offline gets the same sale back
  select id into v_sale from sales where tenant_id = b.tenant_id and client_uuid = (p->>'client_uuid')::uuid;
  if found then return v_sale; end if;

  select * into v_shift from shifts
   where id = (p->>'shift_id')::uuid and branch_id = b.id and cashier_id = auth.uid() and status = 'open';
  if not found then raise exception 'open a shift before selling'; end if;

  if jsonb_array_length(coalesce(p->'items', '[]'::jsonb)) = 0 then
    raise exception 'sale has no items';
  end if;

  v_cname  := nullif(trim(p->'customer'->>'name'), '');
  v_cphone := nullif(trim(p->'customer'->>'phone'), '');
  if v_cphone is not null then
    insert into customers (tenant_id, name, phone) values (b.tenant_id, coalesce(v_cname, 'Customer'), v_cphone)
    on conflict (tenant_id, phone) do update
       set name = case when excluded.name = 'Customer' then customers.name else excluded.name end
    returning id, name into v_customer, v_cname;
  elsif v_delivery then
    raise exception 'a delivery needs the customer''s phone number';
  end if;

  if v_delivery then
    v_loc := coalesce(v_loc, (select id from locations where branch_id = b.id and kind = 'yard' and active order by name limit 1));
    if nullif(p->'delivery'->>'distance_km','') is not null then
      v_km := (p->'delivery'->>'distance_km')::numeric;
      v_src := 'manual';
      if coalesce(trim(p->'delivery'->>'override_reason'), '') = '' then
        raise exception 'a typed-in distance needs a reason';
      end if;
    elsif b.lat is not null and nullif(p->'delivery'->>'lat','') is not null then
      v_km := round(app.haversine_km(b.lat, b.lng, (p->'delivery'->>'lat')::float8,
                                     (p->'delivery'->>'lng')::float8) * b.road_factor, 1);
      v_src := 'gps';
    else
      raise exception 'a delivery needs the site location (pin) or a distance';
    end if;
    v_fee := app.delivery_fee(b.id, v_km);
  end if;

  if v_loc is null or not exists (select 1 from locations where id = v_loc and branch_id = b.id and kind <> 'vehicle') then
    raise exception 'choose the stock location to sell from';
  end if;

  insert into sales (tenant_id, branch_id, sale_no, client_uuid, shift_id, cashier_id, customer_id,
                     requires_delivery, discount, delivery_fee, sold_at)
  values (b.tenant_id, b.id, app.next_doc_no(b.tenant_id, b.id, 'S'), (p->>'client_uuid')::uuid,
          v_shift.id, auth.uid(), v_customer, v_delivery, v_discount, v_fee,
          coalesce((p->>'sold_at')::timestamptz, now()))
  returning id into v_sale;

  if v_delivery then
    insert into delivery_notes (tenant_id, branch_id, sale_id, dn_no, source_location_id,
                                customer_name, customer_phone, site_address, site_lat, site_lng,
                                distance_km, distance_source, distance_override_reason, delivery_fee)
    values (b.tenant_id, b.id, v_sale, app.next_doc_no(b.tenant_id, b.id, 'DN'), v_loc,
            coalesce(v_cname, 'Customer'), v_cphone, p->'delivery'->>'site_address',
            nullif(p->'delivery'->>'lat','')::float8, nullif(p->'delivery'->>'lng','')::float8,
            v_km, v_src, nullif(p->'delivery'->>'override_reason',''), v_fee)
    returning id into v_dn;
  end if;

  for it in select * from jsonb_array_elements(p->'items') loop
    v_pid   := (it->>'product_id')::uuid;
    v_uid   := (it->>'unit_id')::uuid;
    v_qty   := (it->>'qty')::numeric;
    v_ldisc := coalesce((it->>'discount')::numeric, 0);

    v_factor := (select pu.factor from product_units pu join products pr on pr.id = pu.product_id
                  where pu.product_id = v_pid and pu.unit_id = v_uid
                    and pr.tenant_id = b.tenant_id and pr.active);
    if v_factor is null then raise exception 'product % cannot be sold in that unit', v_pid; end if;

    v_list := (select price from branch_prices where branch_id = b.id and product_id = v_pid and unit_id = v_uid);
    if v_list is null then raise exception 'no price set for product % in this branch', v_pid; end if;

    v_price := coalesce((it->>'unit_price')::numeric, v_list);
    if v_price <> v_list and m.role not in ('owner','manager') then
      raise exception 'only a manager can change a price';
    end if;

    v_cost := coalesce((select avg_cost_base from product_costs where branch_id = b.id and product_id = v_pid), 0);

    insert into sale_items (tenant_id, sale_id, product_id, unit_id, qty, unit_factor,
                            list_price, unit_price, discount, unit_cost_base)
    values (b.tenant_id, v_sale, v_pid, v_uid, v_qty, v_factor, v_list, v_price, v_ldisc, v_cost)
    returning id into v_si;

    v_gross    := v_gross + v_qty * v_list;
    v_subtotal := v_subtotal + v_qty * v_price - v_ldisc;
    v_disc_all := v_disc_all + v_qty * (v_list - v_price) + v_ldisc;

    if v_delivery then
      insert into delivery_note_items (tenant_id, dn_id, sale_item_id, product_id, qty_base)
      values (b.tenant_id, v_dn, v_si, v_pid, v_qty * v_factor);
    else
      if not tn.allow_negative_stock
         and coalesce((select qty from location_stock where location_id = v_loc and product_id = v_pid), 0) < v_qty * v_factor then
        select name into v_name from products where id = v_pid;
        raise exception 'not enough stock of % at this location', v_name;
      end if;
      insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                   movement_type, ref_table, ref_id)
      values (b.tenant_id, b.id, v_loc, v_pid, -(v_qty * v_factor), 'sale', 'sales', v_sale);
    end if;
  end loop;

  v_disc_all := v_disc_all + v_discount;
  if m.role not in ('owner','manager') and v_gross > 0
     and v_disc_all / v_gross * 100 > tn.cashier_discount_limit_pct then
    raise exception 'discount above the cashier limit (% %%) needs a manager', tn.cashier_discount_limit_pct;
  end if;

  v_total := round(v_subtotal - v_discount + v_fee, 2);
  if v_total < 0 then raise exception 'total cannot be negative'; end if;

  for pay in select * from jsonb_array_elements(coalesce(p->'payments', '[]'::jsonb)) loop
    v_mp := null;
    if pay->>'method' = 'mpesa' then
      update mpesa_transactions set status = 'matched', matched_at = now()
       where id = (pay->>'mpesa_transaction_id')::uuid and tenant_id = b.tenant_id and status = 'unmatched'
      returning id, amount into v_mp, v_amt;
      if v_mp is null then raise exception 'M-Pesa payment not found or already used'; end if;
    else
      v_amt := (pay->>'amount')::numeric;
    end if;
    insert into payments (tenant_id, sale_id, method, amount, reference, mpesa_transaction_id)
    values (b.tenant_id, v_sale, (pay->>'method')::payment_method, v_amt, pay->>'reference', v_mp);
    v_paid := v_paid + v_amt;
  end loop;

  if abs(v_paid - v_total) > 0.009 then
    raise exception 'sale must be paid in full: total %, paid %', v_total, v_paid;
  end if;

  update sales set subtotal = round(v_subtotal, 2), total = v_total where id = v_sale;
  return v_sale;
end $$;

create or replace function public.void_sale(p_sale uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
declare s sales; dn delivery_notes; mv record;
begin
  select * into s from sales where id = p_sale for update;
  if not found or s.status <> 'completed' then raise exception 'sale cannot be voided'; end if;
  perform app.require_role(s.tenant_id, array['manager']::member_role[], s.branch_id);
  if coalesce(trim(p_reason), '') = '' then raise exception 'give a reason for the void'; end if;

  if s.requires_delivery then
    select * into dn from delivery_notes where sale_id = s.id for update;
    if dn.status not in ('pending','assigned') then
      raise exception 'goods already loaded or delivered: receive them back first';
    end if;
    update delivery_notes set status = 'cancelled', trip_id = null where id = dn.id;
  else
    for mv in select * from stock_movements where ref_table = 'sales' and ref_id = s.id and movement_type = 'sale' loop
      insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                   movement_type, ref_table, ref_id, reason)
      values (mv.tenant_id, mv.branch_id, mv.location_id, mv.product_id, -mv.qty_base,
              'sale_return', 'sales', s.id, 'Void: ' || p_reason);
    end loop;
  end if;

  update sales set status = 'voided', voided_at = now(), voided_by = auth.uid(), void_reason = p_reason
   where id = s.id;
end $$;

-- ---------------------------------------------------------------- trips
create or replace function public.create_trip(p_branch uuid, p_vehicle uuid, p_driver uuid, p_dn_ids uuid[])
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare b branches; v_trip uuid; i int; dn delivery_notes;
begin
  select * into b from branches where id = p_branch;
  perform app.require_role(b.tenant_id, array['manager','storekeeper']::member_role[], p_branch);
  if not exists (select 1 from vehicles where id = p_vehicle and branch_id = p_branch and active) then
    raise exception 'vehicle not found in this branch';
  end if;
  if not exists (select 1 from memberships where tenant_id = b.tenant_id and user_id = p_driver
                    and role = 'driver' and active and (branch_id is null or branch_id = p_branch)) then
    raise exception 'driver not found in this branch';
  end if;
  if coalesce(array_length(p_dn_ids, 1), 0) = 0 then raise exception 'add at least one delivery'; end if;

  insert into trips (tenant_id, branch_id, trip_no, vehicle_id, driver_id)
  values (b.tenant_id, p_branch, app.next_doc_no(b.tenant_id, p_branch, 'T'), p_vehicle, p_driver)
  returning id into v_trip;

  for i in 1 .. array_length(p_dn_ids, 1) loop
    select * into dn from delivery_notes where id = p_dn_ids[i] for update;
    if not found or dn.branch_id <> p_branch or dn.trip_id is not null
       or dn.status not in ('pending','partially_delivered') then
      raise exception 'delivery % is not available for a trip', p_dn_ids[i];
    end if;
    update delivery_notes set trip_id = v_trip, stop_seq = i, status = 'assigned' where id = dn.id;
  end loop;
  return v_trip;
end $$;

-- storekeeper records what was actually put on the lorry
-- p_lines = [{dn_item_id, qty_loaded}]  (base units)
create or replace function public.set_trip_load(p_trip uuid, p_lines jsonb)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
declare t trips; line jsonb; di record; v_qty numeric;
begin
  select * into t from trips where id = p_trip for update;
  if not found or t.status not in ('planned','loading') then raise exception 'trip is not open for loading'; end if;
  perform app.require_role(t.tenant_id, array['manager','storekeeper']::member_role[], t.branch_id);

  for line in select * from jsonb_array_elements(p_lines) loop
    select i.*, d.trip_id into di from delivery_note_items i join delivery_notes d on d.id = i.dn_id
     where i.id = (line->>'dn_item_id')::uuid;
    if not found or di.trip_id is distinct from t.id then raise exception 'item is not on this trip'; end if;
    v_qty := (line->>'qty_loaded')::numeric;
    if v_qty < 0 or v_qty > di.qty_base - di.qty_delivered then
      raise exception 'loaded quantity must be between 0 and %', di.qty_base - di.qty_delivered;
    end if;
    insert into trip_items (tenant_id, trip_id, dn_id, dn_item_id, product_id, qty_loaded)
    values (t.tenant_id, t.id, di.dn_id, di.id, di.product_id, v_qty)
    on conflict (trip_id, dn_item_id) do update set qty_loaded = excluded.qty_loaded;
  end loop;

  update trips set status = 'loading', loaded_by = auth.uid() where id = t.id;
end $$;

-- ① driver signs for the load on his own phone -> stock moves yard -> vehicle
-- p = {signature_path, photo_paths[], lat, lng, device_id, captured_at, pin, odometer_start}
create or replace function public.sign_loading(p_trip uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare
  t trips; tn tenants; m memberships; v_vloc uuid; v_reg text; r record;
  v_payload jsonb; v_sig uuid; v_driver_phone text;
begin
  select * into t from trips where id = p_trip for update;
  if not found then raise exception 'trip not found'; end if;
  m := app.require_role(t.tenant_id, array['driver']::member_role[], t.branch_id);
  if t.driver_id <> auth.uid() then raise exception 'only the assigned driver can sign for this load'; end if;
  if t.status <> 'loading' then raise exception 'the load has not been counted yet'; end if;
  perform app.check_pin(m, p->>'pin');
  if coalesce(p->>'signature_path', '') = '' then raise exception 'signature required'; end if;
  if jsonb_array_length(coalesce(p->'photo_paths', '[]'::jsonb)) = 0 then
    raise exception 'take a photo of the loaded vehicle';
  end if;

  select * into tn from tenants where id = t.tenant_id;
  select l.id, v.reg_no into v_vloc, v_reg from locations l join vehicles v on v.id = l.vehicle_id
   where l.vehicle_id = t.vehicle_id;

  select jsonb_agg(jsonb_build_object('trip_item_id', ti.id, 'dn_id', ti.dn_id,
                                      'product_id', ti.product_id, 'qty_loaded', ti.qty_loaded) order by ti.id)
    into v_payload from trip_items ti where ti.trip_id = t.id and ti.qty_loaded > 0;
  if v_payload is null then raise exception 'nothing has been loaded'; end if;

  for r in select ti.*, d.source_location_id, i.qty_base, i.qty_delivered as dn_delivered, pr.name as product_name
             from trip_items ti
             join delivery_notes d on d.id = ti.dn_id
             join delivery_note_items i on i.id = ti.dn_item_id
             join products pr on pr.id = ti.product_id
            where ti.trip_id = t.id loop
    if r.qty_loaded > 0 then
      if not tn.allow_negative_stock
         and coalesce((select qty from location_stock where location_id = r.source_location_id
                         and product_id = r.product_id), 0) < r.qty_loaded then
        raise exception 'not enough % in stock to load', r.product_name;
      end if;
      insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                   movement_type, ref_table, ref_id)
      values (t.tenant_id, t.branch_id, r.source_location_id, r.product_id, -r.qty_loaded, 'load', 'trips', t.id),
             (t.tenant_id, t.branch_id, v_vloc,               r.product_id,  r.qty_loaded, 'load', 'trips', t.id);
    end if;
    if r.qty_loaded < r.qty_base - r.dn_delivered then
      insert into delivery_exceptions (tenant_id, branch_id, trip_id, dn_id, trip_item_id, kind, qty_base, notes)
      values (t.tenant_id, t.branch_id, t.id, r.dn_id, r.id, 'short_loaded',
              r.qty_base - r.dn_delivered - r.qty_loaded, 'Loaded less than ordered');
    end if;
  end loop;

  insert into signoffs (tenant_id, branch_id, trip_id, kind, signer_user_id, signer_name, signer_phone,
                        counterpart_user_id, signature_path, photo_paths, lat, lng, device_id,
                        captured_at, payload, payload_hash)
  values (t.tenant_id, t.branch_id, t.id, 'loading', auth.uid(), m.full_name, m.phone, t.loaded_by,
          p->>'signature_path', array(select jsonb_array_elements_text(p->'photo_paths')),
          (p->>'lat')::float8, (p->>'lng')::float8, p->>'device_id',
          coalesce((p->>'captured_at')::timestamptz, now()), v_payload, app.hash_payload(v_payload))
  returning id into v_sig;

  update trips set status = 'in_transit', departed_at = now(),
                   odometer_start = coalesce((p->>'odometer_start')::int, odometer_start)
   where id = t.id;

  -- deliveries that got nothing on this lorry go back to the queue
  update delivery_notes d set status = case when exists (select 1 from delivery_note_items i
                                                           where i.dn_id = d.id and i.qty_delivered > 0)
                                            then 'partially_delivered'::dn_status else 'pending'::dn_status end,
                              trip_id = null, stop_seq = null
   where d.trip_id = t.id
     and not exists (select 1 from trip_items ti where ti.trip_id = t.id and ti.dn_id = d.id and ti.qty_loaded > 0);
  update delivery_notes set status = 'loaded' where trip_id = t.id and status = 'assigned';

  v_driver_phone := m.phone;
  perform app.queue_sms(t.tenant_id, d.customer_phone,
            'Hello ' || d.customer_name || ', your order ' || d.dn_no || ' from ' || tn.name ||
            ' is on the way on ' || v_reg || '. Driver: ' || m.full_name ||
            coalesce(' ' || v_driver_phone, '') || '.', 'dispatch', d.id)
    from delivery_notes d where d.trip_id = t.id and d.status = 'loaded';
  return v_sig;
end $$;

-- driver asks for the customer's delivery code; it goes ONLY to the customer
create or replace function public.request_delivery_otp(p_dn uuid)
returns timestamptz language plpgsql security definer set search_path = public, app, extensions as $$
declare d delivery_notes; t trips; tn tenants; v_code text; v_exp timestamptz := now() + interval '12 hours';
begin
  select * into d from delivery_notes where id = p_dn;
  if not found then raise exception 'delivery not found'; end if;
  select * into t from trips where id = d.trip_id;
  perform app.require_role(d.tenant_id, array['driver']::member_role[], d.branch_id);
  if t.driver_id is distinct from auth.uid() or t.status <> 'in_transit' or d.status <> 'loaded' then
    raise exception 'this delivery is not on your active trip';
  end if;
  if (select count(*) from delivery_otps where dn_id = p_dn and created_at > now() - interval '1 hour') >= 3 then
    raise exception 'too many codes requested, call the office';
  end if;

  select * into tn from tenants where id = d.tenant_id;
  v_code := lpad(((('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  insert into delivery_otps (tenant_id, dn_id, code_hash, sent_to, expires_at)
  values (d.tenant_id, d.id, app.hash_payload(to_jsonb(d.id::text || ':' || v_code)), d.customer_phone, v_exp);

  perform app.queue_sms(d.tenant_id, d.customer_phone,
            tn.name || ': your delivery code for ' || d.dn_no || ' is ' || v_code ||
            '. Check your goods first, then give this code to the driver.', 'delivery_otp', d.id);
  return v_exp;
end $$;

-- ② customer signs on the driver's phone -> stock leaves the vehicle
-- p = {lines:[{trip_item_id, qty_delivered, reason_kind?, notes?}], otp | no_otp_reason,
--      signer_name, signer_phone, signature_path, photo_paths[], lat, lng, device_id, captured_at, pin}
-- Returns {ok:false,error} for a wrong code so failed attempts are still counted.
create or replace function public.sign_delivery(p_dn uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public, app, extensions as $$
declare
  d delivery_notes; t trips; tn tenants; m memberships; o delivery_otps; ti trip_items;
  line jsonb; v_vloc uuid; v_qty numeric; v_left numeric; v_otp_ok boolean := false;
  v_payload jsonb; v_sig uuid; v_done boolean; v_items int;
begin
  select * into d from delivery_notes where id = p_dn for update;
  if not found then raise exception 'delivery not found'; end if;
  select * into t from trips where id = d.trip_id;
  m := app.require_role(d.tenant_id, array['driver']::member_role[], d.branch_id);
  if t.driver_id is distinct from auth.uid() or t.status <> 'in_transit' then
    raise exception 'this delivery is not on your active trip';
  end if;
  if d.status <> 'loaded' then raise exception 'this delivery has already been signed for'; end if;
  perform app.check_pin(m, p->>'pin');
  if coalesce(p->>'signature_path', '') = '' then raise exception 'customer signature required'; end if;
  if coalesce(trim(p->>'signer_name'), '') = '' then raise exception 'enter the name of the person receiving'; end if;

  -- every line on the lorry for this customer must be confirmed
  if exists (select 1 from trip_items x where x.trip_id = t.id and x.dn_id = d.id and x.qty_loaded > 0
               and x.id not in (select (e->>'trip_item_id')::uuid from jsonb_array_elements(p->'lines') e)) then
    raise exception 'confirm the quantity for every item';
  end if;

  if coalesce(p->>'otp', '') <> '' then
    select * into o from delivery_otps where dn_id = d.id and verified_at is null
     order by created_at desc limit 1 for update;
    if not found or o.expires_at < now() then
      return jsonb_build_object('ok', false, 'error', 'code expired, request a new one');
    end if;
    if o.attempts >= 5 then
      return jsonb_build_object('ok', false, 'error', 'too many wrong attempts, request a new code');
    end if;
    if o.code_hash <> app.hash_payload(to_jsonb(d.id::text || ':' || (p->>'otp'))) then
      update delivery_otps set attempts = attempts + 1 where id = o.id;
      return jsonb_build_object('ok', false, 'error', 'wrong code');
    end if;
    update delivery_otps set verified_at = now() where id = o.id;
    v_otp_ok := true;
  elsif coalesce(trim(p->>'no_otp_reason'), '') = '' then
    raise exception 'enter the customer''s code, or give a reason why there is none';
  end if;

  select * into tn from tenants where id = d.tenant_id;
  select id into v_vloc from locations where vehicle_id = t.vehicle_id;

  for line in select * from jsonb_array_elements(p->'lines') loop
    select * into ti from trip_items where id = (line->>'trip_item_id')::uuid and trip_id = t.id and dn_id = d.id for update;
    if not found then raise exception 'line is not part of this delivery'; end if;
    v_qty  := (line->>'qty_delivered')::numeric;
    v_left := ti.qty_loaded - ti.qty_delivered;
    if v_qty < 0 or v_qty > v_left then raise exception 'delivered quantity must be between 0 and %', v_left; end if;

    if v_qty > 0 then
      update trip_items set qty_delivered = qty_delivered + v_qty where id = ti.id;
      update delivery_note_items set qty_delivered = qty_delivered + v_qty where id = ti.dn_item_id;
      insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                   movement_type, ref_table, ref_id)
      values (d.tenant_id, d.branch_id, v_vloc, ti.product_id, -v_qty, 'deliver', 'delivery_notes', d.id);
    end if;
    if v_qty < v_left then
      insert into delivery_exceptions (tenant_id, branch_id, trip_id, dn_id, trip_item_id, kind, qty_base, notes)
      values (d.tenant_id, d.branch_id, t.id, d.id, ti.id,
              coalesce(nullif(line->>'reason_kind', ''), 'short_delivered')::exception_kind,
              v_left - v_qty, line->>'notes');
    end if;
  end loop;

  if not v_otp_ok then
    insert into delivery_exceptions (tenant_id, branch_id, trip_id, dn_id, kind, notes)
    values (d.tenant_id, d.branch_id, t.id, d.id, 'no_otp', p->>'no_otp_reason');
  end if;

  v_payload := jsonb_build_object('dn_id', d.id, 'lines', p->'lines', 'signer_name', p->>'signer_name',
                                  'otp_verified', v_otp_ok);
  insert into signoffs (tenant_id, branch_id, trip_id, dn_id, kind, signer_name, signer_phone,
                        counterpart_user_id, signature_path, photo_paths, lat, lng, device_id,
                        otp_verified, captured_at, payload, payload_hash)
  values (d.tenant_id, d.branch_id, t.id, d.id, 'delivery', p->>'signer_name', p->>'signer_phone',
          auth.uid(), p->>'signature_path',
          array(select jsonb_array_elements_text(coalesce(p->'photo_paths', '[]'::jsonb))),
          (p->>'lat')::float8, (p->>'lng')::float8, p->>'device_id', v_otp_ok,
          coalesce((p->>'captured_at')::timestamptz, now()), v_payload, app.hash_payload(v_payload))
  returning id into v_sig;

  select bool_and(qty_delivered >= qty_base), count(*) into v_done, v_items
    from delivery_note_items where dn_id = d.id;
  update delivery_notes
     set status = case when v_done then 'delivered'::dn_status else 'partially_delivered'::dn_status end,
         delivered_at = case when v_done then now() else delivered_at end
   where id = d.id;

  perform app.queue_sms(d.tenant_id, d.customer_phone,
            tn.name || ': ' || d.dn_no || ' delivered, received by ' || (p->>'signer_name') || ' at ' ||
            to_char(now() at time zone 'Africa/Nairobi', 'DD Mon HH24:MI') ||
            case when v_done then '.' else ' (part delivery, balance to follow).' end ||
            coalesce(' Problem? Call ' || tn.phone, ''), 'delivered', d.id);

  return jsonb_build_object('ok', true, 'signoff_id', v_sig);
end $$;

-- ③ storekeeper counts back whatever is still on the lorry; anything not
-- returned is written off and flagged against the trip (and its driver)
-- p = {lines:[{trip_item_id, qty_returned, damaged_qty?}], signature_path, photo_paths[], pin, odometer_end}
create or replace function public.receive_trip_return(p_trip uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare
  t trips; m memberships; drv memberships; r record; line jsonb; v_vloc uuid;
  v_ret numeric; v_dmg numeric; v_miss numeric; v_left numeric; v_cost numeric;
  v_payload jsonb; v_sig uuid;
begin
  select * into t from trips where id = p_trip for update;
  if not found or t.status <> 'in_transit' then raise exception 'trip is not on the road'; end if;
  m := app.require_role(t.tenant_id, array['manager','storekeeper']::member_role[], t.branch_id);
  perform app.check_pin(m, p->>'pin');
  if coalesce(p->>'signature_path', '') = '' then raise exception 'signature required'; end if;
  select * into drv from memberships where tenant_id = t.tenant_id and user_id = t.driver_id;
  select id into v_vloc from locations where vehicle_id = t.vehicle_id;

  for r in select ti.*, d.source_location_id from trip_items ti join delivery_notes d on d.id = ti.dn_id
            where ti.trip_id = t.id and ti.qty_loaded - ti.qty_delivered - ti.qty_returned - ti.qty_missing > 0 loop
    v_left := r.qty_loaded - r.qty_delivered - r.qty_returned - r.qty_missing;
    line := null;
    select e into line from jsonb_array_elements(coalesce(p->'lines', '[]'::jsonb)) e
     where (e->>'trip_item_id')::uuid = r.id;
    if line is null then raise exception 'count every item still on the vehicle'; end if;
    v_ret  := coalesce((line->>'qty_returned')::numeric, 0);
    v_dmg  := coalesce((line->>'damaged_qty')::numeric, 0);
    if v_ret < 0 or v_ret > v_left or v_dmg < 0 or v_dmg > v_ret then
      raise exception 'returned quantity must be between 0 and %', v_left;
    end if;
    v_miss := v_left - v_ret;
    v_cost := coalesce((select avg_cost_base from product_costs where branch_id = t.branch_id and product_id = r.product_id), 0);

    if v_ret > 0 then
      insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                   movement_type, ref_table, ref_id)
      values (t.tenant_id, t.branch_id, v_vloc,               r.product_id, -v_ret, 'unload_return', 'trips', t.id),
             (t.tenant_id, t.branch_id, r.source_location_id, r.product_id,  v_ret, 'unload_return', 'trips', t.id);
    end if;
    if v_dmg > 0 then
      insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                   movement_type, ref_table, ref_id, reason)
      values (t.tenant_id, t.branch_id, r.source_location_id, r.product_id, -v_dmg, 'damage', 'trips', t.id,
              'Damaged on trip ' || t.trip_no);
      insert into delivery_exceptions (tenant_id, branch_id, trip_id, dn_id, trip_item_id, kind, qty_base, value, notes)
      values (t.tenant_id, t.branch_id, t.id, r.dn_id, r.id, 'damaged', v_dmg, round(v_dmg * v_cost, 2),
              'Returned damaged');
    end if;
    if v_miss > 0 then
      insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                   movement_type, ref_table, ref_id, reason)
      values (t.tenant_id, t.branch_id, v_vloc, r.product_id, -v_miss, 'adjustment', 'trips', t.id,
              'Missing on return of trip ' || t.trip_no);
      insert into delivery_exceptions (tenant_id, branch_id, trip_id, dn_id, trip_item_id, kind, qty_base, value, notes)
      values (t.tenant_id, t.branch_id, t.id, r.dn_id, r.id, 'missing_on_return', v_miss, round(v_miss * v_cost, 2),
              'Not delivered and not returned. Driver: ' || coalesce(drv.full_name, '?'));
    end if;
    update trip_items set qty_returned = qty_returned + v_ret, qty_missing = qty_missing + v_miss where id = r.id;
  end loop;

  -- anything not fully delivered goes back into the delivery queue
  update delivery_notes d
     set status = case when exists (select 1 from delivery_note_items i where i.dn_id = d.id and i.qty_delivered > 0)
                       then 'partially_delivered'::dn_status else 'pending'::dn_status end,
         trip_id = null, stop_seq = null
   where d.trip_id = t.id and d.status in ('loaded','partially_delivered');

  v_payload := jsonb_build_object('trip_id', t.id, 'lines', coalesce(p->'lines', '[]'::jsonb));
  insert into signoffs (tenant_id, branch_id, trip_id, kind, signer_user_id, signer_name, signer_phone,
                        counterpart_user_id, signature_path, photo_paths, device_id, captured_at,
                        payload, payload_hash)
  values (t.tenant_id, t.branch_id, t.id, 'return', auth.uid(), m.full_name, m.phone, t.driver_id,
          p->>'signature_path', array(select jsonb_array_elements_text(coalesce(p->'photo_paths', '[]'::jsonb))),
          p->>'device_id', coalesce((p->>'captured_at')::timestamptz, now()), v_payload, app.hash_payload(v_payload))
  returning id into v_sig;

  update trips set status = 'closed', closed_at = now(),
                   odometer_end = coalesce((p->>'odometer_end')::int, odometer_end)
   where id = t.id;
  return v_sig;
end $$;

-- ---------------------------------------------------------------- stock control
create or replace function public.post_stock_take(p_take uuid)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
declare s stock_takes; ln record; v_sys numeric;
begin
  select * into s from stock_takes where id = p_take for update;
  if not found or s.status <> 'counting' then raise exception 'stock take is not open'; end if;
  perform app.require_role(s.tenant_id, array['manager']::member_role[], s.branch_id);
  for ln in select * from stock_take_lines where stock_take_id = s.id loop
    v_sys := coalesce((select qty from location_stock where location_id = s.location_id and product_id = ln.product_id), 0);
    update stock_take_lines set system_qty = v_sys where id = ln.id;
    if ln.counted_qty <> v_sys then
      insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                   movement_type, ref_table, ref_id, reason)
      values (s.tenant_id, s.branch_id, s.location_id, ln.product_id, ln.counted_qty - v_sys,
              'stocktake', 'stock_takes', s.id, 'Stock count variance');
    end if;
  end loop;
  update stock_takes set status = 'posted', posted_by = auth.uid(), posted_at = now() where id = s.id;
end $$;

-- move stock between locations / branches. p_lines = [{product_id, qty_base}]
create or replace function public.post_transfer(p_from uuid, p_to uuid, p_lines jsonb, p_notes text default null)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare lf locations; lt locations; tn tenants; v_id uuid; line jsonb; v_pid uuid; v_qty numeric; v_cost numeric;
begin
  select * into lf from locations where id = p_from;
  select * into lt from locations where id = p_to;
  if lf.id is null or lt.id is null or lf.tenant_id <> lt.tenant_id then raise exception 'invalid locations'; end if;
  if lf.kind = 'vehicle' or lt.kind = 'vehicle' then raise exception 'use trips to move stock on vehicles'; end if;
  perform app.require_role(lf.tenant_id, array['manager','storekeeper']::member_role[], lf.branch_id);
  select * into tn from tenants where id = lf.tenant_id;

  insert into transfers (tenant_id, transfer_no, from_location_id, to_location_id, notes)
  values (lf.tenant_id, app.next_doc_no(lf.tenant_id, lf.branch_id, 'TR'), p_from, p_to, p_notes)
  returning id into v_id;

  for line in select * from jsonb_array_elements(p_lines) loop
    v_pid := (line->>'product_id')::uuid;
    v_qty := (line->>'qty_base')::numeric;
    if v_qty <= 0 then raise exception 'quantity must be positive'; end if;
    if not tn.allow_negative_stock
       and coalesce((select qty from location_stock where location_id = p_from and product_id = v_pid), 0) < v_qty then
      raise exception 'not enough stock to transfer';
    end if;
    v_cost := coalesce((select avg_cost_base from product_costs where branch_id = lf.branch_id and product_id = v_pid), 0);
    insert into transfer_items (tenant_id, transfer_id, product_id, qty_base) values (lf.tenant_id, v_id, v_pid, v_qty);
    insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base, unit_cost_base,
                                 movement_type, ref_table, ref_id)
    values (lf.tenant_id, lf.branch_id, p_from, v_pid, -v_qty, v_cost, 'transfer_out', 'transfers', v_id),
           (lt.tenant_id, lt.branch_id, p_to,   v_pid,  v_qty, v_cost, 'transfer_in',  'transfers', v_id);
  end loop;
  return v_id;
end $$;
