import { FormEvent, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { can, useSession } from '../../lib/session';
import { money, today } from '../../lib/format';
import { num } from '../../lib/catalog';
import { Empty, errMsg, Icon, Sheet, useToast } from '../../components/ui';

type Cat = { id: string; name: string; is_delivery_cost: boolean };
type Exp = { id: string; amount: number; description: string | null; spent_on: string; category_id: string; trip_id: string | null; trips: { trip_no: string } | null };
type Trip = { id: string; trip_no: string; planned_for: string };

const monthStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
const iso = (d: Date) => d.toLocaleDateString('en-CA');
const day = (s: string) => new Date(s + 'T12:00:00').toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short' });

export function Expenses() {
  const { member, branch } = useSession();
  const toast = useToast();
  const [month, setMonth] = useState(() => monthStart(new Date()));
  const [cats, setCats] = useState<Cat[]>([]);
  const [rows, setRows] = useState<Exp[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState('all');
  const canWrite = can(member, 'manager');

  async function load() {
    if (!member || !branch) return;
    const end = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    const [c, e] = await Promise.all([
      supabase.from('expense_categories').select('id, name, is_delivery_cost').eq('tenant_id', member.tenant_id).order('name'),
      supabase.from('expenses').select('id, amount, description, spent_on, category_id, trip_id, trips(trip_no)').eq('branch_id', branch.id)
        .gte('spent_on', iso(month)).lt('spent_on', iso(end)).order('spent_on', { ascending: false }).order('created_at', { ascending: false }),
    ]);
    if (e.error) toast(e.error.message, true);
    setCats(c.data ?? []);
    setRows((e.data ?? []) as unknown as Exp[]);
  }
  useEffect(() => { setRows(null); void load(); }, [branch?.id, month]); // eslint-disable-line react-hooks/exhaustive-deps

  const cat = (id: string) => cats.find((c) => c.id === id);
  const byCat = useMemo(() => {
    const m = new Map<string, number>();
    (rows ?? []).forEach((r) => m.set(r.category_id, (m.get(r.category_id) ?? 0) + Number(r.amount)));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [rows]);
  const total = byCat.reduce((a, [, v]) => a + v, 0);
  const delivery = byCat.filter(([id]) => cat(id)?.is_delivery_cost).reduce((a, [, v]) => a + v, 0);
  const list = (rows ?? []).filter((r) => filter === 'all' || r.category_id === filter);
  const isThisMonth = iso(month) === iso(monthStart(new Date()));

  async function remove(r: Exp) {
    if (!confirm(`Delete ${money(r.amount)} for ${cat(r.category_id)?.name}?`)) return;
    const { error } = await supabase.from('expenses').delete().eq('id', r.id);
    if (error) toast(error.message, true); else { toast('Expense deleted'); void load(); }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Expenses</h1>
          <p>Money spent running {branch?.name}. It comes off the profit.</p>
        </div>
        {canWrite && <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={20} />Add expense</button>}
      </div>

      <div className="row" style={{ marginBottom: '1rem' }}>
        <button aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
        <h2 style={{ minWidth: '10ch', textAlign: 'center' }}>{month.toLocaleDateString('en-KE', { month: 'long', year: 'numeric' })}</h2>
        <button aria-label="Next month" disabled={isThisMonth} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
      </div>

      <div className="dash-grid">
        <div className="paper pad stack">
          <div>
            <p className="muted">Total this month</p>
            <p className="money" style={{ fontSize: 48, fontWeight: 700, lineHeight: 1 }}>{money(total)}</p>
            {delivery > 0 && <p className="muted small">{money(delivery)} of it on deliveries (fuel, drivers, lorries)</p>}
          </div>
          {byCat.length > 0 && (
            <div className="bars">
              {byCat.map(([id, v]) => (
                <button key={id} type="button" className={'bar-row bar-btn' + (filter === id ? ' on' : '')} onClick={() => setFilter(filter === id ? 'all' : id)} aria-pressed={filter === id}>
                  <span className="bar-label">{cat(id)?.name}</span>
                  <span className="bar-track"><span className="bar-fill" style={{ width: `${(v / byCat[0][1]) * 100}%` }} /></span>
                  <span className="money">{money(v)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="paper">
          {rows && list.length > 0 && (
            <div className="table-wrap"><table className="data">
              <thead><tr><th>Day</th><th>For</th><th className="num">Amount</th>{canWrite && <th aria-label="Actions" />}</tr></thead>
              <tbody>{list.map((r) => (
                <tr key={r.id}>
                  <td className="muted small" style={{ whiteSpace: 'nowrap' }}>{day(r.spent_on)}</td>
                  <td><b>{cat(r.category_id)?.name}</b>{r.trips && <span className="muted small"> · {r.trips.trip_no}</span>}{r.description && <><br /><span className="muted small">{r.description}</span></>}</td>
                  <td className="num">{money(r.amount)}</td>
                  {canWrite && <td style={{ width: 1 }}><button className="ghost" aria-label="Delete" onClick={() => remove(r)}><Icon name="trash" size={18} /></button></td>}
                </tr>
              ))}</tbody>
            </table></div>
          )}
          {rows && !rows.length && <Empty icon="receipt" title="Nothing spent this month">{canWrite && 'Record rent, salaries, fuel and other costs, so the profit is the real profit.'}</Empty>}
          {!rows && <p className="muted pad">Loading…</p>}
        </div>
      </div>

      {adding && <AddExpense cats={cats} onClose={() => setAdding(false)} onSaved={() => { void load(); }} onCats={load} />}
    </div>
  );
}

function AddExpense({ cats, onClose, onSaved, onCats }: { cats: Cat[]; onClose: () => void; onSaved: () => void; onCats: () => Promise<void> }) {
  const { member, branch } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ category_id: '', amount: '', spent_on: today(), description: '', trip_id: '' });
  const [newCat, setNewCat] = useState<{ name: string; delivery: boolean } | null>(null);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [busy, setBusy] = useState(false);
  const chosen = cats.find((c) => c.id === f.category_id);

  useEffect(() => {
    if (!chosen?.is_delivery_cost) return;
    const since = new Date(Date.now() - 14 * 86400_000).toLocaleDateString('en-CA');
    void supabase.from('trips').select('id, trip_no, planned_for').eq('branch_id', branch!.id).gte('planned_for', since).order('planned_for', { ascending: false })
      .then(({ data }) => setTrips(data ?? []));
  }, [chosen?.is_delivery_cost]); // eslint-disable-line react-hooks/exhaustive-deps

  async function addCat() {
    if (!newCat?.name.trim()) return;
    const { data, error } = await supabase.from('expense_categories').insert({ tenant_id: member!.tenant_id, name: newCat.name.trim(), is_delivery_cost: newCat.delivery }).select('id').single();
    if (error) { toast(/duplicate/i.test(error.message) ? 'That category already exists' : error.message, true); return; }
    await onCats();
    setF({ ...f, category_id: data.id });
    setNewCat(null);
  }

  async function submit(e: FormEvent, again = false) {
    e.preventDefault();
    if (!f.category_id) { toast('Choose what it was for', true); return; }
    const amount = Number(num(f.amount));
    if (!(amount > 0)) { toast('Type the amount', true); return; }
    setBusy(true);
    const { error } = await supabase.from('expenses').insert({ tenant_id: member!.tenant_id, branch_id: branch!.id, category_id: f.category_id, amount,
      spent_on: f.spent_on, description: f.description.trim() || null, trip_id: chosen?.is_delivery_cost && f.trip_id ? f.trip_id : null });
    setBusy(false);
    if (error) { toast(errMsg(error), true); return; }
    toast(`${money(amount)} recorded`);
    onSaved();
    if (again) setF({ ...f, amount: '', description: '', trip_id: '' }); else onClose();
  }

  return (
    <Sheet title="Add expense" onClose={onClose} wide>
      <form className="stack" onSubmit={(e) => submit(e)}>
        <span className="label">What was it for?</span>
        <div className="chips">
          {cats.map((c) => <button key={c.id} type="button" aria-pressed={f.category_id === c.id} onClick={() => setF({ ...f, category_id: c.id })}>{c.name}</button>)}
          <button type="button" onClick={() => setNewCat({ name: '', delivery: false })}>+ New</button>
        </div>
        {newCat && (
          <div className="callout stack" style={{ gap: '.5rem' }}>
            <input aria-label="Category name" autoFocus placeholder="e.g. Security guard" value={newCat.name} onChange={(e) => setNewCat({ ...newCat, name: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addCat(); } }} />
            <label className="switch"><input type="checkbox" checked={newCat.delivery} onChange={(e) => setNewCat({ ...newCat, delivery: e.target.checked })} />
              <span>A delivery cost <span className="muted small">(counted against delivery income)</span></span></label>
            <div className="row"><button type="button" className="dark" onClick={addCat}>Add category</button><button type="button" className="ghost" onClick={() => setNewCat(null)}>Cancel</button></div>
          </div>
        )}
        <div className="cust">
          <div className="field"><label htmlFor="ea">Amount (KES)</label><input id="ea" className="cash-in" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
          <div className="field"><label htmlFor="ed">Day</label><input id="ed" type="date" max={today()} value={f.spent_on} onChange={(e) => setF({ ...f, spent_on: e.target.value })} /></div>
        </div>
        {chosen?.is_delivery_cost && trips.length > 0 && (
          <div className="field"><label htmlFor="et">For which trip? (optional)</label>
            <select id="et" value={f.trip_id} onChange={(e) => setF({ ...f, trip_id: e.target.value })}>
              <option value="">Not one trip</option>
              {trips.map((t) => <option key={t.id} value={t.id}>{t.trip_no} · {day(t.planned_for)}</option>)}
            </select></div>
        )}
        <div className="field"><label htmlFor="ex">Details (optional)</label><input id="ex" value={f.description} placeholder="e.g. Diesel for KDA 123A" onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        <div className="row">
          <button type="button" disabled={busy} onClick={(e) => submit(e, true)}>Save and add another</button>
          <button className="primary grow big" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Sheet>
  );
}
