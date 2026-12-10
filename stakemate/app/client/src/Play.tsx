import { useEffect, useState } from 'react';
import { TIME_CONTROLS, type TimeControl } from '../../shared/protocol.ts';
import { api, type Me, type Profile } from './api.ts';
import { useLive } from './live.tsx';
import { Challenges } from './Friends.tsx';
import { InstallCard } from './Install.tsx';
import { Arrow, Bolt, Check, Hourglass, Pawn, Scale, Shield, Timer, Trend } from './Icons.tsx';

const TC_INFO: Record<TimeControl, { name: string; detail: string; Icon: typeof Bolt }> = {
  '3+2': { name: 'Blitz', detail: '3 min + 2 s a move', Icon: Bolt },
  '5+0': { name: 'Blitz', detail: '5 minutes each', Icon: Timer },
  '10+0': { name: 'Rapid', detail: '10 minutes each', Icon: Hourglass },
};
const fmtWait = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Late night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
interface Stats { online: number; playing: number; searching: number }

export function Play({ me }: { me: Me }) {
  const live = useLive();
  const [tc, setTc] = useState<TimeControl>(() => { const v = localStorage.getItem('sm.tc'); return v && v in TIME_CONTROLS ? (v as TimeControl) : '5+0'; });
  const [stats, setStats] = useState<Stats | null>(null);
  const [recent, setRecent] = useState<Profile['games']>([]);
  const [, tick] = useState(0);

  useEffect(() => {
    const load = () => api<Stats>('/stats').then(setStats).catch(() => {});
    load(); const t = setInterval(load, 15000); return () => clearInterval(t);
  }, []);
  useEffect(() => { api<Profile>('/users/' + encodeURIComponent(me.username)).then(p => setRecent(p.games.filter(g => g.result !== 'aborted').slice(0, 5))).catch(() => {}); }, [me.username, me.ratings.blitz.games, me.ratings.rapid.games]);
  useEffect(() => { if (!live.queue) return; const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t); }, [live.queue]);

  const pick = (k: TimeControl) => { setTc(k); localStorage.setItem('sm.tc', k); };
  const perf = TIME_CONTROLS[tc].perf, r = me.ratings[perf], q = live.queue;
  const blocked = me.banned ? 'This account is suspended for a fair-play violation.' : live.activeGameId ? 'Finish your current game first.' : null;

  return (
    <>
      <header className="hero">
        <p className="eyebrow">{greeting()}</p>
        <h1>Ready for a game, <em>{me.username}</em>?</h1>
        {stats && (
          <div className="live-stats" aria-label="Right now on Stakemate">
            <span><i />{stats.online} online</span>
            <span>{stats.playing} {stats.playing === 1 ? 'game' : 'games'} in progress</span>
            {stats.searching > 0 && <span>{stats.searching} looking for a match</span>}
          </div>
        )}
      </header>

      <div className="grid">
        <section className="card">
          <h2>Choose your clock</h2>
          <p className="sub">You'll be paired with a player close to your rating.</p>
          <div className="tcs" role="group" aria-label="Time control">
            {(Object.keys(TIME_CONTROLS) as TimeControl[]).map(k => {
              const { name, detail, Icon } = TC_INFO[k];
              return (
                <button key={k} type="button" className="tc" aria-pressed={tc === k} onClick={() => pick(k)}>
                  <span className="tick"><Check /></span>
                  <Icon className="ic" />
                  <span className="amt">{k}</span>
                  <span className="meta"><b>{name}</b>{detail}</span>
                </button>
              );
            })}
          </div>
          <div className="go">
            <button className="primary" type="button" disabled={!live.connected || !!blocked} onClick={() => live.send({ t: 'queue', tc })}>
              Play {tc} <Arrow />
            </button>
            <p>{blocked ?? <>Matched within ±50 of your {perf} rating of <b>{r.rating}</b>, widening slowly if needed.</>}</p>
          </div>
        </section>

        <aside className="stack">
          <Challenges me={me} />
          <section className="card">
            <h2>Your ratings</h2>
            <div className="ratings">
              {(['blitz', 'rapid'] as const).map(k => (
                <div className="rating" key={k}>
                  <span>{k}{me.ratings[k].provisional && <span className="tag">settling</span>}</span>
                  <b>{me.ratings[k].rating}</b>
                  <small>{me.ratings[k].games} {me.ratings[k].games === 1 ? 'game' : 'games'}</small>
                </div>
              ))}
            </div>
            {recent.length > 0 ? (
              <>
                <p className="eyebrow" style={{ marginTop: 22 }}>Recent games</p>
                <ul className="mini">
                  {recent.map(g => {
                    const white = g.white_id === me.id, diff = white ? g.white_diff : g.black_diff;
                    const res = g.result === '1/2-1/2' ? 'd' : (g.result === '1-0') === white ? 'w' : 'l';
                    return (
                      <li key={g.id}>
                        <span className={'res ' + res} aria-label={{ w: 'Won', l: 'Lost', d: 'Draw' }[res]}>{{ w: 'W', l: 'L', d: '½' }[res]}</span>
                        <a className="opp" href={'#/game/' + g.id} style={{ textDecoration: 'none' }}>{white ? g.black_name : g.white_name}<small>{g.tc} · as {white ? 'white' : 'black'}</small></a>
                        <span className={'d ' + (diff > 0 ? 'up' : diff < 0 ? 'down' : '')}>{diff > 0 ? '+' : ''}{diff || '±0'}</span>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : <p className="note">Your first games move your rating the most. It settles after about 10 to 15 games.</p>}
          </section>
          <InstallCard />
        </aside>
      </div>

      <div className="features">
        <div><Scale /><b>Even matches</b><p>Paired within 50 points, never more than 150 apart. A 2000 never meets a 300.</p></div>
        <div><Trend /><b>No sandbagging</b><p>You're matched at no lower than 100 below your best rating, so losing on purpose doesn't pay.</p></div>
        <div><Shield /><b>Fair-play checked</b><p>Stockfish reviews every game, and a person looks at anything that plays like an engine.</p></div>
      </div>

      {q && (
        <div className="scrim">
          <div className="dlg" role="dialog" aria-label="Finding an opponent" style={{ textAlign: 'center' }}>
            <div className="rings"><Pawn /></div>
            <h3>Finding an opponent</h3>
            <p className="sub" style={{ margin: '4px 0 0' }}>{q.tc} · within ±{q.band} of your rating</p>
            <p className="timer">{fmtWait(Date.now() - q.since)}</p>
            <div className="row"><button type="button" onClick={() => live.send({ t: 'unqueue' })}>Cancel</button></div>
          </div>
        </div>
      )}
    </>
  );
}
