# Hardware OS — database layer (v0.1)

Multi-tenant system for hardware shops: stock, sales, purchasing, deliveries
with driver and customer sign-off, and real profit. Supabase (Postgres + RLS).

## Locked decisions
| Topic | Decision |
|---|---|
| Tenancy | Multi-tenant SaaS (`tenant_id` on every row, RLS), multiple branches per business |
| Payments | Cash, M-Pesa (Daraja C2B/STK), bank, card. **No credit**: a sale must be paid in full |
| Delivery | Own vehicles. Free inside `free_delivery_radius_km`, then `delivery_rate_per_km` (min `delivery_min_fee`), set per branch. Paid at the counter, never on delivery |
| Sign-offs | ① driver signs for the load (PIN + signature + photo) ② customer signs + SMS code ③ storekeeper counts returns. Anything unaccounted for is written off against the trip |
| SMS | Outbox table `sms_messages`, sent by a worker (Africa's Talking / Twilio). Dispatch notice, delivery code, delivery receipt |
| eTIMS | Not now |
| Devices | Staff use their own phones: PWA + `user_devices` approval + sign-off PIN |
| Owner's goal | Real profit: landed cost on purchases, weighted average cost, cost snapshotted on every sale line, stock losses and delivery costs in the P&L |

## Migrations
- `0001_core.sql` — tenants, branches, staff, vehicles, locations, catalogue with unit conversions, append-only stock ledger, weighted average cost, audit log
- `0002_commerce.sql` — suppliers, POs, GRNs (landed costs), customers, shifts, sales, payments, M-Pesa, expenses, stock takes, transfers
- `0003_delivery.sql` — delivery notes, trips, trip items, sign-offs, delivery codes, exceptions, SMS outbox
- `0004_functions.sql` — RPCs: `create_tenant`, `create_branch`, `add_member`, `set_my_pin`, `post_opening_stock`, `open_shift`, `close_shift`, `post_goods_receipt`, `post_sale`, `void_sale`, `create_trip`, `set_trip_load`, `sign_loading`, `request_delivery_otp`, `sign_delivery`, `receive_trip_return`, `post_stock_take`, `post_transfer`
- `0005_reports.sql` — `v_daily_pnl`, `v_sale_profit`, `v_product_margins_30d`, `v_trip_summary`, `v_location_stock`, `v_reorder`
- `0006_rls.sql` — row level security + `get_receipt` (receipt without cost figures)

## Test
`supabase/tests/e2e.test.mjs` runs every migration in PGlite and walks a full day:
receive stock → counter sale → delivery sale by M-Pesa → load → wrong/right
customer code → part delivery → return with a missing bag → P&L → access rules.
```
npm i @electric-sql/pglite && node supabase/tests/e2e.test.mjs
```

## Next
1. Edge Functions: Daraja callbacks → `mpesa_transactions`; SMS sender; staff invite → `add_member`
2. Storage bucket `signoffs` (private, path `tenant_id/...`)
3. React/Vite PWA: POS (offline queue → `post_sale`), driver app, storekeeper, owner dashboard
4. n8n: evening WhatsApp/SMS P&L to owner, low-stock and exception alerts
