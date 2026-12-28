import { supabase } from './supabase';

export type Unit = { id: string; name: string; symbol: string };
export type ProductUnit = { unit_id: string; factor: number; barcode: string | null };
export type CatProduct = {
  id: string; sku: string; name: string; category_id: string | null; base_unit_id: string;
  reorder_level: number; active: boolean; product_units: ProductUnit[];
};
export type Location = { id: string; name: string; kind: 'shop' | 'yard' | 'vehicle'; branch_id: string };
export type Category = { id: string; name: string };

export type Catalog = {
  products: CatProduct[];
  units: Unit[];
  categories: Category[];
  locations: Location[];          // this branch's shop and yard
  unit: (id: string) => Unit | undefined;
  baseSymbol: (p: CatProduct) => string;
};

/** Products, units, categories and stock places for the back-office screens. */
export async function loadCatalog(tenantId: string, branchId: string, opts: { inactive?: boolean } = {}): Promise<Catalog> {
  let pq = supabase.from('products')
    .select('id, sku, name, category_id, base_unit_id, reorder_level, active, product_units(unit_id, factor, barcode)').eq('tenant_id', tenantId);
  if (!opts.inactive) pq = pq.eq('active', true);
  const [p, u, c, l] = await Promise.all([
    pq.order('name'),
    supabase.from('units').select('id, name, symbol').eq('tenant_id', tenantId).order('name'),
    supabase.from('categories').select('id, name').eq('tenant_id', tenantId).order('name'),
    supabase.from('locations').select('id, name, kind, branch_id').eq('branch_id', branchId).neq('kind', 'vehicle').eq('active', true).order('kind'),
  ]);
  for (const r of [p, u, c, l]) if (r.error) throw new Error(r.error.message);
  const units = (u.data ?? []) as Unit[];
  const byId = new Map(units.map((x) => [x.id, x]));
  return {
    products: (p.data ?? []) as unknown as CatProduct[],
    units,
    categories: (c.data ?? []) as Category[],
    locations: (l.data ?? []) as Location[],
    unit: (id) => byId.get(id),
    baseSymbol: (pr) => byId.get(pr.base_unit_id)?.symbol ?? '',
  };
}

/** Stock per product at one location (base units). */
export async function stockAt(locationId: string): Promise<Map<string, number>> {
  const { data, error } = await supabase.from('location_stock').select('product_id, qty').eq('location_id', locationId);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((r) => [r.product_id as string, Number(r.qty)]));
}

export const placeName = (l: Pick<Location, 'name' | 'kind'>) => (l.kind === 'yard' ? 'Yard' : l.kind === 'shop' ? 'Shop floor' : l.name);

/* ---------------------------------------------------------------- CSV (Excel "Save as CSV" or a paste) */
export function parseTable(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!t) return [];
  const first = t.split('\n')[0];
  const sep = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === sep) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  row.push(cell.trim()); rows.push(row);
  return rows.filter((r) => r.some((c) => c !== ''));
}

/** Numbers as people type them: "1,200", "KES 850", "1 200.50" */
export const num = (s: string | undefined) => {
  if (s == null || s.trim() === '') return '';
  const n = Number(s.replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? String(n) : '';
};
