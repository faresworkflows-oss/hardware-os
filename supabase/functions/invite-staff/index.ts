// Owner/manager adds a staff member by email, or re-sends a pending invite.
// POST { tenant_id, full_name, email, role, branch_id?, phone?, redirect_to? }
// POST { action: 'resend', tenant_id, member_id, redirect_to? }
// The invite email opens the app, where the person sets their own password.
// Someone who already has an account (e.g. in another shop) is just added; no email.
// Permission rules live in the database (add_member / list_staff), called as the caller.
import { admin, asCaller, cors, json } from '../_shared/util.ts';

const redirect = (req: Request, wanted?: string) => {
  const u = wanted || req.headers.get('origin') || '';
  return /^https:\/\/|^http:\/\/localhost(:\d+)?/.test(u) ? u.replace(/\/$/, '') + '/' : undefined;
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const body = await req.json();
    const db = admin();
    const caller = asCaller(req);
    const redirectTo = redirect(req, body.redirect_to);

    if (body.action === 'resend') {
      const { data: staff, error } = await caller.rpc('list_staff', { p_tenant: body.tenant_id });
      if (error) return json({ error: error.message }, 403);
      // deno-lint-ignore no-explicit-any
      const p = (staff as any[]).find((s) => s.member_id === body.member_id);
      if (!p || !p.can_edit) return json({ error: 'you can’t manage this person' }, 403);
      if (p.accepted) return json({ error: `${p.full_name} has already set up their account` }, 400);
      const r = await db.auth.admin.inviteUserByEmail(p.email, { redirectTo, data: { full_name: p.full_name, must_change_password: true } });
      if (r.error) return json({ error: r.error.message }, 400);
      return json({ ok: true, resent: true, email: p.email });
    }

    const { tenant_id, full_name, role, branch_id, phone } = body;
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!full_name?.trim() || !role || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: 'name, role and a valid email are required' }, 400);
    }

    let userId: string | null = (await db.rpc('user_id_by_contact', { p_email: email, p_phone: null })).data;
    let invited = false;
    if (!userId) {
      const r = await db.auth.admin.inviteUserByEmail(email, { redirectTo, data: { full_name, must_change_password: true } });
      if (r.error) return json({ error: r.error.message }, 400);
      userId = r.data.user.id;
      invited = true;
    }

    // runs as the caller, so the database decides who may add whom
    const { error } = await caller.rpc('add_member', {
      p_tenant: tenant_id, p_user: userId, p_role: role, p_full_name: full_name.trim(),
      p_phone: phone || null, p_branch: branch_id ?? null,
    });
    if (error) {
      if (invited) await db.auth.admin.deleteUser(userId!);  // don't leave an orphan account behind
      return json({ error: error.message }, 403);
    }
    return json({ ok: true, user_id: userId, invited, email });
  } catch (err) {
    return json({ error: String((err as Error).message ?? err) }, 400);
  }
});
