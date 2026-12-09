import { useEffect, useRef, useState } from 'react';
import { rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { runOrQueue } from '../../lib/offline';
import { qty as fq } from '../../lib/format';
import { deviceId, SignaturePad, SignatureHandle } from '../../components/SignaturePad';

type DnItem = { id: string; qty_base: number; qty_delivered: number; products: { name: string; units: { symbol: string } } };
type Dn = { id: string; dn_no: string; customer_name: string; customer_phone: string; site_address: string | null;
  distance_km: number | null; delivery_fee: number; status: string; trip_id: string | null; delivery_note_items: DnItem[] };
type TripItem = { id: string; dn_id: string; dn_item_id: string; qty_loaded: number; qty_delivered: number; qty_returned: number; qty_missing: number;
  products: { name: string } };
type Trip = { id: string; trip_no: string; status: string; driver_id: string; vehicles: { reg_no: string }; trip_items: TripItem[] };

export function Dispatch() {
  const { branch } = useSession();
  const [dns, setDns] = useState<Dn[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [vehicles, setVehicles] = useState<{ id: string; reg_no: string }[]>([]);
  const [drivers, setDrivers] = useState<{ user_id: string; full_name: string }[]>([]);
  const [pick, setPick] = useState<string[]>([]);
  const [plan, setPlan] = useState({ vehicle: '', driver: '' });
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    if (!branch) return;
    const [d, t, v, dr] = await Promise.all([
      supabase.from('delivery_notes').select('id, dn_no, customer_name, customer_phone, site_address, distance_km, delivery_fee, status, trip_id, delivery_note_items(id, qty_base, qty_delivered, products(name, units(symbol)))')
        .eq('branch_id', branch.id).in('status', ['pending', 'partially_delivered', 'assigned', 'loaded']).order('created_at'),
      supabase.from('trips').select('id, trip_no, status, driver_id, vehicles(reg_no), trip_items(id, dn_id, dn_item_id, qty_loaded, qty_delivered, qty_returned, qty_missing, products(name))')
        .eq('branch_id', branch.id).in('status', ['planned', 'loading', 'in_transit']).order('created_at'),
      supabase.from('vehicles').select('id, reg_no').eq('branch_id', branch.id).eq('active', true),
      supabase.rpc('list_drivers', { p_branch: branch.id }),
    ]);
    setDns((d.data ?? []) as unknown as Dn[]);
    setTrips((t.data ?? []) as unknown as Trip[]);
    setVehicles(v.data ?? []);
    setDrivers((dr.data ?? []) as { user_id: string; full_name: string }[]);
  }
  useEffect(() => { void load(); }, [branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const waiting = dns.filter((d) => !d.trip_id);
  const driverName = (id: string) => drivers.find((d) => d.user_id === id)?.full_name ?? 'Driver';

  return (
    <div className="stack">
      <section className="card">
        <h2>Waiting for delivery ({waiting.length})</h2>
        {waiting.map((d) => (
          <label key={d.id} className="check dn">
            <input type="checkbox" checked={pick.includes(d.id)}
              onChange={(e) => setPick(e.target.checked ? [...pick, d.id] : pick.filter((x) => x !== d.id))} />
            <div>
              <b>{d.dn_no}</b> · {d.customer_name} · {d.site_address ?? ''} {d.distance_km != null && `· ${d.distance_km} km`}
              {d.status === 'partially_delivered' && <span className="tag">balance</span>}
              <div className="muted">{d.delivery_note_items.filter((i) => i.qty_base > i.qty_delivered)
                .map((i) => `${fq(i.qty_base - i.qty_delivered)} ${i.products.units.symbol} ${i.products.name}`).join(', ')}</div>
            </div>
          </label>
        ))}
        {waiting.length > 0 && (
          <div className="row">
            <select value={plan.vehicle} onChange={(e) => setPlan({ ...plan, vehicle: e.target.value })}>
              <option value="">Vehicle…</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.reg_no}</option>)}
            </select>
            <select value={plan.driver} onChange={(e) => setPlan({ ...plan, driver: e.target.value })}>
              <option value="">Driver…</option>{drivers.map((d) => <option key={d.user_id} value={d.user_id}>{d.full_name}</option>)}
            </select>
            <button className="primary" disabled={!pick.length || !plan.vehicle || !plan.driver} onClick={async () => {
              setMsg(null);
              try { await rpc('create_trip', { p_branch: branch!.id, p_vehicle: plan.vehicle, p_driver: plan.driver, p_dn_ids: pick }); setPick([]); await load(); }
              catch (e) { setMsg((e as Error).message); }
            }}>Create trip ({pick.length})</button>
          </div>
        )}
        {msg && <p className="error-text">{msg}</p>}
      </section>

      {trips.map((t) => t.status === 'in_transit'
        ? <ReceiveReturn key={t.id} trip={t} driver={driverName(t.driver_id)} onDone={load} />
        : <CountLoad key={t.id} trip={t} dns={dns.filter((d) => d.trip_id === t.id)} driver={driverName(t.driver_id)} onDone={load} />)}
    </div>
  );
}

