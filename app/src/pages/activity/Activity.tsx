import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useSession } from '../../lib/session';
import { money, qty as fq, today } from '../../lib/format';
import { Empty, Icon, IconName, Seg, Sheet } from '../../components/ui';

export type Act = { at: string; grp: string; kind: string; actor_id: string | null; actor: string | null; title: string;
  detail: string | null; amount: number | null; alert: boolean; ref_id: string | null; branch_id: string };

const GROUPS: [string, string, IconName][] = [
  ['sales', 'Sales', 'till'], ['till', 'Tills', 'cash'], ['stock', 'Stock', 'box'], ['expenses', 'Expenses', 'receipt'], ['deliveries', 'Deliveries', 'truck'],
];
const ICON = Object.fromEntries(GROUPS.map(([g, , i]) => [g, i])) as Record<string, IconName>;
const time = (s: string) => new Date(s).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' });
const hour = (s: string) => new Date(s).toLocaleTimeString('en-KE', { hour: 'numeric', hour12: true, timeZone: 'Africa/Nairobi' });
const dayStart = (d: string) => new Date(d + 'T00:00:00+03:00').toISOString();
const shiftDay = (d: string, n: number) => new Date(new Date(d + 'T12:00:00+03:00').getTime() + n * 86400_000).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });

/** One line of the feed. Used here and on the Profit page. */
export function ActivityRow({ a, branch, onOpen }: { a: Act; branch?: string; onOpen?: (a: Act) => void }) {
  const tap = onOpen && a.kind === 'sale' && a.ref_id;
  const body = (
    <>
      <span className="act-time">{time(a.at)}</span>
      <span className={'act-icon' + (a.alert ? ' alert' : '')}><Icon name={a.alert ? 'alert' : ICON[a.grp] ?? 'box'} size={20} /></span>
      <span className="act-main">
        <b>{a.title}</b>
        <span className="muted small">{[a.actor ?? 'Someone', branch, a.detail].filter(Boolean).join(' · ')}</span>
      </span>
      {a.amount != null && <span className={'money act-amt' + (a.alert ? ' neg' : '')}>{money(a.amount)}</span>}
    </>
  );
  return tap
    ? <button type="button" className={'act-row' + (a.alert ? ' alert' : '')} onClick={() => onOpen!(a)}>{body}</button>
    : <div className={'act-row' + (a.alert ? ' alert' : '')}>{body}</div>;
}

