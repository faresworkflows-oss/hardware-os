// Safaricom posts the STK result here.
// /functions/v1/mpesa-stk-callback?branch=<id>&token=<callback_token>
import { admin, darajaTime, json } from '../_shared/util.ts';

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const db = admin();
  const { data: creds } = await db.from('mpesa_credentials')
    .select('tenant_id, branch_id, callback_token').eq('branch_id', url.searchParams.get('branch')).maybeSingle();
  if (!creds || creds.callback_token !== url.searchParams.get('token')) return json({ ResultCode: 1 }, 401);

  const cb = (await req.json())?.Body?.stkCallback;
  if (!cb) return json({ ResultCode: 0 });

  if (cb.ResultCode !== 0) {
    await db.from('mpesa_stk_requests')
      .update({ status: 'failed', result_desc: cb.ResultDesc, completed_at: new Date().toISOString() })
      .eq('checkout_request_id', cb.CheckoutRequestID);
    return json({ ResultCode: 0 });
  }

  const item = (n: string) => cb.CallbackMetadata?.Item?.find((i: { Name: string }) => i.Name === n)?.Value;
  const receipt = String(item('MpesaReceiptNumber'));

  let { data: tx } = await db.from('mpesa_transactions').select('id').eq('trans_id', receipt).maybeSingle();
  if (!tx) {
    const ins = await db.from('mpesa_transactions').insert({
      tenant_id: creds.tenant_id, branch_id: creds.branch_id, trans_id: receipt,
      msisdn: String(item('PhoneNumber') ?? ''), amount: Number(item('Amount')),
      trans_time: darajaTime(item('TransactionDate')), raw: cb,
    }).select('id').single();
    tx = ins.data;
  }

  await db.from('mpesa_stk_requests')
    .update({ status: 'success', result_desc: cb.ResultDesc, mpesa_transaction_id: tx?.id,
              completed_at: new Date().toISOString() })
    .eq('checkout_request_id', cb.CheckoutRequestID);
  return json({ ResultCode: 0 });
});
