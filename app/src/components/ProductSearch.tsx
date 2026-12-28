import { KeyboardEvent, useMemo, useRef, useState } from 'react';
import type { CatProduct } from '../lib/catalog';
import { qty } from '../lib/format';
import { Icon } from './ui';

/** Type to find a product (name, code or barcode), Enter or tap to pick. */
export function ProductSearch({ products, onPick, stock, symbol, exclude, placeholder = 'Add a product: type its name or code', autoFocus }: {
  products: CatProduct[];
  onPick: (p: CatProduct) => void;
  stock?: Map<string, number>;
  symbol?: (p: CatProduct) => string;
  exclude?: Set<string>;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    const words = s.split(/\s+/);
    return products.filter((p) => !exclude?.has(p.id) && (
      words.every((w) => (p.name + ' ' + p.sku).toLowerCase().includes(w))
      || p.product_units.some((u) => u.barcode && u.barcode === q.trim()))).slice(0, 8);
  }, [q, products, exclude]);

  const pick = (p: CatProduct) => { onPick(p); setQ(''); setHi(0); ref.current?.focus(); };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, hits.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter' && hits[hi]) { e.preventDefault(); pick(hits[hi]); }
    else if (e.key === 'Escape') setQ('');
  };

  return (
    <div className="psearch">
      <div className="search"><Icon name="search" />
        <input ref={ref} type="search" autoFocus={autoFocus} placeholder={placeholder} aria-label="Find a product" value={q}
          role="combobox" aria-expanded={hits.length > 0} aria-controls="psearch-list" autoComplete="off"
          onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={key} />
      </div>
      {q.trim() && (
        <ul className="psearch-list paper" id="psearch-list" role="listbox">
          {hits.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === hi}>
              <button type="button" onMouseEnter={() => setHi(i)} onClick={() => pick(p)}>
                <span><b>{p.name}</b> <span className="muted small">{p.sku}</span></span>
                {stock && <span className="muted small num">{qty(stock.get(p.id) ?? 0)} {symbol?.(p)}</span>}
              </button>
            </li>
          ))}
          {!hits.length && <li className="muted pad small">Nothing matches “{q}”.</li>}
        </ul>
      )}
    </div>
  );
}
