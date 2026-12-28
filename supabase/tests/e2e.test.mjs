import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIG = fileURLToPath(new URL('../migrations', import.meta.url));
const db = new PGlite({ extensions: { pgcrypto } });

// --- Supabase stand-ins (auth schema + roles)
await db.exec(`
  create role authenticated; create role anon;
  create schema auth;
  create table auth.users (id uuid primary key, email text, phone text, created_at timestamptz default now(), invited_at timestamptz, email_confirmed_at timestamptz, last_sign_in_at timestamptz);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated;
  grant execute on function auth.uid() to authenticated;
`);
for (const f of fs.readdirSync(MIG).sort().filter(f => !/storage|sms_schedule|realtime/.test(f))) {
  try { await db.exec(fs.readFileSync(path.join(MIG, f), 'utf8')); console.log('migrated', f); }
  catch (e) { console.error('FAILED', f, e.message, e.where ?? ''); process.exit(1); }
}
await db.exec(`
  grant usage on schema public to authenticated;
  grant all on all tables in schema public to authenticated;
  grant execute on all functions in schema public to authenticated;
`);

const U = {
  owner: '00000000-0000-0000-0000-000000000001', cashier: '00000000-0000-0000-0000-000000000002',
  store: '00000000-0000-0000-0000-000000000003', driver: '00000000-0000-0000-0000-000000000004',
  other: '00000000-0000-0000-0000-000000000005',
  manager: '00000000-0000-0000-0000-000000000006', newbie: '00000000-0000-0000-0000-000000000007',
};
for (const id of Object.values(U)) await db.query('insert into auth.users values ($1)', [id]);

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✔ ' : '  ✘ ') + msg); if (!cond) fails++; };
const as = async (u) => db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [u]);
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const all = async (sql, p = []) => (await db.query(sql, p)).rows;
const rpc = async (u, sql, p = []) => { await as(u); return one(sql, p); };
const expectErr = async (u, sql, p, re, msg) => {
  await as(u);
  try { await db.query(sql, p); ok(false, msg + ' (no error)'); }
  catch (e) { ok(re.test(e.message), `${msg} → "${e.message}"`); }
};

// ---------------- onboarding
const T = (await rpc(U.owner, `select create_tenant('Mumo Hardware','mumo-hw','Fares','Thika Road','TRD','0700000000') id`)).id;
const B = (await one(`select id from branches where tenant_id=$1`, [T])).id;
await db.query(`update branches set lat=-1.2200, lng=36.8900, free_delivery_radius_km=5, delivery_rate_per_km=50, delivery_min_fee=200 where id=$1`, [B]);
const YARD = (await one(`select id from locations where branch_id=$1 and kind='yard'`, [B])).id;
const SHOP = (await one(`select id from locations where branch_id=$1 and kind='shop'`, [B])).id;
const unit = async (s) => (await one(`select id from units where tenant_id=$1 and symbol=$2`, [T, s])).id;
const [bag, kg, box, pc, bdl] = [await unit('bag'), await unit('kg'), await unit('box'), await unit('pc'), await unit('bdl')];

const prod = async (sku, name, base) => (await one(
  `insert into products(tenant_id,sku,name,base_unit_id) values ($1,$2,$3,$4) returning id`, [T, sku, name, base])).id;
const CEM = await prod('CEM-50', 'Cement 50kg', bag);
const NAIL = await prod('NAIL-4', 'Wire nails 4"', kg);
const SHEET = await prod('IRS-G30', 'Iron sheet G30 3m', pc);
const pu = (p, u, f) => db.query(`insert into product_units(tenant_id,product_id,unit_id,factor) values ($1,$2,$3,$4)`, [T, p, u, f]);
await pu(CEM, bag, 1); await pu(NAIL, kg, 1); await pu(NAIL, box, 25); await pu(SHEET, pc, 1); await pu(SHEET, bdl, 10);
const price = (p, u, v) => db.query(`insert into branch_prices(tenant_id,branch_id,product_id,unit_id,price) values ($1,$2,$3,$4,$5)`, [T, B, p, u, v]);
await price(CEM, bag, 850); await price(NAIL, kg, 250); await price(SHEET, pc, 900);

