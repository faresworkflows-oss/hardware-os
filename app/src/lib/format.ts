const kes = new Intl.NumberFormat('en-KE', { style: 'currency', currency: 'KES', maximumFractionDigits: 0 });
export const money = (n: number | string | null | undefined) => kes.format(Number(n ?? 0));
export const qty = (n: number | string | null | undefined) =>
  Number(n ?? 0).toLocaleString('en-KE', { maximumFractionDigits: 3 });
export const dateTime = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });

/** Mirrors app.delivery_fee() so the cashier sees the fee before posting. */
export function deliveryFee(km: number | null, b: { free_delivery_radius_km: number; delivery_rate_per_km: number; delivery_min_fee: number }) {
  if (km == null || km <= Number(b.free_delivery_radius_km)) return 0;
  return Math.max(Number(b.delivery_min_fee), Math.round((km - Number(b.free_delivery_radius_km)) * Number(b.delivery_rate_per_km)));
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

/** Accepts "-1.2345, 36.789" or a Google Maps link (…@-1.23,36.78… or ?q=-1.23,36.78). */
export function parseLatLng(text: string): { lat: number; lng: number } | null {
  const m = text.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}
