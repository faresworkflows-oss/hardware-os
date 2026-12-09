// SMS providers. Pick with env SMS_PROVIDER = 'africastalking' | 'twilio'.
export type SendResult = { ok: boolean; providerRef?: string; cost?: number; error?: string };

const e164 = (p: string) => {
  const d = p.replace(/\D/g, '');
  if (d.startsWith('254')) return '+' + d;
  if (d.startsWith('0')) return '+254' + d.slice(1);
  return '+' + d;
};

async function africasTalking(to: string, body: string, senderId?: string | null): Promise<SendResult> {
  const username = Deno.env.get('AT_USERNAME')!;
  const host = username === 'sandbox' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';
  const form = new URLSearchParams({ username, to: e164(to), message: body });
  if (senderId) form.set('from', senderId);
  const res = await fetch(`https://${host}/version1/messaging`, {
    method: 'POST',
    headers: { apiKey: Deno.env.get('AT_API_KEY')!, Accept: 'application/json',
               'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  const data = await res.json().catch(() => null);
  const r = data?.SMSMessageData?.Recipients?.[0];
  if (!res.ok || !r || r.status !== 'Success') {
    return { ok: false, error: r?.status ?? data?.SMSMessageData?.Message ?? `HTTP ${res.status}` };
  }
  return { ok: true, providerRef: r.messageId, cost: Number(String(r.cost).replace(/[^\d.]/g, '')) || undefined };
}

async function twilio(to: string, body: string): Promise<SendResult> {
  const sid = Deno.env.get('TWILIO_ACCOUNT_SID')!;
  const form = new URLSearchParams({ To: e164(to), Body: body });
  const svc = Deno.env.get('TWILIO_MESSAGING_SERVICE_SID');
  if (svc) form.set('MessagingServiceSid', svc); else form.set('From', Deno.env.get('TWILIO_FROM')!);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(`${sid}:${Deno.env.get('TWILIO_AUTH_TOKEN')}`),
               'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, error: data?.message ?? `HTTP ${res.status}` };
  return { ok: true, providerRef: data.sid };
}

export async function sendSms(to: string, body: string, senderId?: string | null): Promise<SendResult> {
  const provider = Deno.env.get('SMS_PROVIDER') ?? 'africastalking';
  try {
    return provider === 'twilio' ? await twilio(to, body) : await africasTalking(to, body, senderId);
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}