for (const [u, role, name, phone] of [[U.cashier, 'cashier', 'Jane Cashier', '0711000001'], [U.store, 'storekeeper', 'Peter Store', '0711000002'], [U.driver, 'driver', 'John Driver', '0711000003']])
  await rpc(U.owner, `select add_member($1,$2,$3,$4,$5,$6)`, [T, u, role, name, phone, B]);
await rpc(U.driver, `select set_my_pin($1,'4321')`, [T]);
const VEH = (await one(`insert into vehicles(tenant_id,branch_id,reg_no) values ($1,$2,'KDA 123A') returning id`, [T, B])).id;
const VLOC = (await one(`select id from locations where vehicle_id=$1`, [VEH])).id;
console.log('Onboarding'); ok(!!VLOC, 'vehicle got its own stock location');

// ---------------- purchasing with landed costs
const SUP = (await one(`insert into suppliers(tenant_id,name) values ($1,'Bamburi Distributor') returning id`, [T])).id;
const GRN = (await one(`insert into goods_receipts(tenant_id,branch_id,supplier_id,grn_no,landed_costs) values ($1,$2,$3,'GRN-1',2000) returning id`, [T, B, SUP])).id;
const gri = (p, u, loc, q, up) => db.query(`insert into goods_receipt_items(tenant_id,grn_id,product_id,unit_id,location_id,qty,unit_price) values ($1,$2,$3,$4,$5,$6,$7)`, [T, GRN, p, u, loc, q, up]);
await gri(CEM, bag, YARD, 100, 700); await gri(NAIL, box, SHOP, 4, 4000); await gri(SHEET, bdl, YARD, 2, 7000);
await rpc(U.store, `select post_goods_receipt($1)`, [GRN]);
console.log('Goods received');
// value 70000+16000+14000 = 100000, landed 2000 = 2% -> cement 714/bag, nails 163.2/kg, sheet 714/pc
const cost = async (p) => Number((await one(`select avg_cost_base c from product_costs where branch_id=$1 and product_id=$2`, [B, p])).c);
ok(Math.abs(await cost(CEM) - 714) < 0.01, `cement landed cost 714/bag (got ${await cost(CEM)})`);
ok(Math.abs(await cost(NAIL) - 163.2) < 0.01, `nails landed cost 163.20/kg (got ${await cost(NAIL)})`);
ok(Math.abs(await cost(SHEET) - 714) < 0.01, `iron sheet landed cost 714/pc (got ${await cost(SHEET)})`);
await expectErr(U.store, `update goods_receipts set landed_costs=0 where id=$1`, [GRN], /posted GRN/, 'posted GRN is frozen');

// ---------------- counter sale
const SHIFT = (await rpc(U.cashier, `select open_shift($1, 1000) id`, [B])).id;
const counter = { client_uuid: crypto.randomUUID(), branch_id: B, shift_id: SHIFT, location_id: SHOP,
  items: [{ product_id: NAIL, unit_id: kg, qty: 5 }], payments: [{ method: 'cash', amount: 1250 }] };
console.log('Counter sale');
const S1 = (await rpc(U.cashier, `select post_sale($1) id`, [counter])).id;
const S1again = (await rpc(U.cashier, `select post_sale($1) id`, [counter])).id;
ok(S1 === S1again, 'retrying the same offline sale does not duplicate it');
ok(Number((await one(`select qty from location_stock where location_id=$1 and product_id=$2`, [SHOP, NAIL])).qty) === 95, 'shop nails 100 → 95 kg');
await expectErr(U.cashier, `select post_sale($1)`, [{ ...counter, client_uuid: crypto.randomUUID(), items: [{ product_id: NAIL, unit_id: kg, qty: 1, unit_price: 200 }], payments: [{ method: 'cash', amount: 200 }] }], /manager/, 'cashier cannot change a price');
await expectErr(U.cashier, `select post_sale($1)`, [{ ...counter, client_uuid: crypto.randomUUID(), payments: [{ method: 'cash', amount: 1000 }] }], /paid in full/, 'part payment rejected (no credit)');
await expectErr(U.cashier, `select post_sale($1)`, [{ ...counter, client_uuid: crypto.randomUUID(), items: [{ product_id: NAIL, unit_id: kg, qty: 500 }], payments: [{ method: 'cash', amount: 125000 }] }], /not enough stock/, 'cannot sell stock that is not there');

