// Puzzles: find the best move. They come from the Lichess puzzle database (CC0), picked by scripts/make-puzzles.py.
// As in Lichess, the first move of each puzzle is the opponent's; then the player answers. Progress (puzzle rating,
// counts, streaks, recently seen puzzles) is saved to the account; the server keeps the score.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { Board } from './Board.tsx';
import { play, moveSound } from './sound.ts';
import { useLive } from './live.tsx';
import { api } from './api.ts';

type Puzzle = [id: string, fen: string, moves: string, rating: number, themes: string];
interface Progress { rating: number; played: number; solved: number; streak: number; best: number; seen: string[] }

// Before puzzle progress was saved to accounts it lived in the browser under this key: it's moved over once.
const OLD_KEY = 'sm.puzzles';
async function loadProgress(): Promise<Progress> {
  const server = await api<Progress>('/puzzles/progress');
  const old = localStorage.getItem(OLD_KEY);
  if (!old) return server;
  localStorage.removeItem(OLD_KEY);
  try { return server.played > 0 ? server : await api<Progress>('/puzzles/import', JSON.parse(old)); } catch { return server; }
}

let all: Promise<Puzzle[]> | null = null;
const fetchPuzzles = () => (all ??= fetch('/puzzles.json').then(r => r.json() as Promise<Puzzle[]>).catch(e => { all = null; throw e; }));

/** A puzzle near the player's rating that they haven't seen lately. */
function pick(list: Puzzle[], p: Progress): Puzzle {
  const seen = new Set(p.seen);
  for (const range of [100, 200, 400, 3000]) {
    const near = list.filter(x => Math.abs(x[3] - p.rating) <= range && !seen.has(x[0]));
    if (near.length) return near[Math.floor(Math.random() * near.length)];
  }
  return list[Math.floor(Math.random() * list.length)];
}

const THEME: Record<string, string> = {
  mate: 'Checkmate', mateIn1: 'Mate in 1', mateIn2: 'Mate in 2', mateIn3: 'Mate in 3', mateIn4: 'Mate in 4', fork: 'Fork', pin: 'Pin',
  skewer: 'Skewer', discoveredAttack: 'Discovered attack', discoveredCheck: 'Discovered check', doubleCheck: 'Double check', sacrifice: 'Sacrifice',
  deflection: 'Deflection', attraction: 'Attraction', hangingPiece: 'Hanging piece', trappedPiece: 'Trapped piece', backRankMate: 'Back-rank mate',
  smotheredMate: 'Smothered mate', promotion: 'Promotion', advancedPawn: 'Advanced pawn', kingsideAttack: 'Kingside attack', queensideAttack: 'Queenside attack',
  defensiveMove: 'Defensive move', quietMove: 'Quiet move', zugzwang: 'Zugzwang', intermezzo: 'In-between move', clearance: 'Clearance',
  capturingDefender: 'Remove the defender', exposedKing: 'Exposed king', interference: 'Interference', xRayAttack: 'X-ray', rookEndgame: 'Rook endgame',
  pawnEndgame: 'Pawn endgame', bishopEndgame: 'Bishop endgame', knightEndgame: 'Knight endgame', queenEndgame: 'Queen endgame', attackingF2F7: 'Attack on f2/f7',
};
const PIECE: Record<string, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

type Status = 'loading' | 'error' | 'intro' | 'play' | 'wrong' | 'solved' | 'failed';

