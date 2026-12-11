import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

export type SignatureHandle = { toBlob: () => Promise<Blob | null>; clear: () => void; isEmpty: () => boolean };

/** Finger signature on the phone screen. */
export const SignaturePad = forwardRef<SignatureHandle, { label: string }>(({ label }, ref) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const c = canvas.current!;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio;
    c.height = c.offsetHeight * ratio;
    const ctx = c.getContext('2d')!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#111';
  }, []);

  const pos = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };

  useImperativeHandle(ref, () => ({
    isEmpty: () => empty,
    clear: () => {
      const c = canvas.current!;
      c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
      setEmpty(true);
    },
    toBlob: () => new Promise((res) => (empty ? res(null) : canvas.current!.toBlob((b) => res(b), 'image/png'))),
  }), [empty]);

  return (
    <div className="field">
      <label>{label}</label>
      <canvas
        ref={canvas}
        className="signature"
        onPointerDown={(e) => {
          drawing.current = true;
          const ctx = canvas.current!.getContext('2d')!;
          ctx.beginPath();
          ctx.moveTo(...pos(e));
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const ctx = canvas.current!.getContext('2d')!;
          ctx.lineTo(...pos(e));
          ctx.stroke();
          setEmpty(false);
        }}
        onPointerUp={() => { drawing.current = false; }}
      />
      <button type="button" className="link small" onClick={() => {
        const c = canvas.current!;
        c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
        setEmpty(true);
      }}>Clear and sign again</button>
    </div>
  );
});

/** Camera photo, shrunk on the phone so uploads work on weak signal. */
export async function shrinkPhoto(file: File, maxSide = 1280): Promise<Blob> {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob((b) => res(b ?? file), 'image/jpeg', 0.75));
}

export function PhotoInput({ label, onChange, count }: { label: string; onChange: (files: Blob[]) => void; count: number }) {
  return (
    <label className={'photo-btn' + (count ? ' has' : '')}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8h4l2-3h4l2 3h4v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" /></svg>
      <span>{count ? `${count} photo${count > 1 ? 's' : ''} taken. Tap to retake` : label}</span>
      <input type="file" accept="image/*" capture="environment" multiple className="sr"
        onChange={async (e) => onChange(await Promise.all(Array.from(e.target.files ?? []).map((f) => shrinkPhoto(f))))} />
    </label>
  );
}

export function currentPosition(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition(
      (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => res(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 },
    );
  });
}

export function deviceId() {
  let id = localStorage.getItem('device_id');
  if (!id) { id = crypto.randomUUID(); localStorage.setItem('device_id', id); }
  return id;
}
