// Sends queued SMS (dispatch notices, delivery codes, receipts).
// Called every minute by pg_cron (see migration 0010) with header x-worker-secret.
// The secret lives in Supabase Vault; the database checks it.
import { admin, json } from '../_shared/util.ts';
import { sendSms } from '../_shared/sms.ts';

Deno.serve(async (req) => {
  const db = admin();
  const { data: allowed } = await db.rpc('worker_secret_ok', { p_secret: req.headers.get('x-worker-secret') ?? '' });
  if (!allowed) return json({ error: 'forbidden' }, 403);

  const { data: queue, error } = await db.from('sms_messages')
    .select('id, to_phone, body, tenant_id, tenants(sms_sender_id)')
    .eq('status', 'queued').order('created_at').limit(50);
  if (error) return json({ error: error.message }, 500);

  let sent = 0, failed = 0;
  for (const m of queue ?? []) {
    // claim the row first so two overlapping runs never send twice
    const { data: claimed } = await db.from('sms_messages')
      .update({ status: 'sent', provider: Deno.env.get('SMS_PROVIDER') ?? 'africastalking' })
      .eq('id', m.id).eq('status', 'queued').select('id');
    if (!claimed?.length) continue;

    // deno-lint-ignore no-explicit-any
    const r = await sendSms(m.to_phone, m.body, (m as any).tenants?.sms_sender_id);
    await db.from('sms_messages').update(r.ok
      ? { provider_ref: r.providerRef, cost: r.cost ?? null, sent_at: new Date().toISOString() }
      : { status: 'failed', error: r.error }).eq('id', m.id);
    r.ok ? sent++ : failed++;
  }
  return json({ sent, failed });
});
