import { FormEvent, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { Brand } from '../components/Layout';

export function Login() {
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const isEmail = id.includes('@');
    const phone = isEmail ? '' : '+254' + id.replace(/\D/g, '').replace(/^(254|0)/, '');
    const creds = isEmail ? { email: id.trim(), password } : { phone, password };
    const { error } = mode === 'signin'
      ? await supabase.auth.signInWithPassword(creds)
      : await supabase.auth.signUp(creds);
    if (error) setMsg(error.message);
    else if (mode === 'signup') setMsg('Account created. Check your email if confirmation is required, then sign in.');
    setBusy(false);
  }

  return (
    <div className="center">
      <form className="paper auth perf-bottom" onSubmit={submit}>
        <Brand />
        <h1>{mode === 'signin' ? 'Sign in' : 'Open your shop'}</h1>
        <p className="muted">{mode === 'signin' ? 'Sign in with your email or phone number.' : 'Create an owner account for your shop.'}</p>
        <div className="field"><label htmlFor="login-id">Email or phone</label>
          <input id="login-id" value={id} onChange={(e) => setId(e.target.value)} placeholder="0712 345 678" autoComplete="username" required /></div>
        <div className="field"><label htmlFor="login-pw">Password</label>
          <input id="login-pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required minLength={6} /></div>
        {msg && <p className="error-text">{msg}</p>}
        <button className="primary big" disabled={busy}>{mode === 'signin' ? 'Sign in' : 'Create account'}</button>
        <button type="button" className="link" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
          {mode === 'signin' ? 'New shop? Create an account' : 'Have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}

export function ChangePassword() {
  const { session } = useSession();
  const name = String(session?.user.user_metadata?.full_name ?? '');
  const email = session?.user.email ?? '';
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="center">
      <form className="paper auth perf-bottom" onSubmit={async (e) => {
        e.preventDefault();
        const { error } = await supabase.auth.updateUser({ password: pw, data: { must_change_password: false } });
        if (error) setMsg(error.message); else window.location.reload();
      }}>
        <Brand />
        <h1>Welcome{name ? `, ${name.split(' ')[0]}` : ''}</h1>
        <p className="muted">Choose a password. You’ll use it with <b>{email}</b> to sign in on your phone.</p>
        <div className="field"><label htmlFor="new-pw">New password (8 or more characters)</label>
          <input id="new-pw" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} minLength={8} required /></div>
        {msg && <p className="error-text">{msg}</p>}
        <button className="primary big">Save password</button>
      </form>
    </div>
  );
}

export function Onboarding() {
  const { reload, signOut } = useSession();
  const [f, setF] = useState({ name: '', owner: '', branch: '', code: '', phone: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <div className="center">
      <form className="paper auth perf-bottom" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setMsg(null);
        try {
          const slug = f.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Math.random().toString(36).slice(2, 6);
          await rpc('create_tenant', { p_name: f.name, p_slug: slug, p_owner_name: f.owner,
            p_branch_name: f.branch, p_branch_code: f.code, p_phone: f.phone || null });
          await reload();
        } catch (err) { setMsg((err as Error).message); }
        setBusy(false);
      }}>
        <Brand />
        <h1>Set up your shop</h1>
        <p className="muted">If you were added as staff, ask your manager to finish adding you, then sign in again.</p>
        <div className="field"><label>Business name</label><input value={f.name} onChange={set('name')} required placeholder="Mumo Hardware" /></div>
        <div className="field"><label>Your name</label><input value={f.owner} onChange={set('owner')} required /></div>
        <div className="field"><label>Business phone</label><input value={f.phone} onChange={set('phone')} placeholder="0712 345 678" /></div>
        <div className="row">
          <div className="field grow"><label>First branch</label><input value={f.branch} onChange={set('branch')} required placeholder="Thika Road" /></div>
          <div className="field"><label>Code</label><input value={f.code} onChange={set('code')} required maxLength={4} placeholder="TRD" /></div>
        </div>
        {msg && <p className="error-text">{msg}</p>}
        <button className="primary big" disabled={busy}>Create business</button>
        <button type="button" className="link" onClick={signOut}>Sign out</button>
      </form>
    </div>
  );
}
