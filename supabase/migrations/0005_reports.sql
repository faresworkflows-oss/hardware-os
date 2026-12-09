-- =====================================================================
-- 0005_reports.sql — the owner's numbers. Views run with the caller's
-- rights (security_invoker), so row level security still applies.
-- Profit = goods revenue − cost of goods (weighted average incl. landed
-- costs) + delivery fees − delivery costs − expenses − stock losses.
-- =====================================================================
alter table public.tenants add column if not exists timezone text not null default 'Africa/Nairobi';

create view public.v_location_stock with (security_invoker = true) as
select ls.tenant_id, ls.branch_id, b.name as branch, ls.location_id, l.name as location, l.kind,
       ls.product_id, p.sku, p.name as product, u.symbol as unit, ls.qty,
       coalesce(pc.avg_cost_base, 0) as avg_cost,
       round(ls.qty * coalesce(pc.avg_cost_base, 0), 2) as stock_value
  from public.location_stock ls
  join public.locations l on l.id = ls.location_id
  join public.branches  b on b.id = ls.branch_id
  join public.products  p on p.id = ls.product_id
  join public.units     u on u.id = p.base_unit_id
  left join public.product_costs pc on pc.branch_id = ls.branch_id and pc.product_id = ls.product_id;

create view public.v_reorder with (security_invoker = true) as
select pc.tenant_id, pc.branch_id, b.name as branch, p.id as product_id, p.sku, p.name as product,
       pc.qty_on_hand, p.reorder_level
  from public.product_costs pc
  join public.products p on p.id = pc.product_id
  join public.branches b on b.id = pc.branch_id
 where p.active and p.reorder_level > 0 and pc.qty_on_hand <= p.reorder_level;

create view public.v_sale_profit with (security_invoker = true) as
select s.tenant_id, s.branch_id, s.id as sale_id, s.sale_no, s.sold_at,
       (s.sold_at at time zone t.timezone)::date as day,
       s.cashier_id, s.requires_delivery,
       s.subtotal - s.discount                  as goods_revenue,
       s.delivery_fee,
       coalesce(si.cogs, 0)                     as cogs,
       s.subtotal - s.discount - coalesce(si.cogs, 0) as gross_profit
  from public.sales s
  join public.tenants t on t.id = s.tenant_id
  left join (select sale_id, sum(cogs) as cogs from public.sale_items group by sale_id) si on si.sale_id = s.id
 where s.status = 'completed'
   and app.my_role(s.tenant_id) = any ('{owner,manager,accountant}'::text[]);

create view public.v_daily_pnl with (security_invoker = true) as
with sales_d as (
  select tenant_id, branch_id, day,
         count(*) as sales_count, sum(goods_revenue) as revenue, sum(cogs) as cogs,
         sum(delivery_fee) as delivery_income
    from public.v_sale_profit group by 1, 2, 3
), exp_d as (
  select e.tenant_id, e.branch_id, e.spent_on as day,
         coalesce(sum(e.amount) filter (where c.is_delivery_cost), 0)     as delivery_costs,
         coalesce(sum(e.amount) filter (where not c.is_delivery_cost), 0) as operating_expenses
    from public.expenses e join public.expense_categories c on c.id = e.category_id
   group by 1, 2, 3
), shrink_d as (
  select m.tenant_id, m.branch_id, (m.occurred_at at time zone t.timezone)::date as day,
         round(-sum(m.qty_base * m.unit_cost_base), 2) as stock_losses
    from public.stock_movements m join public.tenants t on t.id = m.tenant_id
   where m.movement_type in ('adjustment','stocktake','damage')
   group by 1, 2, 3
), keys as (
  select tenant_id, branch_id, day from sales_d
  union select tenant_id, branch_id, day from exp_d
  union select tenant_id, branch_id, day from shrink_d
)
select k.tenant_id, k.branch_id, b.name as branch, k.day,
       coalesce(s.sales_count, 0)        as sales_count,
       coalesce(s.revenue, 0)            as revenue,
       coalesce(s.cogs, 0)               as cogs,
       coalesce(s.revenue, 0) - coalesce(s.cogs, 0) as gross_profit,
       coalesce(s.delivery_income, 0)    as delivery_income,
       coalesce(e.delivery_costs, 0)     as delivery_costs,
       coalesce(e.operating_expenses, 0) as operating_expenses,
       coalesce(x.stock_losses, 0)       as stock_losses,
       coalesce(s.revenue, 0) - coalesce(s.cogs, 0)
         + coalesce(s.delivery_income, 0) - coalesce(e.delivery_costs, 0)
         - coalesce(e.operating_expenses, 0) - coalesce(x.stock_losses, 0) as net_profit
  from keys k
  join public.branches b on b.id = k.branch_id
  left join sales_d  s on (s.tenant_id, s.branch_id, s.day) = (k.tenant_id, k.branch_id, k.day)
  left join exp_d    e on (e.tenant_id, e.branch_id, e.day) = (k.tenant_id, k.branch_id, k.day)
  left join shrink_d x on (x.tenant_id, x.branch_id, x.day) = (k.tenant_id, k.branch_id, k.day);

-- which products actually make money (last 30 days)
create view public.v_product_margins_30d with (security_invoker = true) as
select s.tenant_id, s.branch_id, si.product_id, p.sku, p.name as product,
       sum(si.qty * si.unit_factor) as qty_base_sold,
       sum(si.line_total)           as revenue,
       sum(si.cogs)                 as cogs,
       sum(si.line_total) - sum(si.cogs) as gross_profit,
       case when sum(si.line_total) > 0
            then round((sum(si.line_total) - sum(si.cogs)) / sum(si.line_total) * 100, 1) end as margin_pct
  from public.sale_items si
  join public.sales s on s.id = si.sale_id and s.status = 'completed'
  join public.products p on p.id = si.product_id
 where s.sold_at >= now() - interval '30 days'
 group by 1, 2, 3, 4, 5;

-- per trip: what it earned, what it cost, what went wrong
create view public.v_trip_summary with (security_invoker = true) as
select t.tenant_id, t.branch_id, t.id as trip_id, t.trip_no, t.status, t.planned_for,
       v.reg_no, m.full_name as driver, t.departed_at, t.closed_at,
       t.odometer_end - t.odometer_start as km_driven,
       (select count(distinct ti.dn_id) from public.trip_items ti where ti.trip_id = t.id and ti.qty_loaded > 0) as drops,
       (select coalesce(sum(d.delivery_fee), 0) from public.delivery_notes d
         where d.id in (select ti.dn_id from public.trip_items ti where ti.trip_id = t.id)) as delivery_fees,
       (select coalesce(sum(e.amount), 0) from public.expenses e where e.trip_id = t.id) as trip_costs,
       (select count(*) from public.delivery_exceptions x where x.trip_id = t.id) as exceptions,
       (select coalesce(sum(x.value), 0) from public.delivery_exceptions x
         where x.trip_id = t.id and x.kind = 'missing_on_return') as missing_value
  from public.trips t
  join public.vehicles v on v.id = t.vehicle_id
  left join public.memberships m on m.tenant_id = t.tenant_id and m.user_id = t.driver_id;
