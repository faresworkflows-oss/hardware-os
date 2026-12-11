import { useEffect, useRef, useState } from 'react';
import { rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { runOrQueue } from '../../lib/offline';
import { money, qty as fq } from '../../lib/format';
import { deviceId, SignaturePad, SignatureHandle } from '../../components/SignaturePad';
import { Empty, errMsg, Icon, Sheet, Stamp, Stepper, useToast } from '../../components/ui';

type DnItem = { id: string; qty_base: number; qty_delivered: number; products: { name: string; units: { symbol: string } } };
type Dn = { id: string; dn_no: string; customer_name: string; customer_phone: string; site_address: string | null;
  distance_km: number | null; delivery_fee: number; status: string; trip_id: string | null; stop_seq: number | null; delivery_note_items: DnItem[] };
type TripItem = { id: string; dn_id: string; dn_item_id: string; qty_loaded: number; qty_delivered: number; qty_returned: number; qty_missing: number;
  products: { name: string; units: { symbol: string } } };
type Trip = { id: string; trip_no: string; status: string; driver_id: string; vehicles: { reg_no: string }; trip_items: TripItem[] };
type Person = { user_id: string; full_name: string; phone: string | null };

export function Dispatch() {
  const { branch } = useSession();
  const toast = useToast();
  const [dns, setDns] = useState<Dn[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [vehicles, setVehicles] = useState<{ id: string; reg_no: string }[]>([]);
  const [drivers, setDrivers] = useState<Person[]>([]);
  const [pick, setPick] = useState<string[]>([]);
  const [plan, setPlan] = useState({ vehicle: '', driver: '' });
  const [justLoaded, setJustLoaded] = useState<string[]>([]);
  const prev = useRef<Record<string, string>>({});

  async function load() {
    if (!branch) return;
    const [d, t, v, dr] = await Promise.all([
      supabase.from('delivery_notes').select('id, dn_no, customer_name, customer_phone, site_address, distance_km, delivery_fee, status, trip_id, stop_seq, delivery_note_items(id, qty_base, qty_delivered, products(name, units(symbol)))')
        .eq('branch_id', branch.id).in('status', ['pending', 'partially_delivered', 'assigned', 'loaded']).order('created_at'),
      supabase.from('trips').select('id, trip_no, status, driver_id, vehicles(reg_no), trip_items(id, dn_id, dn_item_id, qty_loaded, qty_delivered, qty_returned, qty_missing, products(name, units(symbol)))')
        .eq('branch_id', branch.id).in('status', ['planned', 'loading', 'in_transit']).order('created_at'),
      supabase.from('vehicles').select('id, reg_no').eq('branch_id', branch.id).eq('active', true).order('reg_no'),
      supabase.rpc('list_drivers', { p_branch: branch.id }),
    ]);
    const next = (t.data ?? []) as unknown as Trip[];
    // a trip that just went from loading to on-the-road: the driver signed on his phone
    const fresh = next.filter((x) => x.status === 'in_transit' && prev.current[x.id] === 'loading');
    if (fresh.length) {
      setJustLoaded((l) => [...l, ...fresh.map((x) => x.id)]);
      fresh.forEach((x) => toast(<><b>{x.trip_no}</b> signed for by the driver</>));
    }
    prev.current = Object.fromEntries(next.map((x) => [x.id, x.status]));
    setDns((d.data ?? []) as unknown as Dn[]);
    setTrips(next);
    setVehicles(v.data ?? []);
    setDrivers((dr.data ?? []) as Person[]);
  }

  useEffect(() => {
    void load();
    if (!branch) return;
    let timer: ReturnType<typeof setTimeout>;
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => void load(), 400); };
    const ch = supabase.channel(`dispatch-${branch.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trips', filter: `branch_id=eq.${branch.id}` }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'delivery_notes', filter: `branch_id=eq.${branch.id}` }, soon)
      .subscribe();
    return () => { clearTimeout(timer); void supabase.removeChannel(ch); };
  }, [branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const waiting = dns.filter((d) => !d.trip_id);
  const loading = trips.filter((t) => t.status !== 'in_transit');
  const road = trips.filter((t) => t.status === 'in_transit');
  const busyVehicles = new Set(trips.map((t) => t.vehicles.reg_no));
  const name = (id: string) => drivers.find((d) => d.user_id === id)?.full_name ?? 'Driver';

  async function createTrip() {
    try {
      await rpc('create_trip', { p_branch: branch!.id, p_vehicle: plan.vehicle, p_driver: plan.driver, p_dn_ids: pick });
      toast(<>Trip planned with <b>{pick.length}</b> deliver{pick.length > 1 ? 'ies' : 'y'}</>);
      setPick([]); setPlan({ vehicle: '', driver: '' });
      await load();
    } catch (e) { toast(errMsg(e), true); }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Dispatch</h1>
          <p>{waiting.length} waiting, {loading.length} loading, {road.length} on the road</p>
        </div>
        <span className="pill green"><span className="live-dot" /> Live</span>
      </div>

      <div className="board">
        <section className="lane" aria-label="Waiting for delivery">
          <h2 className="lane-head">Waiting <span className="lane-n">{waiting.length}</span></h2>
          {waiting.map((d) => {
            const on = pick.includes(d.id);
            return (
              <label key={d.id} className={'slip paper' + (on ? ' picked' : '')}>
                <input type="checkbox" className="sr" checked={on} onChange={(e) => setPick(e.target.checked ? [...pick, d.id] : pick.filter((x) => x !== d.id))} />
                <span className="slip-check" aria-hidden="true">{on && <Icon name="check" size={18} />}</span>
                <div className="slip-no num">{d.dn_no.split('-').pop()}</div>
                <div className="slip-body">
                  <b>{d.customer_name}</b>{d.status === 'partially_delivered' && <span className="pill yellow" style={{ marginLeft: '.4rem' }}>Balance</span>}
                  <p className="muted small">{d.site_address || 'No address'}{d.distance_km != null && `, ${d.distance_km} km`}</p>
                  <ul className="slip-items">
                    {d.delivery_note_items.filter((i) => i.qty_base > i.qty_delivered).map((i) => (
                      <li key={i.id}><span className="num">{fq(i.qty_base - i.qty_delivered)}</span> {i.products.units.symbol} {i.products.name}</li>
                    ))}
                  </ul>
                </div>
              </label>
            );
          })}
          {!waiting.length && <Empty icon="box" title="Nothing to deliver">Sales marked for delivery land here.</Empty>}

          {pick.length > 0 && (
            <div className="planner paper">
              <h3>New trip with {pick.length} deliver{pick.length > 1 ? 'ies' : 'y'}</h3>
              <span className="label">Lorry</span>
              <div className="chips">
                {vehicles.map((v) => <button key={v.id} type="button" aria-pressed={plan.vehicle === v.id} disabled={busyVehicles.has(v.reg_no)}
                  onClick={() => setPlan({ ...plan, vehicle: v.id })}>{v.reg_no}</button>)}
              </div>
              <span className="label">Driver</span>
              <div className="chips">
                {drivers.map((d) => <button key={d.user_id} type="button" aria-pressed={plan.driver === d.user_id}
                  onClick={() => setPlan({ ...plan, driver: d.user_id })}>{d.full_name}</button>)}
              </div>
              {!vehicles.length && <p className="error-text small">Add a lorry first.</p>}
              {!drivers.length && <p className="error-text small">Add a driver first.</p>}
              <button className="primary big" disabled={!plan.vehicle || !plan.driver} onClick={createTrip}>Plan trip</button>
            </div>
          )}
        </section>

        <section className="lane" aria-label="Loading">
          <h2 className="lane-head">Loading <span className="lane-n">{loading.length}</span></h2>
          {loading.map((t) => <CountLoad key={t.id} trip={t} dns={dns.filter((d) => d.trip_id === t.id)} driver={name(t.driver_id)} onDone={load} />)}
          {!loading.length && <Empty icon="truck" title="No lorry loading" />}
        </section>

        <section className="lane" aria-label="On the road">
          <h2 className="lane-head">On the road <span className="lane-n">{road.length}</span></h2>
          {road.map((t) => <OnRoad key={t.id} trip={t} dns={dns.filter((d) => d.trip_id === t.id)} driver={drivers.find((d) => d.user_id === t.driver_id)}
            stamped={justLoaded.includes(t.id)} onDone={load} />)}
          {!road.length && <Empty icon="map" title="All lorries in the yard" />}
        </section>
      </div>
    </div>
  );
}

function CountLoad({ trip, dns, driver, onDone }: { trip: Trip; dns: Dn[]; driver: string; onDone: () => void }) {
  const toast = useToast();
  const loaded = Object.fromEntries(trip.trip_items.map((i) => [i.dn_item_id, Number(i.qty_loaded)]));
  const [counts, setCounts] = useState<Record<string, number>>(() => Object.fromEntries(
    dns.flatMap((d) => d.delivery_note_items.map((i) => [i.id, loaded[i.id] ?? Number(i.qty_base) - Number(i.qty_delivered)]))));
  const [dirty, setDirty] = useState(trip.status === 'planned');
  const set = (id: string, n: number) => { setCounts({ ...counts, [id]: n }); setDirty(true); };

  return (
    <article className="trip paper">
      <header className="trip-head">
        <div><h3>{trip.trip_no}</h3><p className="muted small">{trip.vehicles.reg_no}, {driver}</p></div>
        <span className={'pill ' + (dirty ? '' : 'yellow')}>{dirty ? 'Count the load' : 'Waiting for driver to sign'}</span>
      </header>
      {dns.map((d) => (
        <div key={d.id} className="trip-stop">
          <p className="small"><b>{d.stop_seq}. {d.customer_name}</b> <span className="muted">{d.dn_no}</span></p>
          {d.delivery_note_items.filter((i) => i.qty_base > i.qty_delivered).map((i) => {
            const max = Number(i.qty_base) - Number(i.qty_delivered);
            return (
              <div key={i.id} className="count-row">
                <span className="grow">{i.products.name}<br /><span className="muted small">ordered {fq(max)} {i.products.units.symbol}</span></span>
                <Stepper label={`${i.products.name} loaded`} value={counts[i.id] ?? 0} min={0} max={max} onChange={(n) => set(i.id, n)} />
              </div>
            );
          })}
        </div>
      ))}
      {dirty && <button className="dark big" onClick={async () => {
        try {
          await rpc('set_trip_load', { p_trip: trip.id, p_lines: Object.entries(counts).map(([dn_item_id, qty_loaded]) => ({ dn_item_id, qty_loaded })) });
          setDirty(false); toast(<>Load counted. <b>{driver}</b> can sign now.</>); onDone();
        } catch (e) { toast(errMsg(e), true); }
      }}>Save load count</button>}
    </article>
  );
}

function OnRoad({ trip, dns, driver, stamped, onDone }: { trip: Trip; dns: Dn[]; driver?: Person; stamped: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const fees = dns.reduce((s, d) => s + Number(d.delivery_fee), 0);
  const stops = [...new Set(trip.trip_items.filter((i) => i.qty_loaded > 0).map((i) => i.dn_id))];
  const done = stops.filter((id) => !dns.find((d) => d.id === id && d.status === 'loaded')).length;
  return (
    <article className="trip paper">
      {stamped && <div className="trip-stamp"><Stamp>LOADED</Stamp></div>}
      <header className="trip-head">
        <div><h3>{trip.trip_no}</h3><p className="muted small">{trip.vehicles.reg_no}, {driver?.full_name ?? 'Driver'}</p></div>
        {driver?.phone && <a className="btn ghost" href={`tel:${driver.phone}`} aria-label={`Call ${driver.full_name}`}><Icon name="phone" size={20} /></a>}
      </header>
      <div className="progress" aria-label={`${done} of ${stops.length} stops done`}>
        {stops.map((id, i) => <span key={id} className={i < done ? 'on' : ''} />)}
      </div>
      <p className="small">{done} of {stops.length} stops signed for{fees > 0 && <span className="muted">, {money(fees)} in delivery fees</span>}</p>
      <button style={{ marginTop: '.8rem', width: '100%' }} onClick={() => setOpen(true)}>Lorry is back. Count returns</button>
      {open && <ReceiveReturn trip={trip} driver={driver?.full_name ?? 'the driver'} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onDone(); }} />}
    </article>
  );
}

function ReceiveReturn({ trip, driver, onClose, onDone }: { trip: Trip; driver: string; onClose: () => void; onDone: () => void }) {
  const { member } = useSession();
  const toast = useToast();
  const left = trip.trip_items.map((i) => ({ ...i, left: i.qty_loaded - i.qty_delivered - i.qty_returned - i.qty_missing })).filter((i) => i.left > 0);
  const [ret, setRet] = useState<Record<string, { r: number; d: number }>>(() => Object.fromEntries(left.map((i) => [i.id, { r: i.left, d: 0 }])));
  const [pin, setPin] = useState('');
  const [odo, setOdo] = useState('');
  const [busy, setBusy] = useState(false);
  const sig = useRef<SignatureHandle>(null);
  const missing = left.reduce((s, i) => s + (i.left - (ret[i.id]?.r ?? 0)), 0);

  return (
    <Sheet title={`Returns from ${trip.trip_no}`} onClose={onClose}>
      <div className="stack">
        {left.length === 0
          ? <p>Everything on this lorry was delivered. Sign to close the trip.</p>
          : <p className="muted">Count what is still on {trip.vehicles.reg_no}. Anything not counted back is written off against {driver}.</p>}
        {left.map((i) => (
          <div key={i.id} className="paper pad stack" style={{ gap: '.6rem' }}>
            <p><b>{i.products.name}</b> <span className="muted small">should be {fq(i.left)} {i.products.units.symbol} on the lorry</span></p>
            <div className="row">
              <span className="label grow">Back in the yard</span>
              <Stepper label="returned" value={ret[i.id].r} max={i.left} onChange={(n) => setRet({ ...ret, [i.id]: { r: n, d: Math.min(ret[i.id].d, n) } })} />
            </div>
            <div className="row">
              <span className="label grow">Of those, damaged</span>
              <Stepper label="damaged" value={ret[i.id].d} max={ret[i.id].r} onChange={(n) => setRet({ ...ret, [i.id]: { ...ret[i.id], d: n } })} />
            </div>
          </div>
        ))}
        {missing > 0 && <p className="error-text">{fq(missing)} unit{missing === 1 ? '' : 's'} missing will be written off against {driver}.</p>}
        <div className="cust">
          <div className="field"><label htmlFor="odo">Odometer</label><input id="odo" inputMode="numeric" value={odo} onChange={(e) => setOdo(e.target.value)} /></div>
          <div className="field"><label htmlFor="rpin">Your PIN</label><input id="rpin" type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} /></div>
        </div>
        <SignaturePad ref={sig} label="Your signature" />
        <button className="primary big" disabled={busy} onClick={async () => {
          const blob = await sig.current!.toBlob();
          if (!blob) return toast('Sign first.', true);
          setBusy(true);
          const path = `${member!.tenant_id}/${trip.id}/return-${Date.now()}.png`;
          try {
            const r = await runOrQueue({ label: `Returns for ${trip.trip_no}`, fn: 'receive_trip_return', files: [{ path, blob }], args: { p_trip: trip.id, p: {
              lines: left.map((i) => ({ trip_item_id: i.id, qty_returned: ret[i.id].r, damaged_qty: ret[i.id].d })),
              signature_path: path, pin: pin || null, odometer_end: odo ? Number(odo) : null, device_id: deviceId(), captured_at: new Date().toISOString() } } });
            toast(r.queued ? 'Saved on this device. It will send when online.' : <><b>{trip.trip_no}</b> closed</>);
            onDone();
          } catch (e) { toast(errMsg(e), true); }
          setBusy(false);
        }}>{missing > 0 ? `Close trip, ${fq(missing)} missing` : 'Close trip'}</button>
      </div>
    </Sheet>
  );
}
