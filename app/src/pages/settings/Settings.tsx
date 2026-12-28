import { FormEvent, useEffect, useState } from 'react';
import { callFunction, rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { deliveryFee, money } from '../../lib/format';
import { num } from '../../lib/catalog';
import { parseLatLng } from '../../lib/format';
import { Empty, errMsg, Icon, Seg, Sheet, Stamp, useToast } from '../../components/ui';

type Tab = 'business' | 'branches' | 'vehicles' | 'suppliers' | 'mpesa';

export function Settings() {
  const { member } = useSession();
  const [tab, setTab] = useState<Tab>('business');
  const isOwner = member?.role === 'owner';
  return (
    <div>
      <div className="page-head">
        <div><h1>Settings</h1><p>{member?.tenants.name}</p></div>
        <div className="tabs-scroll"><Seg label="Settings section" value={tab} onChange={setTab}
          options={[['business', 'Business'], ['branches', isOwner ? 'Branches' : 'Branch'], ['vehicles', 'Lorries'], ['suppliers', 'Suppliers'], ['mpesa', 'M-Pesa']]} /></div>
      </div>
      {tab === 'business' ? <Business /> : tab === 'branches' ? <Branches /> : tab === 'vehicles' ? <Vehicles /> : tab === 'suppliers' ? <Suppliers /> : <Mpesa />}
    </div>
  );
}

const ownerOnly = <p className="callout small">Only the owner can change these.</p>;

/* ================================================================ business */
function Business() {
  const { member, reload } = useSession();
  const toast = useToast();
  const isOwner = member?.role === 'owner';
  const [f, setF] = useState<{ name: string; phone: string; cashier_discount_limit_pct: string; allow_negative_stock: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void supabase.from('tenants').select('name, phone, cashier_discount_limit_pct, allow_negative_stock').eq('id', member!.tenant_id).single()
      .then(({ data }) => data && setF({ name: data.name, phone: data.phone ?? '', cashier_discount_limit_pct: String(data.cashier_discount_limit_pct), allow_negative_stock: data.allow_negative_stock }));
  }, [member?.tenant_id]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.from('tenants').update({ name: f!.name.trim(), phone: f!.phone.trim() || null,
      cashier_discount_limit_pct: Number(num(f!.cashier_discount_limit_pct) || 0), allow_negative_stock: f!.allow_negative_stock }).eq('id', member!.tenant_id);
    setBusy(false);
    if (error) toast(error.message, true); else { toast('Saved'); void reload(); }
  }

  if (!f) return <p className="muted">Loading…</p>;
  return (
    <form className="paper pad stack" style={{ maxWidth: 680 }} onSubmit={save}>
      {!isOwner && ownerOnly}
      <fieldset disabled={!isOwner} className="stack plain">
        <div className="cust" style={{ marginTop: 0 }}>
          <div className="field"><label htmlFor="bn">Business name (on receipts)</label><input id="bn" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="bp">Phone</label><input id="bp" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        </div>
        <div className="field"><label htmlFor="bd">Most discount a cashier can give, without a manager (%)</label>
          <input id="bd" inputMode="decimal" style={{ maxWidth: '10rem' }} value={f.cashier_discount_limit_pct} onChange={(e) => setF({ ...f, cashier_discount_limit_pct: e.target.value })} /></div>
        <label className="switch"><input type="checkbox" checked={f.allow_negative_stock} onChange={(e) => setF({ ...f, allow_negative_stock: e.target.checked })} />
          <span><b>Allow selling more than the system shows in stock</b><br /><span className="muted small">Useful while you’re still setting up stock. Turn it off once your counts are right, so mistakes show up.</span></span></label>
        {isOwner && <button className="primary big" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>}
      </fieldset>
    </form>
  );
}

/* ================================================================ branches + delivery pricing */
type BranchRow = { id: string; name: string; code: string; phone: string | null; address: string | null; lat: number | null; lng: number | null;
  free_delivery_radius_km: number; delivery_rate_per_km: number; delivery_min_fee: number; road_factor: number };

