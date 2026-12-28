import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { can, sells, useSession } from './lib/session';
import { Layout, More } from './components/Layout';
import { ChangePassword, Login, Onboarding } from './pages/Auth';
import { Pos } from './pages/pos/Pos';
import { Dispatch } from './pages/store/Dispatch';
import { Driver } from './pages/driver/Driver';
import { Dashboard } from './pages/owner/Dashboard';
import { Staff } from './pages/staff/Staff';
import { Activity } from './pages/activity/Activity';

// back office: only managers and storekeepers download these
const Products = lazy(() => import('./pages/products/Products').then((m) => ({ default: m.Products })));
const Stock = lazy(() => import('./pages/stock/Stock').then((m) => ({ default: m.Stock })));
const Expenses = lazy(() => import('./pages/expenses/Expenses').then((m) => ({ default: m.Expenses })));
const Settings = lazy(() => import('./pages/settings/Settings').then((m) => ({ default: m.Settings })));
const wait = (el: JSX.Element) => <Suspense fallback={<p className="muted">Loading…</p>}>{el}</Suspense>;

export default function App() {
  const { session, loading, member, memberships } = useSession();
  if (!session) return <Login />;
  if (session.user.user_metadata?.must_change_password) return <ChangePassword />;
  if (loading) return <p className="pad">Loading…</p>;
  if (!memberships.length) return <Onboarding />;

  const home = member?.role === 'driver' ? '/driver'
    : can(member, 'manager', 'accountant') ? '/owner'
    : member?.role === 'storekeeper' ? '/dispatch' : '/pos';

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Navigate to={home} replace />} />
        {can(member, 'manager', 'accountant') && <Route path="owner" element={<Dashboard />} />}
        {can(member, 'manager') && <Route path="activity" element={<Activity />} />}
        {sells(member) && <Route path="pos" element={<Pos />} />}
        {can(member, 'storekeeper', 'manager') && <Route path="dispatch" element={<Dispatch />} />}
        {member?.role === 'driver' && <Route path="driver" element={<Driver />} />}
        {can(member, 'manager') && <Route path="staff" element={<Staff />} />}
        {can(member, 'storekeeper', 'manager') && <Route path="stock" element={wait(<Stock />)} />}
        {can(member, 'manager') && <Route path="products" element={wait(<Products />)} />}
        {can(member, 'manager', 'accountant') && <Route path="expenses" element={wait(<Expenses />)} />}
        {can(member, 'manager') && <Route path="settings" element={wait(<Settings />)} />}
        <Route path="more" element={<More />} />
        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
  );
}
