import { FormEvent, useEffect, useMemo, useState } from 'react';
import { rpc, supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { money, qty as fq } from '../../lib/format';
import { Catalog, CatProduct, loadCatalog, num, parseTable, placeName } from '../../lib/catalog';
import { Empty, errMsg, Icon, Sheet, Stamp, useToast } from '../../components/ui';

type Cost = { product_id: string; qty_on_hand: number; avg_cost_base: number };
type Price = { product_id: string; unit_id: string; price: number };
type Data = Catalog & { costs: Map<string, Cost>; prices: Price[] };

const pct = (price: number, cost: number) => (price > 0 && cost > 0 ? Math.round(((price - cost) / price) * 100) : null);

export function Products() {
  const { member, branch } = useSession();
  const toast = useToast();
  const [d, setD] = useState<Data | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<string>('all');
  const [editing, setEditing] = useState<CatProduct | 'new' | null>(null);
  const [importing, setImporting] = useState(false);

  async function load() {
    if (!member || !branch) return;
    try {
      const [cat, c, p] = await Promise.all([
        loadCatalog(member.tenant_id, branch.id, { inactive: true }),
        supabase.from('product_costs').select('product_id, qty_on_hand, avg_cost_base').eq('branch_id', branch.id),
        supabase.from('branch_prices').select('product_id, unit_id, price').eq('branch_id', branch.id),
      ]);
      setD({ ...cat, costs: new Map(((c.data ?? []) as Cost[]).map((x) => [x.product_id, x])), prices: (p.data ?? []) as Price[] });
    } catch (e) { toast(errMsg(e), true); }
  }
  useEffect(() => { void load(); }, [member?.tenant_id, branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const basePrice = (p: CatProduct) => d?.prices.find((x) => x.product_id === p.id && x.unit_id === p.base_unit_id)?.price;
  const priced = (p: CatProduct) => d?.prices.some((x) => x.product_id === p.id);
  const low = (p: CatProduct) => p.reorder_level > 0 && Number(d?.costs.get(p.id)?.qty_on_hand ?? 0) <= p.reorder_level;

  const list = useMemo(() => {
    if (!d) return [];
    const s = q.trim().toLowerCase();
    return d.products.filter((p) =>
      (filter === 'off' ? !p.active : p.active)
      && (filter === 'all' || filter === 'off' || (filter === 'unpriced' ? !priced(p) : filter === 'low' ? low(p) : p.category_id === filter))
      && (!s || (p.name + ' ' + p.sku).toLowerCase().includes(s)));
  }, [d, q, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = d?.products.filter((p) => p.active) ?? [];
  const unpriced = active.filter((p) => !priced(p)).length;
  const lowN = active.filter(low).length;
  const off = (d?.products.length ?? 0) - active.length;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Products</h1>
          <p>{active.length} for sale at {branch?.name}{unpriced > 0 && <>, <b className="neg">{unpriced} with no price</b> (they don’t show at the till)</>}</p>
        </div>
        <div className="row">
          <button onClick={() => setImporting(true)}><Icon name="upload" size={20} />Import a list</button>
          <button className="primary" onClick={() => setEditing('new')}><Icon name="plus" size={20} />Add product</button>
        </div>
      </div>

      <div className="staff-tools">
        <div className="chips" role="group" aria-label="Show">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All</button>
          {unpriced > 0 && <button type="button" aria-pressed={filter === 'unpriced'} onClick={() => setFilter('unpriced')}>No price <span className="chip-n">{unpriced}</span></button>}
          {lowN > 0 && <button type="button" aria-pressed={filter === 'low'} onClick={() => setFilter('low')}>Running low <span className="chip-n">{lowN}</span></button>}
          {d?.categories.map((c) => {
            const n = active.filter((p) => p.category_id === c.id).length;
            return n > 0 && <button key={c.id} type="button" aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}>{c.name} <span className="chip-n">{n}</span></button>;
          })}
          {off > 0 && <button type="button" aria-pressed={filter === 'off'} onClick={() => setFilter('off')}>Not sold any more <span className="chip-n">{off}</span></button>}
        </div>
        {(d?.products.length ?? 0) > 8 && (
          <div className="search staff-search"><Icon name="search" />
            <input type="search" placeholder="Find by name or code" aria-label="Find a product" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        )}
      </div>

      <div className="paper table-wrap">
        {d && list.length > 0 && (
          <table className="data clickable">
            <thead><tr><th>Product</th><th className="hide-sm">Category</th><th className="num">Price</th><th className="num hide-sm">Cost</th><th className="num hide-sm">Margin</th><th className="num">In stock</th></tr></thead>
            <tbody>
              {list.map((p) => {
                const c = d.costs.get(p.id);
                const price = basePrice(p);
                const m = price != null && c ? pct(Number(price), Number(c.avg_cost_base)) : null;
                const sym = d.baseSymbol(p);
                return (
                  <tr key={p.id} tabIndex={0} onClick={() => setEditing(p)} onKeyDown={(e) => e.key === 'Enter' && setEditing(p)}>
                    <td><b className="wrap">{p.name}</b><br /><span className="muted small">{p.sku}</span></td>
                    <td className="hide-sm muted">{d.categories.find((x) => x.id === p.category_id)?.name ?? '—'}</td>
                    <td className="num">{price != null ? <>{money(price)}<small className="muted"> /{sym}</small></> : priced(p) ? <span className="muted small">other units</span> : <span className="pill red">No price</span>}</td>
                    <td className="num hide-sm">{c && Number(c.avg_cost_base) > 0 ? money(c.avg_cost_base) : '—'}</td>
                    <td className={'num hide-sm' + (m != null && m < 10 ? ' neg' : '')}>{m != null ? `${m}%` : '—'}</td>
                    <td className={'num' + (low(p) ? ' neg' : '')}>{fq(c?.qty_on_hand ?? 0)} <small className="muted">{sym}</small></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {d && !d.products.length && (
          <Empty icon="tag" title="No products yet">
            <span>Add them one at a time, or import your whole price list from Excel in one go.</span>
            <div className="row" style={{ justifyContent: 'center' }}>
              <button onClick={() => setImporting(true)}><Icon name="upload" size={20} />Import a list</button>
              <button className="primary" onClick={() => setEditing('new')}><Icon name="plus" size={20} />Add product</button>
            </div>
          </Empty>
        )}
        {d && d.products.length > 0 && !list.length && <p className="muted pad">Nothing here.</p>}
        {!d && <p className="muted pad">Loading products…</p>}
      </div>

      {editing && d && <ProductSheet d={d} product={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); void load(); }} onCatalogChange={load} />}
      {importing && d && <ImportSheet d={d} onClose={() => setImporting(false)} onDone={load} />}
    </div>
  );
}

/* ================================================================ add / edit one product */
type UnitRow = { unit_id: string; factor: string; price: string; barcode: string };

function ProductSheet({ d, product, onClose, onSaved, onCatalogChange }: {
  d: Data; product: CatProduct | null; onClose: () => void; onSaved: () => void; onCatalogChange: () => Promise<void>;
}) {
  const { member, branch } = useSession();
  const toast = useToast();
  const cost = product ? d.costs.get(product.id) : undefined;
  const hasStock = !!cost;                       // any movement at this branch creates a cost row
  const priceOf = (u: string) => d.prices.find((x) => x.product_id === product?.id && x.unit_id === u)?.price;
  const pcs = d.units.find((u) => u.symbol === 'pc')?.id ?? d.units[0]?.id ?? '';

  const [f, setF] = useState({
    name: product?.name ?? '', sku: product?.sku ?? '', category_id: product?.category_id ?? '', category_name: '',
    base_unit_id: product?.base_unit_id ?? pcs, reorder_level: String(product?.reorder_level ?? ''),
    base_price: priceOf(product?.base_unit_id ?? '')?.toString() ?? '', base_barcode: product?.product_units.find((u) => u.unit_id === product.base_unit_id)?.barcode ?? '',
    active: product?.active ?? true,
  });
  const [packs, setPacks] = useState<UnitRow[]>(() => (product?.product_units ?? [])
    .filter((u) => u.unit_id !== product?.base_unit_id)
    .map((u) => ({ unit_id: u.unit_id, factor: String(u.factor), price: priceOf(u.unit_id)?.toString() ?? '', barcode: u.barcode ?? '' })));
  const [opening, setOpening] = useState({ location_id: d.locations.find((l) => l.kind === 'shop')?.id ?? '', qty: '', cost: '' });
  const [newUnit, setNewUnit] = useState<{ for: 'base' | number; name: string; symbol: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const sym = d.unit(f.base_unit_id)?.symbol ?? '';
  const avg = Number(cost?.avg_cost_base ?? 0) || Number(opening.cost) || 0;

  async function addUnit() {
    if (!newUnit?.name.trim()) return;
    const symbol = (newUnit.symbol.trim() || newUnit.name.trim()).toLowerCase();
    const { data, error } = await supabase.from('units').insert({ tenant_id: member!.tenant_id, name: newUnit.name.trim(), symbol }).select('id').single();
    if (error) { toast(/duplicate/i.test(error.message) ? `There is already a unit “${symbol}”` : error.message, true); return; }
    await onCatalogChange();
    if (newUnit.for === 'base') setF((x) => ({ ...x, base_unit_id: data.id }));
    else { const i = newUnit.for; setPacks((ps) => ps.map((p, j) => (j === i ? { ...p, unit_id: data.id } : p))); }
    setNewUnit(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (packs.some((p) => !p.unit_id || !(Number(p.factor) > 0))) { toast(`Say how many ${sym} each pack holds`, true); return; }
    setBusy(true);
    try {
      await rpc('save_product', {
        p_tenant: member!.tenant_id, p_branch: branch!.id, p: {
          id: product?.id ?? null, name: f.name, sku: f.sku, base_unit_id: f.base_unit_id,
          category_id: f.category_id === 'new' ? null : f.category_id || null,
          category_name: f.category_id === 'new' ? f.category_name : null,
          reorder_level: num(f.reorder_level) || 0, active: f.active,
          units: [{ unit_id: f.base_unit_id, factor: 1, barcode: f.base_barcode }, ...packs.map((p) => ({ unit_id: p.unit_id, factor: Number(p.factor), barcode: p.barcode }))],
          prices: [{ unit_id: f.base_unit_id, price: num(f.base_price) }, ...packs.map((p) => ({ unit_id: p.unit_id, price: num(p.price) }))],
          opening: !hasStock && Number(opening.qty) > 0 ? { location_id: opening.location_id, qty_base: Number(opening.qty), unit_cost_base: Number(num(opening.cost) || 0) } : null,
        },
      });
      toast(product ? 'Product saved' : `${f.name} added`);
      onSaved();
    } catch (err) { toast(errMsg(err), true); }
    setBusy(false);
  }

  const margin = (price: string, factor = 1) => {
    const m = pct(Number(num(price)), avg * factor);
    return m == null ? null : <span className={'small ' + (m < 10 ? 'neg' : 'muted')}>{m}% margin</span>;
  };

  const unitSelect = (value: string, onChange: (v: string) => void, which: 'base' | number, disabled = false, id?: string) => (
    <select id={id} value={value} disabled={disabled} onChange={(e) => (e.target.value === '+' ? setNewUnit({ for: which, name: '', symbol: '' }) : onChange(e.target.value))}>
      {which !== 'base' && <option value="">Choose…</option>}
      {d.units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.symbol})</option>)}
      <option value="+">+ New unit…</option>
    </select>
  );

  return (
    <Sheet title={product ? product.name : 'Add product'} onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        <div className="cust">
          <div className="field"><label htmlFor="pn">Name</label><input id="pn" required autoFocus={!product} value={f.name} placeholder="Cement 50kg" onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="ps">Code (blank to make one)</label><input id="ps" value={f.sku} autoCapitalize="characters" onChange={(e) => setF({ ...f, sku: e.target.value })} /></div>
        </div>
        <div className="cust">
          <div className="field"><label htmlFor="pc">Category</label>
            <select id="pc" value={f.category_id} onChange={(e) => setF({ ...f, category_id: e.target.value })}>
              <option value="">None</option>
              {d.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value="new">+ New category…</option>
            </select>
            {f.category_id === 'new' && <input aria-label="New category name" required placeholder="e.g. Plumbing" value={f.category_name} onChange={(e) => setF({ ...f, category_name: e.target.value })} />}
          </div>
          <div className="field"><label htmlFor="pr">Warn me when stock falls to ({sym})</label>
            <input id="pr" inputMode="decimal" value={f.reorder_level} placeholder="0 = never" onChange={(e) => setF({ ...f, reorder_level: e.target.value })} /></div>
        </div>

        <div className="paper pad stack">
          <h3>Selling and pricing at {branch?.name}</h3>
          <div className="unit-grid">
            <div className="field"><label htmlFor="pb">Stock is counted in</label>
              {unitSelect(f.base_unit_id, (v) => setF({ ...f, base_unit_id: v }), 'base', hasStock, 'pb')}
              {hasStock && <span className="muted small">Fixed: stock is already counted in {sym}.</span>}
            </div>
            <div className="field"><label htmlFor="pp">Price per {sym || 'unit'}</label>
              <input id="pp" inputMode="decimal" value={f.base_price} placeholder="KES" onChange={(e) => setF({ ...f, base_price: e.target.value })} />
              {margin(f.base_price)}
            </div>
            <div className="field"><label htmlFor="pbc">Barcode</label><input id="pbc" value={f.base_barcode} onChange={(e) => setF({ ...f, base_barcode: e.target.value })} /></div>
          </div>
          {newUnit?.for === 'base' && <NewUnitRow v={newUnit} set={setNewUnit} save={addUnit} />}

          {packs.map((pk, i) => (
            <div key={i} className="stack" style={{ gap: '.4rem' }}>
              <div className="unit-grid pack">
                <div className="field"><label>Also sold by the</label>{unitSelect(pk.unit_id, (v) => setPacks(packs.map((x, j) => (j === i ? { ...x, unit_id: v } : x))), i)}</div>
                <div className="field"><label>Holds ({sym})</label>
                  <input inputMode="decimal" value={pk.factor} placeholder="e.g. 25" onChange={(e) => setPacks(packs.map((x, j) => (j === i ? { ...x, factor: e.target.value } : x)))} /></div>
                <div className="field"><label>Price</label>
                  <input inputMode="decimal" value={pk.price} placeholder="KES" onChange={(e) => setPacks(packs.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
                  {margin(pk.price, Number(pk.factor) || 1)}</div>
                <button type="button" className="ghost" aria-label="Remove this unit" onClick={() => setPacks(packs.filter((_, j) => j !== i))}><Icon name="trash" size={20} /></button>
              </div>
              {newUnit?.for === i && <NewUnitRow v={newUnit} set={setNewUnit} save={addUnit} />}
            </div>
          ))}
          <button type="button" className="link" style={{ justifySelf: 'start' }} onClick={() => setPacks([...packs, { unit_id: '', factor: '', price: '', barcode: '' }])}>
            + Also sell by the box, bundle, roll…</button>
          <p className="muted small">A unit with no price isn’t offered at the till.</p>
        </div>

        {!hasStock && (
          <div className="paper pad stack">
            <h3>Stock you already have</h3>
            <p className="muted small">Only for setting up. New deliveries go through Stock → Receive, so their cost is recorded.</p>
            <div className="unit-grid">
              <div className="field"><label htmlFor="ol">Where</label>
                <select id="ol" value={opening.location_id} onChange={(e) => setOpening({ ...opening, location_id: e.target.value })}>
                  {d.locations.map((l) => <option key={l.id} value={l.id}>{placeName(l)}</option>)}
                </select></div>
              <div className="field"><label htmlFor="oq">How many ({sym})</label><input id="oq" inputMode="decimal" value={opening.qty} onChange={(e) => setOpening({ ...opening, qty: e.target.value })} /></div>
              <div className="field"><label htmlFor="oc">You paid per {sym || 'unit'}</label><input id="oc" inputMode="decimal" placeholder="KES" value={opening.cost} onChange={(e) => setOpening({ ...opening, cost: e.target.value })} /></div>
            </div>
          </div>
        )}
        {hasStock && <p className="muted small">In stock here: <b>{fq(cost?.qty_on_hand)} {sym}</b>, average cost {money(cost?.avg_cost_base)} per {sym}. Use a stock count to correct the quantity.</p>}

        {product && (
          <label className="switch"><input type="checkbox" checked={!f.active} onChange={(e) => setF({ ...f, active: !e.target.checked })} />
            <span><b>Not sold any more</b><br /><span className="muted small">Hides it from the till. Its history stays.</span></span></label>
        )}
        <button className="primary big" disabled={busy}>{busy ? 'Saving…' : product ? 'Save changes' : 'Add product'}</button>
      </form>
    </Sheet>
  );
}

function NewUnitRow({ v, set, save }: { v: { for: 'base' | number; name: string; symbol: string }; set: (x: typeof v | null) => void; save: () => void }) {
  return (
    <div className="callout row">
      <input aria-label="Unit name" autoFocus placeholder="Name, e.g. Sheet" value={v.name} className="grow" onChange={(e) => set({ ...v, name: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
      <input aria-label="Short name" placeholder="Short, e.g. sht" value={v.symbol} style={{ width: '9rem' }} onChange={(e) => set({ ...v, symbol: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
      <button type="button" className="dark" onClick={save}>Add unit</button>
      <button type="button" className="ghost" onClick={() => set(null)}>Cancel</button>
    </div>
  );
}

/* ================================================================ import from Excel */
const COLS: { key: string; label: string; match: RegExp; need?: boolean }[] = [
  { key: 'name', label: 'Name', match: /^(name|product|item|description)/i, need: true },
  { key: 'sku', label: 'Code', match: /^(code|sku|item ?code|product ?code)/i },
  { key: 'category', label: 'Category', match: /^(category|group|dept|department)/i },
  { key: 'unit', label: 'Unit', match: /^(unit|uom|measure)/i, need: true },
  { key: 'price', label: 'Price', match: /^(price|selling|sell|retail)/i },
  { key: 'cost', label: 'Cost', match: /^(cost|buying|buy|purchase)/i },
  { key: 'qty', label: 'Qty in stock', match: /^(qty|quantity|stock|on ?hand|balance)/i },
  { key: 'reorder_level', label: 'Reorder at', match: /^(reorder|min)/i },
];
const TEMPLATE = 'Name,Code,Category,Unit,Price,Cost,Qty\nCement 50kg,CEM-50,Building,bag,850,720,120\nWire nails 4",,Fasteners,kg,250,190,60\nIron sheet G30 3m,,Roofing,pc,900,760,40\n';

function ImportSheet({ d, onClose, onDone }: { d: Data; onClose: () => void; onDone: () => void }) {
  const { member, branch } = useSession();
  const toast = useToast();
  const [text, setText] = useState('');
  const [loc, setLoc] = useState(d.locations.find((l) => l.kind === 'shop')?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number; errors: { row: number; name: string; error: string }[] } | null>(null);

  const table = useMemo(() => parseTable(text), [text]);
  const map = useMemo(() => {
    const head = table[0] ?? [];
    return Object.fromEntries(COLS.map((c) => [c.key, head.findIndex((h) => c.match.test(h.trim()))]));
  }, [table]);
  const missing = COLS.filter((c) => c.need && map[c.key] < 0);
  const rows = useMemo(() => table.slice(1).map((r) => Object.fromEntries(COLS.map((c) => {
    const v = map[c.key] >= 0 ? r[map[c.key]] ?? '' : '';
    return [c.key, ['price', 'cost', 'qty', 'reorder_level'].includes(c.key) ? num(v) : v];
  }))), [table, map]);

  async function run() {
    setBusy(true);
    try {
      const r = await rpc<NonNullable<typeof result>>('import_products', { p_tenant: member!.tenant_id, p_branch: branch!.id, p_location: loc, p_rows: rows });
      setResult(r);
      onDone();
    } catch (e) { toast(errMsg(e), true); }
    setBusy(false);
  }

  if (result) return (
    <Sheet title="Import finished" onClose={onClose} wide>
      <div className="paper pad stack">
        <Stamp tone="blue">IMPORTED</Stamp>
        <p><b>{result.created}</b> new product{result.created === 1 ? '' : 's'}, <b>{result.updated}</b> updated.</p>
        {result.errors.length > 0 && <>
          <p className="error-text">{result.errors.length} row{result.errors.length === 1 ? '' : 's'} not imported:</p>
          <ul className="small">{result.errors.map((e) => <li key={e.row}>Row {e.row + 1}{e.name ? ` (${e.name})` : ''}: {e.error}</li>)}</ul>
        </>}
      </div>
      <button className="primary big" style={{ marginTop: '1rem' }} onClick={onClose}>Done</button>
    </Sheet>
  );

  return (
    <Sheet title="Import a product list" onClose={onClose} wide>
      <div className="stack">
        <p>In Excel, put one product per row with these column headings: <b>Name, Unit</b>, and if you have them <b>Code, Category, Price, Cost, Qty</b>. Then copy the cells and paste them below, or save as CSV and choose the file.</p>
        <div className="row">
          <a className="btn" download="products-template.csv" href={'data:text/csv;charset=utf-8,' + encodeURIComponent(TEMPLATE)}><Icon name="download" size={20} />Example file</a>
          <label className="btn"><Icon name="upload" size={20} />Choose CSV file
            <input type="file" accept=".csv,.txt,text/csv" className="sr" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} /></label>
        </div>
        <textarea rows={6} aria-label="Paste the list here" placeholder={'Name\tUnit\tPrice\tCost\tQty\nCement 50kg\tbag\t850\t720\t120'} value={text} onChange={(e) => setText(e.target.value)} />

        {table.length > 0 && (missing.length ? (
          <p className="error-text">No {missing.map((m) => m.label).join(' or ')} column found. The first row must be the headings.</p>
        ) : <>
          <p className="small muted">Found: {COLS.filter((c) => map[c.key] >= 0).map((c) => c.label).join(', ')}. {rows.length} product{rows.length === 1 ? '' : 's'}.</p>
          <div className="paper table-wrap" style={{ maxHeight: 260, overflow: 'auto' }}>
            <table className="data">
              <thead><tr>{COLS.filter((c) => map[c.key] >= 0).map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
              <tbody>{rows.slice(0, 50).map((r, i) => <tr key={i}>{COLS.filter((c) => map[c.key] >= 0).map((c) => <td key={c.key}>{r[c.key]}</td>)}</tr>)}</tbody>
            </table>
          </div>
          {map.qty >= 0 && (
            <div className="field"><label htmlFor="il">Put the quantities in</label>
              <select id="il" value={loc} onChange={(e) => setLoc(e.target.value)}>{d.locations.map((l) => <option key={l.id} value={l.id}>{placeName(l)} at {branch?.name}</option>)}</select>
              <span className="muted small">Quantities only go in for products with no stock here yet. Products already set up just get the new price.</span>
            </div>
          )}
          <button className="primary big" disabled={busy || !rows.length} onClick={run}>{busy ? 'Importing…' : `Import ${rows.length} product${rows.length === 1 ? '' : 's'}`}</button>
        </>)}
      </div>
    </Sheet>
  );
}
