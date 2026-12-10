// Fair-play scoring: how far a player's moves are from what an honest player of their rating does.
//
// For every judged move we know, from Stockfish, the best move and how clear it was (the gap to the second-best
// move). A model fitted on real human games (fairplay-model.json, made by tools/fairplay-fit.py) gives, for a
// player of a given rating in that kind of position: the chance of finding the top move, and the usual loss.
// Comparing what the player actually did with those expectations gives two "evidence scores" (z-scores): how
// many standard deviations more top moves, and less loss, than an honest player. Evidence adds up across games,
// so a careful cheater who uses the engine only now and then is caught over a run of games.
//
// A flag only sends the player to a person for review. It never bans anyone by itself.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Line { uci: string; cp: number }
/**
 * One judged move: winning chances lost (thousandths), whether it was Stockfish's top move, and how clear the best
 * move was (winning chances between the best and second-best move). Using winning chances rather than raw
 * centipawns means a slip in a won position counts for less, so won positions can still be judged: an engine user
 * who gets an early advantage keeps producing evidence instead of dropping out of the analysis.
 */
export interface MoveFact { loss: number; top1: boolean; gap: number }
/** Sums that add up across moves and games. */
export interface Evidence { n: number; top1: number; expTop1: number; varTop1: number; loss: number; expLoss: number; varLoss: number }

interface Model { gaps: number[]; top1: number[]; loss: number[]; lossVar: number[]; lossCap: number; opening: number; decided: number; zScale: number; flagGame: number; flagPattern: number; minGameMoves: number; minPatternMoves: number }
export const MODEL: Model = JSON.parse(readFileSync(join(import.meta.dirname, 'fairplay-model.json'), 'utf8'));

export const EMPTY: Evidence = { n: 0, top1: 0, expTop1: 0, varTop1: 0, loss: 0, expLoss: 0, varLoss: 0 };

/** The judged moves of one side. Skips the opening, positions already won or lost, and forced moves. */
export function moveFacts(pos: Line[][], moves: string[], color: 'w' | 'b'): MoveFact[] {
  const out: MoveFact[] = [];
  for (let i = color === 'w' ? 0 : 1; i < moves.length; i += 2) {
    const here = pos[i], next = pos[i + 1];
    if (i < MODEL.opening || !here?.length || !next?.length) continue;
    const best = here[0].cp;
    if (Math.abs(best) >= MODEL.decided || here.length < 2) continue;
    const k = here.findIndex(l => l.uci === moves[i]);
    const played = k >= 0 ? here[k].cp : -next[0].cp;
    out.push({ loss: Math.max(0, win(best) - win(played)), top1: k === 0, gap: win(best) - win(here[1].cp) });
  }
  return out;
}

/** Stockfish's score (centipawns) as winning chances, in thousandths. */
export const win = (cp: number) => 1000 / (1 + Math.exp(-0.004 * cp));
const gapBin = (gap: number) => { const g = MODEL.gaps; for (let i = 0; i < g.length - 1; i++) if (gap < g[i + 1]) return i; return g.length - 2; };
function features(rating: number, gap: number) {
  const r = (rating - 1500) / 500, x = new Array(MODEL.gaps.length - 1).fill(0);
  x[gapBin(gap)] = 1;
  return [...x, r, r * (gap < 50 ? 1 : 0)];
}
const dot = (w: number[], x: number[]) => w.reduce((s, v, i) => s + v * x[i], 0);

/** What an honest player of this rating would be expected to do on these moves, next to what was played. */
export function evidence(facts: MoveFact[], rating: number): Evidence {
  const e = { ...EMPTY };
  for (const f of facts) {
    const x = features(rating, f.gap), p = 1 / (1 + Math.exp(-dot(MODEL.top1, x)));
    e.n++;
    e.top1 += f.top1 ? 1 : 0; e.expTop1 += p; e.varTop1 += p * (1 - p);
    e.loss += Math.min(f.loss, MODEL.lossCap) / 100; e.expLoss += Math.max(0, dot(MODEL.loss, x)); e.varLoss += MODEL.lossVar[gapBin(f.gap)];
  }
  return e;
}
export function addEvidence(a: Evidence, b: Evidence): Evidence {
  return { n: a.n + b.n, top1: a.top1 + b.top1, expTop1: a.expTop1 + b.expTop1, varTop1: a.varTop1 + b.varTop1, loss: a.loss + b.loss, expLoss: a.expLoss + b.expLoss, varLoss: a.varLoss + b.varLoss };
}

/** Evidence scores: more top moves than expected, less loss than expected, and the two combined. */
export function scores(e: Evidence) {
  const zTop1 = e.varTop1 > 0 ? (e.top1 - e.expTop1) / Math.sqrt(e.varTop1) : 0;
  const zLoss = e.varLoss > 0 ? (e.expLoss - e.loss) / Math.sqrt(e.varLoss) : 0;
  return { zTop1, zLoss, z: (zTop1 + zLoss) / Math.SQRT2 / MODEL.zScale };
}

export interface Judgement { flagged: boolean; z: number; reason: string }
const pct = (x: number) => `${Math.round(x * 100)}%`;
/** Plain-language summary for the reviewer, and whether it crosses the flag line. */
export function judge(e: Evidence, rating: number, scope: 'game' | 'pattern', games = 1): Judgement {
  const min = scope === 'game' ? MODEL.minGameMoves : MODEL.minPatternMoves, line = scope === 'game' ? MODEL.flagGame : MODEL.flagPattern;
  const { z } = scores(e);
  if (e.n < min || z < line) return { flagged: false, z, reason: '' };
  const where = scope === 'game' ? 'In this game' : `Over the last ${games} games`;
  return {
    flagged: true, z,
    reason: `${where} they matched Stockfish's first choice on ${pct(e.top1 / e.n)} of ${e.n} judged moves (an honest ${Math.round(rating)} player: about ${pct(e.expTop1 / e.n)}) ` +
      `and gave away ${((e.loss / e.n) * 10).toFixed(1)}% winning chances a move (usual: about ${((e.expLoss / e.n) * 10).toFixed(1)}%). Evidence score ${z.toFixed(1)}, flag line ${line}.`,
  };
}

/** Think-time summary for one side (shown to reviewers, not used to flag): engine users are often unnaturally even. */
export function timing(times: number[], color: 'w' | 'b') {
  const mine = times.filter((_, i) => i % 2 === (color === 'w' ? 0 : 1) && i >= MODEL.opening).map(t => t / 1000);
  if (mine.length < 5) return null;
  const mean = mine.reduce((a, b) => a + b, 0) / mine.length;
  const sd = Math.sqrt(mine.reduce((a, b) => a + (b - mean) ** 2, 0) / mine.length);
  return { moves: mine.length, avgSecs: Math.round(mean * 10) / 10, evenness: mean > 0 ? Math.round((sd / mean) * 100) / 100 : 0 };
}
