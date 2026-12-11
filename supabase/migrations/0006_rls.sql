-- =====================================================================
-- 0006_rls.sql — row level security. Every business only sees its own
-- rows; staff limited to their branch; drivers only see their own trips;
-- costs and profit only for owner / manager / accountant.
-- Ledger, sales, trips and sign-offs have NO write policies: they change
-- only through the RPCs in 0004.
-- =====================================================================
-- app.my_role / app.branch_ok are defined in 0001
grant usage on schema app to authenticated;
grant execute on function app.my_role(uuid), app.branch_ok(uuid, uuid) to authenticated;

-- p_read null = every member; p_write = full write; p_insert = insert-only extra roles
create or replace function app.make_policies(
  p_table text, p_read text[], p_write text[], p_branch boolean, p_insert text[] default null)
returns void language plpgsql as $$
declare
  b   text := case when p_branch then ' and app.branch_ok(tenant_id, branch_id)' else '' end;
  rc  text;
  wc  text;
begin
  execute format('alter table public.%I enable row level security', p_table);
  rc := case when p_read is null then 'app.my_role(tenant_id) is not null'
             else format('app.my_role(tenant_id) = any (%L::text[])', p_read) end || b;
  execute format('create policy %I on public.%I for select using (%s)', p_table || '_read', p_table, rc);
  if p_write is not null then
    wc := format('app.my_role(tenant_id) = any (%L::text[])', p_write) || b;
    execute format('create policy %I on public.%I for insert with check (%s)', p_table || '_ins', p_table, wc);
    execute format('create policy %I on public.%I for update using (%s) with check (%s)', p_table || '_upd', p_table, wc, wc);
    execute format('create policy %I on public.%I for delete using (%s)', p_table || '_del', p_table, wc);
  end if;
  if p_insert is not null then
    wc := format('app.my_role(tenant_id) = any (%L::text[])', p_insert) || b;
    execute format('create policy %I on public.%I for insert with check (%s)', p_table || '_ins2', p_table, wc);
  end if;
end $$;

-- catalogue: everyone reads, managers maintain
select app.make_policies('units',              null, '{owner,manager}', false);
select app.make_policies('categories',         null, '{owner,manager}', false);
select app.make_policies('products',           null, '{owner,manager}', false);
select app.make_policies('product_units',      null, '{owner,manager}', false);
select app.make_policies('expense_categories', null, '{owner,manager}', false);
select app.make_policies('locations',          null, '{owner,manager}', true);
select app.make_policies('vehicles',           null, '{owner,manager}', true);
select app.make_policies('branch_prices',      null, '{owner,manager}', true);

-- stock & money: costs are only for owner / manager / accountant
select app.make_policies('product_costs',      '{owner,manager,accountant}', null, true);
select app.make_policies('stock_movements',    '{owner,manager,accountant,storekeeper}', null, true);
select app.make_policies('location_stock',     '{owner,manager,accountant,storekeeper,cashier}', null, true);
select app.make_policies('mpesa_transactions', '{owner,manager,accountant,cashier}', null, true);
select app.make_policies('sales',              '{owner,manager,accountant,cashier}', null, true);
select app.make_policies('customers',          '{owner,manager,accountant,cashier,storekeeper}', '{owner,manager}', false, '{cashier}');
select app.make_policies('suppliers',          '{owner,manager,accountant,storekeeper}', '{owner,manager}', false, '{storekeeper}');
select app.make_policies('purchase_orders',    '{owner,manager,accountant,storekeeper}', '{owner,manager,storekeeper}', true);
select app.make_policies('goods_receipts',     '{owner,manager,accountant,storekeeper}', '{owner,manager,storekeeper}', true);
select app.make_policies('stock_takes',        '{owner,manager,accountant,storekeeper}', '{owner,manager,storekeeper}', true);
select app.make_policies('expenses',           '{owner,manager,accountant}', '{owner,manager}', true, '{cashier}');
select app.make_policies('transfers',          '{owner,manager,accountant,storekeeper}', null, false);

