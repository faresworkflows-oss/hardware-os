import { FormEvent, useEffect, useMemo, useState } from 'react';
import { callFunction, rpc } from '../../lib/supabase';
import { Role, useSession } from '../../lib/session';
import { dateTime } from '../../lib/format';
import { Empty, errMsg, Icon, Sheet, Stamp, useToast } from '../../components/ui';

type Person = { member_id: string; user_id: string; full_name: string; email: string | null; phone: string | null; role: Role;
  branch_id: string | null; branch_name: string | null; active: boolean; invited_at: string; accepted: boolean;
  last_sign_in_at: string | null; is_me: boolean; can_edit: boolean };

const ROLES: { id: Exclude<Role, 'owner'>; name: string; does: string }[] = [
  { id: 'cashier', name: 'Cashier', does: 'Sells at the till and takes cash and M-Pesa. Can’t see costs or profit.' },
  { id: 'storekeeper', name: 'Storekeeper', does: 'Receives goods, plans trips, counts loads and returns.' },
  { id: 'driver', name: 'Driver', does: 'Sees only their own trips. Signs for loads and gets customers to sign.' },
  { id: 'manager', name: 'Manager', does: 'Runs a branch: sees profit, voids sales, adds staff.' },
  { id: 'accountant', name: 'Accountant', does: 'Sees profit, costs and expenses. Can’t sell or move stock.' },
];
const ROLE_NAME: Record<Role, string> = { owner: 'Owner', manager: 'Manager', cashier: 'Cashier', storekeeper: 'Storekeeper', driver: 'Driver', accountant: 'Accountant' };
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export function Staff() {
  const { member } = useSession();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [filter, setFilter] = useState<'all' | Role | 'off'>('all');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Person | null>(null);
  const toast = useToast();

  async function load() {
    try { setPeople(await rpc<Person[]>('list_staff', { p_tenant: member!.tenant_id })); }
    catch (e) { toast(errMsg(e), true); setPeople([]); }
  }
  useEffect(() => { void load(); }, [member?.tenant_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => (people ?? []).filter((p) =>
    (filter === 'all' ? p.active : filter === 'off' ? !p.active : p.active && p.role === filter)
    && (!q || (p.full_name + ' ' + (p.email ?? '')).toLowerCase().includes(q.toLowerCase()))), [people, filter, q]);
  const count = (r: Role) => (people ?? []).filter((p) => p.active && p.role === r).length;
  const active = (people ?? []).filter((p) => p.active);
  const pending = active.filter((p) => !p.accepted).length;
  const off = (people ?? []).filter((p) => !p.active).length;

  return (
    <div className="staff">
      <div className="page-head">
        <div>
          <h1>Staff</h1>
          <p>{active.length} {active.length === 1 ? 'person' : 'people'}{pending > 0 && `, ${pending} still to accept their invite`}</p>
        </div>
        <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={20} />Add staff</button>
      </div>

      <div className="staff-tools">
        <div className="chips" role="group" aria-label="Show">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Everyone</button>
          {(['manager', 'cashier', 'storekeeper', 'driver', 'accountant'] as Role[]).filter((r) => count(r) > 0).map((r) => (
            <button key={r} type="button" aria-pressed={filter === r} onClick={() => setFilter(r)}>{ROLE_NAME[r]}s <span className="chip-n">{count(r)}</span></button>
          ))}
          {off > 0 && <button type="button" aria-pressed={filter === 'off'} onClick={() => setFilter('off')}>Deactivated <span className="chip-n">{off}</span></button>}
        </div>
        {(people?.length ?? 0) > 6 && (
          <div className="search staff-search"><Icon name="search" />
            <input type="search" placeholder="Find by name or email" aria-label="Find staff" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        )}
      </div>

      <div className="roster paper">
        {list.map((p) => (
          <button key={p.member_id} type="button" className={'person' + (p.active ? '' : ' off')} disabled={!p.can_edit}
            onClick={() => setEditing(p)} aria-label={p.can_edit ? `Manage ${p.full_name}` : p.full_name}>
            <span className={'avatar r-' + p.role} aria-hidden="true">{initials(p.full_name)}</span>
            <span className="person-main">
              <span className="person-name">{p.full_name}{p.is_me && <span className="muted"> (you)</span>}</span>
              <span className="muted small">{p.email}</span>
            </span>
            <span className="person-meta">
              <span className={'pill r-' + p.role}>{ROLE_NAME[p.role]}</span>
              <span className="muted small">{p.branch_name ?? 'All branches'}</span>
            </span>
            <span className="person-status">
              {!p.active ? <span className="pill">Deactivated</span>
                : !p.accepted ? <span className="pill yellow">Invite sent</span>
                : <span className="muted small">{p.last_sign_in_at ? `Last in ${dateTime(p.last_sign_in_at)}` : 'Active'}</span>}
            </span>
          </button>
        ))}
        {people && !list.length && (
          <Empty icon="people" title={filter === 'off' ? 'Nobody deactivated' : 'No one here yet'}>
            {filter === 'all' && !q && <>Add your cashiers, storekeepers and drivers. Each gets an email to set a password, then signs in on their own phone.
              <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={20} />Add staff</button></>}
          </Empty>
        )}
        {!people && <p className="muted pad">Loading the team…</p>}
      </div>

      {adding && <AddPerson onClose={() => setAdding(false)} onAdded={load} />}
      {editing && <EditPerson p={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </div>
  );
}

function RolePicker({ value, onChange, canManagers }: { value: string; onChange: (r: Exclude<Role, 'owner'>) => void; canManagers: boolean }) {
  return (
    <div className="roles" role="radiogroup" aria-label="Role">
      {ROLES.map((r) => {
        const locked = r.id === 'manager' && !canManagers;
        return (
          <label key={r.id} className={'role-card' + (value === r.id ? ' on' : '') + (locked ? ' locked' : '')}>
            <input type="radio" name="role" className="sr" checked={value === r.id} disabled={locked} onChange={() => onChange(r.id)} />
            <span className={'dot r-' + r.id} aria-hidden="true" />
            <span><b>{r.name}</b><br /><span className="muted small">{locked ? 'Only the owner can add managers.' : r.does}</span></span>
          </label>
        );
      })}
    </div>
  );
}

function BranchPicker({ value, onChange, allowAll }: { value: string; onChange: (b: string) => void; allowAll: boolean }) {
  const { branches, member } = useSession();
  if (member?.branch_id) return <p className="small muted">Branch: <b>{branches.find((b) => b.id === member.branch_id)?.name}</b></p>;
  if (branches.length < 2 && !allowAll) return null;
  return (
    <div className="field"><label htmlFor="br">Branch</label>
      <select id="br" value={value} onChange={(e) => onChange(e.target.value)}>
        {allowAll && <option value="">All branches</option>}
        {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </div>
  );
}

function AddPerson({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { member, branch } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ full_name: '', email: '', phone: '', role: 'cashier' as Exclude<Role, 'owner'>, branch_id: member?.branch_id ?? branch?.id ?? '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ name: string; email: string; invited: boolean } | null>(null);
  const isOwner = member?.role === 'owner';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await callFunction<{ invited: boolean; email: string }>('invite-staff', {
        tenant_id: member!.tenant_id, full_name: f.full_name, email: f.email, phone: f.phone || null, role: f.role,
        branch_id: f.branch_id || null, redirect_to: window.location.origin,
      });
      setDone({ name: f.full_name, email: r.email, invited: r.invited });
      onAdded();
    } catch (err) { toast(errMsg(err), true); }
    setBusy(false);
  }

  if (done) return (
    <Sheet title="Added to the team" onClose={onClose}>
      <div className="paper pad stack">
        <Stamp tone="blue">{done.invited ? 'INVITED' : 'ADDED'}</Stamp>
        <p>{done.invited
          ? <>We emailed <b>{done.email}</b>. {done.name} taps the link, chooses a password and is signed in. After that they sign in on their own phone with that email and password.</>
          : <><b>{done.name}</b> already has an account with {done.email}, so they can sign in now with their usual password.</>}</p>
        {done.invited && <p className="muted small">No email after a few minutes? Check spam, then use Resend invite on their name.</p>}
      </div>
      <div className="row" style={{ marginTop: '1rem' }}>
        <button onClick={() => { setDone(null); setF({ ...f, full_name: '', email: '', phone: '' }); }}>Add another</button>
        <button className="primary grow" onClick={onClose}>Done</button>
      </div>
    </Sheet>
  );

  return (
    <Sheet title="Add staff" onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        <div className="cust">
          <div className="field"><label htmlFor="sn">Full name</label><input id="sn" required autoFocus value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></div>
          <div className="field"><label htmlFor="se">Email</label><input id="se" type="email" required inputMode="email" autoCapitalize="none" value={f.email} placeholder="name@gmail.com" onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        </div>
        <div className="field"><label htmlFor="sp">Phone (optional, for calling them)</label><input id="sp" inputMode="tel" value={f.phone} placeholder="07…" onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        <span className="label">Role</span>
        <RolePicker value={f.role} canManagers={isOwner} onChange={(role) => setF({ ...f, role })} />
        <BranchPicker value={f.branch_id} allowAll={isOwner && (f.role === 'manager' || f.role === 'accountant')} onChange={(branch_id) => setF({ ...f, branch_id })} />
        <button className="primary big" disabled={busy}>{busy ? 'Sending…' : 'Send invite'}</button>
      </form>
    </Sheet>
  );
}

function EditPerson({ p, onClose, onSaved }: { p: Person; onClose: () => void; onSaved: () => void }) {
  const { member } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ full_name: p.full_name, phone: p.phone ?? '', role: p.role as Exclude<Role, 'owner'>, branch_id: p.branch_id ?? '' });
  const [confirmOff, setConfirmOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const isOwner = member?.role === 'owner';
  const changed = f.full_name !== p.full_name || f.phone !== (p.phone ?? '') || f.role !== p.role || f.branch_id !== (p.branch_id ?? '');
  const first = p.full_name.split(' ')[0];

  async function save(patch: Record<string, unknown>, msg: string) {
    setBusy(true);
    try { await rpc('update_member', { p_member: p.member_id, p: patch }); toast(msg); onSaved(); }
    catch (e) { toast(errMsg(e), true); }
    setBusy(false);
  }

  return (
    <Sheet title={p.full_name} onClose={onClose} wide>
      <div className="stack">
        <p className="muted">{p.email}{p.accepted ? (p.last_sign_in_at ? `, last signed in ${dateTime(p.last_sign_in_at)}` : '') : ', invite not accepted yet'}</p>

        {!p.active ? (
          <div className="paper pad stack">
            <p><b>{first} is deactivated.</b> They can’t sign in to this shop. Their past sales and signatures are kept.</p>
            <button className="primary big" disabled={busy} onClick={() => save({ active: true }, `${first} can sign in again`)}>Reactivate {first}</button>
          </div>
        ) : <>
          {!p.accepted && (
            <div className="callout row" style={{ justifyContent: 'space-between' }}>
              <span>{first} hasn’t opened the invite yet.</span>
              <button className="dark" disabled={busy} onClick={async () => {
                setBusy(true);
                try { await callFunction('invite-staff', { action: 'resend', tenant_id: member!.tenant_id, member_id: p.member_id, redirect_to: window.location.origin }); toast(`Invite sent again to ${p.email}`); }
                catch (e) { toast(errMsg(e), true); }
                setBusy(false);
              }}>Resend invite</button>
            </div>
          )}
          <div className="cust">
            <div className="field"><label htmlFor="en">Name</label><input id="en" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></div>
            <div className="field"><label htmlFor="ep">Phone</label><input id="ep" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
          </div>
          <span className="label">Role</span>
          <RolePicker value={f.role} canManagers={isOwner} onChange={(role) => setF({ ...f, role })} />
          <BranchPicker value={f.branch_id} allowAll={isOwner && (f.role === 'manager' || f.role === 'accountant')} onChange={(branch_id) => setF({ ...f, branch_id })} />
          <button className="primary big" disabled={!changed || busy}
            onClick={() => save({ full_name: f.full_name, phone: f.phone, role: f.role, branch_id: f.branch_id || null }, 'Changes saved')}>Save changes</button>

          <hr className="rule" />
          {!confirmOff
            ? <button className="danger" onClick={() => setConfirmOff(true)}>Deactivate {first}</button>
            : <div className="paper pad stack" style={{ borderLeft: '4px solid var(--stamp)' }}>
                <p><b>Deactivate {first}?</b> They lose access to this shop straight away, on every phone. Their sales, trips and signatures stay on record, and you can reactivate them later.</p>
                <div className="row">
                  <button onClick={() => setConfirmOff(false)}>Keep {first}</button>
                  <button className="danger grow" disabled={busy} onClick={() => save({ active: false }, `${first} deactivated`)}>Deactivate</button>
                </div>
              </div>}
        </>}
      </div>
    </Sheet>
  );
}
