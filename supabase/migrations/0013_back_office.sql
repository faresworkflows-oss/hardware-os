-- =====================================================================
-- 0013_back_office.sql — RPCs behind the back-office screens.
-- Products are saved in one call (units, prices, opening stock together),
-- a price list can be imported in bulk, goods are received and posted in
-- one step, stock counts are started per location, and damaged goods are
-- written off (they show in the P&L as stock losses).
-- =====================================================================

-- ---------------------------------------------------------------- products
-- p: { id?, name, sku?, category_id?, category_name?, base_unit_id, reorder_level?, active?,
--      units: [{unit_id, factor, barcode?}], prices: [{unit_id, price}] (for p_branch),
--      opening?: {location_id, qty_base, unit_cost_base} }
create or replace function public.save_product(p_tenant uuid, p_branch uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare
  v_id   uuid := nullif(p->>'id', '')::uuid;
  v_name text := nullif(trim(p->>'name'), '');
  v_sku  text := upper(nullif(trim(p->>'sku'), ''));
  v_base uuid := (p->>'base_unit_id')::uuid;
  v_cat  uuid := nullif(p->>'category_id', '')::uuid;
  v_old  products;
  v_units uuid[];
  u jsonb; l locations; o jsonb; n int := 0;
begin
  perform app.require_role(p_tenant, array['manager']::member_role[], p_branch);
  if v_name is null then raise exception 'give the product a name'; end if;
  if v_base is null or not exists (select 1 from units where id = v_base and tenant_id = p_tenant) then
    raise exception 'choose the unit stock is counted in';
  end if;
  if not exists (select 1 from branches where id = p_branch and tenant_id = p_tenant) then
    raise exception 'branch not found';
  end if;

  if v_cat is null and nullif(trim(p->>'category_name'), '') is not null then
    insert into categories (tenant_id, name) values (p_tenant, trim(p->>'category_name'))
    on conflict (tenant_id, name) do update set name = excluded.name
    returning id into v_cat;
  end if;

  if v_sku is null then
    -- e.g. "Cement 50kg" -> CEME-0001; first free number wins
    loop
      n := n + 1;
      v_sku := coalesce(nullif(upper(left(regexp_replace(v_name, '[^A-Za-z0-9]', '', 'g'), 4)), ''), 'ITEM')
               || '-' || lpad(((select count(*) from products where tenant_id = p_tenant) + n)::text, 4, '0');
      exit when not exists (select 1 from products where tenant_id = p_tenant and sku = v_sku);
    end loop;
  end if;
  if exists (select 1 from products where tenant_id = p_tenant and sku = v_sku and id is distinct from v_id) then
    raise exception 'another product already uses code %', v_sku;
  end if;

  if v_id is null then
    insert into products (tenant_id, sku, name, category_id, base_unit_id, reorder_level, active)
    values (p_tenant, v_sku, v_name, v_cat, v_base, coalesce((p->>'reorder_level')::numeric, 0),
            coalesce((p->>'active')::boolean, true))
    returning id into v_id;
  else
    select * into v_old from products where id = v_id and tenant_id = p_tenant for update;
    if not found then raise exception 'product not found'; end if;
    if v_old.base_unit_id <> v_base and exists (select 1 from stock_movements where product_id = v_id) then
      raise exception 'stock is already counted in the old unit: the counting unit can''t change now';
    end if;
    update products set sku = v_sku, name = v_name, category_id = v_cat, base_unit_id = v_base,
                        reorder_level = coalesce((p->>'reorder_level')::numeric, reorder_level),
                        active = coalesce((p->>'active')::boolean, active)
     where id = v_id;
  end if;

  -- selling units: the counting unit is always one of them, with factor 1
  insert into product_units (tenant_id, product_id, unit_id, factor)
  values (p_tenant, v_id, v_base, 1)
  on conflict (product_id, unit_id) do update set factor = 1;
  v_units := array[v_base];
  for u in select * from jsonb_array_elements(coalesce(p->'units', '[]'::jsonb)) loop
    continue when (u->>'unit_id')::uuid = v_base and nullif(u->>'barcode', '') is null;
    if not exists (select 1 from units where id = (u->>'unit_id')::uuid and tenant_id = p_tenant) then
      raise exception 'unknown unit';
    end if;
    if (u->>'unit_id')::uuid <> v_base and coalesce((u->>'factor')::numeric, 0) <= 0 then
      raise exception 'say how many % each pack holds', (select symbol from units where id = v_base);
    end if;
    insert into product_units (tenant_id, product_id, unit_id, factor, barcode)
    values (p_tenant, v_id, (u->>'unit_id')::uuid,
            case when (u->>'unit_id')::uuid = v_base then 1 else (u->>'factor')::numeric end,
            nullif(trim(u->>'barcode'), ''))
    on conflict (product_id, unit_id) do update set factor = excluded.factor, barcode = excluded.barcode;
    v_units := v_units || (u->>'unit_id')::uuid;
  end loop;
  delete from branch_prices where product_id = v_id and unit_id <> all (v_units);
  delete from product_units where product_id = v_id and unit_id <> all (v_units);

  -- prices at this branch; a unit with no price is not sold here
  if p ? 'prices' then
    delete from branch_prices where branch_id = p_branch and product_id = v_id
       and unit_id not in (select (x->>'unit_id')::uuid from jsonb_array_elements(p->'prices') x
                            where nullif(x->>'price', '') is not null);
    for u in select * from jsonb_array_elements(p->'prices') loop
      continue when nullif(u->>'price', '') is null;
      if (u->>'price')::numeric < 0 then raise exception 'price can''t be negative'; end if;
      insert into branch_prices (tenant_id, branch_id, product_id, unit_id, price)
      values (p_tenant, p_branch, v_id, (u->>'unit_id')::uuid, (u->>'price')::numeric)
      on conflict (branch_id, product_id, unit_id)
      do update set price = excluded.price, updated_at = now(), updated_by = auth.uid()
       where branch_prices.price <> excluded.price;
    end loop;
  end if;

  -- stock already on the shelf when the product is first set up
  o := p->'opening';
  if o is not null and jsonb_typeof(o) = 'object' and coalesce((o->>'qty_base')::numeric, 0) > 0 then
    if exists (select 1 from stock_movements where product_id = v_id and branch_id = p_branch) then
      raise exception 'this product already has stock here: use a stock count to correct it';
    end if;
    select * into l from locations where id = (o->>'location_id')::uuid;
    if l.id is null or l.branch_id <> p_branch or l.kind = 'vehicle' then
      raise exception 'choose the shop or yard where the stock is';
    end if;
    insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base,
                                 unit_cost_base, movement_type, reason)
    values (p_tenant, p_branch, l.id, v_id, (o->>'qty_base')::numeric,
            coalesce((o->>'unit_cost_base')::numeric, 0), 'opening', 'Opening stock');
  end if;

  return v_id;
