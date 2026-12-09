import { useEffect, useState } from 'react';
import { TIME_CONTROLS, type TimeControl } from '../../shared/protocol.ts';
import type { Me } from './api.ts';
import { useLive } from './live.tsx';
import { Challenges } from './Friends.tsx';

const LABEL: Record<TimeControl, string> = { '3+2': '3 min + 2 s per move', '5+0': '5 minutes', '10+0': '10 minutes' };
const fmtWait = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

export function Play({ me }: { me: Me }) {
  const live = useLive();
  const [tc, setTc] = useState<TimeControl>(() => (localStorage.getItem('sm.tc') as TimeControl) || '5+0');
  const [, tick] = useState(0);
  useEffect(() => { if (!live.queue) return; const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t); }, [live.queue]);
  const pick = (k: TimeControl) => { setTc(k); localStorage.setItem('sm.tc', k); };
  const r = me.ratings[TIME_CONTROLS[tc].perf];
  const q = live.queue;

  return (
    <div className="grid">
      <section className="card">
        <h2>Play a rated game</h2>
        <p className="sub">Pick a clock. We'll pair you with someone close to your rating.</p>
        <div className="tcs" role="group" aria-label="Time control">
          {(Object.keys(TIME_CONTROLS) as TimeControl[]).map(k => (
            <button key={k} type="button" className="tc" aria-pressed={tc === k} onClick={() => pick(k)}>
              <span className="amt">{k}</span>
              <span className="meta">{LABEL[k]} · {TIME_CONTROLS[k].perf === 'blitz' ? 'Blitz' : 'Rapid'}</span>
            </button>
          ))}
        </div>
        <div className="go">
          <button className="primary" type="button" disabled={!live.connected || me.banned || !!live.activeGameId} onClick={() => live.send({ t: 'queue', tc })}>Find an opponent</button>
          <p>
            {me.banned ? 'This account is suspended for a fair-play violation.'
              : live.activeGameId ? 'Finish your current game first.'
              : <>Your {TIME_CONTROLS[tc].perf} rating: <b>{r.rating}{r.provisional ? '?' : ''}</b>{r.provisional ? ' (still settling — it moves faster for your first games)' : ''}</>}
          </p>
        </div>
      </section>

      <aside style={{ display: 'grid', gap: 22 }}>
        <Challenges me={me} />
        <section className="card">
          <h2>How pairing works</h2>
          <ul className="tiers">
            <li className="on"><span className="dot">1</span><div><b>Close ratings first</b>We look within 50 points of you, then widen by 50 every 15 seconds.</div></li>
            <li className="on"><span className="dot">2</span><div><b>Never a mismatch</b>The search stops widening at 150 points. A 2000 never meets a 300.</div></li>
            <li className="on"><span className="dot">3</span><div><b>No sandbagging</b>You're matched at no lower than 100 below your best-ever rating, so losing on purpose doesn't get easier games.</div></li>
            <li className="on"><span className="dot">4</span><div><b>Fair-play checks</b>Stockfish reviews every game. Engine-like play goes to a human reviewer.</div></li>
          </ul>
        </section>
      </aside>

      {q && (
        <div className="scrim">
          <div className="dlg" role="dialog" aria-label="Finding an opponent" style={{ textAlign: 'center' }}>
            <div className="radar" aria-hidden="true" />
            <h3>Finding an opponent</h3>
            <p className="sub" style={{ margin: '6px 0' }}>{q.tc} · looking within ±{q.band} of your rating</p>
            <p className="serif" style={{ fontSize: 28, margin: '4px 0 0' }}>{fmtWait(Date.now() - q.since)}</p>
            <p className="note">Bring a friend to test with: open a second account in another browser and both press Find.</p>
            <div className="row"><button type="button" onClick={() => live.send({ t: 'unqueue' })}>Cancel</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
