import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
if (!url || !key) console.error('Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in app/.env');

export const supabase = createClient(url ?? 'http://localhost', key ?? 'missing', {
  auth: { persistSession: true, autoRefreshToken: true },
});

/** Call an RPC and throw a readable error. */
export async function rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** Call an Edge Function and throw a readable error. */
export async function callFunction<T = unknown>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* keep msg */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export async function uploadSignoffFile(path: string, blob: Blob) {
  const { error } = await supabase.storage.from('signoffs').upload(path, blob, { upsert: false });
  // a retry after a lost connection may find the file already there
  if (error && !/exists|Duplicate/i.test(error.message)) throw new Error(error.message);
  return path;
}
