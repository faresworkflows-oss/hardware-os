import { useEffect, useMemo, useRef, useState } from 'react';
import { callFunction, rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { runOrQueue } from '../../lib/offline';
import { dateTime, deliveryFee, haversineKm, money, parseLatLng, qty as fq } from '../../lib/format';
import { Empty, errMsg, Icon, Seg, Sheet, Stamp, Stepper, useToast } from '../../components/ui';

type Unit = { unit_id: string; factor: number; units: { symbol: string } };
type Product = { id: string; sku: string; name: string; category_id: string | null; product_units: Unit[] };
type Price = { product_id: string; unit_id: string; price: number };
type Line = { key: string; product: Product; unit_id: string; qty: number };
type Shift = { id: string; opening_float: number; opened_at: string };
type Receipt = { sale_no: string; total: number; delivery_fee: number; customer: string | null; sold_at: string;
  items: { product: string; unit: string; qty: number; unit_price: number; line_total: number }[];
  payments: { method: string; amount: number; reference: string | null }[] | null };
type Catalog = { products: Product[]; prices: Price[]; locations: { id: string; name: string; kind: string }[]; categories: { id: string; name: string }[]; shift: Shift | null };

const blankCustomer = { name: '', phone: '', address: '', pin: '', km: '', reason: '' };

export function Pos() {
  const { session, branch, member } = useSession();
  const toast = useToast();
  const [cat, setCat] = useState<Catalog | null>(null);
  const [stock, setStock] = useState<Record<string, number>>({});
  const [shift, setShift] = useState<Shift | null | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [lines, setLines] = useState<Line[]>([]);
  const [locationId, setLocationId] = useState('');
  const [delivery, setDelivery] = useState(false);
  const [cust, setCust] = useState(blankCustomer);
  const [paying, setPaying] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | 'queued' | null>(null);
  const [closing, setClosing] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const cacheKey = `catalog:${branch?.id}`;

  async function loadCatalog() {
    if (!branch) return;
    try {
      const [p, pr, loc, c, sh, st] = await Promise.all([
        supabase.from('products').select('id, sku, name, category_id, product_units(unit_id, factor, units(symbol))').eq('active', true).order('name'),
        supabase.from('branch_prices').select('product_id, unit_id, price').eq('branch_id', branch.id),
        supabase.from('locations').select('id, name, kind').eq('branch_id', branch.id).neq('kind', 'vehicle').eq('active', true).order('kind'),
        supabase.from('categories').select('id, name').order('name'),
        supabase.from('shifts').select('id, opening_float, opened_at').eq('branch_id', branch.id).eq('cashier_id', session!.user.id).eq('status', 'open').maybeSingle(),
        supabase.from('location_stock').select('location_id, product_id, qty').eq('branch_id', branch.id),
      ]);
      if (p.error) throw p.error;
      const next: Catalog = { products: (p.data ?? []) as unknown as Product[], prices: (pr.data ?? []) as Price[],
        locations: loc.data ?? [], categories: c.data ?? [], shift: sh.data as Shift | null };
      localStorage.setItem(cacheKey, JSON.stringify(next));
      apply(next);
      setStock(Object.fromEntries((st.data ?? []).map((s) => [`${s.location_id}:${s.product_id}`, Number(s.qty)])));
    } catch {
      const cached = localStorage.getItem(cacheKey);   // no signal: sell from the last catalogue
      if (cached) apply(JSON.parse(cached)); else setShift(null);
    }
  }
  function apply(c: Catalog) {
    setCat(c);
    setShift(c.shift);
    setLocationId((cur) => cur || c.locations.find((l) => l.kind === 'shop')?.id || c.locations[0]?.id || '');
  }
  useEffect(() => { void loadCatalog(); }, [branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // "/" jumps to search, like a scanner-less barcode field
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target as HTMLElement).matches('input, textarea, select')) { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const priceOf = (pid: string, uid: string) => cat?.prices.find((p) => p.product_id === pid && p.unit_id === uid)?.price;
  const sellable = (p: Product) => p.product_units.filter((u) => priceOf(p.id, u.unit_id) != null);
  const products = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (cat?.products ?? []).filter((p) => sellable(p).length
      && (category === 'all' || p.category_id === category)
      && (!q || (p.name + ' ' + p.sku).toLowerCase().includes(q)));
  }, [cat, search, category]); // eslint-disable-line react-hooks/exhaustive-deps

  const goods = lines.reduce((s, l) => s + l.qty * Number(priceOf(l.product.id, l.unit_id) ?? 0), 0);
  const site = parseLatLng(cust.pin);
  const km = !delivery ? null : cust.km ? Number(cust.km)
    : site && branch?.lat != null && branch.lng != null
      ? Math.round(haversineKm(branch.lat, branch.lng, site.lat, site.lng) * Number(branch.road_factor) * 10) / 10 : null;
  const fee = delivery && branch ? deliveryFee(km, branch) : 0;
  const total = Math.round((goods + fee) * 100) / 100;
  const inCart = (pid: string) => lines.filter((l) => l.product.id === pid).reduce((s, l) => s + l.qty, 0);
  const onHand = (p: Product) => stock[`${locationId}:${p.id}`];

  function add(p: Product) {
    const u = sellable(p)[0];
    setLines((ls) => {
      const hit = ls.find((l) => l.product.id === p.id && l.unit_id === u.unit_id);
      return hit ? ls.map((l) => (l === hit ? { ...l, qty: l.qty + 1 } : l)) : [...ls, { key: crypto.randomUUID(), product: p, unit_id: u.unit_id, qty: 1 }];
    });
  }
  const setLine = (key: string, patch: Partial<Line>) =>
    setLines((ls) => ls.flatMap((l) => (l.key !== key ? [l] : patch.qty === 0 ? [] : [{ ...l, ...patch }])));

  function check(): string | null {
    if (!lines.length) return 'Add items first.';
    if (delivery && (!cust.phone || !cust.name)) return 'A delivery needs the customer’s name and phone.';
    if (delivery && km == null) return 'Paste the site location, or type the distance and a reason.';
    if (delivery && cust.km && !cust.reason) return 'Say why you typed the distance.';
    return null;
  }

  async function complete(payments: Record<string, unknown>[]) {
    const args = { p: {
      client_uuid: crypto.randomUUID(), branch_id: branch!.id, shift_id: shift!.id, sold_at: new Date().toISOString(),
      location_id: delivery ? null : locationId,
      customer: cust.phone ? { name: cust.name, phone: cust.phone } : undefined,
      requires_delivery: delivery,
      delivery: delivery ? (cust.km
        ? { site_address: cust.address, distance_km: Number(cust.km), override_reason: cust.reason }
        : { site_address: cust.address, lat: site?.lat, lng: site?.lng }) : undefined,
      items: lines.map((l) => ({ product_id: l.product.id, unit_id: l.unit_id, qty: l.qty })),
      payments,
    } };
    const r = await runOrQueue<string>({ label: `Sale of ${money(total)}`, fn: 'post_sale', args });
    setReceipt(r.queued ? 'queued' : await rpc<Receipt>('get_receipt', { p_sale: r.result }));
    setLines([]); setCust(blankCustomer); setDelivery(false); setPaying(false);
    void loadCatalog();
  }

  if (shift === undefined) return <p className="muted">Opening the till…</p>;
  if (shift === null) return <OpenShift onOpen={loadCatalog} />;

  const multiLoc = (cat?.locations.length ?? 0) > 1;

  return (
    <div className="pos">
      <section className="pos-shelf">
        <div className="search">
          <Icon name="search" />
          <input ref={searchRef} type="search" placeholder="Search products  ( / )" value={search} aria-label="Search products"
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && products[0]) { add(products[0]); setSearch(''); } }} />
        </div>
        <div className="chips" role="group" aria-label="Category">
          <button type="button" aria-pressed={category === 'all'} onClick={() => setCategory('all')}>All</button>
          {cat?.categories.map((c) => <button key={c.id} type="button" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}>{c.name}</button>)}
        </div>
        <div className="tiles">
          {products.map((p) => {
            const u = sellable(p)[0];
            const have = onHand(p);
            const n = inCart(p.id);
            return (
              <button key={p.id} type="button" className={'tile' + (n ? ' in' : '') + (have != null && have <= 0 ? ' out' : '')} onClick={() => add(p)}>
                {n > 0 && <span className="tile-n">{fq(n)}</span>}
                <span className="tile-name">{p.name}</span>
                <span className="tile-price money">{money(priceOf(p.id, u.unit_id))}<small>/{u.units.symbol}</small></span>
                <span className="tile-stock">{have == null ? p.sku : have <= 0 ? 'None here' : `${fq(have)} in stock`}</span>
              </button>
            );
          })}
        </div>
        {!products.length && <Empty icon="box" title={search ? `Nothing matches “${search}”` : 'No products with prices yet'}>
          {!search && 'Add products and prices for this branch first.'}</Empty>}
      </section>

      <section className="receipt paper perf-bottom" aria-label="Current sale">
        <header className="receipt-head">
          <div>
            <h2>Sale</h2>
            <p className="muted small">Till open since {dateTime(shift.opened_at)}</p>
          </div>
          {lines.length > 0 && <button className="link" onClick={() => setLines([])}>Clear</button>}
        </header>

        <div className="receipt-lines">
          {lines.map((l) => {
            const u = l.product.product_units.find((x) => x.unit_id === l.unit_id)!;
            const have = onHand(l.product);
            const short = !delivery && have != null && have < l.qty * u.factor;
            return (
              <div key={l.key} className="rline">
                <div className="rline-top">
                  <span className="rline-name">{l.product.name}</span>
                  <span className="money">{money(l.qty * Number(priceOf(l.product.id, l.unit_id)))}</span>
                </div>
                <div className="row">
                  <Stepper label={`${l.product.name} quantity`} value={l.qty} min={0} onChange={(q) => setLine(l.key, { qty: q })} />
                  {sellable(l.product).length > 1
                    ? <select aria-label="Unit" value={l.unit_id} style={{ width: 'auto' }} onChange={(e) => setLine(l.key, { unit_id: e.target.value })}>
                        {sellable(l.product).map((x) => <option key={x.unit_id} value={x.unit_id}>{x.units.symbol}</option>)}
                      </select>
                    : <span className="muted">{u.units.symbol}</span>}
                  <span className="muted small">@ {money(priceOf(l.product.id, l.unit_id))}</span>
                </div>
                {short && <p className="error-text small">Only {fq(have)} {l.product.product_units[0]?.units.symbol} here</p>}
              </div>
            );
          })}
          {!lines.length && <p className="muted" style={{ padding: '1.2rem 0' }}>Tap products to add them. Tap again for more.</p>}
        </div>

        <div className="receipt-foot">
        <hr className="rule" />
        <label className="switch">
          <input type="checkbox" checked={delivery} onChange={(e) => setDelivery(e.target.checked)} />
          <span><b>Deliver to site</b><br /><span className="muted small">Free up to {branch?.free_delivery_radius_km} km, then {money(branch?.delivery_rate_per_km)}/km</span></span>
        </label>
        {!delivery && multiLoc && (
          <div className="field" style={{ marginTop: '.6rem' }}><label htmlFor="loc">Customer collects from</label>
            <select id="loc" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              {cat?.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select></div>
        )}
        <div className="cust">
          <div className="field"><label htmlFor="cn">Customer{delivery ? '' : ' (optional)'}</label>
            <input id="cn" value={cust.name} onChange={(e) => setCust({ ...cust, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="cp">Phone</label>
            <input id="cp" inputMode="tel" value={cust.phone} placeholder="07…" onChange={(e) => setCust({ ...cust, phone: e.target.value })} /></div>
        </div>
        {delivery && (
          <div className="stack" style={{ gap: '.6rem', marginTop: '.6rem' }}>
            <div className="field"><label htmlFor="ca">Site and landmark</label>
              <input id="ca" value={cust.address} placeholder="Ruiru, behind Total petrol station" onChange={(e) => setCust({ ...cust, address: e.target.value })} /></div>
            <div className="field"><label htmlFor="pin">Site pin from WhatsApp or Google Maps</label>
              <input id="pin" value={cust.pin} placeholder="-1.1452, 36.9608 or a maps link" onChange={(e) => setCust({ ...cust, pin: e.target.value })} />
              {cust.pin && !site && <span className="error-text small">That doesn’t contain a location. Paste the shared pin or link.</span>}
            </div>
            <details>
              <summary className="link" style={{ cursor: 'pointer' }}>No pin? Type the distance</summary>
              <div className="cust" style={{ marginTop: '.5rem' }}>
                <div className="field"><label htmlFor="km">Kilometres</label><input id="km" type="number" value={cust.km} onChange={(e) => setCust({ ...cust, km: e.target.value })} /></div>
                <div className="field"><label htmlFor="why">Why typed</label><input id="why" value={cust.reason} placeholder="No smartphone" onChange={(e) => setCust({ ...cust, reason: e.target.value })} /></div>
              </div>
            </details>
          </div>
        )}

        <hr className="rule" />
        <div className="totals">
          <div><span>Goods</span><span className="money">{money(goods)}</span></div>
          {delivery && <div><span>Delivery {km != null && <span className="muted">({km} km)</span>}</span><span className="money">{fee ? money(fee) : 'Free'}</span></div>}
          <div className="grand"><span>Total</span><span className="money">{money(total)}</span></div>
        </div>
        <button className="primary big" disabled={!lines.length} onClick={() => {
          const m = check(); if (m) return toast(m, true); setPaying(true);
        }}>Take payment</button>
        <button className="link small" style={{ marginTop: '.8rem' }} onClick={() => setClosing(true)}>Close till</button>
        </div>
      </section>

      {lines.length > 0 && (
        <div className="paybar">
          <span><b className="money">{money(total)}</b><span className="small"> for {lines.length} item{lines.length > 1 ? 's' : ''}</span></span>
          <button className="primary" onClick={() => { const m = check(); if (m) return toast(m, true); setPaying(true); }}>Take payment</button>
        </div>
      )}

      {paying && <PaySheet total={total} defaultPhone={cust.phone} branchId={branch!.id} account={member?.tenants.name ?? 'Hardware'}
        onClose={() => setPaying(false)} onPay={complete} />}
      {receipt && <ReceiptSheet r={receipt} shop={member?.tenants.name ?? ''} branchName={branch?.name ?? ''} onClose={() => setReceipt(null)} />}
      {closing && <CloseShift shift={shift} onClose={() => setClosing(false)} onClosed={() => { setClosing(false); setShift(null); }} />}
    </div>
  );
}

function PaySheet({ total, defaultPhone, branchId, account, onClose, onPay }: {
  total: number; defaultPhone: string; branchId: string; account: string;
  onClose: () => void; onPay: (payments: Record<string, unknown>[]) => Promise<void>;
}) {
  const toast = useToast();
  const [how, setHow] = useState<'cash' | 'mpesa'>('cash');
  const [cash, setCash] = useState('');
  const [phone, setPhone] = useState(defaultPhone);
  const [stk, setStk] = useState<{ id: string; status: string } | null>(null);
  const [list, setList] = useState<{ id: string; trans_id: string; msisdn: string | null; payer_name: string | null; amount: number; trans_time: string }[]>([]);
  const [mp, setMp] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadTill() {
    if (!navigator.onLine) return;
    const { data } = await supabase.from('mpesa_transactions').select('id, trans_id, msisdn, payer_name, amount, trans_time')
      .eq('branch_id', branchId).eq('status', 'unmatched').gte('trans_time', new Date(Date.now() - 6 * 3600_000).toISOString())
      .order('trans_time', { ascending: false });
    setList((data ?? []) as typeof list);
  }
  useEffect(() => { if (how === 'mpesa') void loadTill(); }, [how]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {   // wait for the customer to enter their M-Pesa PIN
    if (!stk || stk.status !== 'pending') return;
    const t = setInterval(async () => {
      const { data } = await supabase.from('mpesa_stk_requests').select('status, result_desc, mpesa_transaction_id').eq('checkout_request_id', stk.id).single();
      if (data?.status === 'success') { setStk({ ...stk, status: 'paid' }); await loadTill(); setMp(data.mpesa_transaction_id); }
      else if (data?.status === 'failed') setStk({ ...stk, status: data.result_desc ?? 'Cancelled' });
    }, 2500);
    return () => clearInterval(t);
  }, [stk]); // eslint-disable-line react-hooks/exhaustive-deps

  const m = list.find((x) => x.id === mp);
  const mpAmt = Number(m?.amount ?? 0);
  const cashDue = Math.max(0, Math.round((total - mpAmt) * 100) / 100);
  const given = Number(cash || 0);
  const change = given - cashDue;
  const notes = [...new Set([cashDue, Math.ceil(cashDue / 100) * 100, Math.ceil(cashDue / 500) * 500, Math.ceil(cashDue / 1000) * 1000, 5000])]
    .filter((n) => n >= cashDue && n > 0).slice(0, 4);
  const ready = mpAmt <= total + 0.009 && (cashDue === 0 || given >= cashDue);

  return (
    <Sheet title={<>Pay <span className="money">{money(total)}</span></>} onClose={onClose}>
      <Seg label="Payment method" value={how} onChange={setHow} options={[['cash', 'Cash'], ['mpesa', 'M-Pesa']]} />

      {how === 'mpesa' && (
        <div className="stack" style={{ marginTop: '1rem' }}>
          <div className="paper pad stack" style={{ gap: '.6rem' }}>
            <h3>Send a payment prompt</h3>
            <div className="row">
              <input className="grow" inputMode="tel" placeholder="Customer phone, 07…" value={phone} onChange={(e) => setPhone(e.target.value)} />
              <button className="dark" disabled={!phone || stk?.status === 'pending'} onClick={async () => {
                try {
                  const r = await callFunction<{ checkout_request_id: string }>('mpesa-stk', { branch_id: branchId, phone, amount: total, account_ref: account });
                  setStk({ id: r.checkout_request_id, status: 'pending' });
                } catch (e) { toast(errMsg(e), true); }
              }}>Send</button>
            </div>
            {stk && <p className={stk.status === 'paid' ? 'gain' : stk.status === 'pending' ? 'muted' : 'error-text'}>
              {stk.status === 'pending' ? <><span className="dots" /> Waiting for the customer to enter their PIN</> : stk.status === 'paid' ? 'Paid. Selected below.' : stk.status}
            </p>}
          </div>
          <div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3>Or pick a till payment</h3>
              <button className="ghost" onClick={() => void loadTill()} aria-label="Refresh payments"><Icon name="refresh" size={20} /></button>
            </div>
            <div className="mpesa-list">
              {list.map((x) => (
                <label key={x.id} className={'mpesa' + (mp === x.id ? ' on' : '')}>
                  <input type="radio" name="mp" checked={mp === x.id} onChange={() => setMp(x.id)} />
                  <span className="grow"><b>{x.payer_name ?? x.msisdn}</b><br /><span className="muted small">{x.trans_id}, {dateTime(x.trans_time)}</span></span>
                  <span className="money">{money(x.amount)}</span>
                </label>
              ))}
              {!list.length && <p className="muted small">No unused payments in the last 6 hours.</p>}
            </div>
            {m && mpAmt > total + 0.009 && <p className="error-text">That payment is more than the total.</p>}
          </div>
        </div>
      )}

      {(how === 'cash' || (m && cashDue > 0)) && (
        <div className="stack" style={{ marginTop: '1rem' }}>
          {m && <p className="muted">M-Pesa covers {money(mpAmt)}. Collect the rest in cash.</p>}
          <div className="field"><label htmlFor="cash">Cash received</label>
            <input id="cash" className="cash-in money" inputMode="decimal" autoFocus value={cash} placeholder={String(cashDue)} onChange={(e) => setCash(e.target.value)} /></div>
          <div className="row">
            {notes.map((n) => <button key={n} type="button" onClick={() => setCash(String(n))}>{n === cashDue ? 'Exact' : money(n)}</button>)}
          </div>
          {given > 0 && <div className={'change' + (change < 0 ? ' short' : '')}>
            <span>{change < 0 ? 'Still due' : 'Change'}</span><span className="money">{money(Math.abs(change))}</span>
          </div>}
        </div>
      )}

      <button className="primary big" style={{ marginTop: '1.2rem' }} disabled={!ready || busy} onClick={async () => {
        setBusy(true);
        try {
          await onPay([...(m ? [{ method: 'mpesa', mpesa_transaction_id: m.id }] : []), ...(cashDue > 0 ? [{ method: 'cash', amount: cashDue }] : [])]);
        } catch (e) { toast(errMsg(e), true); }
        setBusy(false);
      }}>{busy ? 'Saving…' : 'Complete sale'}</button>
    </Sheet>
  );
}

function ReceiptSheet({ r, shop, branchName, onClose }: { r: Receipt | 'queued'; shop: string; branchName: string; onClose: () => void }) {
  return (
    <Sheet title="Sale complete" onClose={onClose}>
      {r === 'queued' ? (
        <div className="paper pad stack">
          <Stamp tone="blue" sub="on this phone">SAVED</Stamp>
          <p>No signal right now. The sale is saved on this phone and will send by itself when you’re back online.</p>
        </div>
      ) : (
        <div className="paper pad perf-bottom printed tall">
          <div className="printed-stamp"><Stamp sub={r.payments?.map((p) => p.method === 'mpesa' ? 'M-Pesa' : 'Cash').join(' + ')}>PAID</Stamp></div>
          <h3>{shop}</h3>
          <p className="muted small">{branchName}, {r.sale_no}, {dateTime(r.sold_at)}</p>
          {r.customer && <p className="small">Customer: {r.customer}</p>}
          <hr className="rule" />
          {r.items.map((i, n) => (
            <div key={n} className="line-row"><span>{fq(i.qty)} {i.unit} {i.product}</span><span className="money">{money(i.line_total)}</span></div>
          ))}
          {Number(r.delivery_fee) > 0 && <div className="line-row"><span>Delivery</span><span className="money">{money(r.delivery_fee)}</span></div>}
          <hr className="rule" />
          <div className="line-row grand"><span>Total</span><span className="money">{money(r.total)}</span></div>
          {r.payments?.map((p, n) => <div key={n} className="line-row muted small"><span>{p.method === 'mpesa' ? 'M-Pesa' : 'Cash'}</span><span className="money">{money(p.amount)}</span></div>)}
        </div>
      )}
      <div className="row no-print" style={{ marginTop: '1.2rem' }}>
        {r !== 'queued' && <button onClick={() => window.print()}>Print</button>}
        <button className="primary grow" onClick={onClose}>Next customer</button>
      </div>
    </Sheet>
  );
}

function OpenShift({ onOpen }: { onOpen: () => void }) {
  const { branch } = useSession();
  const toast = useToast();
  const [float, setFloat] = useState('');
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '60dvh' }}>
      <form className="paper pad perf-bottom stack" style={{ width: 'min(100%, 420px)' }} onSubmit={async (e) => {
        e.preventDefault();
        try { await rpc('open_shift', { p_branch: branch!.id, p_float: Number(float || 0) }); onOpen(); }
        catch (err) { toast(errMsg(err), true); }
      }}>
        <Icon name="cash" size={36} />
        <h1>Open the till</h1>
        <p className="muted">Count the cash in the drawer first. You’ll count it again when you close.</p>
        <div className="field"><label htmlFor="float">Cash in the drawer now</label>
          <input id="float" className="cash-in money" inputMode="decimal" placeholder="0" value={float} onChange={(e) => setFloat(e.target.value)} /></div>
        <button className="primary big">Open till</button>
      </form>
    </div>
  );
}

