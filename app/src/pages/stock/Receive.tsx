import { useEffect, useMemo, useState } from 'react';
import { rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { dateTime, money, qty as fq } from '../../lib/format';
import { Catalog, CatProduct, num, placeName } from '../../lib/catalog';
import { ProductSearch } from '../../components/ProductSearch';
import { errMsg, Icon, Stamp, Stepper, useToast } from '../../components/ui';

type Line = { key: string; product: CatProduct; unit_id: string; qty: number; price: string };
type Supplier = { id: string; name: string };
type Grn = { id: string; grn_no: string; received_at: string; supplier_invoice_no: string | null; landed_costs: number;
  suppliers: { name: string } | null; goods_receipt_items: { qty: number; unit_price: number }[] };

export function Receive({ cat }: { cat: Catalog }) {
  const { member, branch } = useSession();
  const toast = useToast();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [recent, setRecent] = useState<Grn[]>([]);
  const [supplier, setSupplier] = useState('');
  const [invoice, setInvoice] = useState('');
  const [landed, setLanded] = useState('');
  const [notes, setNotes] = useState('');
  const [loc, setLoc] = useState(cat.locations.find((l) => l.kind === 'yard')?.id ?? cat.locations[0]?.id ?? '');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ grn_no: string; n: number; total: number } | null>(null);

  async function load() {
    if (!member || !branch) return;
    const [s, g] = await Promise.all([
      supabase.from('suppliers').select('id, name').eq('tenant_id', member.tenant_id).eq('active', true).order('name'),
      supabase.from('goods_receipts').select('id, grn_no, received_at, supplier_invoice_no, landed_costs, suppliers(name), goods_receipt_items(qty, unit_price)')
        .eq('branch_id', branch.id).eq('posted', true).order('received_at', { ascending: false }).limit(10),
    ]);
    setSuppliers(s.data ?? []);
    setRecent((g.data ?? []) as unknown as Grn[]);
  }
  useEffect(() => { void load(); }, [branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const goods = lines.reduce((a, l) => a + l.qty * Number(num(l.price) || 0), 0);
  const extra = Number(num(landed) || 0);
  const sym = (l: Line) => cat.unit(l.unit_id)?.symbol ?? '';
  const factor = (l: Line) => Number(l.product.product_units.find((u) => u.unit_id === l.unit_id)?.factor ?? 1);
  const known = useMemo(() => suppliers.find((s) => s.name.toLowerCase() === supplier.trim().toLowerCase()), [supplier, suppliers]);

  const add = (p: CatProduct) => {
    const ex = lines.find((l) => l.product.id === p.id);
    if (ex) { setLines(lines.map((l) => (l === ex ? { ...l, qty: l.qty + 1 } : l))); return; }
    // big packs first: deliveries usually come by the bag, box or bundle
    const unit = [...p.product_units].sort((a, b) => Number(b.factor) - Number(a.factor))[0]?.unit_id ?? p.base_unit_id;
    setLines([...lines, { key: crypto.randomUUID(), product: p, unit_id: unit, qty: 1, price: '' }]);
  };

  async function submit() {
    if (!supplier.trim()) { toast('Choose or type the supplier', true); return; }
    if (lines.some((l) => !(l.qty > 0))) { toast('Every line needs a quantity', true); return; }
    if (lines.some((l) => num(l.price) === '')) { toast('Fill in what you paid for each item', true); return; }
    setBusy(true);
    try {
      const r = await rpc<{ grn_no: string }>('receive_goods', {
        p_branch: branch!.id, p: {
          supplier_id: known?.id ?? null, supplier_name: known ? null : supplier.trim(), supplier_invoice_no: invoice, landed_costs: extra, notes,
          lines: lines.map((l) => ({ product_id: l.product.id, unit_id: l.unit_id, location_id: loc, qty: l.qty, unit_price: Number(num(l.price)) })),
        },
      });
      setDone({ grn_no: r.grn_no, n: lines.length, total: goods + extra });
      setLines([]); setInvoice(''); setLanded(''); setNotes('');
      void load();
    } catch (e) { toast(errMsg(e), true); }
    setBusy(false);
  }

  return (
    <div className="pos">
      <div className="stack">
        {done && (
          <div className="paper pad printed">
            <Stamp>RECEIVED<small>{done.grn_no}</small></Stamp>
            <p>{done.n} item{done.n === 1 ? '' : 's'} worth <b>{money(done.total)}</b> added to stock. <button className="link" onClick={() => setDone(null)}>Receive another delivery</button></p>
          </div>
        )}
        <div className="paper pad stack">
          <div className="cust" style={{ marginTop: 0 }}>
            <div className="field"><label htmlFor="rs">Supplier</label>
              <input id="rs" list="suppliers" value={supplier} placeholder="Type to find or add" onChange={(e) => setSupplier(e.target.value)} />
              <datalist id="suppliers">{suppliers.map((s) => <option key={s.id} value={s.name} />)}</datalist>
              {supplier.trim() && !known && <span className="small muted">New supplier: added when you save.</span>}
            </div>
            <div className="field"><label htmlFor="ri">Their invoice or delivery note no.</label><input id="ri" value={invoice} onChange={(e) => setInvoice(e.target.value)} /></div>
          </div>
          <div className="field"><label htmlFor="rl">Goods go into</label>
            <select id="rl" value={loc} onChange={(e) => setLoc(e.target.value)}>{cat.locations.map((l) => <option key={l.id} value={l.id}>{placeName(l)}</option>)}</select></div>
        </div>
        <ProductSearch products={cat.products} onPick={add} placeholder="Add what came in: type a name or scan" />
        {lines.length === 0 && <p className="muted">Add each item on the supplier’s delivery note.</p>}
      </div>

      <aside className="receipt paper perf-bottom">
        <div className="receipt-head"><h2>Goods received</h2></div>
        <div className="receipt-lines">
          {lines.map((l) => (
            <div key={l.key} className="rline">
              <div className="rline-top">
                <span className="rline-name">{l.product.name}</span>
                <button className="ghost" style={{ minHeight: 32, padding: '0 .3rem' }} aria-label={`Remove ${l.product.name}`} onClick={() => setLines(lines.filter((x) => x !== l))}><Icon name="close" size={18} /></button>
              </div>
              <div className="row">
                <Stepper label={`${l.product.name} quantity`} value={l.qty} min={0} onChange={(qty) => setLines(lines.map((x) => (x === l ? { ...x, qty } : x)))} />
                {l.product.product_units.length > 1
                  ? <select aria-label="Unit" style={{ width: 'auto' }} value={l.unit_id} onChange={(e) => setLines(lines.map((x) => (x === l ? { ...x, unit_id: e.target.value } : x)))}>
                      {l.product.product_units.map((u) => <option key={u.unit_id} value={u.unit_id}>{cat.unit(u.unit_id)?.symbol}</option>)}</select>
                  : <span className="muted">{sym(l)}</span>}
                <label className="grow row" style={{ gap: '.4rem', flexWrap: 'nowrap' }}><span className="small muted">@</span>
                  <input inputMode="decimal" aria-label={`Price paid per ${sym(l)}`} placeholder={`KES per ${sym(l)}`} value={l.price} onChange={(e) => setLines(lines.map((x) => (x === l ? { ...x, price: e.target.value } : x)))} /></label>
              </div>
              <div className="row small muted" style={{ justifyContent: 'space-between' }}>
                <span>{factor(l) !== 1 && `= ${fq(l.qty * factor(l))} ${cat.baseSymbol(l.product)}`}</span>
                <span className="money" style={{ fontSize: 18, color: 'var(--ink)' }}>{money(l.qty * Number(num(l.price) || 0))}</span>
              </div>
            </div>
          ))}
        </div>
        <div className="receipt-foot stack" style={{ gap: '.6rem', marginTop: '.8rem' }}>
          <div className="field"><label htmlFor="rx">Transport and offloading you paid</label>
            <input id="rx" inputMode="decimal" placeholder="KES 0" value={landed} onChange={(e) => setLanded(e.target.value)} />
            <span className="muted small">Spread over the items, so their cost is the real cost.</span></div>
          <div className="field"><label htmlFor="rn">Notes</label><input id="rn" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
          <div className="totals">
            <div><span>Goods</span><span className="money">{money(goods)}</span></div>
            {extra > 0 && <div><span>Transport</span><span className="money">{money(extra)}</span></div>}
            <div className="grand"><span>Total</span><span className="money">{money(goods + extra)}</span></div>
          </div>
          <button className="primary big" disabled={busy || !lines.length} onClick={submit}>{busy ? 'Saving…' : 'Receive into stock'}</button>
        </div>
      </aside>

      {recent.length > 0 && (
        <div className="paper pad" style={{ gridColumn: '1 / -1' }}>
          <h3 style={{ marginBottom: '.5rem' }}>Recent deliveries</h3>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>No.</th><th>Supplier</th><th className="hide-sm">Their ref</th><th className="hide-sm">When</th><th className="num">Total</th></tr></thead>
            <tbody>{recent.map((g) => (
              <tr key={g.id}><td><b>{g.grn_no}</b></td><td>{g.suppliers?.name}</td><td className="hide-sm muted">{g.supplier_invoice_no ?? '—'}</td>
                <td className="hide-sm muted small">{dateTime(g.received_at)}</td>
                <td className="num">{money(g.goods_receipt_items.reduce((a, i) => a + Number(i.qty) * Number(i.unit_price), 0) + Number(g.landed_costs))}</td></tr>
            ))}</tbody>
          </table></div>
        </div>
      )}
    </div>
  );
}