// ---------------- delivery sale paid by M-Pesa
// manual 9 km: free 5 km, 4 km × 50 = 200 fee. Goods 50×850 + 5×900 = 47,000 → 47,200
const MP = (await one(`insert into mpesa_transactions(tenant_id,branch_id,trans_id,msisdn,amount,trans_time) values ($1,$2,'SLK4H7TEST','254722000000',47200,now()) returning id`, [T, B])).id;
console.log('Delivery sale');
const S2 = (await rpc(U.cashier, `select post_sale($1) id`, [{ client_uuid: crypto.randomUUID(), branch_id: B, shift_id: SHIFT,
  customer: { name: 'Kamau Builders', phone: '0722000000' }, requires_delivery: true,
  delivery: { site_address: 'Ruiru plot 45', distance_km: 9, override_reason: 'Customer gave landmark, no pin' },
  items: [{ product_id: CEM, unit_id: bag, qty: 50 }, { product_id: SHEET, unit_id: pc, qty: 5 }],
  payments: [{ method: 'mpesa', mpesa_transaction_id: MP }] }])).id;
const sale2 = await one(`select total, delivery_fee from sales where id=$1`, [S2]);
ok(Number(sale2.delivery_fee) === 200 && Number(sale2.total) === 47200, `delivery fee 200, total 47,200 (got ${sale2.delivery_fee}, ${sale2.total})`);
ok(Number((await one(`select qty from location_stock where location_id=$1 and product_id=$2`, [YARD, CEM])).qty) === 100, 'yard stock untouched until loading');
const DN = (await one(`select id from delivery_notes where sale_id=$1`, [S2])).id;

// ---------------- trip: load → deliver → return
console.log('Trip');
const TRIP = (await rpc(U.store, `select create_trip($1,$2,$3,$4) id`, [B, VEH, U.driver, [DN]])).id;
const dni = await all(`select id, product_id, qty_base from delivery_note_items where dn_id=$1`, [DN]);
await rpc(U.store, `select set_trip_load($1,$2)`, [TRIP, dni.map(i => ({ dn_item_id: i.id, qty_loaded: Number(i.qty_base) }))]);
await expectErr(U.store, `select sign_loading($1,$2)`, [TRIP, { signature_path: 's.png', photo_paths: ['p.jpg'] }], /role storekeeper/, 'storekeeper cannot sign as the driver');
await expectErr(U.driver, `select sign_loading($1,$2)`, [TRIP, { signature_path: 's.png', photo_paths: ['p.jpg'], pin: '0000' }], /wrong PIN/, 'wrong PIN rejected');
await rpc(U.driver, `select sign_loading($1,$2)`, [TRIP, { signature_path: 'sig/load.png', photo_paths: ['ph/load.jpg'], pin: '4321', device_id: 'android-1', lat: -1.22, lng: 36.89, odometer_start: 50210 }]);
ok(Number((await one(`select qty from location_stock where location_id=$1 and product_id=$2`, [VLOC, CEM])).qty) === 50, '50 bags now on the lorry, not in the yard');
ok((await one(`select count(*) n from sms_messages where purpose='dispatch'`)).n == 1, '"on the way" SMS queued for customer');

await rpc(U.driver, `select request_delivery_otp($1)`, [DN]);
const code = (await one(`select body from sms_messages where purpose='delivery_otp'`)).body.match(/ is (\d{6})/)[1];
const ti = await all(`select id, product_id from trip_items where trip_id=$1`, [TRIP]);
const tiCem = ti.find(x => x.product_id === CEM).id, tiSheet = ti.find(x => x.product_id === SHEET).id;
const deliverPayload = (otp) => ({ otp, pin: '4321', signer_name: 'Kamau', signer_phone: '0722000000', signature_path: 'sig/cust.png', photo_paths: ['ph/site.jpg'],
  lines: [{ trip_item_id: tiCem, qty_delivered: 47, reason_kind: 'rejected', notes: '3 bags torn' }, { trip_item_id: tiSheet, qty_delivered: 5 }] });
const wrong = (await rpc(U.driver, `select sign_delivery($1,$2) r`, [DN, deliverPayload(code === '000000' ? '111111' : '000000')])).r;
ok(wrong.ok === false && Number((await one(`select attempts from delivery_otps where dn_id=$1`, [DN])).attempts) === 1, 'wrong code refused and the attempt is counted');
const right = (await rpc(U.driver, `select sign_delivery($1,$2) r`, [DN, deliverPayload(code)])).r;
ok(right.ok === true, 'correct customer code accepted ' + JSON.stringify(right));
ok((await one(`select status from delivery_notes where id=$1`, [DN])).status === 'partially_delivered', 'DN partially delivered (3 bags rejected)');

