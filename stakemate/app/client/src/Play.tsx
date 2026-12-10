import { useEffect, useState } from 'react';
import { TIME_CONTROLS, BOT_LEVELS, CAMERA, type TimeControl, type GameClock, type Color } from '../../shared/protocol.ts';
import { cameraSupported, stopCamera, useCameraGate } from './proctor.tsx';
import { api, type Me, type Profile } from './api.ts';
import { useLive } from './live.tsx';
import { Challenges } from './Friends.tsx';
import { InstallCard } from './Install.tsx';
import { MiniBoard } from './Board.tsx';
import { ArenaCard } from './Arena.tsx';
import { Chess } from 'chess.js';
import { SuspensionCard } from './Suspension.tsx';
import { Arrow, Bolt, Check, Hourglass, Pawn, Scale, Shield, Timer, Trend } from './Icons.tsx';

const TC_INFO: Record<TimeControl, { name: string; detail: string; Icon: typeof Bolt }> = {
  '3+2': { name: 'Blitz', detail: '3 min + 2 s a move', Icon: Bolt },
  '5+0': { name: 'Blitz', detail: '5 minutes each', Icon: Timer },
  '10+0': { name: 'Rapid', detail: '10 minutes each', Icon: Hourglass },
};
const fmtWait = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Late night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
interface Stats { online: number; playing: number; searching: number }
const LEVEL_NAME = (n: number) => n <= 2 ? 'Just learning' : n <= 4 ? 'Casual' : n <= 6 ? 'Club player' : n <= 8 ? 'Strong' : n === 9 ? 'Very strong' : 'Full strength';
const stored = <T extends string>(key: string, ok: readonly T[], fallback: T): T => { const v = localStorage.getItem(key) as T | null; return v && ok.includes(v) ? v : fallback; };

function ComputerCard({ disabled }: { disabled: string | null }) {
  const live = useLive();
  const [level, setLevel] = useState(() => Math.min(BOT_LEVELS, Math.max(1, Number(localStorage.getItem('sm.botLevel')) || 3)));
  const [color, setColor] = useState<Color | 'random'>(() => stored('sm.botColor', ['w', 'random', 'b'] as const, 'random'));
  const [clock, setClock] = useState<GameClock>(() => stored('sm.botClock', ['none', '3+2', '5+0', '10+0'] as const, 'none'));
  const save = (k: string, v: string | number) => localStorage.setItem(k, String(v));
  return (
    <section className="card">
      <h2>Play the computer</h2>
      <p className="sub">Stockfish at ten levels, just for fun. These games don't change your rating.</p>
      <p className="eyebrow">Level {level} · {LEVEL_NAME(level)}</p>
      <div className="levels" role="group" aria-label="Computer level">
        {Array.from({ length: BOT_LEVELS }, (_, i) => i + 1).map(n => (
          <button key={n} type="button" aria-pressed={level === n} aria-label={`Level ${n}`} onClick={() => { setLevel(n); save('sm.botLevel', n); }}>{n}</button>
        ))}
      </div>
      <div className="opts">
        <div>
          <p className="eyebrow">You play</p>
          <div className="seg" role="group" aria-label="Your color">
            {([['w', 'White'], ['random', 'Random'], ['b', 'Black']] as const).map(([v, label]) => (
              <button key={v} type="button" aria-pressed={color === v} onClick={() => { setColor(v); save('sm.botColor', v); }}>{label}</button>
            ))}
          </div>
        </div>
        <div>
          <p className="eyebrow">Clock</p>
          <div className="seg" role="group" aria-label="Clock">
            {(['none', '3+2', '5+0', '10+0'] as const).map(v => (
              <button key={v} type="button" aria-pressed={clock === v} onClick={() => { setClock(v); save('sm.botClock', v); }}>{v === 'none' ? 'No clock' : v}</button>
            ))}
          </div>
        </div>
      </div>
      <div className="go">
        <button type="button" disabled={!live.connected || !!disabled} onClick={() => live.send({ t: 'bot', level, tc: clock, color })}>
          Play level {level} <Arrow />
        </button>
      </div>
    </section>
  );
}