function CloseShift({ shift, onClose, onClosed }: { shift: Shift; onClose: () => void; onClosed: () => void }) {
  const toast = useToast();
  const [counted, setCounted] = useState('');
  const [result, setResult] = useState<{ expected_cash: number; variance: number } | null>(null);
  const v = Number(result?.variance ?? 0);
  return (
    <Sheet title="Close the till" onClose={result ? onClosed : onClose}>
      {result ? (
        <div className="paper pad stack">
          <Stamp tone={v === 0 ? 'blue' : undefined}>{v === 0 ? 'BALANCED' : v > 0 ? 'OVER' : 'SHORT'}</Stamp>
          <div className="line-row"><span>Should be in the drawer</span><span className="money">{money(result.expected_cash)}</span></div>
          <div className="line-row"><span>You counted</span><span className="money">{money(counted)}</span></div>
          <div className="line-row grand"><span>{v === 0 ? 'Difference' : v > 0 ? 'Over by' : 'Short by'}</span><span className={'money' + (v < 0 ? ' neg' : '')}>{money(Math.abs(v))}</span></div>
          <button className="primary big" onClick={onClosed}>Done</button>
        </div>
      ) : (
        <form className="stack" onSubmit={async (e) => {
          e.preventDefault();
          try { setResult(await rpc('close_shift', { p_shift: shift.id, p_counted_cash: Number(counted) })); }
          catch (err) { toast(errMsg(err), true); }
        }}>
          <p className="muted">Opened {dateTime(shift.opened_at)} with {money(shift.opening_float)}. Count all the cash in the drawer.</p>
          <div className="field"><label htmlFor="counted">Cash counted</label>
            <input id="counted" className="cash-in money" inputMode="decimal" autoFocus value={counted} onChange={(e) => setCounted(e.target.value)} /></div>
          <button className="primary big" disabled={counted === ''}>Close till</button>
        </form>
      )}
    </Sheet>
  );
}
