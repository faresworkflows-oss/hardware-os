import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { can, useSession } from '../../lib/session';
import { dateTime, money, qty as fq } from '../../lib/format';
import { Catalog, loadCatalog, placeName } from '../../lib/catalog';
import { Empty, errMsg, Icon, Seg, useToast } from '../../components/ui';
import { Receive } from './Receive';
import { Count } from './Count';
import { Move, WriteOff } from './Move';

type Tab = 'onhand' | 'receive' | 'count' | 'move' | 'writeoff';

export function Stock() {
  const { member, branch } = useSession();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>(() => (sessionStorage.getItem('stock-tab') as Tab) || 'onhand');
  const [cat, setCat] = useState<Catalog | null>(null);
  const isManager = can(member, 'manager');

  const load = async () => {
    if (!member || !branch) return;
    try { setCat(await loadCatalog(member.tenant_id, branch.id)); } catch (e) { toast(errMsg(e), true); }
  };
  useEffect(() => { void load(); }, [member?.tenant_id, branch?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { sessionStorage.setItem('stock-tab', tab); }, [tab]);

  const tabs: [Tab, string][] = [['onhand', 'On hand'], ['receive', 'Receive'], ['count', 'Count'], ['move', 'Move']];
  if (isManager) tabs.push(['writeoff', 'Write off']);

  return (
    <div>
      <div className="page-head">
        <div><h1>Stock</h1><p>{branch?.name}</p></div>
        <div className="tabs-scroll"><Seg label="Stock task" value={tab} options={tabs} onChange={setTab} /></div>
      </div>
      {!cat ? <p className="muted">Loading…</p>
        : !cat.products.length && tab !== 'onhand' ? <Empty icon="tag" title="No products yet">A manager adds products first, under Products.</Empty>
        : tab === 'onhand' ? <OnHand cat={cat} />
        : tab === 'receive' ? <Receive cat={cat} />
        : tab === 'count' ? <Count cat={cat} />
        : tab === 'move' ? <Move cat={cat} />
        : <WriteOff cat={cat} />}
    </div>
  );
}

/* ================================================================ what's where */
type Row = { product_id: string; location_id: string; qty: number; stock_value: number };
type Mv = { id: number; product_id: string; location_id: string; qty_base: number; movement_type: string; reason: string | null; occurred_at: string };
const MV: Record<string, string> = { opening: 'Opening stock', purchase_receipt: 'Received', sale: 'Sold', sale_return: 'Sale voided', transfer_out: 'Moved out',
  transfer_in: 'Moved in', load: 'Loaded', deliver: 'Delivered', unload_return: 'Back from trip', adjustment: 'Adjusted', stocktake: 'Count correction', damage: 'Written off' };

function OnHand({ cat }: { cat: Catalog }) {
  const { member, branch } = useSession();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [moves, setMoves] = useState<Mv[]>([]);
  const [vehicles, setVehicles] = useState<{ id: string; name: string }[]>([]);
  const [q, setQ] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const seeValue = can(member, 'manager', 'accountant');

  useEffect(() => {
    if (!branch) return;
    void (async () => {
      const [s, m, v] = await Promise.all([
        supabase.from('v_location_stock').select('product_id, location_id, qty, stock_value').eq('branch_id', branch.id),
        supabase.from('stock_movements').select('id, product_id, location_id, qty_base, movement_type, reason, occurred_at').eq('branch_id', branch.id)
          .order('id', { ascending: false }).limit(40),
        supabase.from('locations').select('id, name').eq('branch_id', branch.id).eq('kind', 'vehicle'),
      ]);
      setRows((s.data ?? []) as Row[]);
      setMoves((m.data ?? []) as Mv[]);
      setVehicles(v.data ?? []);
    })();
  }, [branch?.id]);

  const places = cat.locations;
  const onTrucks = (pid: string) => (rows ?? []).filter((r) => r.product_id === pid && !places.some((l) => l.id === r.location_id)).reduce((a, r) => a + Number(r.qty), 0);
  const at = (pid: string, lid: string) => Number((rows ?? []).find((r) => r.product_id === pid && r.location_id === lid)?.qty ?? 0);
  const total = (pid: string) => (rows ?? []).filter((r) => r.product_id === pid).reduce((a, r) => a + Number(r.qty), 0);
  const value = (pid: string) => (rows ?? []).filter((r) => r.product_id === pid).reduce((a, r) => a + Number(r.stock_value), 0);
  const isLow = (p: Catalog['products'][number]) => p.reorder_level > 0 && total(p.id) <= p.reorder_level;
  const anyTrucks = (rows ?? []).some((r) => Number(r.qty) !== 0 && !places.some((l) => l.id === r.location_id));

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return cat.products.filter((p) => (!s || (p.name + ' ' + p.sku).toLowerCase().includes(s)) && (!onlyLow || isLow(p)));
  }, [cat, q, onlyLow, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const lowN = cat.products.filter(isLow).length;
  const grand = cat.products.reduce((a, p) => a + value(p.id), 0);
  const pname = (id: string) => cat.products.find((p) => p.id === id);
  const lname = (id: string) => { const l = places.find((x) => x.id === id); return l ? placeName(l) : vehicles.find((v) => v.id === id)?.name ?? ''; };

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="row">
          <div className="search staff-search" style={{ minWidth: 'min(100%, 320px)' }}><Icon name="search" />
            <input type="search" placeholder="Find a product" aria-label="Find a product" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {lowN > 0 && <div className="chips"><button type="button" aria-pressed={onlyLow} onClick={() => setOnlyLow(!onlyLow)}>Running low <span className="chip-n">{lowN}</span></button></div>}
        </div>
        {seeValue && rows && <p>Stock value <span className="money" style={{ fontSize: 26, fontWeight: 700 }}>{money(grand)}</span></p>}
      </div>

      <div className="paper table-wrap">
        <table className="data">
          <thead><tr><th>Product</th>{places.map((l) => <th key={l.id} className="num">{placeName(l)}</th>)}{anyTrucks && <th className="num">On lorries</th>}
            <th className="num">Total</th>{seeValue && <th className="num hide-sm">Value</th>}</tr></thead>
          <tbody>
            {list.map((p) => {
              const sym = cat.baseSymbol(p);
              return (
                <tr key={p.id}>
                  <td><b className="wrap">{p.name}</b>{isLow(p) && <> <span className="pill red">Low</span></>}<br /><span className="muted small">{p.sku}</span></td>
                  {places.map((l) => <td key={l.id} className={'num' + (at(p.id, l.id) < 0 ? ' neg' : '')}>{fq(at(p.id, l.id))}</td>)}
                  {anyTrucks && <td className="num muted">{fq(onTrucks(p.id))}</td>}
                  <td className={'num' + (isLow(p) ? ' neg' : '')}><b>{fq(total(p.id))}</b> <small className="muted">{sym}</small></td>
                  {seeValue && <td className="num hide-sm">{money(value(p.id))}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows && <p className="muted pad">Loading stock…</p>}
        {rows && !list.length && <p className="muted pad">Nothing here.</p>}
      </div>

      {moves.length > 0 && (
        <div className="paper pad">
          <h3 style={{ marginBottom: '.5rem' }}>Latest stock movements</h3>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>When</th><th>What</th><th>Product</th><th className="hide-sm">Where</th><th className="num">Qty</th></tr></thead>
              <tbody>{moves.map((m) => {
                const p = pname(m.product_id);
                return (
                  <tr key={m.id}>
                    <td className="muted small">{dateTime(m.occurred_at)}</td>
                    <td>{MV[m.movement_type] ?? m.movement_type}{m.reason && m.movement_type !== 'opening' && <><br /><span className="muted small">{m.reason}</span></>}</td>
                    <td>{p?.name ?? '—'}</td>
                    <td className="hide-sm muted">{lname(m.location_id)}</td>
                    <td className={'num' + (Number(m.qty_base) < 0 ? ' neg' : ' gain')}>{Number(m.qty_base) > 0 ? '+' : ''}{fq(m.qty_base)} <small className="muted">{p ? cat.baseSymbol(p) : ''}</small></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
