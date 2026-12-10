import { useEffect, useState } from 'react';
import { api, type Me, type Profile, type GameRow } from './api.ts';

const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function outcome(g: GameRow, uid: number) {
  if (g.result === 'aborted') return { text: 'Aborted', cls: '' };
  if (g.result === '1/2-1/2') return { text: 'Draw', cls: '' };
  const won = (g.result === '1-0') === (g.white_id === uid);
  return { text: won ? 'Won' : 'Lost', cls: won ? 'up' : 'down' };
}

export function ProfilePage({ name, me }: { name: string; me: Me }) {
  const [p, setP] = useState<Profile | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { setP(null); setErr(''); api<Profile>('/users/' + encodeURIComponent(name)).then(setP).catch(e => setErr(e.message)); }, [name]);
  if (err) return <section className="card"><h2>{err}</h2></section>;
  if (!p) return <p className="sub">Loading…</p>;
  return (
    <div className="grid">
      <section className="card">
        <h2>Recent games</h2>
        {p.games.length === 0 ? <p className="sub">No games yet.</p> : (
          <table>
            <thead><tr><th>Opponent</th><th>Clock</th><th>Result</th><th className="num">Rating</th><th className="num">Date</th></tr></thead>
            <tbody>
              {p.games.map(g => {
                const white = g.white_id === p.id, o = outcome(g, p.id), diff = white ? g.white_diff : g.black_diff;
                return (
                  <tr key={g.id}>
                    <td><a href={'#/u/' + (white ? g.black_name : g.white_name)} style={{ color: 'inherit' }}>{white ? g.black_name : g.white_name}</a> <span className="pill">{white ? 'as white' : 'as black'}</span></td>
                    <td>{g.tc}</td>
                    <td><a href={'#/game/' + g.id} className={o.cls}>{o.text}</a>{g.under_review ? <span className="pill open" style={{ marginLeft: 6 }}>under review</span> : null}</td>
                    <td className={'num ' + (diff > 0 ? 'up' : diff < 0 ? 'down' : '')}>{diff > 0 ? '+' : ''}{diff || '±0'}</td>
                    <td className="num">{date(g.ended_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <aside className="card">
        <h2>{p.username}{p.id === me.id ? ' (you)' : ''}</h2>
        <p className="sub">{p.online ? 'Online now' : 'Offline'} · joined {date(p.joined)}{p.banned ? ' · suspended' : ''}</p>
        {(['blitz', 'rapid'] as const).map(k => (
          <div className="stat" key={k}><span>{k === 'blitz' ? 'Blitz' : 'Rapid'}</span><b>{p.ratings[k].rating}{p.ratings[k].provisional ? '?' : ''} <small style={{ color: 'var(--soft)', fontWeight: 500 }}>· {p.ratings[k].games} games</small></b></div>
        ))}
        {p.puzzles && <div className="stat"><span>Puzzles</span><b>{p.puzzles.rating} <small style={{ color: 'var(--soft)', fontWeight: 500 }}>· {p.puzzles.solved} of {p.puzzles.played} solved</small></b></div>}
        <p className="note">A ? means the rating is still settling. It firms up after about 10–15 games.</p>
      </aside>
    </div>
  );
}
