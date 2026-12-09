// Offline outbox: sales and sign-offs made without signal are saved on the phone
// (IndexedDB) and sent when the connection returns. Each RPC is idempotent or
// guarded server-side, so a retry after a dropped response is safe.
import { createStore, del, entries, set } from 'idb-keyval';
import { rpc, uploadSignoffFile } from './supabase';

export type OutboxItem = {
  id: string;
  label: string;                    // shown to the user, e.g. "Sale S-… KES 1,250"
  fn: string;                       // RPC name
  args: Record<string, unknown>;
  files?: { path: string; blob: Blob }[];
  createdAt: string;
  error?: string;                   // set when the server refused it (needs attention)
};

const store = createStore('hardware-os', 'outbox');
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export const onOutboxChange = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };
export async function outbox(): Promise<OutboxItem[]> {
  return (await entries<string, OutboxItem>(store)).map(([, v]) => v)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function enqueue(item: Omit<OutboxItem, 'id' | 'createdAt'>) {
  const full: OutboxItem = { ...item, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
  await set(full.id, full, store);
  notify();
  void flush();
  return full;
}

export async function discard(id: string) { await del(id, store); notify(); }

const isNetworkError = (e: unknown) =>
  !navigator.onLine || /fetch|network|Failed to fetch|Load failed|timeout/i.test(String((e as Error)?.message ?? e));

let flushing = false;
export async function flush() {
  if (flushing || !navigator.onLine) return;
  flushing = true;
  try {
    for (const item of await outbox()) {
      if (item.error) continue;
      try {
        for (const f of item.files ?? []) await uploadSignoffFile(f.path, f.blob);
        const res = await rpc<{ ok?: boolean; error?: string } | unknown>(item.fn, item.args);
        if (res && typeof res === 'object' && 'ok' in res && (res as { ok: boolean }).ok === false) {
          throw new Error((res as { error?: string }).error ?? 'refused');
        }
        await del(item.id, store);
      } catch (e) {
        if (isNetworkError(e)) break;  // try again later, keep order
        await set(item.id, { ...item, error: String((e as Error).message ?? e) }, store);
      }
      notify();
    }
  } finally {
    flushing = false;
    notify();
  }
}

/** Run now if online; otherwise (or if the connection drops) keep it in the outbox. */
export async function runOrQueue<T>(item: Omit<OutboxItem, 'id' | 'createdAt'>): Promise<{ queued: boolean; result?: T }> {
  if (navigator.onLine) {
    try {
      for (const f of item.files ?? []) await uploadSignoffFile(f.path, f.blob);
      return { queued: false, result: await rpc<T>(item.fn, item.args) };
    } catch (e) {
      if (!isNetworkError(e)) throw e;
    }
  }
  await enqueue(item);
  return { queued: true };
}

window.addEventListener('online', () => void flush());
setInterval(() => void flush(), 30_000);