// storekeeper counts back only 2 of the 3 rejected bags → 1 missing, 1 of the 2 damaged
await rpc(U.store, `select receive_trip_return($1,$2)`, [TRIP, { signature_path: 'sig/ret.png', odometer_end: 50240,
  lines: [{ trip_item_id: tiCem, qty_returned: 2, damaged_qty: 1 }] }]);
ok(Number((await one(`select qty from location_stock where location_id=$1 and product_id=$2`, [VLOC, CEM])).qty) === 0, 'lorry stock back to zero after trip');
ok(Number((await one(`select qty from location_stock where location_id=$1 and product_id=$2`, [YARD, CEM])).qty) === 51, 'yard cement 100 − 50 + 2 − 1 damaged = 51');
const miss = await one(`select qty_base, value from delivery_exceptions where kind='missing_on_return'`);
ok(Number(miss.qty_base) === 1 && Number(miss.value) === 714, `1 missing bag flagged against driver, KES 714 (got ${miss?.value})`);
ok((await one(`select status, trip_id from delivery_notes where id=$1`, [DN])).trip_id === null, 'undelivered balance back in the delivery queue');
await expectErr(U.owner, `update signoffs set signer_name='x'`, [], /append-only/, 'sign-offs cannot be edited');
await expectErr(U.owner, `delete from stock_movements`, [], /append-only/, 'stock ledger cannot be edited');

// ---------------- profit
await db.query(`insert into expenses(tenant_id,branch_id,category_id,amount,trip_id) select $1,$2,id,1500,$3 from expense_categories where tenant_id=$1 and name='Fuel'`, [T, B, TRIP]);
await db.query(`insert into expenses(tenant_id,branch_id,category_id,amount,shift_id) select $1,$2,id,300,$3 from expense_categories where tenant_id=$1 and name='Other'`, [T, B, SHIFT]);
console.log('Profit');
await as(U.owner);
const pnl = await one(`select * from v_daily_pnl where branch_id=$1`, [B]);
console.log('   ', pnl);
// revenue 1250 + 47000 = 48250; cogs 5×163.2 + 50×714 + 5×714 = 816 + 39270 = 40086
// delivery +200 −1500; expenses 300; losses 1 missing + 1 damaged = 1428 → net 5136
ok(Number(pnl.revenue) === 48250 && Number(pnl.cogs) === 40086, 'revenue 48,250 and cost of goods 40,086');
ok(Number(pnl.stock_losses) === 1428, 'stock losses 1,428 (missing + damaged)');
ok(Number(pnl.net_profit) === 5136, `net profit 5,136 (got ${pnl.net_profit})`);
const trip = await one(`select * from v_trip_summary where trip_id=$1`, [TRIP]);
ok(trip.km_driven === 30 && Number(trip.trip_costs) === 1500 && Number(trip.missing_value) === 714, 'trip summary: 30 km, fuel 1,500, KES 714 missing');
const closed = await rpc(U.cashier, `select * from close_shift($1, 2000)`, [SHIFT]);
ok(Number(closed.expected_cash) === 1950 && Number(closed.variance) === 50, 'cash-up: expected 1,950, counted 2,000, over by 50');

