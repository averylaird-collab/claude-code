import { useEffect, useState } from 'react';
import { api, type Flag } from './api.ts';

const pct = (x: number) => Math.round(x * 100) + '%';

export function ReviewPage() {
  const [flags, setFlags] = useState<Flag[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<{ flags: Flag[] }>('/review').then(r => setFlags(r.flags)).catch(e => setErr(e.message));
  useEffect(() => { load(); }, []);
  const decide = async (f: Flag, action: 'clear' | 'ban') => {
    if (action === 'ban' && !confirm(`Suspend ${f.username}? They won't be able to play.`)) return;
    try { await api(`/review/${f.game_id}/${f.color}`, { action }); load(); } catch (x) { setErr((x as Error).message); }
  };
  const open = flags?.filter(f => f.review_status === 'open').length ?? 0;
  return (
    <section className="card">
      <h2>Fair-play review</h2>
      <p className="sub">Stockfish flags engine-like games. A flag is a reason to look, not proof: check the game and the player's history before deciding. {flags && `${open} waiting for review.`}</p>
      {err && <p className="err">{err}</p>}
      {flags && flags.length === 0 && <p className="sub">Nothing flagged yet.</p>}
      <ul className="list">
        {flags?.map(f => (
          <li key={f.game_id + f.color} style={{ alignItems: 'flex-start' }}>
            <div className="who" style={{ flex: '1 1 320px' }}>
              <b><a href={'#/u/' + f.username}>{f.username}</a> <span className={'pill' + (f.review_status === 'open' ? ' open' : '')}>{f.review_status}</span></b>
              <span>{f.white_name} vs {f.black_name} · {f.tc} · {f.result} · played {f.color === 'w' ? 'white' : 'black'} at {f.rating} · <a href={'#/game/' + f.game_id}>open game</a></span>
              <p className="note" style={{ margin: '6px 0' }}>{f.flag_reason}</p>
              <div className="stats">
                <div><span>Avg. centipawn loss</span><b>{Math.round(f.acpl)}</b></div>
                <div><span>Expected at {f.rating}</span><b>~{f.expectedAcpl}</b></div>
                <div><span>Engine top move</span><b>{pct(f.top1_rate)}</b></div>
                <div><span>Moves judged</span><b>{f.moves_analyzed}</b></div>
                <div><span>Last {f.history.games} {f.history.games === 1 ? "game" : "games"}</span><b>{Math.round(f.history.acpl)} / {pct(f.history.top1)}</b></div>
                <div><span>Flags in those</span><b>{f.history.flags}</b></div>
              </div>
            </div>
            {f.review_status === 'open' && (
              <span className="row" style={{ flex: '0 1 220px' }}>
                <button type="button" onClick={() => decide(f, 'clear')}>Clear</button>
                <button type="button" className="primary" onClick={() => decide(f, 'ban')}>Suspend</button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
