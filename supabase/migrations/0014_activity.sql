-- =====================================================================
-- 0014_activity.sql — one feed of what the team did, for the owner.
-- Sales, voids, tills opened and closed, goods received, counts, moves,
-- write-offs, expenses, trips and delivery problems, newest first, with
-- who did it. security_invoker: each source table's own access rules
-- apply, so nobody sees more here than they could see anyway.
-- =====================================================================

create view public.v_activity with (security_invoker = true) as
with a as (
  -- sales
  select s.tenant_id, s.branch_id, s.sold_at as at, 'sales' as grp, 'sale' as kind, s.cashier_id as actor_id,
         'Sale ' || s.sale_no as title,
         concat_ws(' · ', c.name,
           (select string_agg(distinct case p.method when 'mpesa' then 'M-Pesa' else initcap(p.method::text) end, ' + ')
              from payments p where p.sale_id = s.id),
           case when s.requires_delivery then 'for delivery' end,
           case when s.discount > 0 then 'discount ' || s.discount end) as detail,
         s.total as amount, false as alert, s.id as ref_id
    from sales s left join customers c on c.id = s.customer_id
  union all
  select s.tenant_id, s.branch_id, s.voided_at, 'sales', 'void', s.voided_by,
         'Cancelled sale ' || s.sale_no, s.void_reason, s.total, true, s.id
    from sales s where s.status = 'voided' and s.voided_at is not null
  -- tills
  union all
  select tenant_id, branch_id, opened_at, 'till', 'till_open', cashier_id,
         'Opened the till', 'float ' || opening_float, opening_float, false, id
    from shifts
  union all
  select tenant_id, branch_id, closed_at, 'till', 'till_close', cashier_id,
         case when variance < 0 then 'Closed the till: cash short'
              when variance > 0 then 'Closed the till: cash over'
              else 'Closed the till: cash correct' end,
         'expected ' || coalesce(expected_cash, 0) || ', counted ' || coalesce(counted_cash, 0), variance,
         coalesce(variance, 0) < 0, id
    from shifts where status = 'closed' and closed_at is not null
  -- stock
  union all
  select g.tenant_id, g.branch_id, coalesce(g.posted_at, g.received_at), 'stock', 'grn', g.received_by,
         'Received goods ' || g.grn_no,
         concat_ws(' · ', sp.name, 'invoice ' || g.supplier_invoice_no,
           (select count(*) || ' items' from goods_receipt_items i where i.grn_id = g.id)),
         (select sum(i.qty * i.unit_price) from goods_receipt_items i where i.grn_id = g.id) + g.landed_costs,
         false, g.id
    from goods_receipts g left join suppliers sp on sp.id = g.supplier_id
   where g.posted
  union all
  select st.tenant_id, st.branch_id, st.posted_at, 'stock', 'count', st.posted_by,
         'Stock count posted: ' || l.name,
         (select count(*) || ' items counted' from stock_take_lines x where x.stock_take_id = st.id),
         null::numeric, false, st.id
    from stock_takes st join locations l on l.id = st.location_id
   where st.status = 'posted' and st.posted_at is not null
  union all
  select t.tenant_id, lf.branch_id, t.created_at, 'stock', 'transfer', t.created_by,
         'Moved stock ' || t.transfer_no,
         concat_ws(' · ', lf.name || ' → ' || lt.name,
           (select count(*) || ' items' from transfer_items i where i.transfer_id = t.id)),
         null::numeric, false, t.id
    from transfers t join locations lf on lf.id = t.from_location_id join locations lt on lt.id = t.to_location_id
  union all
  select m.tenant_id, m.branch_id, m.occurred_at, 'stock', 'write_off', m.created_by,
         'Wrote off ' || trim(to_char(-m.qty_base, 'FM999999990.###')) || ' ' || u.symbol || ' ' || pr.name,
         concat_ws(' · ', m.reason, l.name),
         round(-m.qty_base * m.unit_cost_base, 2), true, null::uuid
    from stock_movements m
    join products pr on pr.id = m.product_id
    join units u on u.id = pr.base_unit_id
    join locations l on l.id = m.location_id
   where m.movement_type = 'damage'
  -- money out
  union all
  select e.tenant_id, e.branch_id, e.created_at, 'expenses', 'expense', e.recorded_by,
         'Expense: ' || ec.name,
         concat_ws(' · ', e.description, case when e.shift_id is not null then 'paid from the till' end),
         e.amount, false, e.id
    from expenses e join expense_categories ec on ec.id = e.category_id
  -- deliveries
  union all
  select t.tenant_id, t.branch_id, t.created_at, 'deliveries', 'trip_planned', t.created_by,
         'Planned trip ' || t.trip_no, v.reg_no, null::numeric, false, t.id
    from trips t join vehicles v on v.id = t.vehicle_id
  union all
  select t.tenant_id, t.branch_id, t.closed_at, 'deliveries', 'trip_closed', t.driver_id,
         'Finished trip ' || t.trip_no, v.reg_no, null::numeric, false, t.id
    from trips t join vehicles v on v.id = t.vehicle_id
   where t.status = 'closed' and t.closed_at is not null
  union all
  select d.tenant_id, d.branch_id, d.created_at, 'deliveries', 'delivery_problem', d.reported_by,
         case d.kind when 'short_loaded' then 'Loaded short' when 'short_delivered' then 'Delivered short'
                     when 'damaged' then 'Damaged on delivery' when 'rejected' then 'Customer rejected goods'
                     when 'missing_on_return' then 'Missing after trip' when 'no_otp' then 'Delivered without code'
                     else 'Delivery problem' end || ' (' || t.trip_no || ')',
         d.notes, d.value, d.resolved_at is null, d.id
    from delivery_exceptions d join trips t on t.id = d.trip_id
)
select a.tenant_id, a.branch_id, a.at, a.grp, a.kind, a.actor_id, mb.full_name as actor,
       a.title, nullif(a.detail, '') as detail, a.amount, a.alert, a.ref_id
  from a
  left join memberships mb on mb.tenant_id = a.tenant_id and mb.user_id = a.actor_id;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.v_activity from public, anon;
    grant select on public.v_activity to authenticated;
  end if;
end $$;
