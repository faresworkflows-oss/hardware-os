import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { can, useSession } from '../lib/session';
import { discard, flush, onOutboxChange, outbox, OutboxItem } from '../lib/offline';

export function Layout() {
  const { member, branches, branch, setBranch, memberships, setMember, signOut } = useSession();
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => {
    const refresh = () => outbox().then(setItems);
    refresh();
    const off = onOutboxChange(refresh);
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => { off(); window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);

  const failed = items.filter((i) => i.error);
  const pending = items.length - failed.length;

  return (
    <div className="shell">
      <header className="topbar">
        <strong>{member?.tenants.name}</strong>
        {memberships.length > 1 && (
          <select value={member?.id} onChange={(e) => setMember(e.target.value)}>
            {memberships.map((m) => <option key={m.id} value={m.id}>{m.tenants.name}</option>)}
          </select>
        )}
        {branches.length > 1 && !member?.branch_id && (
          <select value={branch?.id} onChange={(e) => setBranch(e.target.value)}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {branches.length <= 1 && <span className="muted">{branch?.name}</span>}
        <span className="spacer" />
        <span className={online ? 'dot ok' : 'dot off'} title={online ? 'Online' : 'Offline'} />
        <button className="link" onClick={signOut}>Sign out</button>
      </header>

      {(pending > 0 || !online) && (
        <div className="banner warn">
          {online ? `Sending ${pending} saved item(s)…` : `Offline — ${pending} item(s) saved on this phone, will send when back online.`}
          {online && <button className="link" onClick={() => void flush()}>Retry now</button>}
        </div>
      )}
      {failed.map((f) => (
        <div key={f.id} className="banner error">
          <b>{f.label}</b> was refused: {f.error}
          <button className="link" onClick={() => void discard(f.id)}>Dismiss</button>
        </div>
      ))}

      <main><Outlet /></main>

      <nav className="tabs">
        {can(member, 'manager', 'accountant') && <NavLink to="/owner">Dashboard</NavLink>}
        {can(member, 'cashier', 'manager') && <NavLink to="/pos">Till</NavLink>}
        {can(member, 'storekeeper', 'manager') && <NavLink to="/dispatch">Dispatch</NavLink>}
        {member?.role === 'driver' && <NavLink to="/driver">My trips</NavLink>}
      </nav>
    </div>
  );
}
