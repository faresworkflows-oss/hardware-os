import { useEffect, useRef, useState } from 'react';
import { rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { runOrQueue } from '../../lib/offline';
import { qty as fq } from '../../lib/format';
import { currentPosition, deviceId, PhotoInput, SignaturePad, SignatureHandle } from '../../components/SignaturePad';
import { Empty, errMsg, Icon, Sheet, Stamp, Stepper, useToast } from '../../components/ui';

type Item = { id: string; dn_id: string; qty_loaded: number; qty_delivered: number; products: { name: string; units: { symbol: string } } };
type Trip = { id: string; trip_no: string; status: string; vehicles: { reg_no: string }; trip_items: Item[] };
type Dn = { id: string; dn_no: string; customer_name: string; customer_phone: string; site_address: string | null;
  site_lat: number | null; site_lng: number | null; status: string; stop_seq: number | null; trip_id: string };

export function Driver() {
  const { session } = useSession();
  const [trips, setTrips] = useState<Trip[]>([]);
  const [dns, setDns] = useState<Dn[]>([]);
  const [ready, setReady] = useState(false);

  async function load() {
    const t = await supabase.from('trips')
      .select('id, trip_no, status, vehicles(reg_no), trip_items(id, dn_id, qty_loaded, qty_delivered, products(name, units(symbol)))')
      .eq('driver_id', session!.user.id).in('status', ['loading', 'in_transit']).order('created_at');
    if (t.error) {   // no signal: show the trip as it was
      const c = localStorage.getItem('driver-trips');
      if (c) { const x = JSON.parse(c); setTrips(x.trips); setDns(x.dns); }
      setReady(true); return;
    }
    const list = (t.data ?? []) as unknown as Trip[];
    const d = list.length ? await supabase.from('delivery_notes')
      .select('id, dn_no, customer_name, customer_phone, site_address, site_lat, site_lng, status, stop_seq, trip_id')
      .in('trip_id', list.map((x) => x.id)).order('stop_seq') : { data: [] };
    setTrips(list); setDns((d.data ?? []) as Dn[]);
    localStorage.setItem('driver-trips', JSON.stringify({ trips: list, dns: d.data ?? [] }));
    setReady(true);
  }
  useEffect(() => {
    void load();
    const ch = supabase.channel('driver-trips')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trips', filter: `driver_id=eq.${session!.user.id}` }, () => void load())
      .subscribe();
    return () => { void supabase.removeChannel(ch); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ready) return <p className="muted">Loading your trips…</p>;
  if (!trips.length) return (
    <div className="paper pad">
      <Empty icon="truck" title="No trip for you yet">When the storekeeper has counted your load, it shows here for you to sign.
        <button onClick={() => void load()}><Icon name="refresh" size={20} />Check again</button></Empty>
    </div>
  );

  return (
    <div className="driver stack">
      {trips.map((t) => t.status === 'loading'
        ? <SignLoad key={t.id} trip={t} onDone={load} />
        : <Route key={t.id} trip={t} stops={dns.filter((d) => d.trip_id === t.id)} onDone={load} />)}
    </div>
  );
}

function SignLoad({ trip, onDone }: { trip: Trip; onDone: () => void }) {
  const { member } = useSession();
  const toast = useToast();
  const sig = useRef<SignatureHandle>(null);
  const [photos, setPhotos] = useState<Blob[]>([]);
  const [pin, setPin] = useState('');
  const [odo, setOdo] = useState('');
  const [busy, setBusy] = useState(false);
  const [signed, setSigned] = useState(false);
  const items = trip.trip_items.filter((i) => i.qty_loaded > 0);

  return (
    <section className="stack">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Sign for your load</h1><p>{trip.trip_no} on {trip.vehicles.reg_no}</p></div>
      </div>
      <div className="paper pad perf-bottom loadsheet">
        {signed && <div className="printed-stamp"><Stamp>LOADED</Stamp></div>}
        <h3>Load sheet</h3>
        <p className="muted small" style={{ marginBottom: '.6rem' }}>Check every line against what is on the lorry.</p>
        {items.map((i) => (
          <div key={i.id} className="load-line"><span>{i.products.name}</span><span><b className="num">{fq(i.qty_loaded)}</b> {i.products.units.symbol}</span></div>
        ))}
      </div>
      <p className="callout">Something missing or extra? Don’t sign. Ask the storekeeper to count again.</p>
      <PhotoInput label="Take a photo of the loaded lorry" count={photos.length} onChange={setPhotos} />
      <div className="cust">
        <div className="field"><label htmlFor="odo">Odometer</label><input id="odo" inputMode="numeric" value={odo} onChange={(e) => setOdo(e.target.value)} /></div>
        <div className="field"><label htmlFor="pin">Your PIN</label><input id="pin" type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} /></div>
      </div>
      <SignaturePad ref={sig} label="Your signature" />
      <button className="primary big" disabled={busy} onClick={async () => {
        const blob = await sig.current!.toBlob();
        if (!photos.length) return toast('Take a photo of the loaded lorry first.', true);
        if (!blob) return toast('Sign first.', true);
        setBusy(true);
        const ts = Date.now(), base = `${member!.tenant_id}/${trip.id}`;
        const files = [{ path: `${base}/load-sign-${ts}.png`, blob }, ...photos.map((p, n) => ({ path: `${base}/load-${ts}-${n}.jpg`, blob: p }))];
        const gps = await currentPosition();
        try {
          const r = await runOrQueue({ label: `Load for ${trip.trip_no}`, fn: 'sign_loading', files, args: { p_trip: trip.id, p: {
            signature_path: files[0].path, photo_paths: files.slice(1).map((f) => f.path), pin: pin || null,
            odometer_start: odo ? Number(odo) : null, lat: gps?.lat, lng: gps?.lng, device_id: deviceId(), captured_at: new Date().toISOString() } } });
          setSigned(true);
          toast(r.queued ? 'Saved on your phone. It sends when you have signal.' : 'Load signed. Drive safe.');
          setTimeout(onDone, 1400);
        } catch (e) { toast(errMsg(e), true); }
        setBusy(false);
      }}>I’ve checked the load. Sign</button>
    </section>
  );
}

function Route({ trip, stops, onDone }: { trip: Trip; stops: Dn[]; onDone: () => void }) {
  const [active, setActive] = useState<Dn | null>(null);
  const isDone = (d: Dn) => d.status !== 'loaded';
  const next = stops.find((d) => !isDone(d));

  return (
    <section className="stack">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>{next ? `Stop ${next.stop_seq} of ${stops.length}` : 'All stops done'}</h1><p>{trip.trip_no} on {trip.vehicles.reg_no}</p></div>
      </div>
      <ol className="route" aria-label="Route">
        <li className="done"><span>Yard</span></li>
        {stops.map((d) => <li key={d.id} className={isDone(d) ? 'done' : d === next ? 'here' : ''}><span>{d.stop_seq}</span></li>)}
        <li className={next ? '' : 'here'}><span>Yard</span></li>
      </ol>

      {!next && (
        <div className="paper pad stack">
          <Stamp tone="blue">ALL DELIVERED</Stamp>
          <p>Drive back to the yard. The storekeeper will count anything still on the lorry and close the trip.</p>
        </div>
      )}

      {stops.map((d) => {
        const items = trip.trip_items.filter((i) => i.dn_id === d.id && i.qty_loaded > 0);
        const map = d.site_lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${d.site_lat},${d.site_lng}`
          : d.site_address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d.site_address)}` : null;
        return (
          <article key={d.id} className={'stop paper' + (d === next ? ' next' : '') + (isDone(d) ? ' done' : '')}>
            <div className="stop-n num">{d.stop_seq}</div>
            <div className="stop-body">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h3>{d.customer_name}</h3>
                {isDone(d) && <span className="pill green"><Icon name="check" size={16} />{d.status === 'delivered' ? 'Delivered' : 'Part delivered'}</span>}
              </div>
              <p className="muted">{d.site_address || 'No address given'}</p>
              {!isDone(d) && <p className="small" style={{ marginTop: '.3rem' }}>{items.map((i) => `${fq(i.qty_loaded - i.qty_delivered)} ${i.products.units.symbol} ${i.products.name}`).join(', ')}</p>}
              {!isDone(d) && (
                <div className="stop-actions">
                  <a className="btn" href={`tel:${d.customer_phone}`}><Icon name="phone" size={20} />Call</a>
                  {map && <a className="btn" href={map} target="_blank" rel="noreferrer"><Icon name="map" size={20} />Directions</a>}
                  <button className="primary" onClick={() => setActive(d)}>Deliver</button>
                </div>
              )}
            </div>
          </article>
        );
      })}
      {active && <Deliver dn={active} items={trip.trip_items.filter((i) => i.dn_id === active.id && i.qty_loaded > 0)}
        onClose={() => setActive(null)} onDone={() => { setActive(null); onDone(); }} />}
    </section>
  );
}

const REASONS = [['short_delivered', 'Not offloaded'], ['rejected', 'Customer refused'], ['damaged', 'Damaged']] as const;

function Deliver({ dn, items, onClose, onDone }: { dn: Dn; items: Item[]; onClose: () => void; onDone: () => void }) {
  const { member } = useSession();
  const toast = useToast();
  const [step, setStep] = useState(1);
  const [lines, setLines] = useState(() => Object.fromEntries(items.map((i) => [i.id, { q: i.qty_loaded - i.qty_delivered, reason: 'short_delivered', notes: '' }])));
  const [otp, setOtp] = useState('');
  const [sent, setSent] = useState(false);
  const [noCode, setNoCode] = useState<string | null>(null);
  const [who, setWho] = useState({ name: dn.customer_name, phone: dn.customer_phone });
  const [photos, setPhotos] = useState<Blob[]>([]);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ queued: boolean; at: string } | null>(null);
  const sig = useRef<SignatureHandle>(null);
  const short = items.some((i) => lines[i.id].q < i.qty_loaded - i.qty_delivered);

  if (done) return (
    <Sheet title={dn.customer_name} onClose={onDone}>
      <div className="paper pad perf-bottom printed tall">
        <div className="printed-stamp big-stamp"><Stamp sub={`${who.name}, ${done.at}`}>{short ? 'PART DELIVERED' : 'DELIVERED'}</Stamp></div>
        <h3>{dn.dn_no}</h3>
        {items.map((i) => <div key={i.id} className="line-row"><span>{i.products.name}</span><span className="num">{fq(lines[i.id].q)} {i.products.units.symbol}</span></div>)}
      </div>
      {done.queued && <p className="callout" style={{ marginTop: '1rem' }}>No signal. This is saved on your phone and will send by itself.</p>}
      <button className="primary big" style={{ marginTop: '1rem' }} onClick={onDone}>Next stop</button>
    </Sheet>
  );

  return (
    <Sheet title={dn.customer_name} onClose={onClose}>
      <ol className="steps" aria-label="Delivery steps">
        {['Check goods', 'Code', 'Sign'].map((s, i) => <li key={s} className={step === i + 1 ? 'here' : step > i + 1 ? 'done' : ''}><span>{i + 1}</span>{s}</li>)}
      </ol>

      {step === 1 && (
        <div className="stack">
          <p className="muted">Offload, then set what the customer actually took.</p>
          {items.map((i) => {
            const max = i.qty_loaded - i.qty_delivered; const l = lines[i.id];
            return (
              <div key={i.id} className="paper pad stack" style={{ gap: '.6rem' }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span><b>{i.products.name}</b><br /><span className="muted small">loaded {fq(max)} {i.products.units.symbol}</span></span>
                  <Stepper size="lg" label={`${i.products.name} delivered`} value={l.q} max={max} onChange={(n) => setLines({ ...lines, [i.id]: { ...l, q: n } })} />
                </div>
                {l.q < max && (
                  <div className="stack" style={{ gap: '.5rem' }}>
                    <div className="chips">{REASONS.map(([v, t]) => <button key={v} type="button" aria-pressed={l.reason === v} onClick={() => setLines({ ...lines, [i.id]: { ...l, reason: v } })}>{t}</button>)}</div>
                    <input placeholder="What happened?" value={l.notes} onChange={(e) => setLines({ ...lines, [i.id]: { ...l, notes: e.target.value } })} />
                  </div>
                )}
              </div>
            );
          })}
          <button className="primary big" onClick={() => setStep(2)}>Next: customer code</button>
        </div>
      )}

      {step === 2 && (
        <div className="stack">
          {noCode === null ? <>
            <p className="muted">The code goes by SMS to {dn.customer_phone}. They read it to you once they’re happy with the goods.</p>
            <button className="dark big" disabled={!navigator.onLine} onClick={async () => {
              try { await rpc('request_delivery_otp', { p_dn: dn.id }); setSent(true); toast('Code sent to the customer'); }
              catch (e) { toast(errMsg(e), true); }
            }}><Icon name="phone" size={20} />{sent ? 'Send the code again' : 'Send code to customer'}</button>
            <div className="field"><label htmlFor="otp">6-digit code</label>
              <input id="otp" className="otp num" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="••••••"
                value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} /></div>
            <button className="link" onClick={() => setNoCode('')}>The customer can’t get the code</button>
          </> : <>
            <div className="field"><label htmlFor="why">Why is there no code? Your manager will see this.</label>
              <textarea id="why" rows={3} value={noCode} onChange={(e) => setNoCode(e.target.value)} placeholder="Site foreman received, owner's phone is off" /></div>
            <button className="link" onClick={() => setNoCode(null)}>Use the code instead</button>
          </>}
          <div className="row">
            <button onClick={() => setStep(1)}>Back</button>
            <button className="primary grow" disabled={noCode === null ? otp.length !== 6 : !noCode.trim()} onClick={() => setStep(3)}>Next: sign</button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="stack">
          <div className="cust">
            <div className="field"><label htmlFor="rn">Received by</label><input id="rn" value={who.name} onChange={(e) => setWho({ ...who, name: e.target.value })} /></div>
            <div className="field"><label htmlFor="rp">Their phone</label><input id="rp" inputMode="tel" value={who.phone} onChange={(e) => setWho({ ...who, phone: e.target.value })} /></div>
          </div>
          <PhotoInput label="Photo of the goods on site" count={photos.length} onChange={setPhotos} />
          <SignaturePad ref={sig} label="Customer signs here" />
          <div className="field"><label htmlFor="dpin">Your PIN</label><input id="dpin" type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} /></div>
          <div className="row">
            <button onClick={() => setStep(2)}>Back</button>
            <button className="primary grow" disabled={busy} onClick={async () => {
              const blob = await sig.current!.toBlob();
              if (!blob) return toast('The customer needs to sign.', true);
              setBusy(true);
              const ts = Date.now(), base = `${member!.tenant_id}/${dn.trip_id}`;
              const files = [{ path: `${base}/${dn.dn_no}-sign-${ts}.png`, blob }, ...photos.map((p, n) => ({ path: `${base}/${dn.dn_no}-${ts}-${n}.jpg`, blob: p }))];
              const gps = await currentPosition();
              try {
                const r = await runOrQueue<{ ok: boolean; error?: string }>({ label: `Delivery ${dn.dn_no}`, fn: 'sign_delivery', files, args: { p_dn: dn.id, p: {
                  lines: items.map((i) => ({ trip_item_id: i.id, qty_delivered: lines[i.id].q, reason_kind: lines[i.id].reason, notes: lines[i.id].notes || null })),
                  otp: noCode === null ? otp : null, no_otp_reason: noCode, signer_name: who.name, signer_phone: who.phone,
                  signature_path: files[0].path, photo_paths: files.slice(1).map((f) => f.path), lat: gps?.lat, lng: gps?.lng,
                  device_id: deviceId(), pin: pin || null, captured_at: new Date().toISOString() } } });
                if (!r.queued && r.result?.ok === false) {
                  toast(r.result.error === 'wrong code' ? 'That code is wrong. Check it with the customer.' : r.result.error ?? 'Not accepted', true);
                  setStep(2); setOtp('');
                } else {
                  setDone({ queued: r.queued, at: new Date().toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' }) });
                }
              } catch (e) { toast(errMsg(e), true); }
              setBusy(false);
            }}>{busy ? 'Saving…' : 'Confirm delivery'}</button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
