import { useEffect, useRef, useState } from 'react';
import { rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { runOrQueue } from '../../lib/offline';
import { qty as fq } from '../../lib/format';
import { currentPosition, deviceId, PhotoInput, SignaturePad, SignatureHandle } from '../../components/SignaturePad';

type Item = { id: string; dn_id: string; qty_loaded: number; qty_delivered: number; products: { name: string; units: { symbol: string } } };
type Trip = { id: string; trip_no: string; status: string; vehicles: { reg_no: string }; trip_items: Item[] };
type Dn = { id: string; dn_no: string; customer_name: string; customer_phone: string; site_address: string | null;
  site_lat: number | null; site_lng: number | null; status: string; stop_seq: number | null; trip_id: string };

export function Driver() {
  const { session } = useSession();
  const [trips, setTrips] = useState<Trip[]>([]);
  const [dns, setDns] = useState<Dn[]>([]);
  const [loading, setLoading] = useState(true);

  async function load() {
    const t = await supabase.from('trips')
      .select('id, trip_no, status, vehicles(reg_no), trip_items(id, dn_id, qty_loaded, qty_delivered, products(name, units(symbol)))')
      .eq('driver_id', session!.user.id).in('status', ['loading', 'in_transit']).order('created_at');
    const list = (t.data ?? []) as unknown as Trip[];
    if (t.error && !navigator.onLine) { // offline: show what we had
      const cached = localStorage.getItem('driver-trips');
      if (cached) { const c = JSON.parse(cached); setTrips(c.trips); setDns(c.dns); }
      setLoading(false); return;
    }
    setTrips(list);
    const d = list.length ? await supabase.from('delivery_notes')
      .select('id, dn_no, customer_name, customer_phone, site_address, site_lat, site_lng, status, stop_seq, trip_id')
      .in('trip_id', list.map((x) => x.id)).order('stop_seq') : { data: [] };
    setDns((d.data ?? []) as Dn[]);
    localStorage.setItem('driver-trips', JSON.stringify({ trips: list, dns: d.data ?? [] }));
    setLoading(false);
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) return <p className="pad">Loading your trips…</p>;
  if (!trips.length) return <div className="card"><h2>No trips right now</h2><p className="muted">When the storekeeper loads your lorry it will show here.</p>
    <button onClick={load}>Refresh</button></div>;

  return (
    <div className="stack">
      {trips.map((t) => t.status === 'loading'
        ? <SignLoad key={t.id} trip={t} onDone={load} />
        : <div key={t.id} className="stack">
            <div className="card"><h2>{t.trip_no} · {t.vehicles.reg_no}</h2><p className="muted">On the road. Deliver each stop below.</p></div>
            {dns.filter((d) => d.trip_id === t.id).map((d) => (
              <Stop key={d.id} dn={d} items={t.trip_items.filter((i) => i.dn_id === d.id && i.qty_loaded > 0)} onDone={load} />
            ))}
          </div>)}
    </div>
  );
}

function SignLoad({ trip, onDone }: { trip: Trip; onDone: () => void }) {
  const { member } = useSession();
  const sig = useRef<SignatureHandle>(null);
  const [photos, setPhotos] = useState<Blob[]>([]);
  const [pin, setPin] = useState('');
  const [odo, setOdo] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <section className="card">
      <h2>Sign for your load · {trip.trip_no} · {trip.vehicles.reg_no}</h2>
      <p className="muted">Check every item on the lorry. Once you sign, these goods are your responsibility until delivered or returned.</p>
      <table className="lines"><tbody>
        {trip.trip_items.filter((i) => i.qty_loaded > 0).map((i) => (
          <tr key={i.id}><td>{i.products.name}</td><td className="num"><b>{fq(i.qty_loaded)}</b> {i.products.units.symbol}</td></tr>
        ))}
      </tbody></table>
      <p className="muted">If something is missing, don't sign — ask the storekeeper to recount.</p>
      <PhotoInput label="Photo of the loaded lorry *" count={photos.length} onChange={setPhotos} />
      <div className="row">
        <div className="field"><label>Odometer</label><input type="number" value={odo} onChange={(e) => setOdo(e.target.value)} /></div>
        <div className="field"><label>Your PIN</label><input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} /></div>
      </div>
      <SignaturePad ref={sig} label="Your signature *" />
      {msg && <p className="error-text">{msg}</p>}
      <button className="primary big" disabled={busy} onClick={async () => {
        setMsg(null);
        const blob = await sig.current!.toBlob();
        if (!blob) return setMsg('Sign first.');
        if (!photos.length) return setMsg('Take a photo of the loaded lorry.');
        setBusy(true);
        const ts = Date.now(), base = `${member!.tenant_id}/${trip.id}`;
        const files = [{ path: `${base}/load-sign-${ts}.png`, blob }, ...photos.map((p, n) => ({ path: `${base}/load-${ts}-${n}.jpg`, blob: p }))];
        const gps = await currentPosition();
        try {
          const r = await runOrQueue({ label: `Load sign-off ${trip.trip_no}`, fn: 'sign_loading', files, args: { p_trip: trip.id, p: {
            signature_path: files[0].path, photo_paths: files.slice(1).map((f) => f.path), pin: pin || null,
            odometer_start: odo ? Number(odo) : null, lat: gps?.lat, lng: gps?.lng, device_id: deviceId(),
            captured_at: new Date().toISOString() } } });
          if (r.queued) setMsg('Saved on your phone — it will send when you have signal.');
          onDone();
        } catch (e) { setMsg((e as Error).message); }
        setBusy(false);
      }}>I have checked the load — sign</button>
    </section>
  );
}