function Branches() {
  const { member, branches } = useSession();
  const [rows, setRows] = useState<BranchRow[] | null>(null);
  const [editing, setEditing] = useState<BranchRow | 'new' | null>(null);
  const isOwner = member?.role === 'owner';

  async function load() {
    const { data } = await supabase.from('branches').select('id, name, code, phone, address, lat, lng, free_delivery_radius_km, delivery_rate_per_km, delivery_min_fee, road_factor')
      .eq('tenant_id', member!.tenant_id).eq('active', true).order('name');
    setRows((data ?? []) as BranchRow[]);
  }
  useEffect(() => { void load(); }, [member?.tenant_id, branches.length]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      {!isOwner && ownerOnly}
      {rows?.map((b) => (
        <button key={b.id} type="button" className="paper pad branch-card" disabled={!isOwner} onClick={() => setEditing(b)}>
          <span><h3>{b.name} <span className="pill">{b.code}</span></h3>
            <span className="muted small">{b.address || 'No address'}{b.phone && ` · ${b.phone}`}</span></span>
          <span className="small">
            {b.lat == null ? <span className="pill red">No map pin: delivery fees can’t be worked out</span>
              : <>Free delivery within <b>{Number(b.free_delivery_radius_km)} km</b>, then <b>{money(b.delivery_rate_per_km)}/km</b> (at least {money(b.delivery_min_fee)})</>}
          </span>
        </button>
      ))}
      {isOwner && <button style={{ justifySelf: 'start' }} onClick={() => setEditing('new')}><Icon name="plus" size={20} />Add a branch</button>}
      {editing && <BranchSheet b={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </div>
  );
}

function BranchSheet({ b, onClose, onSaved }: { b: BranchRow | null; onClose: () => void; onSaved: () => void }) {
  const { member, reload } = useSession();
  const toast = useToast();
  const [f, setF] = useState({
    name: b?.name ?? '', code: b?.code ?? '', phone: b?.phone ?? '', address: b?.address ?? '',
    pin: b?.lat != null ? `${b.lat}, ${b.lng}` : '',
    free: String(b?.free_delivery_radius_km ?? 3), rate: String(b?.delivery_rate_per_km ?? 50), min: String(b?.delivery_min_fee ?? 200), road: String(b?.road_factor ?? 1.3),
  });
  const [busy, setBusy] = useState(false);
  const pin = parseLatLng(f.pin);
  const pricing = { free_delivery_radius_km: Number(num(f.free) || 0), delivery_rate_per_km: Number(num(f.rate) || 0), delivery_min_fee: Number(num(f.min) || 0) };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (f.pin.trim() && !pin) { toast('The map pin isn’t a location. Paste a Google Maps link or “-1.28, 36.82”.', true); return; }
    setBusy(true);
    try {
      let id = b?.id;
      if (!id) id = await rpc<string>('create_branch', { p_tenant: member!.tenant_id, p_name: f.name.trim(), p_code: f.code.trim(), p_lat: pin?.lat ?? null, p_lng: pin?.lng ?? null });
      const { error } = await supabase.from('branches').update({
        name: f.name.trim(), code: f.code.trim().toUpperCase(), phone: f.phone.trim() || null, address: f.address.trim() || null,
        lat: pin?.lat ?? null, lng: pin?.lng ?? null, ...pricing, road_factor: Number(num(f.road) || 1.3),
      }).eq('id', id);
      if (error) throw error;
      toast(b ? 'Branch saved' : `${f.name} added`);
      await reload();
      onSaved();
    } catch (err) { toast(/duplicate/i.test(errMsg(err)) ? 'Another branch already uses that short code' : errMsg(err), true); }
    setBusy(false);
  }

  return (
    <Sheet title={b ? b.name : 'Add a branch'} onClose={onClose} wide>
      <form className="stack" onSubmit={save}>
        <div className="cust" style={{ marginTop: 0 }}>
          <div className="field"><label htmlFor="brn">Name</label><input id="brn" required value={f.name} placeholder="Ruiru" onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="brc">Short code (on receipt numbers)</label><input id="brc" required maxLength={5} autoCapitalize="characters" value={f.code} placeholder="RUI" onChange={(e) => setF({ ...f, code: e.target.value })} /></div>
        </div>
        <div className="cust" style={{ marginTop: 0 }}>
          <div className="field"><label htmlFor="brp">Phone</label><input id="brp" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
          <div className="field"><label htmlFor="bra">Address</label><input id="bra" value={f.address} placeholder="Next to Total petrol station" onChange={(e) => setF({ ...f, address: e.target.value })} /></div>
        </div>
        <div className="field"><label htmlFor="brm">Map pin of the yard</label>
          <input id="brm" value={f.pin} placeholder="Paste a Google Maps link or -1.2833, 36.8167" onChange={(e) => setF({ ...f, pin: e.target.value })} />
          <span className={'small ' + (f.pin && !pin ? 'error-text' : 'muted')}>{pin ? `Found ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}` : f.pin ? 'Not a location yet' : 'Deliveries are priced by distance from here.'}</span></div>

        <div className="paper pad stack">
          <h3>Delivery charges</h3>
          <div className="unit-grid">
            <div className="field"><label htmlFor="df">Free within (km)</label><input id="df" inputMode="decimal" value={f.free} onChange={(e) => setF({ ...f, free: e.target.value })} /></div>
            <div className="field"><label htmlFor="dr">Then per km (KES)</label><input id="dr" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></div>
            <div className="field"><label htmlFor="dm">Smallest charge (KES)</label><input id="dm" inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></div>
          </div>
          <p className="small muted">So a drop {[2, 5, 10, 20].map((km) => `${km} km away costs ${money(deliveryFee(km, pricing))}`).join(', ')}.</p>
          <details className="small"><summary>Road distance</summary>
            <div className="field" style={{ marginTop: '.5rem' }}><label htmlFor="dx">Roads are longer than a straight line by (×)</label>
              <input id="dx" inputMode="decimal" style={{ maxWidth: '8rem' }} value={f.road} onChange={(e) => setF({ ...f, road: e.target.value })} />
              <span className="muted">1.3 suits most towns. Raise it if your area has winding roads.</span></div>
          </details>
        </div>
        <button className="primary big" disabled={busy}>{busy ? 'Saving…' : b ? 'Save' : 'Add branch'}</button>
      </form>
    </Sheet>
  );
}

/* ================================================================ lorries */
type Vehicle = { id: string; reg_no: string; description: string | null; capacity_kg: number | null; active: boolean };

function Vehicles() {
  const { member, branch } = useSession();
  const toast = useToast();
  const [rows, setRows] = useState<Vehicle[] | null>(null);
  const [f, setF] = useState({ reg_no: '', description: '', capacity_kg: '' });
  const [busy, setBusy] = useState(false);

  async function load() {
    const { data } = await supabase.from('vehicles').select('id, reg_no, description, capacity_kg, active').eq('branch_id', branch!.id).order('reg_no');
    setRows(data ?? []);
  }
  useEffect(() => { void load(); }, [branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.from('vehicles').insert({ tenant_id: member!.tenant_id, branch_id: branch!.id, reg_no: f.reg_no.trim().toUpperCase(),
      description: f.description.trim() || null, capacity_kg: f.capacity_kg ? Number(num(f.capacity_kg)) * 1000 : null });
    setBusy(false);
    if (error) { toast(/duplicate/i.test(error.message) ? 'That number plate is already added' : error.message, true); return; }
    toast(`${f.reg_no.toUpperCase()} added`);
    setF({ reg_no: '', description: '', capacity_kg: '' });
    void load();
  }
  async function toggle(v: Vehicle) {
    const { error } = await supabase.from('vehicles').update({ active: !v.active }).eq('id', v.id);
    if (error) toast(error.message, true); else void load();
  }

  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <div className="paper">
        {rows?.map((v) => (
          <div key={v.id} className={'count-item' + (v.active ? '' : ' off')}>
            <span><b className="plate">{v.reg_no}</b> {v.description}<br />
              <span className="muted small">{v.capacity_kg ? `Carries ${Number(v.capacity_kg) / 1000} tonnes` : ''}{!v.active && ' · Not in use'}</span></span>
            <button onClick={() => toggle(v)}>{v.active ? 'Stop using' : 'Use again'}</button>
          </div>
        ))}
        {rows && !rows.length && <Empty icon="truck" title="No lorries yet">Add each lorry, pickup or tuk-tuk that delivers from {branch?.name}.</Empty>}
      </div>
      <form className="paper pad stack" onSubmit={add}>
        <h3>Add a lorry</h3>
        <div className="unit-grid">
          <div className="field"><label htmlFor="vr">Number plate</label><input id="vr" required autoCapitalize="characters" placeholder="KDA 123A" value={f.reg_no} onChange={(e) => setF({ ...f, reg_no: e.target.value })} /></div>
          <div className="field"><label htmlFor="vd">Description</label><input id="vd" placeholder="Isuzu FRR, blue" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
          <div className="field"><label htmlFor="vc">Carries (tonnes)</label><input id="vc" inputMode="decimal" value={f.capacity_kg} onChange={(e) => setF({ ...f, capacity_kg: e.target.value })} /></div>
        </div>
        <button className="primary" style={{ justifySelf: 'start' }} disabled={busy}>Add lorry</button>
      </form>
    </div>
  );
}

/* ================================================================ suppliers */
type Supplier = { id: string; name: string; phone: string | null; kra_pin: string | null; notes: string | null; active: boolean };

function Suppliers() {
  const { member } = useSession();
  const [rows, setRows] = useState<Supplier[] | null>(null);
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  async function load() {
    const { data } = await supabase.from('suppliers').select('id, name, phone, kra_pin, notes, active').eq('tenant_id', member!.tenant_id).order('active', { ascending: false }).order('name');
    setRows(data ?? []);
  }
  useEffect(() => { void load(); }, [member?.tenant_id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <div className="paper">
        {rows?.map((s) => (
          <button key={s.id} type="button" className={'person' + (s.active ? '' : ' off')} onClick={() => setEditing(s)}>
            <span className="avatar" aria-hidden="true">{s.name.slice(0, 2).toUpperCase()}</span>
            <span className="person-main"><span className="person-name">{s.name}</span><span className="muted small">{[s.phone, s.kra_pin && `PIN ${s.kra_pin}`].filter(Boolean).join(' · ') || 'No details'}</span></span>
            {!s.active && <span className="pill">Not used</span>}
          </button>
        ))}
        {rows && !rows.length && <Empty icon="box" title="No suppliers yet">They’re also added when stock is received from someone new.</Empty>}
      </div>
      <button style={{ justifySelf: 'start' }} onClick={() => setEditing('new')}><Icon name="plus" size={20} />Add supplier</button>
      {editing && <SupplierSheet s={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </div>
  );
}

function SupplierSheet({ s, onClose, onSaved }: { s: Supplier | null; onClose: () => void; onSaved: () => void }) {
  const { member } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ name: s?.name ?? '', phone: s?.phone ?? '', kra_pin: s?.kra_pin ?? '', notes: s?.notes ?? '', active: s?.active ?? true });
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const row = { name: f.name.trim(), phone: f.phone.trim() || null, kra_pin: f.kra_pin.trim().toUpperCase() || null, notes: f.notes.trim() || null, active: f.active };
    const { error } = s ? await supabase.from('suppliers').update(row).eq('id', s.id) : await supabase.from('suppliers').insert({ ...row, tenant_id: member!.tenant_id });
    setBusy(false);
    if (error) toast(error.message, true); else { toast('Supplier saved'); onSaved(); }
  }
  return (
    <Sheet title={s ? s.name : 'Add supplier'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="field"><label htmlFor="sn">Name</label><input id="sn" required autoFocus={!s} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="cust" style={{ marginTop: 0 }}>
          <div className="field"><label htmlFor="sp">Phone</label><input id="sp" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
          <div className="field"><label htmlFor="sk">KRA PIN</label><input id="sk" autoCapitalize="characters" value={f.kra_pin} onChange={(e) => setF({ ...f, kra_pin: e.target.value })} /></div>
        </div>
        <div className="field"><label htmlFor="so">Notes</label><textarea id="so" rows={2} value={f.notes} placeholder="Delivers Tuesdays. Pay by M-Pesa paybill 123456." onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
        {s && <label className="switch"><input type="checkbox" checked={!f.active} onChange={(e) => setF({ ...f, active: !e.target.checked })} /><span>Don’t use this supplier any more</span></label>}
        <button className="primary big" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </form>
    </Sheet>
  );
}

/* ================================================================ M-Pesa */
type MpesaStatus = { configured: boolean; environment?: string; shortcode?: string; till_number?: string | null; transaction_type?: string };

function Mpesa() {
  const { member, branch } = useSession();
  const toast = useToast();
  const isOwner = member?.role === 'owner';
  const [st, setSt] = useState<MpesaStatus | null>(null);
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ kind: 'till', environment: 'production', shortcode: '', till_number: '', consumer_key: '', consumer_secret: '', passkey: '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const load = () => rpc<MpesaStatus>('mpesa_status', { p_branch: branch!.id }).then(setSt).catch((e) => toast(errMsg(e), true));
  useEffect(() => { setSt(null); setEditing(false); void load(); }, [branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await callFunction('mpesa-register', {
        branch_id: branch!.id, environment: f.environment, shortcode: f.shortcode.trim(),
        till_number: f.kind === 'till' ? f.till_number.trim() : '',
        transaction_type: f.kind === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
        consumer_key: f.consumer_key.trim(), consumer_secret: f.consumer_secret.trim(), passkey: f.passkey.trim(),
      });
      setDone(true); setEditing(false); void load();
    } catch (err) { toast(errMsg(err), true); }
    setBusy(false);
  }

  if (!st) return <p className="muted">Loading…</p>;
  return (
    <div className="stack" style={{ maxWidth: 680 }}>
      <div className="paper pad stack">
        {done && <Stamp tone="blue">CONNECTED</Stamp>}
        {st.configured ? <>
          <h3>{branch?.name} takes M-Pesa</h3>
          <p>{st.transaction_type === 'CustomerBuyGoodsOnline' ? <>Till number <b>{st.till_number}</b></> : <>Paybill <b>{st.shortcode}</b></>}
            {st.environment === 'sandbox' && <> <span className="pill yellow">Test mode</span></>}</p>
          <p className="muted small">Payments to this number show up at the till, and cashiers can send a payment prompt to a customer’s phone.</p>
        </> : <>
          <h3>M-Pesa isn’t connected for {branch?.name}</h3>
          <p className="muted">Cashiers can still type in M-Pesa codes by hand. Connecting lets payments appear at the till by themselves.</p>
        </>}
        {isOwner && !editing && <button style={{ justifySelf: 'start' }} onClick={() => setEditing(true)}>{st.configured ? 'Change details' : 'Connect M-Pesa'}</button>}
        {!isOwner && ownerOnly}
      </div>

      {editing && (
        <form className="paper pad stack" onSubmit={save}>
          <p className="small">You get these from Safaricom’s Daraja portal (developer.safaricom.co.ke) after your till or paybill is approved for “Lipa na M-Pesa Online”. Your developer or Safaricom business support can help.</p>
          <Seg label="Type" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[['till', 'Buy Goods till'], ['paybill', 'Paybill']]} />
          <div className="cust" style={{ marginTop: 0 }}>
            <div className="field"><label htmlFor="ms">{f.kind === 'till' ? 'Store / head office number' : 'Paybill number'}</label><input id="ms" required inputMode="numeric" value={f.shortcode} onChange={(e) => setF({ ...f, shortcode: e.target.value })} /></div>
            {f.kind === 'till' && <div className="field"><label htmlFor="mt">Till number</label><input id="mt" required inputMode="numeric" value={f.till_number} onChange={(e) => setF({ ...f, till_number: e.target.value })} /></div>}
          </div>
          <div className="field"><label htmlFor="mk">Consumer key</label><input id="mk" required autoComplete="off" value={f.consumer_key} onChange={(e) => setF({ ...f, consumer_key: e.target.value })} /></div>
          <div className="field"><label htmlFor="mc">Consumer secret</label><input id="mc" required type="password" autoComplete="off" value={f.consumer_secret} onChange={(e) => setF({ ...f, consumer_secret: e.target.value })} /></div>
          <div className="field"><label htmlFor="mp">Passkey</label><input id="mp" required type="password" autoComplete="off" value={f.passkey} onChange={(e) => setF({ ...f, passkey: e.target.value })} /></div>
          <label className="switch"><input type="checkbox" checked={f.environment === 'sandbox'} onChange={(e) => setF({ ...f, environment: e.target.checked ? 'sandbox' : 'production' })} />
            <span>Test mode (Daraja sandbox, no real money)</span></label>
          <div className="row">
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
            <button className="primary grow big" disabled={busy}>{busy ? 'Connecting to Safaricom…' : 'Save and connect'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
