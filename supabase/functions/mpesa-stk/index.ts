// Cashier asks the customer's phone for payment (STK push).
// POST { branch_id, phone, amount, account_ref? }  ->  { checkout_request_id, message }
// The POS then watches mpesa_stk_requests for this id to turn 'success'
// and uses its mpesa_transaction_id as the payment in post_sale.
import { admin, cors, env, json, kePhone, nowDaraja } from '../_shared/util.ts';
import { MpesaCreds, stkPush } from '../_shared/daraja.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const db = admin();
    const jwt = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    const { data: u } = await db.auth.getUser(jwt);
    if (!u?.user) return json({ error: 'sign in first' }, 401);

    const { branch_id, phone, amount, account_ref } = await req.json();
    if (!(Number(amount) > 0)) return json({ error: 'amount must be positive' }, 400);

    const { data: c } = await db.from('mpesa_credentials').select('*').eq('branch_id', branch_id).maybeSingle();
    if (!c) return json({ error: 'M-Pesa is not set up for this branch' }, 400);

    const { data: m } = await db.from('memberships').select('role, branch_id')
      .eq('tenant_id', c.tenant_id).eq('user_id', u.user.id).eq('active', true).maybeSingle();
    if (!m || !['owner', 'manager', 'cashier'].includes(m.role) || (m.branch_id && m.branch_id !== branch_id)) {
      return json({ error: 'not allowed to take payments at this branch' }, 403);
    }

    const msisdn = kePhone(phone);
    const callbackUrl = `${env('SUPABASE_URL')}/functions/v1/mpesa-stk-callback?branch=${branch_id}&token=${c.callback_token}`;
    const r = await stkPush(c as MpesaCreds, {
      phone: msisdn, amount: Number(amount), accountRef: account_ref ?? 'Hardware',
      description: 'Payment', callbackUrl, timestamp: nowDaraja(),
    });

    await db.from('mpesa_stk_requests').insert({
      checkout_request_id: r.CheckoutRequestID, tenant_id: c.tenant_id, branch_id,
      phone: msisdn, amount: Math.ceil(Number(amount)), account_ref, requested_by: u.user.id,
    });
    return json({ checkout_request_id: r.CheckoutRequestID, message: r.CustomerMessage });
  } catch (err) {
    return json({ error: String((err as Error).message ?? err) }, 400);
  }
});
