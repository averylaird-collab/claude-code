// Arena tournaments (server/arena.ts): a list of arenas (#/arena) and one arena's live standings (#/arena/<id>).
// Join, and you're paired again a few seconds after each game until the arena ends. Wins 2, draws 1, and after two
// wins in a row you're on fire: wins count double.
import { useEffect, useState } from 'react';
import type { ArenaView, TimeControl } from '../../shared/protocol.ts';
import { api, type Me } from './api.ts';
import { useLive } from './live.tsx';
import { go } from './nav.ts';

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};
/** Time left until the arena starts or ends, by the server's clock. */
export function arenaWhen(a: ArenaView, offset: number, now = Date.now()) {
  const t = now + offset;
  if (a.status === 'finished') return 'Finished';
  if (a.status === 'created' || t < a.startsAt) return `Starts in ${clock(a.startsAt - t)}`;
  return t >= a.endsAt ? 'Last games finishing' : `Ends in ${clock(a.endsAt - t)}`;
}
const useTick = (ms = 1000) => { const [, set] = useState(0); useEffect(() => { const t = setInterval(() => set(n => n + 1), ms); return () => clearInterval(t); }, [ms]); };

/** One arena, kept live: fetched once, then updated by the server while this page is open. */
function useArena(id: string): { arena: ArenaView | null; offset: number; missing: boolean } {
  const live = useLive();
  const [first, setFirst] = useState<{ arena: ArenaView; at: number } | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => { api<ArenaView>('/arenas/' + id).then(a => setFirst({ arena: a, at: Date.now() })).catch(() => setMissing(true)); }, [id]);
  useEffect(() => {
    if (!live.connected) return;
    live.send({ t: 'arena-watch', id, on: true });
    return () => live.send({ t: 'arena-watch', id, on: false });
  }, [id, live.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const pushed = live.arenas[id];
  const cur = pushed && (!first || pushed.at >= first.at) ? pushed : first;
  return { arena: cur?.arena ?? null, offset: cur ? cur.arena.serverNow - cur.at : 0, missing };
}

export function ArenaPage({ id, me }: { id?: string; me: Me }) {
  return id ? <ArenaDetail id={id} me={me} /> : <ArenaList me={me} />;
}

function ArenaList({ me }: { me: Me }) {
  const [data, setData] = useState<{ open: ArenaView[]; recent: ArenaView[] } | null>(null);
  const [at, setAt] = useState(Date.now());
  const load = () => api<{ open: ArenaView[]; recent: ArenaView[] }>('/arenas').then(d => { setData(d); setAt(Date.now()); }).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, []);
  useTick();
  if (!data) return <p className="sub">Loading arenas…</p>;
  const offset = (a: ArenaView) => a.serverNow - at;
  return (
    <div className="arena-list">
      <section className="card">
        <p className="eyebrow">Arena tournaments</p>
        <h1 className="serif-h">Play as many games as you can</h1>
        <p className="sub">Join an arena and you're paired again a few seconds after each game, until time runs out. Most points wins.</p>
        <ArenaRules />
      </section>
      {data.open.map(a => (
        <a key={a.id} className="card arena-row" href={'#/arena/' + a.id}>
          <div><b>{a.name}</b><small>{a.tc} · {Math.round((a.endsAt - a.startsAt) / 60_000)} min · {a.players} {a.players === 1 ? 'player' : 'players'}{a.status === 'started' ? ` · ${a.playing} ${a.playing === 1 ? 'game' : 'games'} on` : ''}</small></div>
          <span className={'pill ' + (a.status === 'started' ? 'open' : '')}>{arenaWhen(a, offset(a))}</span>
        </a>
      ))}
      {me.admin && <StartArena onMade={a => go('arena/' + a.id)} />}
      {data.recent.length > 0 && (
        <section className="card">
          <h2>Recent winners</h2>
          <ul className="mini">
            {data.recent.map(a => (
              <li key={a.id}><a className="opp" href={'#/arena/' + a.id} style={{ textDecoration: 'none' }}>{a.name}<small>{new Date(a.endsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })} · {a.players} players</small></a>
                <span className="d">{a.standings[0] ? `🏆 ${a.standings[0].name} · ${a.standings[0].score}` : 'no games'}</span></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Admins only: start an arena now or soon, e.g. for a test night with friends. */
function StartArena({ onMade }: { onMade(a: ArenaView): void }) {
  const [tc, setTc] = useState<TimeControl>('3+2');
  const [minutes, setMinutes] = useState(30);
  const [startsIn, setStartsIn] = useState(2);
  const [err, setErr] = useState('');
  return (
    <section className="card">
      <h2>Start an arena</h2>
      <p className="sub">Only you see this. Hourly arenas run on their own; start one here for a game night.</p>
      <div className="arena-form">
        <label>Clock<div className="seg">{(['3+2', '5+0', '10+0'] as const).map(t => <button key={t} type="button" aria-pressed={tc === t} onClick={() => setTc(t)}>{t}</button>)}</div></label>
        <label>Length<div className="seg">{[15, 30, 60].map(m => <button key={m} type="button" aria-pressed={minutes === m} onClick={() => setMinutes(m)}>{m} min</button>)}</div></label>
        <label>Starts<div className="seg">{[0, 2, 5, 10].map(m => <button key={m} type="button" aria-pressed={startsIn === m} onClick={() => setStartsIn(m)}>{m ? `in ${m} min` : 'now'}</button>)}</div></label>
      </div>
      {err && <p className="err">{err}</p>}
      <button type="button" className="primary" onClick={() => api<ArenaView>('/arenas', { tc, minutes, startsIn }).then(onMade).catch(e => setErr(e.message))}>Start arena</button>
    </section>
  );
}

function ArenaRules() {
  return (
    <ul className="arena-rules">
      <li><b>2</b><span>points for a win, 1 for a draw</span></li>
      <li><b>🔥</b><span>Two wins in a row and you're on fire: wins count double until you stop winning</span></li>
      <li><b>½</b><span>Draws in the first 10 moves don't score</span></li>
      <li><b>✓</b><span>Games are rated, and checked for fair play</span></li>
    </ul>
  );
}

function ArenaDetail({ id, me }: { id: string; me: Me }) {
  const live = useLive();
  const { arena: a, offset, missing } = useArena(id);
  useTick();
  if (missing && !a) return <section className="card"><h2>Arena not found</h2><a href="#/arena">All arenas</a></section>;
  if (!a) return <p className="sub">Loading arena…</p>;
  const mine = a.standings.find(s => s.userId === me.id);
  const joined = !!mine && !mine.paused;
  const over = a.status === 'finished';
  const inGame = live.activeGameId && live.games[live.activeGameId]?.game.arena?.id === a.id ? live.activeGameId : null;
  const podium = over ? a.standings.slice(0, 3) : [];
  return (
    <div className="arena">
      <section className="card arena-head">
        <p className="eyebrow"><a href="#/arena">Arenas</a> · {a.tc} · {Math.round((a.endsAt - a.startsAt) / 60_000)} min</p>
        <h1 className="serif-h">{a.name}</h1>
        <p className="arena-when">{arenaWhen(a, offset)}<span> · {a.players} {a.players === 1 ? 'player' : 'players'}{a.status === 'started' ? ` · ${a.playing} ${a.playing === 1 ? 'game' : 'games'} on` : ''}</span></p>
        {over ? (
          podium.length > 0 && (
            <div className="podium">
              {[1, 0, 2].map(i => podium[i] && (
                <div key={i} className={'step p' + (i + 1)}><span>{['🥇', '🥈', '🥉'][i]}</span><b>{podium[i].name}</b><small>{podium[i].score} points</small></div>
              ))}
            </div>
          )
        ) : me.guest ? (
          <p className="note">Arenas are rated. <a href="#/join">Create a free account</a> to play.</p>
        ) : me.banned ? null : (
          <div className="arena-me">
            {inGame ? <><p><b>You're playing.</b> Your next arena game starts a few seconds after this one.</p><a className="primary btnlink" href={'#/game/' + inGame}>Back to the board</a></>
              : joined ? <>
                <p><b>You're in.</b> {a.status === 'started' ? 'Finding your next opponent…' : 'Your first game starts when the arena does. Stay on the site.'}</p>
                <button type="button" onClick={() => live.send({ t: 'arena-pause', id: a.id })}>Pause</button>
              </>
              : <>
                <p>{mine ? 'Paused. Your points are kept.' : 'Play as many games as you can before time runs out.'}</p>
                <button type="button" className="primary" disabled={!!live.activeGameId} onClick={() => live.send({ t: 'arena-join', id: a.id })}>{mine ? 'Resume' : 'Join the arena'}</button>
              </>}
          </div>
        )}
      </section>
      <section className="card">
        <h2>Standings</h2>
        {a.standings.length === 0 ? <p className="sub">Nobody has joined yet.</p> : (
          <table className="standings">
            <thead><tr><th>#</th><th>Player</th><th className="sheet">Games</th><th>Points</th></tr></thead>
            <tbody>
              {a.standings.map(s => (
                <tr key={s.userId} className={s.userId === me.id ? 'me' : ''}>
                  <td>{s.rank}</td>
                  <td><span className={'dot' + (s.active ? ' on' : '')} aria-label={s.active ? 'playing' : 'away'} /><a href={'#/u/' + s.name}>{s.name}</a> <small>{s.rating}</small>{s.fire && <span className="fire" aria-label="on fire">🔥</span>}</td>
                  <td className="sheet">{s.sheet.split('').map((p, i) => <i key={i} className={'pt p' + p}>{p}</i>)}</td>
                  <td className="score">{s.score}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card"><h2>How it works</h2><ArenaRules /></section>
    </div>
  );
}

/** On the Play page: the arena that's on now or next. */
export function ArenaCard({ me }: { me: Me }) {
  const [a, setA] = useState<{ arena: ArenaView; at: number } | null>(null);
  useEffect(() => {
    const load = () => api<{ open: ArenaView[] }>('/arenas').then(d => {
      const pick = d.open.find(x => x.status === 'started') ?? d.open[0];
      setA(pick ? { arena: pick, at: Date.now() } : null);
    }).catch(() => {});
    load(); const t = setInterval(load, 20_000); return () => clearInterval(t);
  }, []);
  useTick();
  if (!a) return null;
  const v = a.arena;
  return (
    <a className="card arena-card" href={'#/arena/' + v.id}>
      <p className="eyebrow">Arena · {v.tc}</p>
      <h2>{v.name}</h2>
      <p className="sub">{arenaWhen(v, v.serverNow - a.at)} · {v.players} {v.players === 1 ? 'player' : 'players'}{v.standings[0]?.score ? ` · leader ${v.standings[0].name} (${v.standings[0].score})` : ''}</p>
      <span className={'btnlink' + (me.guest ? '' : ' primary')}>{me.guest ? 'Take a look' : v.status === 'started' ? 'Join now' : 'Open'}</span>
    </a>
  );
}
