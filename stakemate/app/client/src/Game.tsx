import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { GameView, GameClock, Color } from '../../shared/protocol.ts';
import { api, type Me, type GameRow } from './api.ts';
import { useLive } from './live.tsx';
import { Board } from './Board.tsx';
import { go } from './nav.ts';
import { play, moveSound } from './sound.ts';
import { useSettings } from './settings.ts';
import { CameraPanel, stopCamera, useRecorder } from './proctor.tsx';
import { CLS, EvalBar, EvalGraph, ReviewSummary, isError, useReview } from './GameReview.tsx';

const fmtClock = (ms: number) => {
  const s = Math.max(0, ms) / 1000;
  return s < 10 ? s.toFixed(1) : `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, '0')}`;
};
const REASON: Record<string, string> = {
  checkmate: 'by checkmate', resignation: 'by resignation', time: 'on time', stalemate: 'by stalemate', agreement: 'by agreement',
  'threefold repetition': 'by repetition', 'insufficient material': 'by insufficient material', 'fifty-move rule': 'by the 50-move rule', 'no first move': 'nobody moved in time', abandoned: 'left unfinished', 'aborted by a player': 'a player left before it began',
  'camera off': 'camera or screen sharing was off too long', 'camera check failed': 'a camera was off before the game began',
};

interface Shown { review?: 'open' | 'refunded'; white: { id: number; name: string; rating: number; provisional?: boolean }; black: Shown['white']; tc: GameClock; bot?: { level: number; color: Color }; moves: string[]; result?: string; reason?: string; ended: boolean; diff?: { w: number; b: number } }

const shownBot = (g?: GameView) => !!g?.bot;

function fromRow(g: GameRow): Shown {
  return { white: { id: g.white_id, name: g.white_name, rating: g.white_rating }, black: { id: g.black_id, name: g.black_name, rating: g.black_rating },
    tc: g.tc, moves: g.moves ? g.moves.split(' ') : [], result: g.result, reason: g.reason, ended: true, diff: { w: g.white_diff, b: g.black_diff },
    review: g.under_review ? 'open' : g.refunded ? 'refunded' : undefined };
}

