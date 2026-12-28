import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';

/* ---------------------------------------------------------------- icons (24px line set) */
const P = {
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  till: 'M4 7h16v13H4zM8 7V4h8v3M8 12h3M8 16h3M14 12h2M14 16h2',
  truck: 'M2 6h11v10H2zM13 10h4l4 4v2h-8M6.5 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM17.5 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  board: 'M3 4h5v16H3zM10 4h5v10h-5zM17 4h4v7h-4z',
  phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M4 12l5 5L20 6',
  alert: 'M12 3 2 20h20zM12 10v4M12 17v.5',
  box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
  cash: 'M2 6h20v12H2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 9v6M18 9v6',
  pin: 'M12 21s7-6.5 7-12a7 7 0 1 0-14 0c0 5.5 7 12 7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
  camera: 'M4 8h4l2-3h4l2 3h4v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  out: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  plus: 'M12 5v14M5 12h14',
  people: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 3.5a4 4 0 0 1 0 7.5M18 14.5a6 6 0 0 1 4 5.5v1',
  tag: 'M3 12V3h9l9 9-9 9zM7.5 7.5h.01',
  receipt: 'M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6M9 16h4',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1',
  menu: 'M4 6h16M4 12h16M4 18h16',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  stack: 'M3 17h18v4H3zM5 11h14v6H5zM7 5h10v6H7z',
  pulse: 'M2 12h4l3-8 4 16 3-8h6',
};
export type IconName = keyof typeof P;
export function Icon({ name, size = 24, ...rest }: { name: IconName; size?: number } & React.SVGProps<SVGSVGElement>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
      <path d={P[name]} />
    </svg>
  );
}

/* ---------------------------------------------------------------- stepper */
export function Stepper({ value, onChange, min = 0, max = Infinity, step = 1, size, label }: {
  value: number; onChange: (n: number) => void; min?: number; max?: number; step?: number; size?: 'lg'; label: string;
}) {
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n * 1000) / 1000));
  return (
    <div className={'stepper' + (size ? ' ' + size : '')} role="group" aria-label={label}>
      <button type="button" aria-label={`Less ${label}`} disabled={value <= min} onClick={() => onChange(clamp(value - step))}>−</button>
      <input inputMode="decimal" aria-label={label} value={Number.isFinite(value) ? value : ''}
        onChange={(e) => { const n = Number(e.target.value.replace(',', '.')); if (!Number.isNaN(n)) onChange(clamp(n)); }}
        onFocus={(e) => e.target.select()} />
      <button type="button" aria-label={`More ${label}`} disabled={value >= max} onClick={() => onChange(clamp(value + step))}>+</button>
    </div>
  );
}

/* ---------------------------------------------------------------- segmented control */
export function Seg<T extends string>({ value, options, onChange, label }: {
  value: T; options: [T, string][]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, t]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{t}</button>)}
    </div>
  );
}

/* ---------------------------------------------------------------- bottom sheet / dialog */
export function Sheet({ title, onClose, children, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, [onClose]);
  return (
    <div className="scrim" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" style={wide ? { maxWidth: 760 } : undefined} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="ghost no-print" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Stamp({ children, sub, tone }: { children: ReactNode; sub?: ReactNode; tone?: 'blue' }) {
  return <span className={'stamp' + (tone ? ' ' + tone : '')} role="status">{children}{sub && <small>{sub}</small>}</span>;
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return <div className="empty"><Icon name={icon} /><h3>{title}</h3>{children}</div>;
}

/* ---------------------------------------------------------------- toasts */
type Toast = { id: number; text: ReactNode; err?: boolean };
const ToastCtx = createContext<(text: ReactNode, err?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const show = useCallback((text: ReactNode, err?: boolean) => {
    const id = Date.now() + Math.random();
    setList((l) => [...l, { id, text, err }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), err ? 6000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div className="toasts" aria-live="polite">
        {list.map((t) => <div key={t.id} className={'toast' + (t.err ? ' err' : '')}>{t.err ? <Icon name="alert" /> : <Icon name="check" />}<span>{t.text}</span></div>)}
      </div>
    </ToastCtx.Provider>
  );
}

export const errMsg = (e: unknown) => String((e as Error)?.message ?? e);