export function Activity() {
  const { member, branches } = useSession();
  const [day, setDay] = useState(today());
  const [scope, setScope] = useState('all');
  const [grp, setGrp] = useState('');
  const [who, setWho] = useState('');
  const [rows, setRows] = useState<Act[]>([]);
  const [loading, setLoading] = useState(true);
  const [sale, setSale] = useState<Act | null>(null);

  async function load() {
    if (!member) return;
    let q = supabase.from('v_activity').select('*').eq('tenant_id', member.tenant_id)
      .gte('at', dayStart(day)).lt('at', dayStart(shiftDay(day, 1)));
    if (scope !== 'all') q = q.eq('branch_id', scope);
    const { data } = await q.order('at', { ascending: false }).limit(300);
    setRows((data ?? []) as Act[]);
    setLoading(false);
  }
  useEffect(() => {
    setLoading(true);
    void load();
    if (day !== today()) return;          // only today keeps changing
    const t = setInterval(() => void load(), 30_000);
    const vis = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [member?.tenant_id, day, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  const people = useMemo(() => [...new Map(rows.filter((r) => r.actor_id).map((r) => [r.actor_id!, r.actor ?? 'Someone'])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1])), [rows]);
  const shown = rows.filter((r) => (!grp || r.grp === grp) && (!who || r.actor_id === who));
  const alerts = rows.filter((r) => r.alert).length;
  const sales = rows.filter((r) => r.kind === 'sale');
  const voided = new Set(rows.filter((r) => r.kind === 'void').map((r) => r.ref_id));
  const takings = sales.filter((r) => !voided.has(r.ref_id)).reduce((s, r) => s + Number(r.amount ?? 0), 0);
  const bname = (id: string) => (branches.length > 1 ? branches.find((b) => b.id === id)?.name : undefined);

  // newest first, grouped by the hour
  const hours: [string, Act[]][] = [];
  shown.forEach((r) => {
    const h = hour(r.at);
    if (hours.length && hours[hours.length - 1][0] === h) hours[hours.length - 1][1].push(r);
    else hours.push([h, [r]]);
  });

  const isToday = day === today();
  const yday = shiftDay(today(), -1);

  return (
    <div className="stack">
      <div className="page-head">
        <div className="row wrap">
          <Seg label="Day" value={isToday ? 'today' : day === yday ? 'yday' : ''} onChange={(v) => setDay(v === 'today' ? today() : yday)}
            options={[['today', 'Today'], ['yday', 'Yesterday']]} />
          <input type="date" aria-label="Pick a day" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} style={{ width: 'auto' }} />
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

      <section className="panel pad act-sum">
        <div><span className="muted small">Sales</span><b className="money">{money(takings)}</b><span className="muted small">{sales.length - voided.size} sale{sales.length - voided.size === 1 ? '' : 's'}</span></div>
        <div><span className="muted small">Things done</span><b>{rows.length}</b><span className="muted small">by {people.length} {people.length === 1 ? 'person' : 'people'}</span></div>
        <div className={alerts ? 'neg' : ''}><span className="muted small">Need a look</span><b>{alerts}</b><span className="muted small">shortages, cancellations, losses</span></div>
      </section>

      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <div className="chips" role="group" aria-label="Show">
          <button type="button" aria-pressed={!grp} onClick={() => setGrp('')}>Everything</button>
          {GROUPS.map(([g, label]) => {
            const n = rows.filter((r) => r.grp === g).length;
            return n > 0 && <button key={g} type="button" aria-pressed={grp === g} onClick={() => setGrp(grp === g ? '' : g)}>{label} <span className="chip-n">{n}</span></button>;
          })}
        </div>
        {people.length > 1 && (
          <select aria-label="Person" value={who} onChange={(e) => setWho(e.target.value)} style={{ width: 'auto' }}>
            <option value="">Everyone</option>
            {people.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
      </div>

      <section className="panel">
        {loading ? <p className="muted pad">Loading…</p>
          : !shown.length ? <Empty icon="pulse" title={isToday ? 'Nothing yet today' : 'Nothing that day'}>
              Sales, tills, deliveries, stock and expenses show up here as your team works.</Empty>
          : hours.map(([h, list]) => (
            <div key={h}>
              <div className="act-hour">{h}</div>
              {list.map((a, i) => <ActivityRow key={a.kind + a.at + i} a={a} branch={bname(a.branch_id)} onOpen={setSale} />)}
            </div>
          ))}
      </section>
      {isToday && <p className="muted small" style={{ textAlign: 'center' }}>Updates by itself every 30 seconds.</p>}

      {sale && <SaleSheet a={sale} onClose={() => setSale(null)} />}
    </div>
  );
}

type Line = { qty: number; line_total: number; products: { name: string } | null; units: { symbol: string } | null };
function SaleSheet({ a, onClose }: { a: Act; onClose: () => void }) {
  const [lines, setLines] = useState<Line[] | null>(null);
  useEffect(() => {
    void supabase.from('sale_items').select('qty, line_total, products(name), units(symbol)').eq('sale_id', a.ref_id!)
      .then(({ data }) => setLines((data ?? []) as unknown as Line[]));
  }, [a.ref_id]);
  return (
    <Sheet title={a.title} onClose={onClose}>
      <p className="muted">{[time(a.at), a.actor, a.detail].filter(Boolean).join(' · ')}</p>
      <div className="paper pad" style={{ marginTop: '.8rem' }}>
        {lines == null ? <p className="muted">Loading…</p> : lines.map((l, i) => (
          <div key={i} className="line-row"><span>{fq(l.qty)} {l.units?.symbol} {l.products?.name}</span><span className="money">{money(l.line_total)}</span></div>
        ))}
        <hr className="rule" />
        <div className="line-row grand"><span>Total</span><span className="money">{money(a.amount)}</span></div>
      </div>
    </Sheet>
  );
}