export function GamePage({ id, me, onEnd }: { id: string; me: Me; onEnd(): void }) {
  const live = useLive();
  const rec = live.games[id];
  const [stored, setStored] = useState<Shown | null>(null);
  const [missing, setMissing] = useState(false);
  const [ply, setPly] = useState<number | null>(null); // null = follow the latest move
  const [confirm, setConfirm] = useState(false);
  const [, tick] = useState(0);

  // Not a game we're receiving? Ask to watch it, and fall back to the saved copy if it has finished.
  useEffect(() => {
    if (rec) return;
    // Opening a game link straight away: ask to watch once connected (this runs again when the connection opens).
    if (live.connected) live.send({ t: 'watch', gameId: id });
    api<{ live: boolean; game: GameRow | GameView }>('/games/' + id).then(r => { if (!r.live) setStored(fromRow(r.game as GameRow)); }).catch(() => setMissing(true));
  }, [id, !!rec, live.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const g = rec?.game;
  const ended = g ? g.status === 'ended' : !!stored;
  // A finished game may go to fair-play review: check the saved copy when the game ends, and again a little later.
  const [review, setReview] = useState<Shown['review']>();
  useEffect(() => {
    if (!ended || shownBot(g)) return;
    let n = 0;
    const check = () => api<{ live: boolean; game: GameRow }>('/games/' + id).then(r => { if (!r.live) setReview(r.game.under_review ? 'open' : r.game.refunded ? 'refunded' : undefined); }).catch(() => {});
    check(); const t = setInterval(() => (++n > 6 ? clearInterval(t) : check()), 10_000);
    return () => clearInterval(t);
  }, [ended, id]); // eslint-disable-line react-hooks/exhaustive-deps
  const settings = useSettings();

  // Sounds: a chime when a live game starts or ends, a tap or knock for each new move.
  const heard = useRef<{ id: string; moves: number; status: string } | null>(null);
  useEffect(() => {
    if (!g) return;
    const prev = heard.current;
    heard.current = { id: g.id, moves: g.moves.length, status: g.status };
    if (!prev || prev.id !== g.id) { if (g.status === 'started' && g.moves.length === 0) play('start'); return; }
    if (g.moves.length > prev.moves) play(moveSound(g.sans.at(-1) ?? ''));
    if (prev.status === 'started' && g.status === 'ended') setTimeout(() => play('end'), 150);
  }, [g]);
  // A quiet double tick, once per game, when your own clock drops under 10 seconds.
  const warned = useRef<string | null>(null);
  useEffect(() => {
    if (!g || !rec || g.status !== 'started' || g.tc === 'none' || !g.clockRunning || warned.current === g.id) return;
    const mine = g.white.id === me.id ? 'w' : g.black.id === me.id ? 'b' : null;
    if (!mine || g.turn !== mine) return;
    const ms = g.clocks[mine] - (Date.now() - rec.at);
    if (ms > 0 && ms < 10_000) { warned.current = g.id; play('lowtime'); }
  });
  useEffect(() => { if (ended && g) onEnd(); }, [ended]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!g || g.status !== 'started') return; const t = setInterval(() => tick(n => n + 1), 100); return () => clearInterval(t); }, [g?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown: Shown | null = g ? { review, white: g.white, black: g.black, tc: g.tc, bot: g.bot, moves: g.moves, result: g.result, reason: g.reason, ended, diff: g.ratingDiff } : stored;
  // Game review, once Stockfish has been through the game (not for aborted games or games against the computer).
  const { review: rv, waiting: rvWaiting } = useReview(id, !!shown?.ended && !shown.bot && shown.result !== 'aborted');
  // "Find a better move": replaying the position before one of your mistakes.
  const [retry, setRetry] = useState<{ i: number; result?: 'right' | 'wrong' | 'shown'; san?: string } | null>(null);
  const jump = (p: number | null) => { setRetry(null); setPly(p); };
  const fens = useMemo(() => {
    const c = new Chess(), out = [c.fen()], sans: string[] = [];
    for (const m of shown?.moves ?? []) { try { sans.push(c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }).san); out.push(c.fen()); } catch { break; } }
    return { out, sans };
  }, [shown?.moves.join(' ')]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fair play: tell the server when this page is hidden or loses focus during a rated game (it only counts on your move).
  const reportLeave = !!g && g.status === 'started' && g.rated && (g.white.id === me.id || g.black.id === me.id);
  useEffect(() => {
    if (!reportLeave) return;
    let last = 0;
    const left = () => { const now = Date.now(); if (now - last > 2000) { last = now; live.send({ t: 'blur', gameId: id }); } };
    const vis = () => { if (document.visibilityState === 'hidden') left(); };
    document.addEventListener('visibilitychange', vis); window.addEventListener('blur', left);
    return () => { document.removeEventListener('visibilitychange', vis); window.removeEventListener('blur', left); };
  }, [reportLeave, id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Camera-checked matches: send camera and screen pictures while the game is on, and switch both off when it ends.
  const cameraGame = !!g?.camera && (g.white.id === me.id || g.black.id === me.id);
  useRecorder(id, cameraGame && g!.status === 'started');
  useEffect(() => { if (cameraGame && g!.status === 'ended') stopCamera(); }, [cameraGame, g?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (missing && !shown) return <section className="card"><h2>Game not found</h2><p className="sub">It may have been aborted before it started.</p><a href="#/play">Back to Play</a></section>;
  if (!shown) return <p className="sub">Loading game…</p>;

  const myColor: Color | null = shown.white.id === me.id ? 'w' : shown.black.id === me.id ? 'b' : null;
  const orient: Color = myColor ?? 'w';
  const total = shown.moves.length, at = ply ?? total;
  const playing = !!g && g.status === 'started' && !!myColor;
  const rvMove = rv && at > 0 ? rv.moves[at - 1] : undefined;
  const mover: Color = at % 2 === 1 ? 'w' : 'b';
  // While retrying, the board shows the position before the mistake and lets you move.
  const fen = retry ? fens.out[retry.i] : fens.out[Math.min(at, fens.out.length - 1)];
  const canMove = retry ? retry.result !== 'right' && retry.result !== 'shown' : playing && ply === null && g!.turn === myColor;
  const tryMove = (uci: string) => {
    if (!retry || !rv) return;
    const m = rv.moves[retry.i], ok = uci === m.best || !!m.good?.includes(uci);
    let san = uci;
    try { const c = new Chess(fens.out[retry.i]); san = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san; } catch { return; }
    setRetry({ i: retry.i, result: ok ? 'right' : 'wrong', san });
    play(ok ? 'promote' : 'check');
  };
  // Mistakes to step between: yours, or everyone's when you're watching.
  const errors = rv ? rv.moves.map((m, i) => (isError(m.c) && (!myColor || (i % 2 === 0 ? 'w' : 'b') === myColor) ? i + 1 : 0)).filter(Boolean) : [];
  const prevErr = [...errors].reverse().find(p => p < at), nextErr = errors.find(p => p > at);
  const badge = !retry && rvMove && (rvMove.c === 'great' || rvMove.c === 'best' || isError(rvMove.c))
    ? { sq: shown.moves[at - 1].slice(2, 4), text: CLS[rvMove.c].mark, cls: rvMove.c } : undefined;
  const arrow = retry ? (retry.result === 'shown' || retry.result === 'right' ? rv?.moves[retry.i].best : undefined) : rvMove && isError(rvMove.c) ? rvMove.best : undefined;

  const botThinking = !!g?.bot && g.status === 'started' && g.turn === g.bot.color;
  const clock = (c: Color) => {
    if (!g) return null;
    if (g.tc === 'none') return g.bot?.color === c && botThinking ? <div className="clock thinking" aria-live="polite">Thinking…</div> : null;
    const running = g.status === 'started' && g.clockRunning && g.turn === c;
    const ms = running ? g.clocks[c] - (Date.now() - rec!.at) : g.clocks[c];
    return <div className={'clock' + (running ? ' run' : '') + (running && ms < 20000 ? ' low' : '')} aria-label={`${c === 'w' ? 'White' : 'Black'} clock`}>{fmtClock(ms)}</div>;
  };
  const firstMoveLeft = g?.firstMoveDeadline ? Math.max(0, g.firstMoveDeadline - (g.serverNow + (Date.now() - rec!.at))) : 0;
  const bar = (c: Color) => {
    const p = c === 'w' ? shown.white : shown.black, d = shown.diff?.[c];
    return (
      <div className="pbar">
        <span className="nm">{p.id === 0 ? <>{p.name}<small className="tag">computer</small></> : <><a href={'#/u/' + p.name} style={{ color: 'inherit' }}>{p.name}</a><small>{p.rating}{p.provisional ? '?' : ''}{shown.ended && d ? <b className={d > 0 ? 'up' : 'down'}> {d > 0 ? '+' : ''}{d}</b> : null}</small></>}</span>
        {clock(c)}
      </div>
    );
  };
  const opp: Color = orient === 'w' ? 'b' : 'w';

  let headline = '';
  if (shown.ended) {
    const r = shown.result;
    headline = r === 'aborted' ? 'Game aborted' : r === '1/2-1/2' ? 'Draw' : myColor ? ((r === '1-0') === (myColor === 'w') ? 'You won' : 'You lost') : r === '1-0' ? 'White won' : 'Black won';
  }
  const send = (t: 'resign' | 'draw' | 'abort') => live.send({ t, gameId: id });
  const offerFromOpp = g?.drawOffer && myColor && g.drawOffer !== myColor;

  return (
    <div className="game">
      <div className="side">
        {bar(opp)}
        <div className={'bwrap' + (rv ? ' has-eval' : '')}>
          {rv && <EvalBar cp={rv.evals[retry ? retry.i : Math.min(at, rv.evals.length - 1)]} orientation={orient} />}
          <Board fen={fen} orientation={orient} lastMove={retry ? (retry.i > 0 ? shown.moves[retry.i - 1] : undefined) : at > 0 ? shown.moves[at - 1] : undefined}
            canMove={canMove} onMove={retry ? tryMove : uci => live.send({ t: 'move', gameId: id, uci })} arrow={arrow} badge={badge} />
        </div>
        {bar(orient)}
      </div>
      <section className="card">
        <h2>{shown.ended ? headline : myColor ? (canMove ? 'Your move' : botThinking ? 'Stockfish is thinking' : "Opponent's move") : 'Watching'}</h2>
        <p className="sub">{shown.tc === 'none' ? 'No clock' : shown.tc} · {shown.bot ? `Computer level ${shown.bot.level} · not rated` : `${g?.camera ? 'Camera-checked · ' : ''}${g?.arena ? g.arena.name + ' · ' : ''}${g?.source === 'friend' ? 'Friend challenge · ' : ''}${g && !g.rated ? 'Casual · not rated' : 'Rated'}`}{shown.ended && shown.reason ? ` · ${REASON[shown.reason] ?? shown.reason}` : ''}</p>
        {playing && !g!.clockRunning && firstMoveLeft > 0 && (
          <p className="note">{g!.turn === myColor ? 'Make your first move' : 'Waiting for the first move'} — {Math.ceil(firstMoveLeft / 1000)} s before the game is aborted.</p>
        )}
        {g?.camera && g.status === 'started' && <CameraPanel g={g} me={myColor} serverOffset={g.serverNow - rec!.at} />}
        {shown.review === 'open' && <p className="review-note"><b>Under fair-play review.</b> A reviewer is checking this game. Ratings stand unless cheating is confirmed; if it is, the other player gets back the points they lost.</p>}
        {shown.review === 'refunded' && <p className="review-note"><b>Fair-play decision.</b> A player in this game was suspended, and rating points lost to them were given back.</p>}
        {shown.ended && myColor && shown.result !== 'aborted' && shown.diff && (!g || g.rated) && (
          <div className="result"><span className="pot">{shown.diff[myColor] > 0 ? '+' : ''}{shown.diff[myColor]}</span> rating</div>
        )}

        {rvWaiting && !rv && <p className="rv-wait"><span className="spin" aria-hidden="true" />Stockfish is reviewing this game. It usually takes under a minute.</p>}
        {rv && (
          <div className="rv">
            <h3>Game review</h3>
            <ReviewSummary review={rv} names={{ w: shown.white.name, b: shown.black.name }} me={myColor} />
            <EvalGraph review={rv} at={retry ? retry.i : at} onPick={p => jump(p >= total ? null : p)} />
            <div className="rv-note" aria-live="polite">
              {retry ? (
                retry.result === 'right' ? <p><b className="ok">Correct!</b> {retry.san} is {retry.san === rv.moves[retry.i].bestSan ? 'the best move' : 'just as strong as the best move'} here.</p>
                : retry.result === 'shown' ? <p>The best move was <b>{rv.moves[retry.i].bestSan}</b>, shown by the arrow.</p>
                : retry.result === 'wrong' ? <p><b className="bad">Not quite.</b> {retry.san} isn't the best here. Try another move.</p>
                : <p>Find a better move for {retry.i % 2 === 0 ? 'White' : 'Black'} than {fens.sans[retry.i]}. Tap a piece to try.</p>
              ) : at === 0 ? <p className="sub">Step through the moves to see what Stockfish thinks of each one.</p>
                : rvMove && (
                  <p>
                    <b className={'mk ' + rvMove.c}>{Math.ceil(at / 2)}{mover === 'w' ? '.' : '…'} {fens.sans[at - 1]}{CLS[rvMove.c].mark}</b> is {CLS[rvMove.c].line}.
                    {rvMove.bestSan && (isError(rvMove.c) || rvMove.c === 'good' || rvMove.c === 'excellent') && <> Best was <b>{rvMove.bestSan}</b>.</>}
                  </p>
                )}
              <div className="row">
                {retry ? (
                  <>
                    {retry.result !== 'right' && retry.result !== 'shown' && <button type="button" onClick={() => setRetry({ i: retry.i, result: 'shown' })}>Show answer</button>}
                    <button type="button" onClick={() => setRetry(null)}>Back to the game</button>
                    {nextErr !== undefined && (retry.result === 'right' || retry.result === 'shown') && <button type="button" className="primary" onClick={() => jump(nextErr)}>Next mistake</button>}
                  </>
                ) : (
                  <>
                    {rvMove && isError(rvMove.c) && myColor === mover && rvMove.best && <button type="button" className="primary" onClick={() => setRetry({ i: at - 1 })}>Find a better move</button>}
                    <button type="button" disabled={prevErr === undefined} onClick={() => prevErr !== undefined && jump(prevErr)}>Previous mistake</button>
                    <button type="button" disabled={nextErr === undefined} onClick={() => nextErr !== undefined && jump(nextErr)}>Next mistake</button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="moves" aria-label="Moves">
          {Array.from({ length: Math.ceil(fens.sans.length / 2) }, (_, i) => [
            <span key={'n' + i}>{i + 1}.</span>,
            ...[0, 1].map(k => {
              const idx = i * 2 + k, san = fens.sans[idx], c = rv?.moves[idx]?.c;
              return <span key={idx} className={'mv' + (idx + 1 === at && !retry ? ' cur' : '') + (c ? ' ' + c : '')} onClick={() => san && jump(idx + 1 === total ? null : idx + 1)}>{san ?? ''}{c && CLS[c].mark ? <i className={'mk ' + c}>{CLS[c].mark}</i> : null}</span>;
            }),
          ])}
        </div>
        <div className="replay" aria-label="Step through moves">
          <button type="button" aria-label="First move" onClick={() => jump(0)}>⏮</button>
          <button type="button" aria-label="Previous move" onClick={() => jump(Math.max(0, at - 1))}>◀</button>
          <button type="button" aria-label="Next move" onClick={() => jump(at + 1 >= total ? null : at + 1)}>▶</button>
          <button type="button" aria-label="Latest move" onClick={() => jump(null)}>⏭</button>
        </div>

        {playing && (
          <div className="row" style={{ marginTop: 14 }}>
            {total < 2 ? <button type="button" onClick={() => send('abort')}>Abort</button> : (
              <>
                {!shown.bot && (
                  <button type="button" className={offerFromOpp ? 'primary' : ''} disabled={g!.drawOffer === myColor} onClick={() => send('draw')}>
                    {offerFromOpp ? 'Accept draw' : g!.drawOffer === myColor ? 'Draw offered' : 'Offer draw'}
                  </button>
                )}
                <button type="button" onClick={() => (settings.confirmResign ? setConfirm(true) : send('resign'))}>Resign</button>
              </>
            )}
          </div>
        )}
        {offerFromOpp && <p className="note">Your opponent offers a draw.</p>}
        {shown.ended && (
          <div className="row" style={{ marginTop: 14 }}>
            {myColor && shown.bot && <button type="button" className="primary" onClick={() => live.send({ t: 'bot', level: shown.bot!.level, tc: shown.tc, color: myColor })}>Rematch</button>}
            {myColor && g?.arena && <button type="button" className="primary" onClick={() => go('arena/' + g.arena!.id)}>Back to the arena</button>}
            {myColor && !shown.bot && !g?.camera && !g?.arena && shown.tc !== 'none' && <button type="button" className="primary" onClick={() => { live.send({ t: 'queue', tc: shown.tc as Exclude<GameClock, 'none'> }); go('play'); }}>New {shown.tc} game</button>}
            <button type="button" onClick={() => go('play')}>Back to Play</button>
          </div>
        )}
        {shown.ended && myColor && g?.arena && shown.result !== 'aborted' && (
          <p className="note">Your next arena game starts in a few seconds. <button type="button" className="linkbtn" onClick={() => live.send({ t: 'arena-pause', id: g.arena!.id })}>Pause the arena</button></p>
        )}
        {!shown.bot && <p className="fp"><i />Fair-play check by Stockfish after the game.</p>}
      </section>

      {confirm && (
        <div className="scrim" onClick={() => setConfirm(false)}>
          <div className="dlg" role="dialog" aria-label="Resign?" onClick={e => e.stopPropagation()}>
            <h3>Resign this game?</h3>
            <p className="sub">Your opponent wins and ratings update.</p>
            <div className="row">
              <button type="button" onClick={() => setConfirm(false)}>Keep playing</button>
              <button type="button" className="primary" onClick={() => { send('resign'); setConfirm(false); }}>Resign</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
