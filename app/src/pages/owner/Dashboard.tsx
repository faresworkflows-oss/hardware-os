import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { dateTime, money, qty as fq, today } from '../../lib/format';

type Pnl = { branch_id: string; branch: string; day: string; sales_count: number; revenue: number; cogs: number; gross_profit: number;
  delivery_income: number; delivery_costs: number; operating_expenses: number; stock_losses: number; net_profit: number };
type TripRow = { trip_id: string; trip_no: string; status: string; reg_no: string; driver: string; drops: number;
  delivery_fees: number; trip_costs: number; exceptions: number; missing_value: number; departed_at: string | null };
type Exc = { id: string; kind: string; qty_base: number | null; value: number | null; notes: string | null; created_at: string; trips: { trip_no: string } };
type Margin = { product: string; revenue: number; gross_profit: number; margin_pct: number | null };
type Reorder = { product: string; branch: string; qty_on_hand: number; reorder_level: number };

const KIND: Record<string, string> = { short_loaded: 'Loaded short', short_delivered: 'Delivered short', damaged: 'Damaged',
  rejected: 'Rejected', missing_on_return: 'Missing after trip', no_otp: 'Delivered without code', other: 'Other' };

export function Dashboard() {
  const { member, branches } = useSession();
  const [scope, setScope] = useState<string>('all');
  const [pnl, setPnl] = useState<Pnl[]>([]);
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [exc, setExc] = useState<Exc[]>([]);
  const [margins, setMargins] = useState<Margin[]>([]);
  const [reorder, setReorder] = useState<Reorder[]>([]);

  useEffect(() => {
    if (!member) return;
    const from = new Date(Date.now() - 29 * 86400_000).toLocaleDateString('en-CA');
    const b = <T,>(q: T) => (scope === 'all' ? q : (q as unknown as { eq: (c: string, v: string) => T }).eq('branch_id', scope));
    void Promise.all([
      b(supabase.from('v_daily_pnl').select('*').eq('tenant_id', member.tenant_id).gte('day', from).order('day', { ascending: false })),
      b(supabase.from('v_trip_summary').select('*').eq('tenant_id', member.tenant_id).order('planned_for', { ascending: false }).limit(15)),
      b(supabase.from('delivery_exceptions').select('id, kind, qty_base, value, notes, created_at, trips(trip_no)')
        .eq('tenant_id', member.tenant_id).is('resolved_at', null).order('created_at', { ascending: false }).limit(30)),
      b(supabase.from('v_product_margins_30d').select('product, revenue, gross_profit, margin_pct').eq('tenant_id', member.tenant_id)),
      b(supabase.from('v_reorder').select('product, branch, qty_on_hand, reorder_level').eq('tenant_id', member.tenant_id)),
    ]).then(([p, t, e, m, r]) => {
      setPnl((p.data ?? []) as Pnl[]);
      setTrips((t.data ?? []) as TripRow[]);
      setExc((e.data ?? []) as unknown as Exc[]);
      setMargins(((m.data ?? []) as Margin[]).sort((a, b) => Number(b.gross_profit) - Number(a.gross_profit)));
      setReorder((r.data ?? []) as Reorder[]);
    });
  }, [member?.tenant_id, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  const sum = (rows: Pnl[], k: keyof Pnl) => rows.reduce((s, r) => s + Number(r[k]), 0);
  const todays = pnl.filter((r) => r.day === today());
  const days7 = pnl.filter((r) => r.day >= new Date(Date.now() - 6 * 86400_000).toLocaleDateString('en-CA'));
  const tile = (label: string, rows: Pnl[]) => (
    <div className="tile">
      <span className="muted">{label}</span>
      <b className={sum(rows, 'net_profit') < 0 ? 'neg' : ''}>{money(sum(rows, 'net_profit'))}</b>
      <small>net profit · {money(sum(rows, 'revenue'))} sales · {sum(rows, 'revenue') ? Math.round(sum(rows, 'gross_profit') / sum(rows, 'revenue') * 100) : 0}% margin</small>
    </div>
  );

  // collapse to one row per day across branches
  const byDay = Object.values(pnl.reduce<Record<string, Pnl>>((acc, r) => {
    const a = acc[r.day] ?? { ...r, sales_count: 0, revenue: 0, cogs: 0, gross_profit: 0, delivery_income: 0, delivery_costs: 0, operating_expenses: 0, stock_losses: 0, net_profit: 0 };
    (['sales_count', 'revenue', 'cogs', 'gross_profit', 'delivery_income', 'delivery_costs', 'operating_expenses', 'stock_losses', 'net_profit'] as const)
      .forEach((k) => { (a[k] as number) = Number(a[k]) + Number(r[k]); });
    acc[r.day] = a; return acc;
  }, {}));

  return (
    <div className="stack">
      {branches.length > 1 && (
        <select value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">All branches</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      )}
      <div className="tiles">{tile('Today', todays)}{tile('Last 7 days', days7)}{tile('Last 30 days', pnl)}</div>

      <section className="card">
        <h2>Profit by day</h2>
        <div className="scroll"><table className="data">
          <thead><tr><th>Day</th><th>Sales</th><th>Cost of goods</th><th>Gross</th><th>Delivery ±</th><th>Expenses</th><th>Stock losses</th><th>Net</th></tr></thead>
          <tbody>{byDay.map((r) => (
            <tr key={r.day}><td>{r.day}</td><td className="num">{money(r.revenue)}</td><td className="num">{money(r.cogs)}</td>
              <td className="num">{money(r.gross_profit)}</td><td className="num">{money(Number(r.delivery_income) - Number(r.delivery_costs))}</td>
              <td className="num">{money(r.operating_expenses)}</td><td className="num">{money(r.stock_losses)}</td>
              <td className={'num ' + (Number(r.net_profit) < 0 ? 'neg' : '')}><b>{money(r.net_profit)}</b></td></tr>
          ))}</tbody>
        </table></div>
        {!byDay.length && <p className="muted">No sales yet.</p>}
      </section>

      <section className="card">
        <h2>Needs attention ({exc.length})</h2>
        {exc.map((x) => (
          <div key={x.id} className="row line">
            <span className="tag warn">{KIND[x.kind] ?? x.kind}</span>
            <span className="grow">{x.trips?.trip_no} {x.qty_base != null && `· ${fq(x.qty_base)} units`} {x.value != null && `· ${money(x.value)}`} {x.notes && `· ${x.notes}`}</span>
            <small className="muted">{dateTime(x.created_at)}</small>
          </div>
        ))}
        {!exc.length && <p className="muted">Nothing open.</p>}
      </section>

      <section className="card">
        <h2>Trips</h2>
        <div className="scroll"><table className="data">
          <thead><tr><th>Trip</th><th>Lorry</th><th>Driver</th><th>Drops</th><th>Fees</th><th>Costs</th><th>Issues</th><th>Missing</th></tr></thead>
          <tbody>{trips.map((t) => (
            <tr key={t.trip_id}><td>{t.trip_no} <small className="muted">{t.status}</small></td><td>{t.reg_no}</td><td>{t.driver}</td>
              <td className="num">{t.drops}</td><td className="num">{money(t.delivery_fees)}</td><td className="num">{money(t.trip_costs)}</td>
              <td className="num">{t.exceptions}</td><td className={'num ' + (Number(t.missing_value) > 0 ? 'neg' : '')}>{money(t.missing_value)}</td></tr>
          ))}</tbody>
        </table></div>
      </section>

      <div className="two">
        <section className="card">
          <h2>Best earners (30 days)</h2>
          {margins.slice(0, 8).map((m) => <div key={m.product} className="rline"><span>{m.product}</span><span>{money(m.gross_profit)} · {m.margin_pct ?? 0}%</span></div>)}
          <h3>Lowest margins</h3>
          {[...margins].filter((m) => m.margin_pct != null).sort((a, b) => Number(a.margin_pct) - Number(b.margin_pct)).slice(0, 5)
            .map((m) => <div key={m.product} className="rline"><span>{m.product}</span><span className={Number(m.margin_pct) < 5 ? 'neg' : ''}>{m.margin_pct}%</span></div>)}
        </section>
        <section className="card">
          <h2>Reorder ({reorder.length})</h2>
          {reorder.map((r) => <div key={r.product + r.branch} className="rline"><span>{r.product} <small className="muted">{r.branch}</small></span><span>{fq(r.qty_on_hand)} / {fq(r.reorder_level)}</span></div>)}
          {!reorder.length && <p className="muted">Stock levels fine.</p>}
        </section>
      </div>
    </div>
  );
}