-- child tables follow their parent's visibility
-- sale lines carry cost, so only owner / manager / accountant read them directly;
-- cashiers reprint receipts through get_receipt(), which leaves cost out
alter table public.sale_items enable row level security;
create policy sale_items_read on public.sale_items for select
  using (app.my_role(tenant_id) = any ('{owner,manager,accountant}'::text[])
         and exists (select 1 from public.sales s where s.id = sale_id));

create or replace function public.get_receipt(p_sale uuid)
returns jsonb language plpgsql stable security definer set search_path = public, app, extensions as $$
declare s public.sales; r jsonb;
begin
  select * into s from public.sales where id = p_sale;
  if not found then raise exception 'sale not found'; end if;
  perform app.require_role(s.tenant_id, array['cashier','manager','accountant']::public.member_role[], s.branch_id);
  select jsonb_build_object(
    'sale_no', s.sale_no, 'sold_at', s.sold_at, 'status', s.status,
    'business', t.name, 'branch', b.name, 'branch_phone', b.phone,
    'customer', c.name, 'subtotal', s.subtotal, 'discount', s.discount,
    'delivery_fee', s.delivery_fee, 'total', s.total,
    'items', (select jsonb_agg(jsonb_build_object('product', p.name, 'unit', u.symbol, 'qty', i.qty,
                                                  'unit_price', i.unit_price, 'discount', i.discount,
                                                  'line_total', i.line_total) order by p.name)
                from public.sale_items i join public.products p on p.id = i.product_id
                join public.units u on u.id = i.unit_id where i.sale_id = s.id),
    'payments', (select jsonb_agg(jsonb_build_object('method', y.method, 'amount', y.amount, 'reference', y.reference))
                   from public.payments y where y.sale_id = s.id))
    into r
    from public.tenants t join public.branches b on b.id = s.branch_id
    left join public.customers c on c.id = s.customer_id
   where t.id = s.tenant_id;
  return r;
end $$;
alter table public.payments enable row level security;
create policy payments_read on public.payments for select
  using (exists (select 1 from public.sales s where s.id = sale_id));
alter table public.transfer_items enable row level security;
create policy transfer_items_read on public.transfer_items for select
  using (exists (select 1 from public.transfers x where x.id = transfer_id));

alter table public.purchase_order_items enable row level security;
create policy poi_all on public.purchase_order_items for all
  using (exists (select 1 from public.purchase_orders x where x.id = po_id))
  with check (exists (select 1 from public.purchase_orders x where x.id = po_id
                        and app.my_role(x.tenant_id) = any ('{owner,manager,storekeeper}'::text[])));
alter table public.goods_receipt_items enable row level security;
create policy gri_all on public.goods_receipt_items for all
  using (exists (select 1 from public.goods_receipts x where x.id = grn_id))
  with check (exists (select 1 from public.goods_receipts x where x.id = grn_id and not x.posted
                        and app.my_role(x.tenant_id) = any ('{owner,manager,storekeeper}'::text[])));
alter table public.stock_take_lines enable row level security;
create policy stl_all on public.stock_take_lines for all
  using (exists (select 1 from public.stock_takes x where x.id = stock_take_id))
  with check (exists (select 1 from public.stock_takes x where x.id = stock_take_id and x.status = 'counting'
                        and app.my_role(x.tenant_id) = any ('{owner,manager,storekeeper}'::text[])));

-- posted documents are frozen
create or replace function app.freeze_posted_grn() returns trigger language plpgsql as $$
begin
  if old.posted then raise exception 'posted GRN cannot be changed'; end if;
  return coalesce(new, old);
end $$;
create trigger grn_frozen before update or delete on public.goods_receipts
  for each row execute function app.freeze_posted_grn();

