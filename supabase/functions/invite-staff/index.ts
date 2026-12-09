// Owner/manager adds a staff member.
// POST { tenant_id, full_name, role, branch_id?, email?, phone? }
// - with email: Supabase sends an invite link
// - phone only (typical for drivers): account created with a one-time password,
//   returned ONCE so the manager can hand it over; staff change it on first login
import { admin, asCaller, cors, json, kePhone } from '../_shared/util.ts';

const tempPassword = () => {
  const words = ['simba', 'tembo', 'chui', 'twiga', 'kifaru', 'nyati', 'swara', 'ndovu'];
  const n = crypto.getRandomValues(new Uint32Array(2));
  return `${words[n[0] % words.length]}-${String(n[1] % 1_000_000).padStart(6, '0')}`;
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { tenant_id, full_name, role, branch_id, email, phone } = await req.json();
    if (!full_name || !role || (!email && !phone)) return json({ error: 'name, role and email or phone are required' }, 400);
    const db = admin();
    const caller = asCaller(req);

    // the caller must be allowed to add this role (add_member re-checks inside the transaction)
    const { data: me } = await caller.from('memberships').select('role').eq('tenant_id', tenant_id).maybeSingle();
    if (!me || !['owner', 'manager'].includes(me.role)) return json({ error: 'only owners and managers can add staff' }, 403);

    const msisdn = phone ? kePhone(phone) : null;
    let userId: string | null = (await db.rpc('user_id_by_contact', { p_email: email ?? null, p_phone: msisdn })).data;
    let password: string | null = null;

    if (!userId && email) {
      const r = await db.auth.admin.inviteUserByEmail(email, { data: { full_name } });
      if (r.error) return json({ error: r.error.message }, 400);
      userId = r.data.user.id;
    } else if (!userId) {
      password = tempPassword();
      const r = await db.auth.admin.createUser({
        phone: msisdn!, password, phone_confirm: true, user_metadata: { full_name, must_change_password: true },
      });
      if (r.error) return json({ error: r.error.message }, 400);
      userId = r.data.user.id;
    }

    const { error } = await caller.rpc('add_member', {
      p_tenant: tenant_id, p_user: userId, p_role: role, p_full_name: full_name,
      p_phone: msisdn, p_branch: branch_id ?? null,
    });
    if (error) return json({ error: error.message }, 403);

    return json({ ok: true, user_id: userId, login: email ?? msisdn, temporary_password: password });
  } catch (err) {
    return json({ error: String((err as Error).message ?? err) }, 400);
  }
});