export function Play({ me, onMe }: { me: Me; onMe(): void }) {
  const live = useLive();
  const [tc, setTc] = useState<TimeControl>(() => { const v = localStorage.getItem('sm.tc'); return v && v in TIME_CONTROLS ? (v as TimeControl) : '5+0'; });
  const [stats, setStats] = useState<Stats | null>(null);
  const [cameraPref, setCamera] = useState(() => localStorage.getItem('sm.camera') === '1' && cameraSupported());
  const [casualPref, setCasual] = useState(() => localStorage.getItem('sm.casual') === '1');
  const casual = !!me.guest || (casualPref && !cameraPref), camera = !me.guest && cameraPref && !casual;
  const cam = useCameraGate();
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
        <h1>{me.suspension ? <>Hello, <em>{me.username}</em></> : me.guest ? <>Ready for a game?</> : <>Ready for a game, <em>{me.username}</em>?</>}</h1>
        {stats && (
          <div className="live-stats" aria-label="Right now on Prizemate">
            <span><i />{stats.online} online</span>
            <span>{stats.playing} {stats.playing === 1 ? 'game' : 'games'} in progress</span>
            {stats.searching > 0 && <span>{stats.searching} looking for a match</span>}
          </div>
        )}
      </header>

      {me.suspension && <div style={{ marginBottom: 22 }}><SuspensionCard me={me} onChange={onMe} /></div>}
      <div className="grid">
        <div className="stack">
        <section className="card">
          <h2>Choose your clock</h2>
          <p className="sub">{casual ? "You'll be paired with a player near your level. Casual games don't change ratings." : "You'll be paired with a player close to your rating."}</p>
          {!me.guest && (
            <div className="seg" role="group" aria-label="Rated or casual">
              <button type="button" aria-pressed={!casual} onClick={() => { setCasual(false); localStorage.setItem('sm.casual', '0'); }}>Rated</button>
              <button type="button" aria-pressed={casual} onClick={() => { setCasual(true); setCamera(false); localStorage.setItem('sm.casual', '1'); localStorage.setItem('sm.camera', '0'); }}>Casual</button>
            </div>
          )}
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
            <button className="primary" type="button" disabled={!live.connected || !!blocked}
              onClick={() => (camera ? cam.gate(() => live.send({ t: 'queue', tc, camera: true })) : live.send({ t: 'queue', tc, casual }))}>
              Play {tc}{camera ? ' on camera' : casual ? ' casual' : ''} <Arrow />
            </button>
            <p>{blocked ?? (casual
              ? <>Matched with someone near your level, guests included. Nobody's rating changes.</>
              : <>Matched within ±50 of your {perf} rating of <b>{r.rating}</b>{camera ? ', with another player on camera' : ''}, widening slowly if needed.</>)}</p>
          </div>
          {!me.guest && <label className="toggle camtoggle">
            <span><b><Shield className="ic" /> Camera-checked match</b><small>{cameraSupported()
              ? `Webcam on and whole screen shared, recorded for fair-play review. Cash matches of $${CAMERA.highStakesUsd}+ will work this way: try it free now. Computer only, 18+.`
              : 'Needs a computer with a webcam: phones and tablets can\'t share their screen.'}</small></span>
            <button type="button" role="switch" aria-checked={camera} aria-label="Camera-checked match" disabled={!cameraSupported()}
              onClick={() => { setCamera(!camera); localStorage.setItem('sm.camera', camera ? '0' : '1'); if (!camera) { setCasual(false); localStorage.setItem('sm.casual', '0'); } }}><i /></button>
          </label>}
        </section>
        <ComputerCard disabled={blocked} />
        </div>

        <aside className="stack">
          {!me.guest && <Challenges me={me} />}
          <ArenaCard me={me} />
          <DailyCard />
          {me.guest ? (
          <section className="card guest-card">
            <h2>Playing as a guest</h2>
            <p className="sub">You're <b>{me.username}</b>. Guests play the computer and casual games.</p>
            <ul className="mini guest-perks">
              <li>Get a rating and play rated games</li>
              <li>Add friends and challenge them</li>
              <li>Keep your games and settings on any device</li>
            </ul>
            <a className="primary btnlink" href="#/join">Create a free account</a>
            <p className="note">It takes a few seconds, and you keep the games you've played.</p>
          </section>
          ) : (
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
          )}
          <InstallCard />
        </aside>
      </div>

      <div className="features">
        <div><Scale /><b>Even matches</b><p>Paired within 50 points, never more than 150 apart. A 2000 never meets a 300.</p></div>
        <div><Trend /><b>No sandbagging</b><p>You're matched at no lower than 100 below your best rating, so losing on purpose doesn't pay.</p></div>
        <div><Shield /><b>Fair-play checked</b><p>Stockfish reviews every game, and a person looks at anything that plays like an engine.</p></div>
      </div>

      {cam.dialog}
      {q && (
        <div className="scrim">
          <div className="dlg" role="dialog" aria-label="Finding an opponent" style={{ textAlign: 'center' }}>
            <div className="rings"><Pawn /></div>
            <h3>Finding an opponent</h3>
            <p className="sub" style={{ margin: '4px 0 0' }}>{q.tc}{q.camera ? ' · camera-checked' : ''}{q.casual ? ' · casual · near your level' : ` · within ±${q.band} of your rating`}</p>
            <p className="timer">{fmtWait(Date.now() - q.since)}</p>
            {!q.camera && (
              <div className="wait-opts">
                <p className="eyebrow">While you wait</p>
                <a className="wait-opt" href="#/puzzles"><b>Solve puzzles</b><small>You keep your place in line</small></a>
                <button type="button" className="wait-opt" onClick={() => live.send({ t: 'bot', level: Math.min(BOT_LEVELS, Math.max(1, Number(localStorage.getItem('sm.botLevel')) || 3)), tc: 'none', color: 'random', keepQueue: true })}>
                  <b>Play the computer</b><small>It ends when we find your opponent</small>
                </button>
              </div>
            )}
            <div className="row"><button type="button" onClick={() => { live.send({ t: 'unqueue' }); if (q.camera) stopCamera(); }}>Cancel</button></div>
          </div>
        </div>
      )}
    </>
  );
}

