export type MpesaCreds = {
  branch_id: string;
  tenant_id: string;
  environment: 'sandbox' | 'production';
  shortcode: string;
  till_number: string | null;
  transaction_type: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline';
  consumer_key: string;
  consumer_secret: string;
  passkey: string;
  callback_token: string;
};

const base = (c: MpesaCreds) =>
  c.environment === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';

export async function accessToken(c: MpesaCreds): Promise<string> {
  const res = await fetch(`${base(c)}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: 'Basic ' + btoa(`${c.consumer_key}:${c.consumer_secret}`) },
  });
  if (!res.ok) throw new Error(`Daraja auth failed: ${res.status} ${await res.text()}`);
  return (await res.json()).access_token;
}

export async function stkPush(c: MpesaCreds, o: {
  phone: string; amount: number; accountRef: string; description: string; callbackUrl: string; timestamp: string;
}) {
  const token = await accessToken(c);
  const body = {
    BusinessShortCode: c.shortcode,
    Password: btoa(`${c.shortcode}${c.passkey}${o.timestamp}`),
    Timestamp: o.timestamp,
    TransactionType: c.transaction_type,
    Amount: Math.ceil(o.amount),
    PartyA: o.phone,
    PartyB: c.transaction_type === 'CustomerBuyGoodsOnline' ? (c.till_number ?? c.shortcode) : c.shortcode,
    PhoneNumber: o.phone,
    CallBackURL: o.callbackUrl,
    AccountReference: o.accountRef.slice(0, 12),
    TransactionDesc: o.description.slice(0, 13),
  };
  const res = await fetch(`${base(c)}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.ResponseCode !== '0') {
    throw new Error(data.errorMessage ?? data.ResponseDescription ?? `STK push failed (${res.status})`);
  }
  return data as { CheckoutRequestID: string; MerchantRequestID: string; CustomerMessage: string };
}

/** One-off: tell Safaricom where to send C2B (till/paybill) payments for this branch. */
export async function registerC2bUrls(c: MpesaCreds, confirmationUrl: string, validationUrl: string) {
  const token = await accessToken(c);
  const res = await fetch(`${base(c)}/mpesa/c2b/v2/registerurl`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ShortCode: c.shortcode, ResponseType: 'Completed',
      ConfirmationURL: confirmationUrl, ValidationURL: validationUrl,
    }),
  });
  return await res.json();
}
