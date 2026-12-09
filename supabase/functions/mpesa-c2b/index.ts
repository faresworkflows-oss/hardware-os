// Safaricom C2B validation + confirmation (Till / Paybill payments made from the phone).
// Registered URL: /functions/v1/mpesa-c2b?type=confirmation&branch=<id>&token=<callback_token>
// Daraja does not sign callbacks, so the per-branch token in the URL authenticates them.
import { admin, darajaTime, json } from '../_shared/util.ts';

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const type = url.searchParams.get('type') ?? 'confirmation';
  const branch = url.searchParams.get('branch');
  const token = url.searchParams.get('token');
  const accept = json({ ResultCode: 0, ResultDesc: 'Accepted' });
  if (type === 'validation') return accept;

  const db = admin();
  const { data: creds } = await db.from('mpesa_credentials')
    .select('tenant_id, branch_id, callback_token').eq('branch_id', branch).maybeSingle();
  if (!creds || creds.callback_token !== token) return json({ ResultCode: 1, ResultDesc: 'Rejected' }, 401);

  const p = await req.json();
  const name = [p.FirstName, p.MiddleName, p.LastName].filter(Boolean).join(' ') || null;
  const { error } = await db.from('mpesa_transactions').upsert({
    tenant_id: creds.tenant_id,
    branch_id: creds.branch_id,
    trans_id: p.TransID,
    msisdn: p.MSISDN,
    payer_name: name,
    amount: Number(p.TransAmount),
    bill_ref: p.BillRefNumber ?? null,
    trans_time: darajaTime(p.TransTime),
    raw: p,
  }, { onConflict: 'trans_id', ignoreDuplicates: true });
  if (error) console.error('c2b insert failed', error);
  // always ack so Safaricom does not retry forever; failures are in the logs
  return accept;
});