const REASONS = [['short_delivered', 'Short / not offloaded'], ['rejected', 'Customer rejected'], ['damaged', 'Damaged']] as const;

function Stop({ dn, items, onDone }: { dn: Dn; items: Item[]; onDone: () => void }) {
  const { member } = useSession();
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState(() => Object.fromEntries(items.map((i) => [i.id, { q: i.qty_loaded - i.qty_delivered, reason: 'short_delivered', notes: '' }])));
  const [otp, setOtp] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [noCode, setNoCode] = useState('');
  const [useNoCode, setUseNoCode] = useState(false);
  const [receiver, setReceiver] = useState({ name: dn.customer_name, phone: dn.customer_phone });
  const [photos, setPhotos] = useState<Blob[]>([]);
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sig = useRef<SignatureHandle>(null);

  const done = dn.status === 'delivered' || dn.status === 'partially_delivered';
  const map = dn.site_lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${dn.site_lat},${dn.site_lng}` : null;

  return (
    <section className={'card' + (done ? ' done' : '')}>
      <h3>{dn.stop_seq}. {dn.customer_name} <small className="muted">{dn.dn_no}</small> {done && <span className="tag ok">✔ signed</span>}</h3>
      <p>{dn.site_address}</p>
      <div className="row">
        <a className="button" href={`tel:${dn.customer_phone}`}>Call</a>
        {map && <a className="button" href={map} target="_blank" rel="noreferrer">Directions</a>}
        {!done && !open && <button className="primary" onClick={() => setOpen(true)}>Deliver</button>}
      </div>

      {open && !done && <>
        <h4>What did the customer receive?</h4>
        {items.map((i) => {
          const left = i.qty_loaded - i.qty_delivered;
          const l = lines[i.id];
          return (
            <div key={i.id} className="subcard">
              <div className="row line"><span className="grow">{i.products.name} <small className="muted">(loaded {fq(left)} {i.products.units.symbol})</small></span>
                <input type="number" min={0} max={left} value={l.q} onChange={(e) => setLines({ ...lines, [i.id]: { ...l, q: Number(e.target.value) } })} /></div>
              {l.q < left && <div className="row">
                <select value={l.reason} onChange={(e) => setLines({ ...lines, [i.id]: { ...l, reason: e.target.value } })}>
                  {REASONS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                </select>
                <input className="grow" placeholder="What happened?" value={l.notes} onChange={(e) => setLines({ ...lines, [i.id]: { ...l, notes: e.target.value } })} />
              </div>}
            </div>
          );
        })}

        <h4>Customer's code</h4>
        {!useNoCode ? <>
          <div className="row">
            <button disabled={!navigator.onLine} onClick={async () => {
              setMsg(null);
              try { await rpc('request_delivery_otp', { p_dn: dn.id }); setCodeSent(true); } catch (e) { setMsg((e as Error).message); }
            }}>{codeSent ? 'Send again' : 'Send code to customer'}</button>
            <input className="grow" inputMode="numeric" maxLength={6} placeholder="6-digit code" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} />
          </div>
          {codeSent && <small className="muted">Code sent by SMS to {dn.customer_phone}. Ask them to read it to you after checking the goods.</small>}
          <button className="link" onClick={() => setUseNoCode(true)}>Customer can't get the code</button>
        </> : <>
          <input placeholder="Why is there no code? (manager will review)" value={noCode} onChange={(e) => setNoCode(e.target.value)} />
          <button className="link" onClick={() => setUseNoCode(false)}>Use the code instead</button>
        </>}

        <div className="row">
          <div className="field grow"><label>Received by</label><input value={receiver.name} onChange={(e) => setReceiver({ ...receiver, name: e.target.value })} /></div>
          <div className="field grow"><label>Their phone</label><input value={receiver.phone} onChange={(e) => setReceiver({ ...receiver, phone: e.target.value })} /></div>
        </div>
        <PhotoInput label="Photo of offloaded goods" count={photos.length} onChange={setPhotos} />
        <SignaturePad ref={sig} label="Customer signature *" />
        <div className="field"><label>Your PIN</label><input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} /></div>
        {msg && <p className="error-text">{msg}</p>}
        <button className="primary big" disabled={busy} onClick={async () => {
          setMsg(null);
          const blob = await sig.current!.toBlob();
          if (!blob) return setMsg('Customer must sign.');
          if (!useNoCode && otp.length !== 6) return setMsg('Enter the 6-digit code from the customer.');
          if (useNoCode && !noCode.trim()) return setMsg('Say why there is no code.');
          setBusy(true);
          const ts = Date.now(), base = `${member!.tenant_id}/${dn.trip_id}`;
          const files = [{ path: `${base}/${dn.dn_no}-sign-${ts}.png`, blob }, ...photos.map((p, n) => ({ path: `${base}/${dn.dn_no}-${ts}-${n}.jpg`, blob: p }))];
          const gps = await currentPosition();
          try {
            const r = await runOrQueue<{ ok: boolean; error?: string }>({ label: `Delivery ${dn.dn_no}`, fn: 'sign_delivery', files, args: { p_dn: dn.id, p: {
              lines: items.map((i) => ({ trip_item_id: i.id, qty_delivered: lines[i.id].q,
                reason_kind: lines[i.id].reason, notes: lines[i.id].notes || null })),
              otp: useNoCode ? null : otp, no_otp_reason: useNoCode ? noCode : null,
              signer_name: receiver.name, signer_phone: receiver.phone, signature_path: files[0].path,
              photo_paths: files.slice(1).map((f) => f.path), lat: gps?.lat, lng: gps?.lng, device_id: deviceId(),
              pin: pin || null, captured_at: new Date().toISOString() } } });
            if (!r.queued && r.result && r.result.ok === false) setMsg(r.result.error ?? 'Refused');
            else { if (r.queued) alert('Saved on your phone — it will send when you have signal.'); onDone(); }
          } catch (e) { setMsg((e as Error).message); }
          setBusy(false);
        }}>Confirm delivery</button>
      </>}
    </section>
  );
}
