import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { can, useSession } from '../../lib/session';
import { dateTime, money, qty as fq, today } from '../../lib/format';
import { Empty, errMsg, Icon, Seg, useToast } from '../../components/ui';
import { Link } from 'react-router-dom';
import { Act, ActivityRow } from '../activity/Activity';

type Pnl = { branch_id: string; day: string; sales_count: number; revenue: number; cogs: number; gross_profit: number;
  delivery_income: number; delivery_costs: number; operating_expenses: number; stock_losses: number; net_profit: number };
type TripRow = { trip_id: string; trip_no: string; status: string; reg_no: string; driver: string | null; drops: number;
  delivery_fees: number; trip_costs: number; exceptions: number; missing_value: number; planned_for: string };
type Exc = { id: string; kind: string; qty_base: number | null; value: number | null; notes: string | null; created_at: string; trips: { trip_no: string } | null };
type Margin = { product: string; revenue: number; gross_profit: number; margin_pct: number | null };
type Reorder = { product: string; branch: string; qty_on_hand: number; reorder_level: number };

const KIND: Record<string, string> = { short_loaded: 'Loaded short', short_delivered: 'Delivered short', damaged: 'Damaged',
  rejected: 'Customer rejected', missing_on_return: 'Missing after trip', no_otp: 'Delivered without code', other: 'Other' };
