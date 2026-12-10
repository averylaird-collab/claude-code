import { useEffect, useState } from 'react';
import { api, type Flag, type CameraGame } from './api.ts';

const pct = (x: number) => Math.round(x * 100) + '%';

function CameraGames() {
  const [games, setGames] = useState<CameraGame[] | null>(null);
  useEffect(() => { api<{ games: CameraGame[] }>('/proctor').then(r => setGames(r.games)).catch(() => setGames([])); }, []);
  if (!games?.length) return null;
  return (
    <section className="card" style={{ marginTop: 22 }}>
      <h2>Camera-checked games</h2>
      <p className="sub">Spot-check the camera and screen pictures of recent camera games. Pictures are deleted after 30 days unless the game is under review.</p>
      <ul className="list">
        {games.map(g => (
          <li key={g.id}>
            <span className="who"><b>{g.white_name} vs {g.black_name}</b><span>{g.tc} · {g.result}{g.reason ? ` · ${g.reason}` : ''} · {new Date(g.ended_at).toLocaleString()} · {g.snaps} pictures</span></span>
            <a className="chip" href={'#/camera/' + g.id} style={{ textDecoration: 'none' }}><b>View</b></a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReviewPage() {
  const [flags, setFlags] = useState<Flag[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<{ flags: Flag[] }>('/review').then(r => setFlags(r.flags)).catch(e => setErr(e.message));
  useEffect(() => { load(); }, []);
  const decide = async (f: Flag, action: 'clear' | 'ban') => {
    if (action === 'ban' && !confirm(`Suspend ${f.username}? They won't be able to play.`)) return;
    try {
      const r = await api<{ refunded: number }>(`/review/${f.game_id}/${f.color}`, { action });
      if (action === 'ban') alert(`${f.username} is suspended. ${r.refunded ? `${r.refunded} opponent${r.refunded === 1 ? '' : 's'} got back the rating points they lost to them.` : 'No opponents needed rating points back.'}`);
      load();
    } catch (x) { setErr((x as Error).message); }
  };
  const open = flags?.filter(f => f.review_status === 'open').length ?? 0;
  return (
    <>
    <section className="card">
      <h2>Fair-play review</h2>
      <p className="sub">Stockfish flags engine-like games and signs of two accounts working together. A flag is a reason to look, not proof: check the game and the player's history before deciding. {flags && `${open} waiting for review.`}</p>
      <p className="note">The evidence score compares the player with honest players of the same rating: 0 is typical, and the higher it is, the less likely honest play is. One game flags at 3, a run of games at 3.5. Even think times (low evenness) and leaving the page on their move are supporting signs only.</p>
      {err && <p className="err">{err}</p>}
      {flags && flags.length === 0 && <p className="sub">Nothing flagged yet.</p>}
      <ul className="list">
        {flags?.map(f => (
          <li key={f.game_id + f.color} style={{ alignItems: 'flex-start' }}>
            <div className="who" style={{ flex: '1 1 320px' }}>
              <b><a href={'#/u/' + f.username}>{f.username}</a> <span className={'pill' + (f.review_status === 'open' ? ' open' : '')}>{f.review_status}</span></b>
              <span>{f.white_name} vs {f.black_name} · {f.tc} · {f.result} · played {f.color === 'w' ? 'white' : 'black'} at {f.rating} · <a href={'#/game/' + f.game_id}>open game</a>{f.camera ? <> · <a href={'#/camera/' + f.game_id}>camera recording</a></> : null}</span>
              <p className="note" style={{ margin: '6px 0' }}>{f.flag_reason}</p>
              {f.moves_analyzed === 0 && !(f.details.evidence?.n) ? <p className="sub" style={{ margin: 0 }}>Too short to judge the moves. Check the accounts' other games.</p> : <div className="stats">
                {f.details.z !== undefined && <div><span>Evidence, this game</span><b>{f.details.z}</b></div>}
                <div><span>Evidence, last {f.recent.games} games</span><b>{f.recent.z}</b></div>
                {f.details.expTop1 != null && <div><span>Top move, typical at {f.rating}</span><b>{pct(f.details.expTop1)}</b></div>}
                {f.details.timing && <div><span>Avg. think time</span><b>{f.details.timing.avgSecs}s</b></div>}
                {f.details.timing && <div><span>Think-time evenness</span><b>{f.details.timing.evenness}</b></div>}
                {f.details.pageLeaves !== undefined && <div><span>Left page on their move</span><b>{f.details.pageLeaves}×</b></div>}
                <div><span>Avg. centipawn loss</span><b>{Math.round(f.acpl)}</b></div>
                <div><span>Expected at {f.rating}</span><b>~{f.expectedAcpl}</b></div>
                <div><span>Engine top move</span><b>{pct(f.top1_rate)}</b></div>
                <div><span>Moves judged</span><b>{f.moves_analyzed}</b></div>
                <div><span>Last {f.history.games} {f.history.games === 1 ? "game" : "games"}</span><b>{Math.round(f.history.acpl)} / {pct(f.history.top1)}</b></div>
                <div><span>Flags in those</span><b>{f.history.flags ?? 0}</b></div>
              </div>}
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
    <CameraGames />
    </>
  );
}
