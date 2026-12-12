import { Navigate, Route, Routes } from 'react-router-dom';
import { can, useSession } from './lib/session';
import { Layout } from './components/Layout';
import { ChangePassword, Login, Onboarding } from './pages/Auth';
import { Pos } from './pages/pos/Pos';
import { Dispatch } from './pages/store/Dispatch';
import { Driver } from './pages/driver/Driver';
import { Dashboard } from './pages/owner/Dashboard';
import { Staff } from './pages/staff/Staff';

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
        {can(member, 'cashier', 'manager') && <Route path="pos" element={<Pos />} />}
        {can(member, 'storekeeper', 'manager') && <Route path="dispatch" element={<Dispatch />} />}
        {member?.role === 'driver' && <Route path="driver" element={<Driver />} />}
        {can(member, 'manager') && <Route path="staff" element={<Staff />} />}
        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
  );
}