export function PuzzlesPage() {
  const live = useLive();
  const [list, setList] = useState<Puzzle[] | null>(null);
  const [prog, setProg] = useState<Progress>({ rating: 1200, played: 0, solved: 0, streak: 0, best: 0, seen: [] });
  const [repeat, setRepeat] = useState(false); // a puzzle tried before: doesn't count again
  const [pz, setPz] = useState<Puzzle | null>(null);
  const [step, setStep] = useState(0);          // moves of the solution played so far
  const [status, setStatus] = useState<Status>('loading');
  const [missed, setMissed] = useState(false);  // got a move wrong at least once
  const [change, setChange] = useState<number | null>(null);
  const [hint, setHint] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const moves = pz ? pz[2].split(' ') : [];
  const chess = useMemo(() => {
    const c = new Chess(pz?.[1]);
    for (const m of moves.slice(0, step)) c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
    return c;
  }, [pz, step]); // eslint-disable-line react-hooks/exhaustive-deps
  const me = pz ? (new Chess(pz[1]).turn() === 'w' ? 'b' : 'w') : 'w';

  const start = (l: Puzzle[], p: Progress) => {
    clearTimeout(timer.current);
    const next = pick(l, p);
    setPz(next); setStep(0); setStatus('intro'); setMissed(false); setChange(null); setHint(false); setRepeat(false);
    // The opponent's move that sets up the puzzle, after a short pause.
    timer.current = setTimeout(() => { setStep(1); setStatus('play'); play(moveSound(sanOf(next[1], next[2].split(' ')[0]))); }, 700);
  };
  useEffect(() => {
    Promise.all([fetchPuzzles(), loadProgress()])
      .then(([l, p]) => { setList(l); setProg(p); start(l, p); })
      .catch(() => setStatus('error'));
    return () => clearTimeout(timer.current);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = (won: boolean) => {
    if (!pz) return;
    const id = pz[0];
    api<{ progress: Progress; change: number; counted: boolean }>('/puzzles/result', { id, won })
      .then(r => { setProg(r.progress); if (r.counted) setChange(r.change); else setRepeat(true); })
      .catch(() => setProg(p => ({ ...p, seen: [...p.seen, id] })));
  };

  const onMove = (uci: string) => {
    if (!pz || (status !== 'play' && status !== 'wrong')) return;
    const want = moves[step];
    const c = new Chess(chess.fen());
    let san = '';
    try { san = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san; } catch { return; }
    // Any checkmate counts, even if it isn't the move in the answer.
    if (uci !== want && !c.isCheckmate()) {
      play('capture');
      if (!missed) { setMissed(true); finish(false); }
      setStatus('wrong');
      return;
    }
    play(moveSound(san));
    const done = step + 1 >= moves.length || c.isCheckmate();
    if (done) {
      setStep(moves.length); setStatus(missed ? 'failed' : 'solved');
      if (!missed) finish(true);
      setTimeout(() => play('end'), 200);
      return;
    }
    setStep(step + 1); setStatus('play'); setHint(false);
    // The opponent's reply.
    timer.current = setTimeout(() => { play(moveSound(sanOf(c.fen(), moves[step + 1]))); setStep(step + 2); }, 450);
  };

  const showSolution = () => {
    if (!pz) return;
    if (!missed) { setMissed(true); finish(false); }
    clearTimeout(timer.current);
    let s = step;
    const tick = () => { if (s >= moves.length) { setStatus('failed'); return; } s += 1; setStep(s); play('move'); timer.current = setTimeout(tick, 600); };
    setStatus('failed'); tick();
  };

  if (status === 'loading') return <p className="sub">Loading puzzles…</p>;
  if (status === 'error' || !list || !pz) return <section className="card"><h2>Puzzles didn't load</h2><p className="sub">Check your connection and try again.</p><button type="button" onClick={() => location.reload()}>Try again</button></section>;

  const over = status === 'solved' || status === 'failed';
  const side = me === 'w' ? 'White' : 'Black';
  const lastMove = step > 0 ? moves[step - 1] : undefined;
  const nextPiece = !over && step < moves.length ? PIECE[chess.get(moves[step].slice(0, 2) as never)?.type ?? 'p'] : '';
  const themes = pz[4].split(' ').filter(Boolean).map(t => THEME[t] ?? t);
  const q = live.queue;

  return (
    <div className="game puzzles">
      <div className="side">
        <Board fen={chess.fen()} orientation={me} lastMove={lastMove} canMove={(status === 'play' || status === 'wrong') && chess.turn() === me} onMove={onMove} />
      </div>
      <section className="card pz-card" data-puzzle={pz[0]} data-step={step}>
        <p className="eyebrow">Puzzle{q ? ' · while you wait' : ''}</p>
        <h2>
          {status === 'intro' ? 'Get ready…'
            : status === 'play' ? (step > 1 ? 'Good. Keep going.' : `Find the best move for ${side}`)
            : status === 'wrong' ? "That's not it. Try again."
            : status === 'solved' ? 'Solved!' : 'Solution shown'}
        </h2>
        <p className="sub">
          {status === 'wrong' ? 'Look for checks, captures and threats.'
            : over ? `Puzzle rating ${pz[3]}${themes.length ? ' · ' + themes.join(', ') : ''}`
            : `You play ${side}. ${moves.length > 2 ? `${Math.ceil((moves.length - 1) / 2)} moves to find.` : 'One move to find.'}`}
        </p>
        {change !== null && <p className={'pz-change ' + (change >= 0 ? 'up' : 'down')}>{change >= 0 ? '+' : ''}{change} · your puzzle rating is {prog.rating}</p>}
        {repeat && <p className="note">You've tried this puzzle before, so it doesn't change your rating.</p>}
        {hint && !over && nextPiece && <p className="pz-hint">Hint: move your {nextPiece}.</p>}
        <div className="row" style={{ marginTop: 14 }}>
          {over
            ? <button type="button" className="primary" onClick={() => start(list, prog)}>Next puzzle</button>
            : <>
                {!hint && <button type="button" onClick={() => setHint(true)} disabled={status === 'intro'}>Hint</button>}
                <button type="button" onClick={showSolution} disabled={status === 'intro'}>Show solution</button>
                <button type="button" className="linkbtn" onClick={() => { if (!missed && step > 1) finish(false); start(list, prog); }}>Skip</button>
              </>}
        </div>
        <div className="pz-stats">
          <div><span>Puzzle rating</span><b>{prog.rating}</b></div>
          <div><span>Solved</span><b>{prog.solved}<small> / {prog.played}</small></b></div>
          <div><span>Streak</span><b>{prog.streak}<small> best {prog.best}</small></b></div>
        </div>
        <p className="note">Puzzles from the <a href="https://database.lichess.org/#puzzles" target="_blank" rel="noreferrer">Lichess puzzle database</a> (free to use, CC0). Your puzzle rating is saved to your account and is separate from your game rating.</p>
      </section>
    </div>
  );
}

function sanOf(fen: string, uci: string) {
  try { return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san; } catch { return ''; }
}
