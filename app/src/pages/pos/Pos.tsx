import { useEffect, useMemo, useState } from 'react';
import { callFunction, rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { runOrQueue } from '../../lib/offline';
import { dateTime, deliveryFee, haversineKm, money, parseLatLng, qty as fq } from '../../lib/format';

type Unit = { unit_id: string; factor: number; units: { symbol: string } };
type Product = { id: string; sku: string; name: string; product_units: Unit[] };
type Price = { product_id: string; unit_id: string; price: number };
type Line = { key: string; product: Product; unit_id: string; qty: number };
type Mpesa = { id: string; trans_id: string; msisdn: string | null; payer_name: string | null; amount: number; trans_time: string };
type Shift = { id: string; opening_float: number; opened_at: string };
type Receipt = { sale_no: string; total: number; delivery_fee: number; items: { product: string; unit: string; qty: number; line_total: number }[] };

export function Pos() {
  const { session, branch, member } = useSession();
  const [products, setProducts] = useState<Product[]>([]);
  const [prices, setPrices] = useState<Price[]>([]);
  const [locations, setLocations] = useState<{ id: string; name: string; kind: string }[]>([]);
  const [stock, setStock] = useState<Record<string, number>>({});
  const [shift, setShift] = useState<Shift | null | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [locationId, setLocationId] = useState('');
  const [delivery, setDelivery] = useState(false);
  const [cust, setCust] = useState({ name: '', phone: '', address: '', pin: '', km: '', reason: '' });
  const [mpesaList, setMpesaList] = useState<Mpesa[]>([]);
  const [mpesaId, setMpesaId] = useState<string | null>(null);
  const [stk, setStk] = useState<{ phone: string; checkout?: string; status?: string }>({ phone: '' });
  const [cashGiven, setCashGiven] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | 'queued' | null>(null);

  const cacheKey = `catalog:${branch?.id}`;

  async function loadCatalog() {
    if (!branch) return;
    try {
      const [p, pr, loc, st, sh] = await Promise.all([
        supabase.from('products').select('id, sku, name, product_units(unit_id, factor, units(symbol))').eq('active', true).order('name'),
        supabase.from('branch_prices').select('product_id, unit_id, price').eq('branch_id', branch.id),
        supabase.from('locations').select('id, name, kind').eq('branch_id', branch.id).neq('kind', 'vehicle').eq('active', true),
        supabase.from('location_stock').select('location_id, product_id, qty').eq('branch_id', branch.id),
        supabase.from('shifts').select('id, opening_float, opened_at').eq('branch_id', branch.id)
          .eq('cashier_id', session!.user.id).eq('status', 'open').maybeSingle(),
      ]);
      if (p.error) throw p.error;
      const cat = { products: p.data, prices: pr.data, locations: loc.data, shift: sh.data };
      localStorage.setItem(cacheKey, JSON.stringify(cat));
      apply(cat);
      setStock(Object.fromEntries((st.data ?? []).map((s) => [`${s.location_id}:${s.product_id}`, Number(s.qty)])));
    } catch {
      const cached = localStorage.getItem(cacheKey);   // offline: use the last catalogue
      if (cached) apply(JSON.parse(cached));
    }
  }
  // deno-lint-ignore no-explicit-any
  function apply(c: any) {
    setProducts(c.products ?? []);
    setPrices(c.prices ?? []);
    setLocations(c.locations ?? []);
    setShift(c.shift ?? null);
    setLocationId((cur) => cur || (c.locations ?? []).find((l: { kind: string }) => l.kind === 'shop')?.id || c.locations?.[0]?.id || '');
  }

  async function loadMpesa() {
    if (!branch || !navigator.onLine) return;
    const since = new Date(Date.now() - 6 * 3600_000).toISOString();
    const { data } = await supabase.from('mpesa_transactions').select('id, trans_id, msisdn, payer_name, amount, trans_time')
      .eq('branch_id', branch.id).eq('status', 'unmatched').gte('trans_time', since).order('trans_time', { ascending: false });
    setMpesaList((data ?? []) as Mpesa[]);
  }

  useEffect(() => { void loadCatalog(); void loadMpesa(); }, [branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // watch an STK push until the customer pays (or cancels)
  useEffect(() => {
    if (!stk.checkout || stk.status !== 'pending') return;
    const t = setInterval(async () => {
      const { data } = await supabase.from('mpesa_stk_requests').select('status, result_desc, mpesa_transaction_id')
        .eq('checkout_request_id', stk.checkout).single();
      if (data?.status === 'success') {
        setStk((s) => ({ ...s, status: 'success' }));
        await loadMpesa();
        setMpesaId(data.mpesa_transaction_id);
      } else if (data?.status === 'failed') setStk((s) => ({ ...s, status: 'failed: ' + data.result_desc }));
    }, 3000);
    return () => clearInterval(t);
  }, [stk.checkout, stk.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const priceOf = (pid: string, uid: string) => prices.find((p) => p.product_id === pid && p.unit_id === uid)?.price;
  const sellableUnits = (p: Product) => p.product_units.filter((u) => priceOf(p.id, u.unit_id) != null);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return products.filter((p) => (p.name + ' ' + p.sku).toLowerCase().includes(q) && sellableUnits(p).length).slice(0, 8);
  }, [search, products, prices]); // eslint-disable-line react-hooks/exhaustive-deps

  const goods = lines.reduce((s, l) => s + l.qty * Number(priceOf(l.product.id, l.unit_id) ?? 0), 0);

  const site = parseLatLng(cust.pin);
  const km = !delivery ? null
    : cust.km ? Number(cust.km)
    : site && branch?.lat != null && branch.lng != null
      ? Math.round(haversineKm(branch.lat, branch.lng, site.lat, site.lng) * Number(branch.road_factor) * 10) / 10
      : null;
  const fee = delivery && branch ? deliveryFee(km, branch) : 0;
  const total = Math.round((goods + fee) * 100) / 100;
  const mp = mpesaList.find((m) => m.id === mpesaId);
  const cashDue = Math.max(0, total - Number(mp?.amount ?? 0));
  const change = Number(cashGiven || 0) - cashDue;

  function add(p: Product) {
    const u = sellableUnits(p)[0];
    setLines((ls) => [...ls, { key: crypto.randomUUID(), product: p, unit_id: u.unit_id, qty: 1 }]);
    setSearch('');
  }

  async function submit() {
    if (!branch || !shift) return;
    setMsg(null);
    if (!lines.length) return setMsg('Add items first.');
    if (delivery && (!cust.phone || !cust.name)) return setMsg('Delivery needs the customer name and phone.');
    if (delivery && km == null) return setMsg('Paste the site location, or type the distance and a reason.');
    if (delivery && cust.km && !cust.reason) return setMsg('Give a reason for typing the distance.');
    if (mp && Number(mp.amount) > total + 0.009) return setMsg('That M-Pesa payment is more than the total.');
    if (cashDue > 0 && Number(cashGiven || 0) < cashDue) return setMsg(`Collect ${money(cashDue)} cash first.`);

    const payments = [
      ...(mp ? [{ method: 'mpesa', mpesa_transaction_id: mp.id }] : []),
      ...(cashDue > 0 ? [{ method: 'cash', amount: cashDue }] : []),
    ];
    const args = { p: {
      client_uuid: crypto.randomUUID(), branch_id: branch.id, shift_id: shift.id, sold_at: new Date().toISOString(),
      location_id: delivery ? null : locationId,
      customer: cust.phone ? { name: cust.name, phone: cust.phone } : undefined,
      requires_delivery: delivery,
      delivery: delivery ? (cust.km
        ? { site_address: cust.address, distance_km: Number(cust.km), override_reason: cust.reason }
        : { site_address: cust.address, lat: site?.lat, lng: site?.lng }) : undefined,
      items: lines.map((l) => ({ product_id: l.product.id, unit_id: l.unit_id, qty: l.qty })),
      payments,
    } };

    setBusy(true);
    try {
      const r = await runOrQueue<string>({ label: `Sale ${money(total)}`, fn: 'post_sale', args });
      if (r.queued) setReceipt('queued');
      else setReceipt(await rpc<Receipt>('get_receipt', { p_sale: r.result }));
      setLines([]); setCust({ name: '', phone: '', address: '', pin: '', km: '', reason: '' });
      setDelivery(false); setMpesaId(null); setCashGiven(''); setStk({ phone: '' });
      void loadCatalog(); void loadMpesa();
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy(false);
  }

  if (shift === undefined) return <p className="pad">Loading till…</p>;
  if (shift === null) return <OpenShift onOpen={loadCatalog} />;

  return (
    <div className="pos">
      <section className="card">
        <input className="search" autoFocus placeholder="Search product or SKU…" value={search} onChange={(e) => setSearch(e.target.value)} />
        {matches.map((p) => (
          <button key={p.id} className="result" onClick={() => add(p)}>
            <span>{p.name} <small className="muted">{p.sku}</small></span>
            <small>{sellableUnits(p).map((u) => `${money(priceOf(p.id, u.unit_id))}/${u.units.symbol}`).join(' · ')}</small>
          </button>
        ))}

        <table className="lines">
          <tbody>
            {lines.map((l) => {
              const u = l.product.product_units.find((x) => x.unit_id === l.unit_id)!;
              const have = stock[`${locationId}:${l.product.id}`];
              return (
                <tr key={l.key}>
                  <td>{l.product.name}
                    {!delivery && have != null && have < l.qty * u.factor && <div className="error-text">only {fq(have)} in stock here</div>}
                  </td>
                  <td><input type="number" min="0.001" step="any" value={l.qty}
                    onChange={(e) => setLines((ls) => ls.map((x) => x.key === l.key ? { ...x, qty: Number(e.target.value) } : x))} /></td>
                  <td><select value={l.unit_id} onChange={(e) => setLines((ls) => ls.map((x) => x.key === l.key ? { ...x, unit_id: e.target.value } : x))}>
                    {sellableUnits(l.product).map((x) => <option key={x.unit_id} value={x.unit_id}>{x.units.symbol}</option>)}
                  </select></td>
                  <td className="num">{money(l.qty * Number(priceOf(l.product.id, l.unit_id)))}</td>
                  <td><button className="link" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>✕</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!lines.length && <p className="muted">Search and tap a product to add it.</p>}
      </section>

      <section className="card">
        <label className="check"><input type="checkbox" checked={delivery} onChange={(e) => setDelivery(e.target.checked)} /> Deliver to site</label>
        {!delivery && locations.length > 1 && (
          <div className="field"><label>Customer collects from</label>
            <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select></div>
        )}
        <div className="row">
          <div className="field grow"><label>Customer name {delivery && '*'}</label><input value={cust.name} onChange={(e) => setCust({ ...cust, name: e.target.value })} /></div>
          <div className="field grow"><label>Phone {delivery && '*'}</label><input value={cust.phone} inputMode="tel" onChange={(e) => setCust({ ...cust, phone: e.target.value })} /></div>
        </div>
        {delivery && <>
          <div className="field"><label>Site address / landmark</label><input value={cust.address} onChange={(e) => setCust({ ...cust, address: e.target.value })} /></div>
          <div className="field"><label>Site location (paste WhatsApp / Google Maps pin)</label>
            <input value={cust.pin} placeholder="-1.2345, 36.8901 or maps link" onChange={(e) => setCust({ ...cust, pin: e.target.value })} />
            {cust.pin && !site && <small className="error-text">Couldn't read a location from that.</small>}
          </div>
          <details><summary>No pin? Type the distance</summary>
            <div className="row">
              <div className="field"><label>Km</label><input type="number" value={cust.km} onChange={(e) => setCust({ ...cust, km: e.target.value })} /></div>
              <div className="field grow"><label>Reason</label><input value={cust.reason} onChange={(e) => setCust({ ...cust, reason: e.target.value })} /></div>
            </div>
          </details>
          <p className="muted">{km != null ? `${km} km · ${fee ? money(fee) + ' delivery' : 'free delivery'}` : 'Distance not set yet'}</p>
        </>}
      </section>

      <section className="card">
        <div className="totals">
          <div><span>Goods</span><b>{money(goods)}</b></div>
          {delivery && <div><span>Delivery</span><b>{money(fee)}</b></div>}
          <div className="grand"><span>Total</span><b>{money(total)}</b></div>
        </div>

        <h3>M-Pesa</h3>
        <div className="row">
          <input className="grow" placeholder="Customer phone" inputMode="tel" value={stk.phone} onChange={(e) => setStk({ phone: e.target.value })} />
          <button disabled={!stk.phone || total <= 0 || stk.status === 'pending'} onClick={async () => {
            try {
              const r = await callFunction<{ checkout_request_id: string }>('mpesa-stk', { branch_id: branch!.id, phone: stk.phone, amount: total, account_ref: member?.tenants.name });
              setStk({ ...stk, checkout: r.checkout_request_id, status: 'pending' });
            } catch (e) { setMsg((e as Error).message); }
          }}>Send prompt {money(total)}</button>
        </div>
        {stk.status && <p className="muted">{stk.status === 'pending' ? 'Waiting for the customer to enter their PIN…' : stk.status}</p>}
        {mpesaList.length > 0 && <>
          <p className="muted">Or pick a till payment received:</p>
          {mpesaList.map((m) => (
            <label key={m.id} className="check">
              <input type="radio" name="mp" checked={mpesaId === m.id} onChange={() => setMpesaId(m.id)} />
              {money(m.amount)} · {m.payer_name ?? m.msisdn} · {m.trans_id} · {dateTime(m.trans_time)}
            </label>
          ))}
          {mpesaId && <button className="link" onClick={() => setMpesaId(null)}>Clear M-Pesa</button>}
        </>}

        {cashDue > 0 && <>
          <h3>Cash due {money(cashDue)}</h3>
          <input type="number" placeholder="Cash received" value={cashGiven} onChange={(e) => setCashGiven(e.target.value)} />
          {Number(cashGiven) > 0 && change >= 0 && <p>Change: <b>{money(change)}</b></p>}
        </>}

        {msg && <p className="error-text">{msg}</p>}
        <button className="primary big" disabled={busy || !lines.length} onClick={submit}>Complete sale</button>
        <CloseShift shift={shift} onClosed={() => setShift(null)} />
      </section>

      {receipt && (
        <div className="modal" onClick={() => setReceipt(null)}>
          <div className="card receipt" onClick={(e) => e.stopPropagation()}>
            {receipt === 'queued' ? <p>No connection: the sale is saved on this phone and will be sent automatically.</p> : <>
              <h2>{member?.tenants.name}</h2>
              <p className="muted">{branch?.name} · {receipt.sale_no}</p>
              {receipt.items.map((i, n) => <div key={n} className="rline"><span>{fq(i.qty)} {i.unit} {i.product}</span><span>{money(i.line_total)}</span></div>)}
              {Number(receipt.delivery_fee) > 0 && <div className="rline"><span>Delivery</span><span>{money(receipt.delivery_fee)}</span></div>}
              <div className="rline grand"><span>Total</span><span>{money(receipt.total)}</span></div>
              <button onClick={() => window.print()}>Print</button>
            </>}
            <button className="primary" onClick={() => setReceipt(null)}>Next customer</button>
          </div>
        </div>
      )}
    </div>
  );
}

function OpenShift({ onOpen }: { onOpen: () => void }) {
  const { branch } = useSession();
  const [float, setFloat] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="center">
      <div className="card narrow">
        <h2>Open the till</h2>
        <p className="muted">Count the cash in the drawer before your first sale.</p>
        <div className="field"><label>Opening cash (float)</label><input type="number" value={float} onChange={(e) => setFloat(e.target.value)} /></div>
        {msg && <p className="error-text">{msg}</p>}
        <button className="primary" onClick={async () => {
          try { await rpc('open_shift', { p_branch: branch!.id, p_float: Number(float || 0) }); onOpen(); }
          catch (e) { setMsg((e as Error).message); }
        }}>Open till</button>
      </div>
    </div>
  );
}

function CloseShift({ shift, onClosed }: { shift: Shift; onClosed: () => void }) {
  const [open, setOpen] = useState(false);
  const [counted, setCounted] = useState('');
  const [result, setResult] = useState<{ expected_cash: number; variance: number } | null>(null);
  if (!open) return <button className="link" onClick={() => setOpen(true)}>Close till (opened {dateTime(shift.opened_at)})</button>;
  return (
    <div className="subcard">
      {result ? <>
        <p>Expected cash {money(result.expected_cash)} · {Number(result.variance) === 0 ? 'balanced' : Number(result.variance) > 0 ? `over by ${money(result.variance)}` : `short by ${money(-result.variance)}`}</p>
        <button onClick={onClosed}>Done</button>
      </> : <>
        <div className="field"><label>Cash counted in the drawer</label><input type="number" value={counted} onChange={(e) => setCounted(e.target.value)} /></div>
        <button className="primary" disabled={counted === ''} onClick={async () => setResult(await rpc('close_shift', { p_shift: shift.id, p_counted_cash: Number(counted) }))}>Close till</button>
      </>}
    </div>
  );
}
