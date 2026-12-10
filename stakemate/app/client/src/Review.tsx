import { useEffect, useState } from 'react';
import { api, type Flag, type CameraGame, type Appeal, type AccountAlert } from './api.ts';

const pct = (x: number) => Math.round(x * 100) + '%';

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function Appeals() {
  const [list, setList] = useState<Appeal[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<{ appeals: Appeal[] }>('/appeals').then(r => setList(r.appeals)).catch(e => setErr(e.message));
  useEffect(() => { load(); }, []);
  const decide = async (a: Appeal, action: 'overturn' | 'uphold') => {
    if (action === 'overturn' && !confirm(`Restore ${a.username}'s account?`)) return;
    const note = prompt(action === 'overturn' ? 'Note to the player (optional):' : 'Why the suspension stays (shown to the player):') ?? null;
    if (note === null) return;
    try { await api(`/appeals/${a.id}`, { action, note }); load(); } catch (x) { setErr((x as Error).message); }
  };
  if (!list?.length && !err) return null;
  const open = list?.filter(a => a.status === 'open').length ?? 0;
  return (
    <section className="card" style={{ marginBottom: 22 }}>
      <h2>Appeals</h2>
      <p className="sub">Suspended players can appeal once, within 30 days. Read their message with the evidence, then restore the account or keep the suspension. {open} waiting.</p>
      {err && <p className="err">{err}</p>}
      <ul className="list">
        {list?.map(a => (
          <li key={a.id} style={{ alignItems: 'flex-start' }}>
            <div className="who" style={{ flex: '1 1 320px' }}>
              <b><a href={'#/u/' + a.username}>{a.username}</a> <span className={'pill' + (a.status === 'open' ? ' open' : '')}>{a.status}</span></b>
              <span>Appealed {when(a.created_at)} · suspended by {a.banned_by_name ?? 'a reviewer'}{a.ban_game ? <> · <a href={'#/game/' + a.ban_game}>the game</a></> : null}</span>
              <p className="note" style={{ margin: '6px 0' }}>{a.ban_reason}</p>
              <blockquote className="appeal-msg">{a.message}</blockquote>
              {a.flags.length > 0 && <span>Flagged games: {a.flags.map((f, i) => <span key={f.game_id}>{i ? ', ' : ''}<a href={'#/game/' + f.game_id}>{f.tc} {new Date(f.ended_at).toLocaleDateString()}</a></span>)}</span>}
              {a.status !== 'open' && <span>Decided by {a.decided_by_name} {a.decided_at ? when(a.decided_at) : ''}{a.note ? `: ${a.note}` : ''}</span>}
            </div>
            {a.status === 'open' && (
              <span className="row" style={{ flex: '0 1 240px' }}>
                <button type="button" onClick={() => decide(a, 'uphold')}>Keep suspension</button>
                <button type="button" className="primary" onClick={() => decide(a, 'overturn')}>Restore account</button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Alerts() {
  const [list, setList] = useState<AccountAlert[] | null>(null);
  const load = () => api<{ alerts: AccountAlert[] }>('/alerts').then(r => setList(r.alerts)).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  const act = async (a: AccountAlert, action: 'suspend' | 'dismiss') => {
    if (action === 'suspend' && !confirm(`Suspend ${a.username} as a second account of ${a.other_name}? They can appeal.`)) return;
    await api(`/alerts/${a.id}`, { action }).catch(() => {}); load();
  };
  if (!list?.length) return null;
  return (
    <section className="card" style={{ marginBottom: 22 }}>
      <h2>Possible second accounts</h2>
      <p className="sub">These accounts used the same internet connection as a suspended player. Families and housemates share Wi-Fi, so look at their games and dates before deciding.</p>
      <ul className="list">
        {list.map(a => (
          <li key={a.id}>
            <span className="who"><b><a href={'#/u/' + a.username}>{a.username}</a></b><span>Joined {when(a.joined)} · same connection as suspended <a href={'#/u/' + a.other_name}>{a.other_name}</a>{a.other_reason ? ` (${a.other_reason})` : ''}</span></span>
            <button type="button" onClick={() => act(a, 'dismiss')}>Not the same person</button>
            <button type="button" className="primary" onClick={() => act(a, 'suspend')}>Suspend</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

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
    let note = '';
    if (action === 'ban') {
      if (!confirm(`Suspend ${f.username}? They won't be able to play, and they can appeal within 30 days.`)) return;
      const n = prompt('Anything to add to the reason the player sees? (optional)');
      if (n === null) return;
      note = n;
    }
    try {
      const r = await api<{ refunded: number }>(`/review/${f.game_id}/${f.color}`, { action, note });
      if (action === 'ban') alert(`${f.username} is suspended. ${r.refunded ? `${r.refunded} opponent${r.refunded === 1 ? '' : 's'} got back the rating points they lost to them.` : 'No opponents needed rating points back.'}`);
      load();
    } catch (x) { setErr((x as Error).message); }
  };
  const open = flags?.filter(f => f.review_status === 'open').length ?? 0;
  return (
    <>
    <Appeals />
    <Alerts />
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
