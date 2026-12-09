// Owner: save Daraja keys for a branch and register the C2B URLs with Safaricom.
// POST { branch_id, environment, shortcode, till_number?, transaction_type, consumer_key, consumer_secret, passkey }
import { admin, asCaller, cors, env, json } from '../_shared/util.ts';
import { MpesaCreds, registerC2bUrls } from '../_shared/daraja.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const body = await req.json();
    // runs as the caller: set_mpesa_credentials checks that they are the owner
    const { data: token, error } = await asCaller(req).rpc('set_mpesa_credentials', { p_branch: body.branch_id, p: body });
    if (error) return json({ error: error.message }, 403);

    const { data: c } = await admin().from('mpesa_credentials').select('*').eq('branch_id', body.branch_id).single();
    const fn = `${env('SUPABASE_URL')}/functions/v1/mpesa-c2b?branch=${body.branch_id}&token=${token}`;
    const result = await registerC2bUrls(c as MpesaCreds, `${fn}&type=confirmation`, `${fn}&type=validation`);
    return json({ ok: true, safaricom: result });
  } catch (err) {
    return json({ error: String((err as Error).message ?? err) }, 400);
  }
});
