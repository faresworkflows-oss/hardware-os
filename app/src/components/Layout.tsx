import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { can, sells, useSession } from '../lib/session';
import { discard, flush, onOutboxChange, outbox, OutboxItem } from '../lib/offline';
import { Icon, IconName } from './ui';

export type NavItem = { to: string; label: string; icon: IconName };

/** The sections this person can open, in order of how often they use them. */
export function navFor(member: Parameters<typeof can>[0]): NavItem[] {
  const n: (NavItem | false)[] = [
    can(member, 'manager', 'accountant') && { to: '/owner', label: 'Profit', icon: 'chart' },
    can(member, 'manager') && { to: '/activity', label: 'Activity', icon: 'pulse' },
    sells(member) && { to: '/pos', label: 'Till', icon: 'till' },
    can(member, 'storekeeper', 'manager') && { to: '/dispatch', label: 'Dispatch', icon: 'board' },
    member?.role === 'driver' && { to: '/driver', label: 'My trips', icon: 'truck' },
    can(member, 'storekeeper', 'manager') && { to: '/stock', label: 'Stock', icon: 'stack' },
    can(member, 'manager') && { to: '/products', label: 'Products', icon: 'tag' },
    can(member, 'manager', 'accountant') && { to: '/expenses', label: 'Expenses', icon: 'receipt' },
    can(member, 'manager') && { to: '/staff', label: 'Staff', icon: 'people' },
    can(member, 'manager') && { to: '/settings', label: 'Settings', icon: 'gear' },
  ];
  return n.filter(Boolean) as NavItem[];
}

export function Brand() {
  return (
    <span className="brand">
      <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M12 30 32 16l20 14v4H12z" fill="#1F2226" /><path d="M17 36h30v14H17z" fill="#1F2226" /><path d="M27 41h10v9H27z" fill="#F7C600" /></svg>
      Hardware OS
    </span>
  );
}

export function Layout() {
  const { member, branches, branch, setBranch, memberships, setMember, signOut } = useSession();
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => {
    const refresh = () => void outbox().then(setItems);
    refresh();
    const off = onOutboxChange(refresh);
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => { off(); window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);

  const nav = navFor(member);
  const crowded = nav.length > 5;
  const failed = items.filter((i) => i.error);
  const pending = items.length - failed.length;

  return (
    <div className="shell">
      <header className="strip">
        <Brand />
        {memberships.length > 1
          ? <select aria-label="Business" value={member?.id} onChange={(e) => setMember(e.target.value)}>
              {memberships.map((m) => <option key={m.id} value={m.id}>{m.tenants.name}</option>)}
            </select>
          : <span className="hide-sm" style={{ fontWeight: 600 }}>{member?.tenants.name}</span>}
        {branches.length > 1 && !member?.branch_id
          ? <select aria-label="Branch" value={branch?.id} onChange={(e) => setBranch(e.target.value)}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          : <span className="hide-sm">{branch?.name}</span>}
        <span className="spacer" />
        <span className={'net' + (online ? '' : ' off')}><i />{online ? 'Online' : 'Offline'}</span>
        <button className="ghost" style={{ minHeight: 38, padding: '0 .6rem' }} onClick={signOut} aria-label="Sign out" title="Sign out">
          <Icon name="out" size={20} />
        </button>
      </header>

      {(pending > 0 || !online) && (
        <div className="outbox warn" role="status">
          {online ? `Sending ${pending} saved item${pending === 1 ? '' : 's'}…` : `No signal. ${pending} item${pending === 1 ? '' : 's'} saved on this phone will send when you're back online.`}
          {online && <button className="link" onClick={() => void flush()}>Send now</button>}
        </div>
      )}
      {failed.map((f) => (
        <div key={f.id} className="outbox err" role="alert">
          <span><b>{f.label}</b> wasn't accepted: {f.error}</span>
          <button className="link" onClick={() => void discard(f.id)}>Dismiss</button>
        </div>
      ))}

      <nav className="tabs" aria-label="Sections">
        {nav.map((n, i) => (
          <NavLink key={n.to} to={n.to} className={crowded && i >= 4 ? 'rail-only' : undefined}><Icon name={n.icon} />{n.label}</NavLink>
        ))}
        {crowded && <NavLink to="/more" className="phone-only"><Icon name="menu" />More</NavLink>}
      </nav>

      <main><Outlet /></main>
    </div>
  );
}

/** Phone only: the sections that don't fit in the bottom bar. */
export function More() {
  const { member } = useSession();
  return (
    <div>
      <div className="page-head"><h1>More</h1></div>
      <div className="more-list">
        {navFor(member).map((n) => <NavLink key={n.to} to={n.to} className="paper"><Icon name={n.icon} />{n.label}</NavLink>)}
      </div>
    </div>
  );
}