const KEYS = ['sales_count', 'revenue', 'cogs', 'gross_profit', 'delivery_income', 'delivery_costs', 'operating_expenses', 'stock_losses', 'net_profit'] as const;
const dayKey = (offset: number) => new Date(Date.now() - offset * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
const shortDay = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-KE', { day: 'numeric', month: 'short' });

function total(rows: Pnl[]) {
  const t = Object.fromEntries(KEYS.map((k) => [k, 0])) as Record<(typeof KEYS)[number], number>;
  rows.forEach((r) => KEYS.forEach((k) => { t[k] += Number(r[k]); }));
  return t;
}

export function Dashboard() {
  const { member, branches } = useSession();
  const toast = useToast();
  const [scope, setScope] = useState('all');
  const [period, setPeriod] = useState<string>('today');
  const [pnl, setPnl] = useState<Pnl[]>([]);
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [exc, setExc] = useState<Exc[]>([]);
  const [margins, setMargins] = useState<Margin[]>([]);
  const [reorder, setReorder] = useState<Reorder[]>([]);
  const [loading, setLoading] = useState(true);
  const [acts, setActs] = useState<Act[]>([]);

  async function load() {
    if (!member) return;
    const t = member.tenant_id;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const scoped = (q: any) => (scope === 'all' ? q : q.eq('branch_id', scope));
    const [p, tr, e, m, r, a] = await Promise.all([
      scoped(supabase.from('v_daily_pnl').select('*').eq('tenant_id', t).gte('day', dayKey(29))),
      scoped(supabase.from('v_trip_summary').select('*').eq('tenant_id', t)).order('planned_for', { ascending: false }).limit(12),
      scoped(supabase.from('delivery_exceptions').select('id, kind, qty_base, value, notes, created_at, trips(trip_no)').eq('tenant_id', t).is('resolved_at', null))
        .order('created_at', { ascending: false }).limit(30),
      scoped(supabase.from('v_product_margins_30d').select('product, revenue, gross_profit, margin_pct').eq('tenant_id', t)),
      scoped(supabase.from('v_reorder').select('product, branch, qty_on_hand, reorder_level').eq('tenant_id', t)),
      can(member, 'manager') ? scoped(supabase.from('v_activity').select('*').eq('tenant_id', t)).order('at', { ascending: false }).limit(6) : { data: [] },
    ]);
    setPnl((p.data ?? []) as Pnl[]);
    setTrips((tr.data ?? []) as TripRow[]);
    setExc((e.data ?? []) as unknown as Exc[]);
    setMargins((m.data ?? []) as Margin[]);
    setReorder((r.data ?? []) as Reorder[]);
    setActs((a.data ?? []) as Act[]);
    setLoading(false);
  }
  useEffect(() => { void load(); }, [member?.tenant_id, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  // one row per day (all branches added together), oldest → newest, 30 days
  const days = useMemo(() => Array.from({ length: 30 }, (_, i) => {
    const d = dayKey(29 - i);
    return { day: d, ...total(pnl.filter((r) => r.day === d)) };
  }), [pnl]);

  const picked = period === 'today' ? days.slice(-1) : period === '7' ? days.slice(-7) : period === '30' ? days : days.filter((d) => d.day === period);
  const t = total(picked as unknown as Pnl[]);
  const label = period === 'today' ? 'today' : period === '7' ? 'in the last 7 days' : period === '30' ? 'in the last 30 days'
    : `on ${shortDay(period)}`;
  const margin = t.revenue ? Math.round((t.gross_profit / t.revenue) * 100) : 0;

  async function resolve(x: Exc, note: string) {
    const { error } = await supabase.from('delivery_exceptions')
      .update({ resolved_at: new Date().toISOString(), resolution: note || 'Checked', resolved_by: (await supabase.auth.getUser()).data.user?.id })
      .eq('id', x.id);
    if (error) return toast(errMsg(error.message), true);
    setExc((l) => l.filter((e) => e.id !== x.id));
    toast(<><b>{KIND[x.kind]}</b> marked resolved</>);
  }

  const best = [...margins].sort((a, b) => Number(b.gross_profit) - Number(a.gross_profit)).slice(0, 6);
  const worst = [...margins].filter((m) => m.margin_pct != null).sort((a, b) => Number(a.margin_pct) - Number(b.margin_pct)).slice(0, 4);
  const bestMax = Math.max(1, ...best.map((m) => Number(m.gross_profit)));

  return (
    <div className="stack dash">
      <div className="page-head">
        <div className="row">
          <Seg label="Period" value={['today', '7', '30'].includes(period) ? period : ''} onChange={setPeriod}
            options={[['today', 'Today'], ['7', '7 days'], ['30', '30 days']]} />
          {!['today', '7', '30'].includes(period) && <span className="pill blue">{shortDay(period)} <button className="link" onClick={() => setPeriod('today')}>clear</button></span>}
        </div>
        <div className="row">
          {branches.length > 1 && (
            <select aria-label="Branch" value={scope} onChange={(e) => setScope(e.target.value)} style={{ width: 'auto' }}>
              <option value="all">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <button className="ghost" onClick={() => void load()} aria-label="Refresh"><Icon name="refresh" size={20} /></button>
        </div>
      </div>

      <section className="hero panel">
        <div className="hero-figure">
          <p className="muted">Net profit {label}</p>
          <div className={'hero-num money' + (t.net_profit < 0 ? ' neg' : '')}>{loading ? '…' : money(t.net_profit)}</div>
          <p className="hero-sub">
            From <b className="money">{money(t.revenue)}</b> of sales in {t.sales_count} sale{t.sales_count === 1 ? '' : 's'}.
            You keep <b className="money">{margin}%</b> after the cost of the goods.
          </p>
        </div>
        <Waterfall t={t} />
      </section>

      <section className="panel pad">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: '.6rem' }}>
          <h2>Last 30 days</h2>
          <span className="muted small">Tap a day to see how it was made</span>
        </div>
        <Trend days={days} selected={period} onPick={(d) => { setPeriod(d); document.querySelector('.hero')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} />
      </section>

      {can(member, 'manager') && (
        <section className="panel pad">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: '.4rem' }}>
            <h2>Latest activity</h2>
            <Link to="/activity" className="link">See all</Link>
          </div>
          {acts.length ? acts.map((x, i) => <ActivityRow key={x.kind + x.at + i} a={x} branch={branches.length > 1 ? branches.find((b) => b.id === x.branch_id)?.name : undefined} />)
            : <Empty icon="pulse" title="Nothing yet">What your team does shows up here.</Empty>}
        </section>
      )}

      <div className="dash-grid">
        <section className="panel pad">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>Needs a look</h2>
            {exc.length > 0 && <span className="pill red">{exc.length} open</span>}
          </div>
          <div className="dockets">
            {exc.map((x) => <Docket key={x.id} x={x} canResolve={can(member, 'manager')} onResolve={resolve} />)}
          </div>
          {!exc.length && <Empty icon="check" title="Nothing waiting">Short loads, rejected goods and missing stock from trips show up here.</Empty>}
        </section>

        <section className="panel pad">
          <h2>What makes money</h2>
          <p className="muted small" style={{ margin: '.2rem 0 .8rem' }}>Gross profit by product, last 30 days</p>
          <div className="bars">
            {best.map((m) => (
              <div key={m.product} className="bar-row">
                <span className="bar-label">{m.product}</span>
                <span className="bar-track"><span className="bar-fill" style={{ width: `${(Number(m.gross_profit) / bestMax) * 100}%` }} /></span>
                <span className="money">{money(m.gross_profit)}</span>
              </div>
            ))}
          </div>
          {!best.length && <Empty icon="chart" title="No sales yet" />}
          {worst.length > 0 && <>
            <h3 style={{ marginTop: '1.2rem' }}>Thinnest margins</h3>
            {worst.map((m) => (
              <div key={m.product} className="line-row"><span>{m.product}</span>
                <span className={'money' + (Number(m.margin_pct) < 8 ? ' neg' : '')}>{m.margin_pct}%</span></div>
            ))}
          </>}
        </section>
      </div>

      <div className="dash-grid">
        <section className="panel pad">
          <h2>Trips</h2>
          {trips.length ? (
            <div className="table-wrap" style={{ marginTop: '.6rem' }}>
              <table className="data">
                <thead><tr><th>Trip</th><th>Lorry and driver</th><th className="num">Drops</th><th className="num">Fees</th><th className="num">Costs</th><th className="num">Missing</th></tr></thead>
                <tbody>{trips.map((r) => (
                  <tr key={r.trip_id}>
                    <td><b>{r.trip_no}</b><div><TripStatus s={r.status} /></div></td>
                    <td>{r.reg_no}<div className="muted small">{r.driver}</div></td>
                    <td className="num">{r.drops}</td>
                    <td className="num">{money(r.delivery_fees)}</td>
                    <td className="num">{money(r.trip_costs)}</td>
                    <td className={'num' + (Number(r.missing_value) > 0 ? ' neg' : '')}>{Number(r.missing_value) > 0 ? money(r.missing_value) : '—'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <Empty icon="truck" title="No trips yet" />}
        </section>

        <section className="panel pad">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>Running low</h2>
            {reorder.length > 0 && <span className="pill yellow">{reorder.length}</span>}
          </div>
          <div style={{ marginTop: '.6rem' }}>
            {reorder.map((r) => (
              <div key={r.product + r.branch} className="line-row">
                <span>{r.product} {branches.length > 1 && <span className="muted small">{r.branch}</span>}</span>
                <span className="money"><span className="neg">{fq(r.qty_on_hand)}</span> <span className="muted">of {fq(r.reorder_level)}</span></span>
              </div>
            ))}
          </div>
          {!reorder.length && <Empty icon="box" title="Stock is fine">Products below their reorder level appear here.</Empty>}
        </section>
      </div>
    </div>
  );
}

/* Sales on top, each deduction steps down, net at the bottom */
function Waterfall({ t }: { t: ReturnType<typeof total> }) {
  const steps = [
    { k: 'Sales', v: t.revenue, kind: 'base' },
    { k: 'Cost of goods', v: -t.cogs, kind: 'down' },
    { k: 'Delivery fees', v: t.delivery_income, kind: 'up' },
    { k: 'Fuel and delivery costs', v: -t.delivery_costs, kind: 'down' },
    { k: 'Other expenses', v: -t.operating_expenses, kind: 'down' },
    { k: 'Stock lost or damaged', v: -t.stock_losses, kind: 'down' },
  ];
  const top = Math.max(1, t.revenue + t.delivery_income);
  let run = 0;
  const rows = steps.map((s) => {
    const from = s.kind === 'base' ? 0 : run;
    run = s.kind === 'base' ? s.v : run + s.v;
    const a = Math.min(from, run), b = Math.max(from, run);
    return { ...s, left: (Math.max(0, a) / top) * 100, width: (Math.abs(b - a) / top) * 100 };
  });
  const net = t.net_profit;
  return (
    <div className="waterfall" aria-label="How sales become profit">
      {rows.map((r) => (
        <div key={r.k} className={'wf-row ' + r.kind}>
          <span className="wf-label">{r.k}</span>
          <span className="wf-track"><span className="wf-bar" style={{ left: `${r.left}%`, width: `${Math.max(r.width, r.v ? .6 : 0)}%` }} /></span>
          <span className="money wf-val">{r.kind === 'base' ? '' : r.v > 0 ? '+' : r.v < 0 ? '−' : ''}{money(Math.abs(r.v))}</span>
        </div>
      ))}
      <div className={'wf-row net' + (net < 0 ? ' loss' : '')}>
        <span className="wf-label"><b>Net profit</b></span>
        <span className="wf-track"><span className="wf-bar" style={{ left: 0, width: `${Math.min(100, (Math.abs(net) / top) * 100)}%` }} /></span>
        <span className={'money wf-val' + (net < 0 ? ' neg' : '')}><b>{money(net)}</b></span>
      </div>
    </div>
  );
}

function Trend({ days, selected, onPick }: { days: { day: string; net_profit: number; revenue: number }[]; selected: string; onPick: (d: string) => void }) {
  const max = Math.max(1, ...days.map((d) => Math.abs(d.net_profit)));
  const hasNeg = days.some((d) => d.net_profit < 0);
  const [hover, setHover] = useState<number | null>(null);
  const on = (d: string, i: number) => d === selected || (selected === 'today' && i === days.length - 1) || (selected === '7' && i >= days.length - 7);
  const shown = hover ?? days.findIndex((d) => d.day === selected);
  const info = shown >= 0 ? days[shown] : days[days.length - 1];
  return (
    <div>
      <p className="trend-read">
        <b>{info.day === today() ? 'Today' : shortDay(info.day)}</b>{' '}
        <span className={'money' + (info.net_profit < 0 ? ' neg' : '')}>{money(info.net_profit)}</span>
        <span className="muted"> profit on {money(info.revenue)} sales</span>
      </p>
      <div className={'trend' + (hasNeg ? ' has-neg' : '')} onMouseLeave={() => setHover(null)}>
        {days.map((d, i) => (
          <button key={d.day} type="button" className={'col' + (on(d.day, i) ? ' on' : '') + (d.net_profit < 0 ? ' loss' : '')}
            aria-label={`${shortDay(d.day)}: ${money(d.net_profit)} profit`} aria-pressed={d.day === selected}
            onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onClick={() => onPick(d.day)}>
            <span style={{ height: `${(Math.abs(d.net_profit) / max) * 100}%` }} />
          </button>
        ))}
      </div>
      <div className="trend-axis muted small"><span>{shortDay(days[0].day)}</span><span>Today</span></div>
    </div>
  );
}

function Docket({ x, canResolve, onResolve }: { x: Exc; canResolve: boolean; onResolve: (x: Exc, note: string) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  return (
    <article className="docket paper">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className={'pill ' + (x.kind === 'missing_on_return' || x.kind === 'no_otp' ? 'red' : 'yellow')}>{KIND[x.kind] ?? x.kind}</span>
        <span className="muted small">{x.trips?.trip_no}, {dateTime(x.created_at)}</span>
      </div>
      <p style={{ marginTop: '.4rem' }}>
        {x.qty_base != null && <b>{fq(x.qty_base)} unit{Number(x.qty_base) === 1 ? '' : 's'}</b>}{x.value != null && <> worth <b className="money neg">{money(x.value)}</b></>}
        {x.notes && <span className="muted"> {x.qty_base != null ? '— ' : ''}{x.notes}</span>}
      </p>
      {canResolve && (open
        ? <div className="row" style={{ marginTop: '.6rem' }}>
            <input className="grow" autoFocus placeholder="What was done? e.g. deducted from driver" value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="dark" onClick={() => onResolve(x, note)}>Mark resolved</button>
          </div>
        : <button className="link" style={{ marginTop: '.5rem' }} onClick={() => setOpen(true)}>Resolve</button>)}
    </article>
  );
}

export function TripStatus({ s }: { s: string }) {
  const m: Record<string, [string, string]> = { planned: ['Planned', ''], loading: ['Loading', 'yellow'], in_transit: ['On the road', 'blue'], closed: ['Back', 'green'], cancelled: ['Cancelled', 'red'] };
  const [t, c] = m[s] ?? [s, ''];
  return <span className={'pill ' + c}>{t}</span>;
}
