import { useEffect, useState } from 'react';
import { rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { qty as fq } from '../../lib/format';
import { Catalog, CatProduct, placeName, stockAt } from '../../lib/catalog';
import { ProductSearch } from '../../components/ProductSearch';
import { errMsg, Icon, Stamp, Stepper, useToast } from '../../components/ui';

type Line = { product: CatProduct; qty: number };

/** Products with a quantity each, checked against what is at the location. */
function Lines({ cat, stock, lines, setLines }: { cat: Catalog; stock: Map<string, number>; lines: Line[]; setLines: (l: Line[]) => void }) {
  return (
    <div className="stack" style={{ gap: '.6rem' }}>
      <ProductSearch products={cat.products} stock={stock} symbol={cat.baseSymbol} exclude={new Set(lines.map((l) => l.product.id))}
        onPick={(p) => setLines([...lines, { product: p, qty: 1 }])} />
      {lines.length > 0 && (
        <div className="paper count-list">
          {lines.map((l) => {
            const have = stock.get(l.product.id) ?? 0;
            return (
              <div key={l.product.id} className="count-item">
                <span><b>{l.product.name}</b><br /><span className={'small ' + (l.qty > have ? 'error-text' : 'muted')}>{fq(have)} {cat.baseSymbol(l.product)} here</span></span>
                <span className="row" style={{ flexWrap: 'nowrap', gap: '.4rem' }}>
                  <Stepper label={`${l.product.name} quantity`} value={l.qty} min={0} onChange={(qty) => setLines(lines.map((x) => (x === l ? { ...x, qty } : x)))} />
                  <span className="muted unit">{cat.baseSymbol(l.product)}</span>
                  <button className="ghost" aria-label={`Remove ${l.product.name}`} onClick={() => setLines(lines.filter((x) => x !== l))}><Icon name="close" size={18} /></button>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type Place = { id: string; name: string; kind: 'shop' | 'yard' | 'vehicle'; branch_id: string; branches: { name: string } | null };

export function Move({ cat }: { cat: Catalog }) {
  const { member, branch } = useSession();
  const toast = useToast();
  const [places, setPlaces] = useState<Place[]>([]);
  const [from, setFrom] = useState(cat.locations.find((l) => l.kind === 'yard')?.id ?? cat.locations[0]?.id ?? '');
  const [to, setTo] = useState(cat.locations.find((l) => l.kind === 'shop')?.id ?? '');
  const [stock, setStock] = useState<Map<string, number>>(new Map());
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    void supabase.from('locations').select('id, name, kind, branch_id, branches(name)').eq('tenant_id', member!.tenant_id).neq('kind', 'vehicle').eq('active', true)
      .then(({ data }) => setPlaces((data ?? []) as unknown as Place[]));
  }, [member?.tenant_id]);
  useEffect(() => { if (from) void stockAt(from).then(setStock); }, [from, done]);

  const label = (p: Place) => (p.branch_id === branch?.id ? placeName(p) : `${placeName(p)}, ${p.branches?.name}`);
  const mine = places.filter((p) => p.branch_id === branch?.id);
  const targets = [...places].filter((p) => p.id !== from).sort((a, b) => Number(a.branch_id !== branch?.id) - Number(b.branch_id !== branch?.id));

  async function submit() {
    if (!to) { toast('Choose where the goods are going', true); return; }
    setBusy(true);
    try {
      await rpc('post_transfer', { p_from: from, p_to: to, p_lines: lines.filter((l) => l.qty > 0).map((l) => ({ product_id: l.product.id, qty_base: l.qty })), p_notes: notes || null });
      const dest = places.find((p) => p.id === to);
      setDone(dest ? label(dest) : '');
      setLines([]); setNotes('');
    } catch (e) { toast(errMsg(e), true); }
    setBusy(false);
  }

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      {done != null && <div className="paper pad"><Stamp tone="blue">MOVED<small>to {done}</small></Stamp></div>}
      <div className="paper pad cust" style={{ marginTop: 0 }}>
        <div className="field"><label htmlFor="mf">From</label>
          <select id="mf" value={from} onChange={(e) => { setFrom(e.target.value); setLines([]); if (e.target.value === to) setTo(''); }}>
            {mine.map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}</select></div>
        <div className="field"><label htmlFor="mt">To</label>
          <select id="mt" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose…</option>
            {targets.map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}</select></div>
      </div>
      <Lines cat={cat} stock={stock} lines={lines} setLines={(l) => { setLines(l); setDone(null); }} />
      {lines.length > 0 && <>
        <div className="field"><label htmlFor="mn">Note (optional)</label><input id="mn" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. restocking the shop" /></div>
        <button className="primary big" disabled={busy || !to || !lines.some((l) => l.qty > 0)} onClick={submit}>{busy ? 'Moving…' : 'Move stock'}</button>
      </>}
      <p className="muted small">Goods going out on a delivery go through Dispatch, not here.</p>
    </div>
  );
}

const REASONS = ['Broken', 'Got wet / set hard', 'Rusted', 'Expired', 'Stolen'];

export function WriteOff({ cat }: { cat: Catalog }) {
  const toast = useToast();
  const [loc, setLoc] = useState(cat.locations[0]?.id ?? '');
  const [stock, setStock] = useState<Map<string, number>>(new Map());
  const [lines, setLines] = useState<Line[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => { if (loc) void stockAt(loc).then(setStock); }, [loc, done]);

  async function submit() {
    setBusy(true);
    try {
      await rpc('post_write_off', { p_location: loc, p_lines: lines.filter((l) => l.qty > 0).map((l) => ({ product_id: l.product.id, qty_base: l.qty })), p_reason: reason });
      setDone(true); setLines([]); setReason('');
    } catch (e) { toast(errMsg(e), true); }
    setBusy(false);
  }

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      {done && <div className="paper pad"><Stamp>WRITTEN OFF</Stamp><p>Taken out of stock. It shows in the profit report as a stock loss.</p></div>}
      <p className="muted">For goods that can’t be sold: broken, wet, rusted or stolen. Their cost counts as a loss.</p>
      <div className="field"><label htmlFor="wl">From</label>
        <select id="wl" value={loc} onChange={(e) => { setLoc(e.target.value); setLines([]); }}>{cat.locations.map((l) => <option key={l.id} value={l.id}>{placeName(l)}</option>)}</select></div>
      <Lines cat={cat} stock={stock} lines={lines} setLines={(l) => { setLines(l); setDone(false); }} />
      {lines.length > 0 && <>
        <span className="label">What happened</span>
        <div className="chips">{REASONS.map((r) => <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}</div>
        <input aria-label="What happened" placeholder="Or describe it" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="danger big" disabled={busy || !reason.trim() || !lines.some((l) => l.qty > 0)} onClick={submit}>{busy ? 'Saving…' : 'Write off'}</button>
      </>}
    </div>
  );
}
