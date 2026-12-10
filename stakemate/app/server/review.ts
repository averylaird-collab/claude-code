// Game review: turns the Stockfish pass that fair play already runs (top 3 moves with scores for every position) into
// what players see after a game: an evaluation for every position, a label for every move (best, mistake, blunder…),
// the better move where there was one, and an accuracy score for each side.
import { Chess } from 'chess.js';
import type { Line } from './fairplay.ts';

export type MoveClass = 'great' | 'best' | 'excellent' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';
export interface ReviewMove {
  c: MoveClass;
  /** Stockfish's move in the position before, when it wasn't the one played (UCI and SAN). */
  best?: string; bestSan?: string;
  /** For inaccuracies, mistakes and blunders: every move about as good as the best, for "find a better move". */
  good?: string[];
}
export interface Review {
  v: 1;
  /** Evaluation of every position from White's side, in centipawns (±1000 = a forced mate); index 0 is the start. */
  evals: number[];
  moves: ReviewMove[];
  accuracy: { w: number; b: number };
  counts: Record<'w' | 'b', Record<MoveClass, number>>;
}

const MATE = 1000;
/** Chance of winning (0–100) for the side with this many centipawns: the curve Lichess uses for its accuracy. */
export const winPct = (cp: number) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
/** Accuracy of one move (0–100) from the drop in winning chances it caused (Lichess's formula). */
const moveAccuracy = (drop: number) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * Math.max(0, drop)) - 3.1669));

function classify(drop: number, playedBest: boolean, onlyMove: boolean): MoveClass {
  if (playedBest) return onlyMove ? 'great' : 'best';
  if (drop < 2) return 'excellent';
  if (drop < 5) return 'good';
  if (drop < 10) return 'inaccuracy';
  if (drop < 20) return 'mistake';
  return 'blunder';
}

/** `pos[i]` is Stockfish's top moves (scores for the side to move) in the position before move i; `pos[n]` is the final one. */
export function buildReview(pos: Line[][], moves: string[]): Review {
  const chess = new Chess();
  const empty = (): Record<MoveClass, number> => ({ great: 0, best: 0, excellent: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 });
  const counts = { w: empty(), b: empty() }, accSum = { w: 0, b: 0 }, accN = { w: 0, b: 0 };
  const sans: string[] = [];
  const fens = [chess.fen()];
  for (const m of moves) {
    try { sans.push(chess.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }).san); fens.push(chess.fen()); }
    catch { break; }
  }
  const n = sans.length;
  // Score of position i for the side to move there. A position with no moves is the end: mate or a draw.
  const score = (i: number): number => {
    if (pos[i]?.length) return pos[i][0].cp;
    const c = new Chess(fens[i]);
    return c.isCheckmate() ? -MATE : 0;
  };
  const evals: number[] = [];
  for (let i = 0; i <= n; i++) evals.push(i % 2 === 0 ? score(i) : -score(i));
  const out: ReviewMove[] = [];
  for (let i = 0; i < n; i++) {
    const side = i % 2 === 0 ? 'w' : 'b', top = pos[i] ?? [];
    const before = winPct(score(i)), after = winPct(-score(i + 1));
    const bestMove = top[0]?.uci;
    const playedBest = !!bestMove && moves[i] === bestMove;
    // An "only move": the best move was far better than the second best, and the player found it.
    const onlyMove = playedBest && top.length > 1 && winPct(top[0].cp) - winPct(top[1].cp) >= 15 && i >= 6;
    const drop = Math.max(0, before - after);
    const c = classify(drop, playedBest, onlyMove);
    const r: ReviewMove = { c };
    if (bestMove && !playedBest) {
      r.best = bestMove;
      try { const t = new Chess(fens[i]); r.bestSan = t.move({ from: bestMove.slice(0, 2), to: bestMove.slice(2, 4), promotion: bestMove[4] }).san; } catch { delete r.best; }
      if (c === 'inaccuracy' || c === 'mistake' || c === 'blunder') r.good = top.filter(l => winPct(top[0].cp) - winPct(l.cp) < 3).map(l => l.uci);
    }
    out.push(r);
    counts[side][c]++;
    accSum[side] += moveAccuracy(drop); accN[side]++;
  }
  const acc = (s: 'w' | 'b') => (accN[s] ? Math.round(accSum[s] / accN[s] * 10) / 10 : 0);
  return { v: 1, evals, moves: out, accuracy: { w: acc('w'), b: acc('b') }, counts };
}