// ---------------- row level security
console.log('Access control');
const scoped = async (u, sql) => { await as(u); await db.exec('set role authenticated'); try { return (await db.query(sql)).rows; } finally { await db.exec('reset role'); } };
ok((await scoped(U.cashier, `select * from product_costs`)).length === 0, 'cashier cannot see cost prices');
ok((await scoped(U.cashier, `select * from v_daily_pnl`)).length === 0, 'cashier cannot see profit');
ok((await scoped(U.owner, `select * from v_daily_pnl`)).length === 1, 'owner sees profit');
ok((await scoped(U.other, `select * from products`)).length === 0, 'another business sees none of these products');
ok((await scoped(U.driver, `select * from trips`)).length === 1, 'driver sees his own trip');
ok((await scoped(U.driver, `select * from sms_messages`)).length === 0, 'driver cannot read the SMS outbox (OTP stays secret)');
ok((await scoped(U.cashier, `select * from sales`)).length === 2, 'cashier sees branch sales');
await as(U.cashier); await db.exec('set role authenticated');
try { await db.query(`insert into stock_movements(tenant_id,branch_id,location_id,product_id,qty_base,movement_type) values ($1,$2,$3,$4,10,'adjustment')`, [T, B, SHOP, NAIL]); ok(false, 'direct ledger insert blocked'); }
catch (e) { ok(/row-level security/.test(e.message), 'cashier cannot write to the stock ledger directly'); }
finally { await db.exec('reset role'); }
await expectErr(U.cashier, `select void_sale($1,'mistake')`, [S1], /role cashier/, 'cashier cannot void a sale');
await rpc(U.owner, `select void_sale($1,'customer returned nails')`, [S1]);
ok(Number((await one(`select qty from location_stock where location_id=$1 and product_id=$2`, [SHOP, NAIL])).qty) === 100, 'void puts the 5 kg back');

const rc = (await rpc(U.cashier, `select get_receipt($1) r`, [S2])).r;
ok(rc.total == 47200 && rc.items.length === 2 && !JSON.stringify(rc).includes('cost'), 'cashier can reprint a receipt with no cost figures');
// ---------------- staff management
console.log('Staff');
await rpc(U.owner, `select add_member($1,$2,'manager','Mary Manager','0711000009',$3)`, [T, U.manager, B]);
await expectErr(U.manager, `select add_member($1,$2,'manager','Sneaky','0700',$3)`, [T, U.newbie, B], /only the owner/, 'manager cannot add another manager');
await rpc(U.manager, `select add_member($1,$2,'cashier','New Cashier',null,$3)`, [T, U.newbie, B]);
const B2 = (await rpc(U.owner, `select create_branch($1,'Ruiru','RUI') id`, [T])).id;
const staff = await all(`select * from list_staff($1)`, [T]).catch(() => null);
await as(U.manager);
const mine = await all(`select * from list_staff($1)`, [T]);
ok(mine.find((r) => r.full_name === 'Mary Manager')?.can_edit === false && mine.find((r) => r.full_name === 'New Cashier')?.can_edit === true,
  'manager can edit cashiers but not themselves');
ok(!mine.find((r) => r.role === 'owner')?.can_edit, 'nobody can edit the owner');
const newbieRow = mine.find((r) => r.full_name === 'New Cashier');
await expectErr(U.manager, `select update_member($1,$2)`, [newbieRow.member_id, { branch_id: B2 }], /own branch/, 'manager cannot move staff to another branch');
await expectErr(U.manager, `select update_member($1,$2)`, [newbieRow.member_id, { role: 'manager' }], /only the owner/, 'manager cannot promote to manager');
const drvRow = mine.find((r) => r.full_name === 'John Driver');
await rpc(U.manager, `select update_member($1,$2)`, [drvRow.member_id, { active: false }]);
await expectErr(U.driver, `select set_my_pin($1,'1111')`, [T], /.*/, 'deactivated driver');
await expectErr(U.driver, `select request_delivery_otp($1)`, [DN], /not a member/, 'deactivated driver is locked out at once');
await rpc(U.owner, `select add_member($1,$2,'driver','John Driver','0711000003',$3)`, [T, U.driver, B]);
ok((await one(`select active from memberships where user_id=$1`, [U.driver])).active === true, 'adding a former staff member again reactivates them');
await expectErr(U.owner, `select update_member($1,$2)`, [(await one(`select id from memberships where user_id=$1`, [U.owner])).id, { active: false }], /own access/, 'owner cannot lock themselves out');

// ---------------- back office
console.log('Back office');
const qtyAt = async (loc, p) => Number((await one(`select qty from location_stock where location_id=$1 and product_id=$2`, [loc, p]))?.qty ?? 0);
const PAINT = (await rpc(U.manager, `select save_product($1,$2,$3) id`, [T, B, {
  name: 'Crown emulsion 4L', category_name: 'Paint', base_unit_id: (await unit('tin')), reorder_level: 5,
  units: [{ unit_id: box, factor: 4 }],
  prices: [{ unit_id: await unit('tin'), price: 2400 }, { unit_id: box, price: 9200 }],
  opening: { location_id: SHOP, qty_base: 12, unit_cost_base: 1800 } }])).id;
