// What a suspended player sees: why, when, which game, and their one appeal.
import { useState, type FormEvent } from 'react';
import { api, type Me } from './api.ts';

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });

export function SuspensionCard({ me, onChange }: { me: Me; onChange(): void }) {
  const s = me.suspension;
  const [msg, setMsg] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  if (!s) return null;
  const open = Date.now() <= s.appealUntil;
  const send = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await api('/appeal', { message: msg }); onChange(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="card suspended" aria-labelledby="susp-title">
      <p className="eyebrow">Account suspended</p>
      <h2 id="susp-title">You can't play games right now</h2>
      <p>{s.reason}</p>
      <p className="sub">Suspended on {day(s.at)}{s.game ? <> · <a href={'#/game/' + s.game}>the game it was about</a></> : null}. You can still log in, look at your games and appeal. Please don't open a new account: that is not allowed, and new accounts linked to a suspended one are closed too.</p>
      {s.appeal ? (
        <div className={'appeal-status ' + s.appeal.status}>
          {s.appeal.status === 'open' && <><b>Appeal received on {day(s.appeal.created_at)}.</b> A different reviewer from the one who suspended you will look at it, usually within 7 days.</>}
          {s.appeal.status === 'upheld' && <><b>Your appeal was turned down on {day(s.appeal.decided_at!)}.</b> The suspension stays. This decision is final.</>}
          {s.appeal.note && <p className="note">Reviewer's note: {s.appeal.note}</p>}
        </div>
      ) : open ? (
        <form className="appeal" onSubmit={send}>
          <label htmlFor="appeal-msg"><b>Appeal this decision</b> <span className="sub">(once, by {day(s.appealUntil)})</span></label>
          <textarea id="appeal-msg" name="appeal" rows={5} maxLength={2000} value={msg} onChange={e => setMsg(e.target.value)}
            placeholder="Tell us what happened. Anything that helps: how you prepared, why the moves came easily, who else uses your internet connection." />
          <div className="row"><button className="primary" disabled={busy || msg.trim().length < 20}>Send appeal</button></div>
          <p className="note">A different reviewer reads every appeal, with the same evidence. If they overturn the suspension, your account is restored straight away.</p>
          {err && <p className="err" role="alert">{err}</p>}
        </form>
      ) : <p className="note">The 30 days to appeal have passed.</p>}
    </section>
  );
}
