import { useEffect, useState, type FormEvent } from 'react';
import { api, type Me } from './api.ts';
import { Logo } from './Icons.tsx';

type Mode = 'login' | 'signup' | 'forgot';

export function Auth({ onIn }: { onIn(m: Me): void }) {
  const [mode, setMode] = useState<Mode>('signup');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ email: string; minutes: number } | null>(null);
  const switchTo = (m: Mode) => { setMode(m); setErr(''); setSent(null); };
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(''); setBusy(true);
    const f: Record<string, unknown> = Object.fromEntries(new FormData(e.currentTarget));
    try {
      if (mode === 'forgot') {
        const r = await api<{ minutes: number }>('/password/forgot', { email: String(f.email).trim() });
        setSent({ email: String(f.email).trim(), minutes: r.minutes });
      } else {
        if (mode === 'signup') f.agree = f.agree === 'on';
        onIn(await api<Me>(mode === 'signup' ? '/signup' : '/login', f));
      }
    }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(false); }
  };
  const title = mode === 'signup' ? 'Join Prizemate' : mode === 'login' ? 'Welcome back' : 'Reset your password';
  return (
    <main>
      <div className="auth">
      <div className="brand"><Logo />Prizemate</div>
      <div className="card">
        <h2>{title}</h2>
        <p className="sub">{mode === 'forgot' ? "Enter the email on your account and we'll send you a link to choose a new password." : 'Rated chess against players at your level. Free during the beta.'}</p>
        {mode === 'forgot' && sent ? (
          <div className="sent" role="status">
            <p>If an account uses <b>{sent.email}</b>, we've sent it a reset link. The link works for {sent.minutes} minutes.</p>
            <p className="note">Nothing in a few minutes? Check your spam folder, or make sure you typed the email you signed up with.</p>
          </div>
        ) : (
        <form onSubmit={submit}>
          {mode === 'signup' && (
            <>
              <label>Username<input name="username" autoComplete="username" required minLength={3} maxLength={20} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{2,19}" /></label>
              <label>Email<input name="email" type="email" autoComplete="email" required /></label>
            </>
          )}
          {mode === 'login' && <label>Username or email<input name="login" autoComplete="username" required /></label>}
          {mode === 'forgot' && <label>Email<input name="email" type="email" autoComplete="email" required autoFocus /></label>}
          {mode !== 'forgot' && <label>Password<input name="password" type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required minLength={mode === 'signup' ? 8 : 1} /></label>}
          {mode === 'login' && <button type="button" className="linkbtn forgot" onClick={() => switchTo('forgot')}>Forgot your password?</button>}
          {mode === 'signup' && (
            <label className="agree"><input type="checkbox" name="agree" required />
              <span>I'm at least 13 years old and I agree to the <a href="#/terms" target="_blank">Terms of Service</a> and <a href="#/privacy" target="_blank">Privacy Policy</a>.</span>
            </label>
          )}
          {err && <p className="err" role="alert">{err}</p>}
          <button className="primary" disabled={busy}>{mode === 'signup' ? 'Create account' : mode === 'login' ? 'Log in' : busy ? 'Sending…' : 'Send reset link'}</button>
        </form>
        )}
        <p className="note">
          {mode === 'signup' ? 'Already have an account? ' : mode === 'login' ? 'New here? ' : 'Remembered it? '}
          <button type="button" className="linkbtn" onClick={() => switchTo(mode === 'login' ? 'signup' : 'login')}>
            {mode === 'login' ? 'Create an account' : 'Log in'}
          </button>
        </p>
      </div>
      </div>
    </main>
  );
}

/** The page a reset email links to: #/reset/<token>. */
export function ResetPassword({ token, onIn }: { token: string; onIn(m: Me): void }) {
  const [state, setState] = useState<{ username?: string; error?: string } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ username: string }>('/password/reset/' + encodeURIComponent(token)).then(r => setState({ username: r.username })).catch(x => setState({ error: (x as Error).message }));
  }, [token]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr('');
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    if (f.password !== f.confirm) return setErr("The two passwords don't match.");
    setBusy(true);
    try { onIn(await api<Me>('/password/reset', { token, password: f.password })); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <main>
      <div className="auth">
      <div className="brand"><Logo />Prizemate</div>
      <div className="card">
        <h2>Choose a new password</h2>
        {!state ? <p className="sub">Checking your link…</p>
          : state.error ? (
            <>
              <p className="err" role="alert">{state.error}</p>
              <p className="note"><a href="#/" className="linkbtn">Back to log in</a></p>
            </>
          ) : (
            <>
              <p className="sub">For <b>{state.username}</b>. You'll be logged out on your other devices.</p>
              <form onSubmit={submit}>
                <input type="text" name="username" autoComplete="username" value={state.username} readOnly hidden />
                <label>New password<input name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={200} autoFocus /></label>
                <label>Type it again<input name="confirm" type="password" autoComplete="new-password" required minLength={8} maxLength={200} /></label>
                {err && <p className="err" role="alert">{err}</p>}
                <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save and log in'}</button>
              </form>
            </>
          )}
      </div>
      </div>
    </main>
  );
}