const pp = await one(`select sku, (select count(*) from product_units where product_id=$1)::int nu, (select count(*) from branch_prices where product_id=$1)::int np from products where id=$1`, [PAINT]);
ok(/^CROW-\d{4}$/.test(pp.sku) && pp.nu === 2 && pp.np === 2, `new product gets a code (${pp.sku}), 2 units, 2 prices`);
ok(await qtyAt(SHOP, PAINT) === 12, 'opening stock lands on the shop floor');
ok(Number((await one(`select avg_cost_base from product_costs where product_id=$1`, [PAINT])).avg_cost_base) === 1800, 'opening cost sets the average cost');
await rpc(U.manager, `select save_product($1,$2,$3)`, [T, B, { id: PAINT, name: 'Crown emulsion 4L white', sku: pp.sku, base_unit_id: await unit('tin'), units: [], prices: [{ unit_id: await unit('tin'), price: 2500 }] }]);
const pp2 = await one(`select name, (select count(*) from product_units where product_id=$1)::int nu, (select price from branch_prices where product_id=$1) price from products where id=$1`, [PAINT]);
ok(pp2.name.endsWith('white') && pp2.nu === 1 && Number(pp2.price) === 2500, 'edit renames, drops the box unit and its price, changes the tin price');
await expectErr(U.manager, `select save_product($1,$2,$3)`, [T, B, { id: PAINT, name: 'x', sku: pp.sku, base_unit_id: kg }], /counting unit/, 'counting unit is locked once stock exists');
await expectErr(U.manager, `select save_product($1,$2,$3)`, [T, B, { id: PAINT, name: 'x', sku: pp.sku, base_unit_id: await unit('tin'), opening: { location_id: SHOP, qty_base: 5 } }], /already has stock/, 'opening stock only once');
await expectErr(U.manager, `select save_product($1,$2,$3)`, [T, B, { name: 'Dup', sku: 'CEM-50', base_unit_id: bag }], /already uses code/, 'product codes stay unique');
await expectErr(U.store, `select save_product($1,$2,$3)`, [T, B, { name: 'Sneaky', base_unit_id: bag }], /role storekeeper/, 'storekeeper cannot change the catalogue');
await expectErr(U.manager, `select save_product($1,$2,$3)`, [T, B2, { name: 'Elsewhere', base_unit_id: bag }], /no access to this branch/, 'manager cannot price another branch');

const imp = (await rpc(U.manager, `select import_products($1,$2,$3,$4) r`, [T, B, YARD, [
  { name: 'PVC pipe 4"', category: 'Plumbing', unit: 'len', price: '1200', cost: '850', qty: '40' },
  { name: 'Cement 50kg', unit: 'bag', price: '880', qty: '999' },
  { name: 'Binding wire', unit: 'coil', price: '3500', cost: '2900', qty: '3' },
  { name: '', unit: '' }]])).r;
ok(imp.created === 2 && imp.updated === 1 && imp.errors.length === 1, `import: ${imp.created} new, ${imp.updated} updated, ${imp.errors.length} bad row reported`);
ok(Number((await one(`select price from branch_prices where product_id=$1 and unit_id=$2`, [CEM, bag])).price) === 880, 'import updates an existing price');
ok(!(await one(`select 1 x from stock_movements where product_id=$1 and reason='Opening stock'`, [CEM])), 'import does not add opening stock to a product that already has stock');
ok(!!(await one(`select 1 x from units where tenant_id=$1 and symbol='coil'`, [T])), 'import creates a missing unit');
const PIPE = (await one(`select id from products where name='PVC pipe 4"'`)).id;
ok(await qtyAt(YARD, PIPE) === 40, 'imported stock lands in the chosen location');

const before = await qtyAt(YARD, CEM);
const grn = (await rpc(U.store, `select receive_goods($1,$2) r`, [B, { supplier_name: 'Simba Cement', supplier_invoice_no: 'INV-88', landed_costs: 1000,
  lines: [{ product_id: CEM, unit_id: bag, location_id: YARD, qty: 50, unit_price: 720 }] }])).r;
