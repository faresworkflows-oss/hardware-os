import { useEffect, useMemo, useState } from 'react';
import { rpc, supabase } from '../../lib/supabase';
import { can, useSession } from '../../lib/session';
import { dateTime, money, qty as fq } from '../../lib/format';
import { Catalog, num, placeName, stockAt } from '../../lib/catalog';
import { errMsg, Icon, Seg, Sheet, Stamp, useToast } from '../../components/ui';

type Take = { id: string; started_at: string };

export function Count({ cat }: { cat: Catalog }) {
  const { member, branch } = useSession();
  const toast = useToast();
  const [loc, setLoc] = useState(cat.locations[0]?.id ?? '');
  const [take, setTake] = useState<Take | null | undefined>(undefined);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [q, setQ] = useState('');
  const [review, setReview] = useState(false);
  const [posted, setPosted] = useState<string | null>(null);
  const isManager = can(member, 'manager');

  async function load() {
    setTake(undefined);
    const { data } = await supabase.from('stock_takes').select('id, started_at').eq('location_id', loc).eq('status', 'counting').maybeSingle();
    setTake(data);
    if (data) {
      const { data: ls } = await supabase.from('stock_take_lines').select('product_id, counted_qty').eq('stock_take_id', data.id);
      const m = Object.fromEntries((ls ?? []).map((l) => [l.product_id, String(Number(l.counted_qty))]));
      setCounts(m); setSaved(m);
    } else { setCounts({}); setSaved({}); }
  }
  useEffect(() => { if (loc) void load(); }, [loc]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    try { await rpc('start_stock_take', { p_location: loc }); setPosted(null); await load(); } catch (e) { toast(errMsg(e), true); }
  }

  async function save(pid: string) {
    const v = num(counts[pid]);
    if ((saved[pid] ?? '') === v) return;
    const r = v === ''
      ? await supabase.from('stock_take_lines').delete().eq('stock_take_id', take!.id).eq('product_id', pid)
      : await supabase.from('stock_take_lines').upsert({ tenant_id: member!.tenant_id, stock_take_id: take!.id, product_id: pid, counted_qty: Number(v) },
          { onConflict: 'stock_take_id,product_id' });
    if (r.error) toast(r.error.message, true);
    else setSaved((s) => ({ ...s, [pid]: v }));
  }

  async function cancel() {
    if (!confirm('Throw away this count? Nothing in stock changes.')) return;
    const { error } = await supabase.from('stock_takes').update({ status: 'cancelled' }).eq('id', take!.id);
    if (error) toast(error.message, true); else void load();
  }

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return cat.products.filter((p) => !s || (p.name + ' ' + p.sku).toLowerCase().includes(s));
  }, [cat, q]);
  const counted = Object.values(saved).filter((v) => v !== '').length;
  const place = cat.locations.find((l) => l.id === loc);

  return (
    <div className="stack">
      {cat.locations.length > 1 && <Seg label="Where" value={loc} onChange={setLoc} options={cat.locations.map((l) => [l.id, placeName(l)] as [string, string])} />}

      {posted && <div className="paper pad"><Stamp>COUNTED<small>{posted}</small></Stamp><p>Stock now matches what was counted.</p></div>}

      {take === undefined ? <p className="muted">Loading…</p> : !take ? (
        <div className="paper pad stack">
          <h3>Count the {place ? placeName(place).toLowerCase() : 'stock'}</h3>
          <p className="muted">Walk the shelves and type what you actually find. You can stop and carry on later, on any phone. {isManager
            ? 'When you’re done, you review the differences and correct the stock.' : 'A manager checks the differences and corrects the stock.'}</p>
          <button className="primary big" onClick={start}>Start counting</button>
        </div>
      ) : <>
        <div className="paper pad row" style={{ justifyContent: 'space-between' }}>
          <span>Count started {dateTime(take.started_at)}. <b>{counted}</b> of {cat.products.length} products counted.</span>
          <div className="row">
            <button className="danger" onClick={cancel}>Throw away</button>
            {isManager && <button className="primary" disabled={!counted} onClick={() => setReview(true)}>Review & correct stock</button>}
          </div>
        </div>
        <div className="search staff-search"><Icon name="search" />
          <input type="search" placeholder="Find a product" aria-label="Find a product" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="paper count-list">
          {list.map((p) => {
            const done = (saved[p.id] ?? '') !== '';
            return (
              <label key={p.id} className={'count-item' + (done ? ' done' : '')}>
                <span><b>{p.name}</b><br /><span className="muted small">{p.sku}</span></span>
                <span className="row" style={{ flexWrap: 'nowrap', gap: '.4rem' }}>
                  <input inputMode="decimal" aria-label={`${p.name} counted`} placeholder="—" value={counts[p.id] ?? ''}
                    onChange={(e) => setCounts({ ...counts, [p.id]: e.target.value })} onBlur={() => void save(p.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                  <span className="muted unit">{cat.baseSymbol(p)}</span>
                  {done && <Icon name="check" size={20} className="gain" />}
                </span>
              </label>
            );
          })}
        </div>
      </>}

      {review && take && <Review cat={cat} takeId={take.id} locationId={loc} counts={saved} onClose={() => setReview(false)}
        onPosted={() => { setReview(false); setPosted(`${place ? placeName(place) : ''}, ${branch?.name}`); void load(); }} />}
    </div>
  );
}

function Review({ cat, takeId, locationId, counts, onClose, onPosted }: {
  cat: Catalog; takeId: string; locationId: string; counts: Record<string, string>; onClose: () => void; onPosted: () => void;
}) {
  const { branch } = useSession();
  const toast = useToast();
  const [sys, setSys] = useState<Map<string, number> | null>(null);
  const [cost, setCost] = useState<Map<string, number>>(new Map());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const [s, c] = await Promise.all([stockAt(locationId),
        supabase.from('product_costs').select('product_id, avg_cost_base').eq('branch_id', branch!.id)]);
      setSys(s);
      setCost(new Map((c.data ?? []).map((r) => [r.product_id as string, Number(r.avg_cost_base)])));
    })();
  }, [locationId]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = cat.products.filter((p) => (counts[p.id] ?? '') !== '').map((p) => {
    const have = sys?.get(p.id) ?? 0;
    const diff = Number(counts[p.id]) - have;
    return { p, have, counted: Number(counts[p.id]), diff, value: diff * (cost.get(p.id) ?? 0) };
  }).sort((a, b) => a.value - b.value);
  const net = rows.reduce((a, r) => a + r.value, 0);
  const off = rows.filter((r) => r.diff !== 0);

  async function post() {
    setBusy(true);
    try { await rpc('post_stock_take', { p_take: takeId }); onPosted(); } catch (e) { toast(errMsg(e), true); }
    setBusy(false);
  }

  return (
    <Sheet title="Review the count" onClose={onClose} wide>
      {!sys ? <p className="muted">Loading…</p> : <div className="stack">
        <p>{rows.length} counted, <b>{off.length}</b> different from the system. {net < 0
          ? <>Net shortage <b className="neg money">{money(-net)}</b>, which goes into the profit report as a stock loss.</>
          : net > 0 ? <>Net surplus <b className="gain money">{money(net)}</b>.</> : 'Everything matches.'}</p>
        <div className="paper table-wrap">
          <table className="data">
            <thead><tr><th>Product</th><th className="num">System</th><th className="num">Counted</th><th className="num">Difference</th><th className="num">Value</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.p.id}>
                <td>{r.p.name}</td><td className="num muted">{fq(r.have)}</td><td className="num">{fq(r.counted)}</td>
                <td className={'num' + (r.diff < 0 ? ' neg' : r.diff > 0 ? ' gain' : '')}>{r.diff > 0 ? '+' : ''}{fq(r.diff)} <small className="muted">{cat.baseSymbol(r.p)}</small></td>
                <td className={'num' + (r.value < 0 ? ' neg' : '')}>{r.diff ? money(r.value) : '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="muted small">Products nobody counted keep their current stock.</p>
        <button className="primary big" disabled={busy} onClick={post}>{busy ? 'Correcting…' : `Correct stock to match the count`}</button>
      </div>}
    </Sheet>
  );
}
