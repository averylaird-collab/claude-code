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
        {mode !== 'forgot' && <GuestButton onIn={onIn} />}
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

/** Skip sign-up: play the computer and casual games under a made-up name. */
function GuestButton({ onIn }: { onIn(m: Me): void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try { onIn(await api<Me>('/guest', { agree: true })); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <div className="guest">
      <div className="or"><span>or</span></div>
      <button type="button" className="guest-btn" disabled={busy} onClick={go}>{busy ? 'Starting…' : 'Play as a guest'}</button>
      <p className="note">No account needed. Play the computer and casual games; your games aren't rated. By playing you confirm you're at least 13 and agree to the <a href="#/terms" target="_blank">Terms</a> and <a href="#/privacy" target="_blank">Privacy Policy</a>.</p>
      {err && <p className="err" role="alert">{err}</p>}
    </div>
  );
}

/** A guest creates a real account (#/join): same games, now with a rating, friends and a password. */
export function ClaimAccount({ me, onIn }: { me: Me; onIn(m: Me): void }) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!me.guest) return <section className="card"><h2>You already have an account</h2><p className="sub"><a href="#/play">Back to Play</a></p></section>;
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(''); setBusy(true);
    const f: Record<string, unknown> = Object.fromEntries(new FormData(e.currentTarget));
    f.agree = f.agree === 'on';
    try { onIn(await api<Me>('/guest/claim', f)); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <div className="auth" style={{ marginTop: 0 }}>
      <div className="card">
        <h2>Save your progress</h2>
        <p className="sub">Create a free account to get a rating, play rated games, add friends and keep the games you've played as {me.username}.</p>
        <form onSubmit={submit}>
          <label>Username<input name="username" autoComplete="username" required minLength={3} maxLength={20} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{2,19}" autoFocus /></label>
          <label>Email<input name="email" type="email" autoComplete="email" required /></label>
          <label>Password<input name="password" type="password" autoComplete="new-password" required minLength={8} /></label>
          <label className="agree"><input type="checkbox" name="agree" required />
            <span>I'm at least 13 years old and I agree to the <a href="#/terms" target="_blank">Terms of Service</a> and <a href="#/privacy" target="_blank">Privacy Policy</a>.</span>
          </label>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="primary" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
        </form>
        <p className="note"><a href="#/play" className="linkbtn">Keep playing as a guest</a></p>
      </div>
    </div>
  );
}