ok(/^GRN-TRD-\d+$/.test(grn.grn_no) && await qtyAt(YARD, CEM) === before + 50, `storekeeper receives 50 bags on ${grn.grn_no}`);
ok((await one(`select posted from goods_receipts where id=$1`, [grn.id])).posted === true, 'receipt is posted straight away');
ok(!!(await one(`select 1 x from suppliers where name='Simba Cement'`)), 'new supplier created on the way');
await expectErr(U.store, `select receive_goods($1,$2)`, [B, { supplier_name: 'X', lines: [{ product_id: CEM, unit_id: bag, location_id: VLOC, qty: 1, unit_price: 1 }] }], /shop or yard/, 'goods cannot be received onto a lorry');
await expectErr(U.cashier, `select receive_goods($1,$2)`, [B, { supplier_name: 'X', lines: [{ product_id: CEM, unit_id: bag, location_id: YARD, qty: 1, unit_price: 1 }] }], /role cashier/, 'cashier cannot receive goods');

const ST = (await rpc(U.store, `select start_stock_take($1) id`, [SHOP])).id;
ok((await rpc(U.store, `select start_stock_take($1) id`, [SHOP])).id === ST, 'one open count per location');
await db.query(`insert into stock_take_lines(tenant_id,stock_take_id,product_id,counted_qty) values ($1,$2,$3,10)`, [T, ST, PAINT]);
await expectErr(U.store, `select post_stock_take($1)`, [ST], /role storekeeper/, 'storekeeper counts, only a manager posts');
await rpc(U.manager, `select post_stock_take($1)`, [ST]);
ok(await qtyAt(SHOP, PAINT) === 10, 'count of 10 tins corrects stock from 12');

await rpc(U.manager, `select post_write_off($1,$2,'leaking tin')`, [SHOP, [{ product_id: PAINT, qty_base: 1 }]]);
ok(await qtyAt(SHOP, PAINT) === 9, 'write-off takes the tin out');
await expectErr(U.manager, `select post_write_off($1,$2,'')`, [SHOP, [{ product_id: PAINT, qty_base: 1 }]], /what happened/, 'write-off needs a reason');
await expectErr(U.manager, `select post_write_off($1,$2,'flood')`, [SHOP, [{ product_id: PAINT, qty_base: 100 }]], /more than is there/, 'cannot write off more than is there');
await expectErr(U.store, `select post_write_off($1,$2,'oops')`, [SHOP, [{ product_id: PAINT, qty_base: 1 }]], /role storekeeper/, 'storekeeper cannot write off');
const loss = await one(`select sum(stock_losses) l from v_daily_pnl where branch_id=$1`, [B]);
ok(Number(loss.l) >= 1800 * 3, `count loss and write-off show in the P&L (stock losses ${loss.l})`);

// ---------------- activity feed
console.log('Activity feed');
const feed = await scoped(U.owner, `select * from v_activity order by at desc`);
const has = (kind, f = () => true) => feed.filter((r) => r.kind === kind && f(r));
ok(has('sale').length >= 2 && has('sale').every((r) => r.actor), `owner sees sales with the cashier's name (${has('sale')[0]?.actor})`);
ok(has('void', (r) => /returned nails/.test(r.detail ?? '')).length === 1, 'cancelled sale shows with its reason');
ok(has('till_open').length >= 1 && has('till_close').length === 1, 'tills opened and closed show');
ok(Number(has('till_close')[0]?.amount) === Number(closed.variance) && has('till_close')[0]?.alert === (Number(closed.variance) < 0),
  `till close shows the cash difference (${closed.variance})`);
ok(has('grn', (r) => /Simba Cement/.test(r.detail ?? '') && r.actor).length === 1, 'goods received show with supplier and storekeeper');
ok(has('count').length === 1, 'posted stock count shows');
ok(has('write_off', (r) => /leaking tin/.test(r.detail ?? '') && r.alert).length === 1, 'write-off shows, flagged, with the reason');
ok(has('expense').length >= 2, 'expenses show');
ok(has('trip_planned').length >= 1 && has('delivery_problem').length >= 1, 'trips and delivery problems show');
ok(feed.every((r) => r.tenant_id === T || r.tenant_id == null), 'only this business');
ok((await scoped(U.other, `select * from v_activity`)).length === 0, 'another business sees none of it');
const cashierFeed = await scoped(U.cashier, `select kind from v_activity`);
ok(!cashierFeed.some((r) => ['expense', 'grn', 'write_off', 'count'].includes(r.kind)), 'cashier cannot see expenses or stock work in the feed');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