end $$;

-- Bulk set-up from a spreadsheet. Each row: { name, sku?, category?, unit, price?, cost?, qty?, reorder_level? }
-- Existing products (same code, or same name) get their price updated; stock is only added
-- for products with no stock at this branch yet. Bad rows are reported, the rest go in.
create or replace function public.import_products(p_tenant uuid, p_branch uuid, p_location uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public, app, extensions as $$
declare
  r jsonb; i int := 0; v_unit uuid; v_prod products; v_sym text; v_new int := 0; v_upd int := 0;
  v_errors jsonb := '[]'::jsonb; v_body jsonb;
begin
  perform app.require_role(p_tenant, array['manager']::member_role[], p_branch);
  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    begin
      v_sym := lower(nullif(trim(r->>'unit'), ''));
      if v_sym is null then raise exception 'no unit'; end if;
      select id into v_unit from units where tenant_id = p_tenant and (lower(symbol) = v_sym or lower(name) = v_sym) limit 1;
      if v_unit is null then
        insert into units (tenant_id, name, symbol) values (p_tenant, trim(r->>'unit'), v_sym) returning id into v_unit;
      end if;

      v_prod := null;
      if nullif(trim(r->>'sku'), '') is not null then
        select * into v_prod from products where tenant_id = p_tenant and sku = upper(trim(r->>'sku'));
      end if;
      if v_prod.id is null then
        select * into v_prod from products where tenant_id = p_tenant and lower(name) = lower(trim(r->>'name')) limit 1;
      end if;

      v_body := jsonb_build_object(
        'id', v_prod.id,
        'name', coalesce(nullif(trim(r->>'name'), ''), v_prod.name),
        'sku', coalesce(nullif(trim(r->>'sku'), ''), v_prod.sku),
        'category_id', v_prod.category_id,
        'category_name', nullif(trim(r->>'category'), ''),
        'base_unit_id', coalesce(v_prod.base_unit_id, v_unit),
        'reorder_level', nullif(r->>'reorder_level', '')::numeric,
        'units', coalesce((select jsonb_agg(jsonb_build_object('unit_id', unit_id, 'factor', factor, 'barcode', barcode))
                             from product_units where product_id = v_prod.id), '[]'::jsonb));
      if nullif(trim(r->>'category'), '') is not null then v_body := v_body - 'category_id'; end if;
      if nullif(r->>'price', '') is not null then
        v_body := v_body || jsonb_build_object('prices',
          coalesce((select jsonb_agg(jsonb_build_object('unit_id', unit_id, 'price', price))
                      from branch_prices where branch_id = p_branch and product_id = v_prod.id
                       and unit_id <> coalesce(v_prod.base_unit_id, v_unit)), '[]'::jsonb)
          || jsonb_build_array(jsonb_build_object('unit_id', coalesce(v_prod.base_unit_id, v_unit), 'price', (r->>'price')::numeric)));
      end if;
      if coalesce(nullif(r->>'qty', '')::numeric, 0) > 0
         and (v_prod.id is null or not exists (select 1 from stock_movements where product_id = v_prod.id and branch_id = p_branch)) then
        v_body := v_body || jsonb_build_object('opening', jsonb_build_object(
          'location_id', p_location, 'qty_base', (r->>'qty')::numeric, 'unit_cost_base', coalesce(nullif(r->>'cost', '')::numeric, 0)));
      end if;

      perform public.save_product(p_tenant, p_branch, v_body);
      if v_prod.id is null then v_new := v_new + 1; else v_upd := v_upd + 1; end if;
    exception when others then
      v_errors := v_errors || jsonb_build_object('row', i, 'name', r->>'name', 'error', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('created', v_new, 'updated', v_upd, 'errors', v_errors);
end $$;

-- ---------------------------------------------------------------- receiving
-- p: { supplier_id? | supplier_name?, supplier_invoice_no?, landed_costs?, notes?,
--      lines: [{product_id, unit_id, location_id, qty, unit_price}] }
create or replace function public.receive_goods(p_branch uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public, app, extensions as $$
declare b branches; v_sup uuid := nullif(p->>'supplier_id', '')::uuid; v_id uuid; v_no text; ln jsonb; l locations;
begin
  select * into b from branches where id = p_branch;
  if not found then raise exception 'branch not found'; end if;
  perform app.require_role(b.tenant_id, array['manager','storekeeper']::member_role[], p_branch);
  if jsonb_array_length(coalesce(p->'lines', '[]'::jsonb)) = 0 then raise exception 'add the goods you received'; end if;

  if v_sup is null then
    if nullif(trim(p->>'supplier_name'), '') is null then raise exception 'choose the supplier'; end if;
    select id into v_sup from suppliers where tenant_id = b.tenant_id and lower(name) = lower(trim(p->>'supplier_name')) limit 1;
    if v_sup is null then
      insert into suppliers (tenant_id, name) values (b.tenant_id, trim(p->>'supplier_name')) returning id into v_sup;
    end if;
  elsif not exists (select 1 from suppliers where id = v_sup and tenant_id = b.tenant_id) then
    raise exception 'supplier not found';
  end if;

  v_no := app.next_doc_no(b.tenant_id, b.id, 'GRN');
  insert into goods_receipts (tenant_id, branch_id, supplier_id, grn_no, supplier_invoice_no, landed_costs, notes)
  values (b.tenant_id, b.id, v_sup, v_no, nullif(trim(p->>'supplier_invoice_no'), ''),
          coalesce(nullif(p->>'landed_costs', '')::numeric, 0), nullif(trim(p->>'notes'), ''))
  returning id into v_id;

  for ln in select * from jsonb_array_elements(p->'lines') loop
    select * into l from locations where id = (ln->>'location_id')::uuid;
    if l.id is null or l.branch_id <> b.id or l.kind = 'vehicle' then raise exception 'goods must go into this branch''s shop or yard'; end if;
    if coalesce((ln->>'qty')::numeric, 0) <= 0 then raise exception 'quantities must be more than zero'; end if;
    insert into goods_receipt_items (tenant_id, grn_id, product_id, unit_id, location_id, qty, unit_price)
    values (b.tenant_id, v_id, (ln->>'product_id')::uuid, (ln->>'unit_id')::uuid, l.id,
            (ln->>'qty')::numeric, coalesce((ln->>'unit_price')::numeric, 0));
  end loop;

  perform public.post_goods_receipt(v_id);
  return jsonb_build_object('id', v_id, 'grn_no', v_no);
end $$;

-- ---------------------------------------------------------------- stock counts
-- one open count per location: returns it, or starts a new one
create or replace function public.start_stock_take(p_location uuid)
returns uuid language plpgsql security definer set search_path = public, app, extensions as $$
declare l locations; v_id uuid;
begin
  select * into l from locations where id = p_location;
  if l.id is null or l.kind = 'vehicle' then raise exception 'count the shop or the yard'; end if;
  perform app.require_role(l.tenant_id, array['manager','storekeeper']::member_role[], l.branch_id);
  select id into v_id from stock_takes where location_id = l.id and status = 'counting' limit 1;
  if v_id is null then
    insert into stock_takes (tenant_id, branch_id, location_id) values (l.tenant_id, l.branch_id, l.id) returning id into v_id;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------- write-offs
-- broken, wet or expired goods. p_lines: [{product_id, qty_base}]
create or replace function public.post_write_off(p_location uuid, p_lines jsonb, p_reason text)
returns void language plpgsql security definer set search_path = public, app, extensions as $$
declare l locations; tn tenants; ln jsonb; v_qty numeric;
begin
  select * into l from locations where id = p_location;
  if l.id is null or l.kind = 'vehicle' then raise exception 'write off from the shop or the yard'; end if;
  perform app.require_role(l.tenant_id, array['manager']::member_role[], l.branch_id);
  if coalesce(trim(p_reason), '') = '' then raise exception 'say what happened to the goods'; end if;
  select * into tn from tenants where id = l.tenant_id;
  for ln in select * from jsonb_array_elements(p_lines) loop
    v_qty := (ln->>'qty_base')::numeric;
    if coalesce(v_qty, 0) <= 0 then raise exception 'quantities must be more than zero'; end if;
    if not tn.allow_negative_stock
       and coalesce((select qty from location_stock where location_id = l.id and product_id = (ln->>'product_id')::uuid), 0) < v_qty then
      raise exception 'can''t write off more than is there';
    end if;
    insert into stock_movements (tenant_id, branch_id, location_id, product_id, qty_base, movement_type, reason)
    values (l.tenant_id, l.branch_id, l.id, (ln->>'product_id')::uuid, -v_qty, 'damage', trim(p_reason));
  end loop;
end $$;

-- ---------------------------------------------------------------- access
do $$
declare f text;
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    foreach f in array array[
      'public.save_product(uuid, uuid, jsonb)', 'public.import_products(uuid, uuid, uuid, jsonb)',
      'public.receive_goods(uuid, jsonb)', 'public.start_stock_take(uuid)', 'public.post_write_off(uuid, jsonb, text)'] loop
      execute format('revoke execute on function %s from public, anon', f);
      execute format('grant execute on function %s to authenticated', f);
    end loop;
  end if;
end $$;