create or replace function app.freeze_posted_grn_items() returns trigger language plpgsql as $$
begin
  if exists (select 1 from public.goods_receipts g
              where g.id = coalesce(new.grn_id, old.grn_id) and g.posted) then
    raise exception 'posted GRN cannot be changed';
  end if;
  return coalesce(new, old);
end $$;
create trigger grn_items_frozen before insert or update or delete on public.goods_receipt_items
  for each row execute function app.freeze_posted_grn_items();

-- shifts: managers see the branch, cashiers see their own
alter table public.shifts enable row level security;
create policy shifts_read on public.shifts for select
  using (app.branch_ok(tenant_id, branch_id)
         and (app.my_role(tenant_id) = any ('{owner,manager,accountant}'::text[]) or cashier_id = auth.uid()));

-- delivery: drivers only see their own trips
alter table public.trips enable row level security;
create policy trips_read on public.trips for select
  using (app.my_role(tenant_id) is not null and app.branch_ok(tenant_id, branch_id)
         and (app.my_role(tenant_id) <> 'driver' or driver_id = auth.uid()));

alter table public.delivery_notes enable row level security;
create policy dn_read on public.delivery_notes for select
  using (app.my_role(tenant_id) is not null and app.branch_ok(tenant_id, branch_id)
         and (app.my_role(tenant_id) <> 'driver'
              or exists (select 1 from public.trips t where t.id = trip_id and t.driver_id = auth.uid())));

alter table public.delivery_note_items enable row level security;
create policy dni_read on public.delivery_note_items for select
  using (exists (select 1 from public.delivery_notes d where d.id = dn_id));
alter table public.trip_items enable row level security;
create policy ti_read on public.trip_items for select
  using (exists (select 1 from public.trips t where t.id = trip_id));
alter table public.signoffs enable row level security;
create policy so_read on public.signoffs for select
  using (exists (select 1 from public.trips t where t.id = trip_id));
alter table public.delivery_exceptions enable row level security;
create policy dx_read on public.delivery_exceptions for select
  using (exists (select 1 from public.trips t where t.id = trip_id));
create policy dx_resolve on public.delivery_exceptions for update
  using (app.my_role(tenant_id) = any ('{owner,manager}'::text[]))
  with check (app.my_role(tenant_id) = any ('{owner,manager}'::text[]));

-- tenancy
alter table public.tenants enable row level security;
create policy tenants_read on public.tenants for select using (app.my_role(id) is not null);
create policy tenants_update on public.tenants for update
  using (app.my_role(id) = 'owner') with check (app.my_role(id) = 'owner');

alter table public.branches enable row level security;
create policy branches_read on public.branches for select
  using (app.my_role(tenant_id) is not null and app.branch_ok(tenant_id, id));
create policy branches_update on public.branches for update
  using (app.my_role(tenant_id) = 'owner') with check (app.my_role(tenant_id) = 'owner');

alter table public.memberships enable row level security;
create policy memberships_read on public.memberships for select
  using (user_id = auth.uid() or app.my_role(tenant_id) = any ('{owner,manager}'::text[]));
create policy memberships_update on public.memberships for update
  using (app.my_role(tenant_id) = 'owner') with check (app.my_role(tenant_id) = 'owner');

alter table public.user_devices enable row level security;
create policy devices_read on public.user_devices for select
  using (user_id = auth.uid() or app.my_role(tenant_id) = any ('{owner,manager}'::text[]));
create policy devices_register on public.user_devices for insert
  with check (user_id = auth.uid() and app.my_role(tenant_id) is not null and not approved);
create policy devices_approve on public.user_devices for update
  using (app.my_role(tenant_id) = any ('{owner,manager}'::text[]))
  with check (app.my_role(tenant_id) = any ('{owner,manager}'::text[]));

alter table public.audit_log enable row level security;
create policy audit_read on public.audit_log for select using (app.my_role(tenant_id) = 'owner');

-- service-role only (SMS worker, OTPs, numbering)
alter table public.sms_messages  enable row level security;
alter table public.delivery_otps enable row level security;
alter table public.doc_counters  enable row level security;
