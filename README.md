# Hardware OS (v0.1)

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
- `0007_integrations.sql` — M-Pesa credentials (service role only), STK requests, `list_drivers`
- `0008_storage.sql` — private `signoffs` bucket for signatures and photos
- `0009_hardening.sql` — no function access for signed-out visitors; fixed search paths
- `0010_sms_schedule.sql` — pg_cron runs `sms-worker` every minute; its secret is generated into Supabase Vault
- `0011_realtime.sql` — live updates for trips, delivery notes and delivery problems
- `0012_staff.sql` — `list_staff`, `update_member`, re-adding reactivates; managers handle their branch, only the owner handles managers

## Test
`supabase/tests/e2e.test.mjs` runs every migration in PGlite and walks a full day:
receive stock → counter sale → delivery sale by M-Pesa → load → wrong/right
customer code → part delivery → return with a missing bag → P&L → access rules.
```
npm i @electric-sql/pglite && node supabase/tests/e2e.test.mjs
```

## Edge Functions (`supabase/functions`)
| Function | Called by | Does |
|---|---|---|
| `mpesa-register` | Owner (settings) | Saves Daraja keys for a branch, registers C2B URLs |
| `mpesa-c2b` | Safaricom | Records till/paybill payments → `mpesa_transactions` |
| `mpesa-stk` | Cashier (POS) | Sends the payment prompt to the customer's phone |
| `mpesa-stk-callback` | Safaricom | Records the STK result |
| `sms-worker` | pg_cron / n8n every minute | Sends queued SMS via Africa's Talking or Twilio |
| `invite-staff` | Owner / manager | Email invite, or phone account with a one-time password (drivers) |

Secrets: `SMS_PROVIDER` (`africastalking`\|`twilio`), `AT_USERNAME`, `AT_API_KEY`, or `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`/`TWILIO_MESSAGING_SERVICE_SID`. The worker secret is generated in Vault by migration 0010.

## App (`app/`): React + Vite PWA, installs on staff phones
Design: the yard's own paperwork. Safety yellow, ink, concrete; sales and deliveries are paper slips,
and a red rubber stamp lands when a sale is paid, a load is signed or goods are delivered. Barlow /
Barlow Condensed, bundled so the app looks right offline.

- **Profit** (owner, manager, accountant): net profit for today / 7 / 30 days with a waterfall from sales
  to net; 30-day bars, tap a day to see its breakdown; problems from trips to resolve in place;
  best and thinnest margins; trips; products running low.
- **Till** (cashier): product tiles by category with stock counts, `/` to search, Enter to add;
  the sale as a receipt with +/− buttons; delivery with fee from a pasted map pin; payment sheet with
  quick-cash buttons and change, M-Pesa prompt or till payment; PAID receipt; open and close till.
  Cash sales work offline.
- **Dispatch** (storekeeper): live board (Waiting, Loading, On the road). Pick delivery slips, choose
  lorry and driver, count the load with +/−, see the LOADED stamp when the driver signs, count returns.
- **Staff** (owner, manager): the team with role colours and invite status; add by email (invite link opens a set-password screen), change role or branch, resend invite, deactivate or reactivate.
- **My trips** (driver): sign for the load; route of numbered stops; each delivery in three steps
  (check goods, customer code, signature) ending in a DELIVERED stamp. Works offline.

```
cd app && cp .env.example .env   # add Supabase URL + anon key
npm i && npm run dev
```

## Live dev project
`hardware-os-dev` (ref `yrimdesnmcwebyyiyozt`, Frankfurt): all migrations applied, all 6 functions deployed,
SMS schedule on. `app/.env.production` points the app at it.

**Deploy the app on Vercel:** [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/import?s=https%3A%2F%2Fgithub.com%2Ffaresworkflows-oss%2Fhardware-os)
Import the repo and press Deploy; the root `vercel.json` builds `app/` with no settings to change. Every push to `main` redeploys.

## New project setup
```
supabase link --project-ref <ref>
supabase db push
supabase secrets set SMS_PROVIDER=africastalking AT_USERNAME=... AT_API_KEY=...
supabase functions deploy
# then in SQL: select app.schedule_sms_worker('https://<ref>.supabase.co');
```

## Next
1. Back office screens: products & prices, suppliers & GRNs, stock takes, transfers, expenses, staff, vehicles, settings (M-Pesa, delivery pricing)
2. Resolve delivery issues from the dashboard; sign-off photo viewer
3. n8n: evening SMS/WhatsApp P&L to owner, low-stock and missing-goods alerts
4. Subscription billing for resale
