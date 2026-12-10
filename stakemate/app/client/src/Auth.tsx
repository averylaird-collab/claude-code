import { useState, type FormEvent } from 'react';
import { api, type Me } from './api.ts';
import { Logo } from './Icons.tsx';

export function Auth({ onIn }: { onIn(m: Me): void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(''); setBusy(true);
    const f: Record<string, unknown> = Object.fromEntries(new FormData(e.currentTarget));
    if (mode === 'signup') f.agree = f.agree === 'on';
    try { onIn(await api<Me>(mode === 'signup' ? '/signup' : '/login', f)); }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <main>
      <div className="auth">
      <div className="brand"><Logo />Stakemate</div>
      <div className="card">
        <h2>{mode === 'signup' ? 'Join Stakemate' : 'Welcome back'}</h2>
        <p className="sub">Rated chess against players at your level. Free during the beta.</p>
        <form onSubmit={submit}>
          {mode === 'signup' ? (
            <>
              <label>Username<input name="username" autoComplete="username" required minLength={3} maxLength={20} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{2,19}" /></label>
              <label>Email<input name="email" type="email" autoComplete="email" required /></label>
            </>
          ) : <label>Username or email<input name="login" autoComplete="username" required /></label>}
          <label>Password<input name="password" type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required minLength={mode === 'signup' ? 8 : 1} /></label>
          {mode === 'signup' && (
            <label className="agree"><input type="checkbox" name="agree" required />
              <span>I'm at least 13 years old and I agree to the <a href="#/terms" target="_blank">Terms of Service</a> and <a href="#/privacy" target="_blank">Privacy Policy</a>.</span>
            </label>
          )}
          {err && <p className="err" role="alert">{err}</p>}
          <button className="primary" disabled={busy}>{mode === 'signup' ? 'Create account' : 'Log in'}</button>
        </form>
        <p className="note">
          {mode === 'signup' ? 'Already have an account? ' : 'New here? '}
          <button type="button" className="linkbtn" onClick={() => { setMode(mode === 'signup' ? 'login' : 'signup'); setErr(''); }}>
            {mode === 'signup' ? 'Log in' : 'Create an account'}
          </button>
        </p>
      </div>
      </div>
    </main>
  );
}
