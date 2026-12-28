import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';

export type Role = 'owner' | 'manager' | 'cashier' | 'storekeeper' | 'driver' | 'accountant';
export type Membership = {
  id: string;
  tenant_id: string;
  role: Role;
  branch_id: string | null;
  full_name: string;
  phone: string | null;
  tenants: { name: string; phone: string | null };
};
export type Branch = {
  id: string; name: string; code: string; phone: string | null; lat: number | null; lng: number | null;
  free_delivery_radius_km: number; delivery_rate_per_km: number; delivery_min_fee: number; road_factor: number;
};

type Ctx = {
  session: Session | null;
  loading: boolean;
  memberships: Membership[];
  member: Membership | null;          // active business
  branches: Branch[];                 // branches this member can see
  branch: Branch | null;              // active branch
  setMember: (id: string) => void;
  setBranch: (id: string) => void;
  reload: () => Promise<void>;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<Ctx>(null as unknown as Ctx);
export const useSession = () => useContext(SessionContext);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [memberId, setMemberId] = useState<string | null>(localStorage.getItem('member'));
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState<string | null>(localStorage.getItem('branch'));

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const reload = useCallback(async () => {
    if (!session) { setMemberships([]); setLoading(false); return; }
    setLoading(true);
    const { data } = await supabase.from('memberships')
      .select('id, tenant_id, role, branch_id, full_name, phone, tenants(name, phone)')
      .eq('user_id', session.user.id).eq('active', true);
    const list = (data ?? []) as unknown as Membership[];
    setMemberships(list);
    const m = list.find((x) => x.id === memberId) ?? list[0] ?? null;
    if (m) {
      setMemberId(m.id);
      const { data: bs } = await supabase.from('branches')
        .select('id, name, code, phone, lat, lng, free_delivery_radius_km, delivery_rate_per_km, delivery_min_fee, road_factor')
        .eq('tenant_id', m.tenant_id).eq('active', true).order('name');
      setBranches((bs ?? []) as Branch[]);
      const b = (bs ?? []).find((x) => x.id === (m.branch_id ?? branchId)) ?? bs?.[0];
      if (b) setBranchId(b.id);
    }
    setLoading(false);
  }, [session, memberId, branchId]);

  useEffect(() => { void reload(); }, [session?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (memberId) localStorage.setItem('member', memberId); }, [memberId]);
  useEffect(() => { if (branchId) localStorage.setItem('branch', branchId); }, [branchId]);

  const member = memberships.find((m) => m.id === memberId) ?? null;
  const branch = branches.find((b) => b.id === branchId) ?? null;

  return (
    <SessionContext.Provider value={{
      session, loading, memberships, member, branches, branch,
      setMember: (id) => { setMemberId(id); setTimeout(() => void reload(), 0); },
      setBranch: setBranchId,
      reload,
      signOut: async () => { await supabase.auth.signOut(); localStorage.removeItem('member'); },
    }}>
      {children}
    </SessionContext.Provider>
  );
}

export const can = (m: Membership | null, ...roles: Role[]) => !!m && (m.role === 'owner' || roles.includes(m.role));
/** Works the till. The owner watches and doesn't sell, so they don't get one. */
export const sells = (m: Membership | null) => m?.role === 'cashier' || m?.role === 'manager';