function CountLoad({ trip, dns, driver, onDone }: { trip: Trip; dns: Dn[]; driver: string; onDone: () => void }) {
  const loaded = Object.fromEntries(trip.trip_items.map((i) => [i.dn_item_id, Number(i.qty_loaded)]));
  const [counts, setCounts] = useState<Record<string, number>>(() => Object.fromEntries(
    dns.flatMap((d) => d.delivery_note_items.map((i) => [i.id, loaded[i.id] ?? Number(i.qty_base) - Number(i.qty_delivered)]))));
  const [msg, setMsg] = useState<string | null>(null);
  const [saved, setSaved] = useState(trip.status === 'loading');

  return (
    <section className="card">
      <h2>{trip.trip_no} · {trip.vehicles.reg_no} · {driver}</h2>
      <p className="muted">Count what actually goes on the lorry. The driver then signs for it on his phone.</p>
      {dns.map((d) => (
        <div key={d.id} className="subcard">
          <b>{d.dn_no}</b> · {d.customer_name}
          {d.delivery_note_items.filter((i) => i.qty_base > i.qty_delivered).map((i) => (
            <div key={i.id} className="row line">
              <span className="grow">{i.products.name} <small className="muted">(ordered {fq(i.qty_base - i.qty_delivered)} {i.products.units.symbol})</small></span>
              <input type="number" min={0} max={i.qty_base - i.qty_delivered} value={counts[i.id] ?? 0}
                onChange={(e) => { setCounts({ ...counts, [i.id]: Number(e.target.value) }); setSaved(false); }} />
            </div>
          ))}
        </div>
      ))}
      {msg && <p className="error-text">{msg}</p>}
      {saved ? <p className="ok-text">Load counted — waiting for {driver} to sign.</p>
        : <button className="primary" onClick={async () => {
          try {
            await rpc('set_trip_load', { p_trip: trip.id, p_lines: Object.entries(counts).map(([dn_item_id, qty_loaded]) => ({ dn_item_id, qty_loaded })) });
            setSaved(true); onDone();
          } catch (e) { setMsg((e as Error).message); }
        }}>Save load count</button>}
    </section>
  );
}

function ReceiveReturn({ trip, driver, onDone }: { trip: Trip; driver: string; onDone: () => void }) {
  const { member } = useSession();
  const left = trip.trip_items.map((i) => ({ ...i, left: i.qty_loaded - i.qty_delivered - i.qty_returned - i.qty_missing })).filter((i) => i.left > 0);
  const [ret, setRet] = useState<Record<string, { r: number; d: number }>>(() => Object.fromEntries(left.map((i) => [i.id, { r: i.left, d: 0 }])));
  const [pin, setPin] = useState('');
  const [odo, setOdo] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const sig = useRef<SignatureHandle>(null);
  const [open, setOpen] = useState(false);

  const missing = left.reduce((s, i) => s + (i.left - (ret[i.id]?.r ?? 0)), 0);

  return (
    <section className="card">
      <h2>{trip.trip_no} · {trip.vehicles.reg_no} · {driver} <span className="tag">on the road</span></h2>
      {!open ? <button onClick={() => setOpen(true)}>Lorry is back — receive returns</button> : <>
        {left.length === 0 && <p>Everything was delivered. Sign to close the trip.</p>}
        {left.map((i) => (
          <div key={i.id} className="row line">
            <span className="grow">{i.products.name} <small className="muted">(should be {fq(i.left)} on the lorry)</small></span>
            <label>Back <input type="number" min={0} max={i.left} value={ret[i.id].r} onChange={(e) => setRet({ ...ret, [i.id]: { ...ret[i.id], r: Number(e.target.value) } })} /></label>
            <label>Damaged <input type="number" min={0} max={ret[i.id].r} value={ret[i.id].d} onChange={(e) => setRet({ ...ret, [i.id]: { ...ret[i.id], d: Number(e.target.value) } })} /></label>
          </div>
        ))}
        {missing > 0 && <p className="error-text">{fq(missing)} unit(s) not accounted for will be written off against this trip.</p>}
        <div className="row">
          <div className="field"><label>Odometer</label><input type="number" value={odo} onChange={(e) => setOdo(e.target.value)} /></div>
          <div className="field"><label>Your PIN</label><input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} /></div>
        </div>
        <SignaturePad ref={sig} label="Storekeeper signature" />
        {msg && <p className="error-text">{msg}</p>}
        <button className="primary" onClick={async () => {
          setMsg(null);
          const blob = await sig.current!.toBlob();
          if (!blob) return setMsg('Sign first.');
          const path = `${member!.tenant_id}/${trip.id}/return-${Date.now()}.png`;
          try {
            await runOrQueue({ label: `Return ${trip.trip_no}`, fn: 'receive_trip_return', files: [{ path, blob }], args: { p_trip: trip.id, p: {
              lines: left.map((i) => ({ trip_item_id: i.id, qty_returned: ret[i.id].r, damaged_qty: ret[i.id].d })),
              signature_path: path, pin: pin || null, odometer_end: odo ? Number(odo) : null, device_id: deviceId(),
              captured_at: new Date().toISOString() } } });
            onDone();
          } catch (e) { setMsg((e as Error).message); }
        }}>Confirm return{missing > 0 && ` (${fq(missing)} missing)`}</button>
      </>}
    </section>
  );
}
