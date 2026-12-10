// Settings: theme, board and pieces, gameplay, sound, account, legal.
import { useState, type FormEvent } from 'react';
import { api, type Me } from './api.ts';
import { BOARDS, PIECES, setSettings, useSettings, type BoardTheme, type PieceStyle, type Settings } from './settings.ts';
import { MiniBoard, Piece } from './Board.tsx';
import { play } from './sound.ts';

const PREVIEW = 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

function Toggle({ k, label, hint }: { k: keyof Settings; label: string; hint?: string }) {
  const s = useSettings(), on = s[k] as boolean;
  return (
    <label className="toggle">
      <span><b>{label}</b>{hint && <small>{hint}</small>}</span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => setSettings({ [k]: !on })}><i /></button>
    </label>
  );
}

function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(''); setOk(false);
    const form = e.currentTarget, f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    if (f.password !== f.confirm) return setErr("The two new passwords don't match.");
    setBusy(true);
    try { await api('/password/change', { current: f.current, password: f.password }); setOk(true); form.reset(); setOpen(false); }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(false); }
  };
  if (!open) return (
    <>
      <button type="button" onClick={() => { setOpen(true); setOk(false); setErr(''); }}>Change password</button>
      {ok && <p className="okmsg" role="status">Password changed. You've been logged out on your other devices.</p>}
    </>
  );
  return (
    <form className="pwform" onSubmit={submit}>
      <input type="text" name="username" autoComplete="username" hidden readOnly />
      <label>Current password<input name="current" type="password" autoComplete="current-password" required autoFocus /></label>
      <label>New password<input name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={200} /></label>
      <label>New password again<input name="confirm" type="password" autoComplete="new-password" required minLength={8} maxLength={200} /></label>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="row">
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save new password'}</button>
        <button type="button" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

export function SettingsPage({ me, onSignedOut }: { me: Me; onSignedOut(): void }) {
  const s = useSettings();
  const [del, setDel] = useState(false);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const deleteAccount = async () => {
    setBusy(true); setErr('');
    try { await api('/account/delete', { password: pw }); onSignedOut(); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };

  return (
    <>
      <header className="hero"><p className="eyebrow">Settings</p><h1>Make it <em>yours</em>.</h1></header>
      <div className="grid">
        <div className="stack">
          <section className="card">
            <h2>Board &amp; pieces</h2>
            <p className="sub">Changes show right away, on this device.</p>
            <div className="board-pick">
              <div className="preview"><MiniBoard fen={PREVIEW} /></div>
              <div>
                <p className="eyebrow">Board</p>
                <div className="swatches" role="group" aria-label="Board colours">
                  {(Object.keys(BOARDS) as BoardTheme[]).map(k => (
                    <button key={k} type="button" className="swatch" aria-pressed={s.board === k} onClick={() => setSettings({ board: k })}>
                      <span className="sw" style={{ background: `conic-gradient(${BOARDS[k].dark} 0 25%, ${BOARDS[k].light} 0 50%, ${BOARDS[k].dark} 0 75%, ${BOARDS[k].light} 0)` }} />
                      {BOARDS[k].name}
                    </button>
                  ))}
                </div>
                <p className="eyebrow" style={{ marginTop: 18 }}>Pieces</p>
                <div className="piece-pick" role="group" aria-label="Piece style">
                  {(Object.keys(PIECES) as PieceStyle[]).map(k => (
                    <button key={k} type="button" aria-pressed={s.pieces === k} onClick={() => setSettings({ pieces: k })}>
                      <span className={'pp' + (k === 'glyph' ? ' glyphs' : '')}><Piece color="w" type="n" style={k} /><Piece color="b" type="q" style={k} /></span>
                      {PIECES[k].name}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="card">
            <h2>Gameplay</h2>
            <div className="toggles">
              <Toggle k="hints" label="Show legal moves" hint="Dots on the squares a selected piece can move to" />
              <Toggle k="lastMove" label="Highlight the last move" />
              <Toggle k="coords" label="Show coordinates" hint="Letters and numbers on the board's edge" />
              <Toggle k="animate" label="Animate moves" hint="Pieces slide to their new square" />
              <Toggle k="autoQueen" label="Always promote to a queen" hint="Skip the choice when a pawn reaches the end" />
              <Toggle k="confirmResign" label="Ask before resigning" />
              <div className="toggle">
                <span><b>Sounds</b><small>Move, capture and game sounds</small></span>
                <span className="toggle-end">
                  <button type="button" role="switch" aria-checked={s.sound} aria-label="Sounds" onClick={() => setSettings({ sound: !s.sound })}><i /></button>
                </span>
              </div>
              {s.sound && (
                <div className="sound-set">
                  <div className="seg" role="group" aria-label="Sound style">
                    {([['tabletop', 'Tabletop'], ['wood', 'Wood'], ['soft', 'Soft']] as const).map(([k, label]) => (
                      <button key={k} type="button" aria-pressed={s.soundSet === k} onClick={() => setSettings({ soundSet: k, soundPicked: true })}>{label}</button>
                    ))}
                  </div>
                  <div className="sound-try">
                    <span>Try:</span>
                    {([['move', 'Move'], ['capture', 'Capture'], ['castle', 'Castle'], ['check', 'Check'], ['promote', 'Promote'], ['start', 'Start'], ['end', 'End']] as const).map(([k, label]) => (
                      <button key={k} type="button" className="chip" onClick={() => play(k)}>{label}</button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>

        <aside className="stack">
          <section className="card">
            <h2>Appearance</h2>
            <p className="sub">Dark mode for the whole site.</p>
            <div className="seg theme-seg" role="group" aria-label="Theme">
              {([['system', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']] as const).map(([v, label]) => (
                <button key={v} type="button" aria-pressed={s.theme === v} onClick={() => setSettings({ theme: v })}>{label}</button>
              ))}
            </div>
            <p className="note" style={{ marginTop: 0 }}>Automatic follows your phone or computer's setting.</p>
          </section>

          <section className="card">
            <h2>Account</h2>
            <div className="stat"><span>Username</span><b>{me.username}</b></div>
            {me.guest ? (
              <>
                <p className="sub" style={{ marginTop: 10 }}>You're playing as a guest. Create a free account to get a rating, add friends and keep your games.</p>
                <div className="row" style={{ marginTop: 12 }}>
                  <a className="primary btnlink" href="#/join">Create account</a>
                  <button type="button" onClick={async () => {
                    if (!confirm("Leave this guest account? You won't be able to come back to it.")) return;
                    await api('/logout', {}); onSignedOut();
                  }}>Leave guest account</button>
                </div>
              </>
            ) : (
              <>
                <div style={{ marginTop: 12 }}><ChangePassword /></div>
                <div className="row" style={{ marginTop: 12 }}>
                  <button type="button" onClick={async () => { await api('/logout', {}); onSignedOut(); }}>Log out</button>
                  <button type="button" className="danger" onClick={() => { setDel(true); setPw(''); setErr(''); }}>Delete account</button>
                </div>
              </>
            )}
          </section>

          <section className="card">
            <h2>Legal</h2>
            <ul className="mini">
              <li><a className="opp" href="#/terms" style={{ textDecoration: 'none' }}>Terms of Service</a></li>
              <li><a className="opp" href="#/privacy" style={{ textDecoration: 'none' }}>Privacy Policy</a></li>
              <li><a className="opp" href="#/fair-play" style={{ textDecoration: 'none' }}>Fair Play rules</a></li>
            </ul>
          </section>
        </aside>
      </div>

      {del && (
        <div className="scrim" onClick={() => !busy && setDel(false)}>
          <div className="dlg" role="dialog" aria-label="Delete account" onClick={e => e.stopPropagation()}>
            <h3>Delete your account?</h3>
            <p className="sub">This removes your username, email, password and friends list, and can't be undone. Your finished games stay under an anonymous name.</p>
            <label className="auth-label">Type your password to confirm
              <input type="password" autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} autoFocus />
            </label>
            {err && <p className="err" role="alert">{err}</p>}
            <div className="row">
              <button type="button" onClick={() => setDel(false)} disabled={busy}>Keep my account</button>
              <button type="button" className="primary danger-fill" disabled={busy || !pw} onClick={deleteAccount}>{busy ? 'Deleting…' : 'Delete forever'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