/** On other pages: a slim reminder that you're still in line, with a way out. */
export function QueueBar() {
  const live = useLive(), q = live.queue;
  const [, tick] = useState(0);
  useEffect(() => { if (!q) return; const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t); }, [q]);
  if (!q) return null;
  return (
    <div className="queuebar" role="status">
      <span className="dot" /> Looking for a {q.tc}{q.casual ? ' casual' : ''} game · {fmtWait(Date.now() - q.since)}
      <span className="sub">We'll take you to the board when it starts.</span>
      <button type="button" className="linkbtn" onClick={() => live.send({ t: 'unqueue' })}>Stop looking</button>
    </div>
  );
}

/** The daily puzzle on the Play page: today's position, your streak, and whether you've done it yet. */
function DailyCard() {
  const [d, setD] = useState<{ number: number; puzzle: [string, string, string, number, string]; streak: number; mine: { solved: boolean; marks: string } | null; stats: { solved: number } } | null>(null);
  useEffect(() => { api<typeof d>('/daily').then(setD).catch(() => {}); }, []);
  if (!d) return null;
  // The position the player has to solve: after the opponent's first move.
  let fen = d.puzzle[1];
  try { const c = new Chess(fen), m = d.puzzle[2].split(' ')[0]; c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }); fen = c.fen(); } catch { /* show the start */ }
  const toMove = fen.split(' ')[1] === 'w' ? 'White' : 'Black';
  return (
    <a className="card daily-card" href="#/daily">
      <div className="daily-board"><MiniBoard fen={fen} /></div>
      <div>
        <p className="eyebrow">Daily puzzle #{d.number}</p>
        <h2>{d.mine ? (d.mine.solved ? 'Solved today' : 'Done for today') : `${toMove} to play`}</h2>
        <p className="sub">
          {d.streak > 0 ? <>🔥 {d.streak}-day streak{d.mine ? '' : '. Keep it going.'}</> : d.mine ? 'A new one at midnight.' : 'Same puzzle for everyone today.'}
          {d.stats.solved > 0 && <> · {d.stats.solved} solved</>}
        </p>
        <span className={'btnlink' + (d.mine ? '' : ' primary')}>{d.mine ? 'See your result' : 'Solve it'}</span>
      </div>
    </a>
  );
}
