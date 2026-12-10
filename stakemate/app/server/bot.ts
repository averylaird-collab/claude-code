// The computer opponent: Stockfish with ten levels, like Lichess's "play with the computer".
// Low levels also play a share of random moves, because even Stockfish's lowest skill setting is too strong for beginners.
import { Chess } from 'chess.js';
import { Engine, enginePath } from './analysis.ts';

export interface Level { random: number; skill: number; depth: number; movetime: number; minDelay: number }
export const LEVELS: Level[] = [
  { random: 0.45, skill: 0, depth: 1, movetime: 50, minDelay: 500 },    // 1
  { random: 0.30, skill: 0, depth: 2, movetime: 100, minDelay: 500 },   // 2
  { random: 0.18, skill: 2, depth: 3, movetime: 150, minDelay: 500 },   // 3
  { random: 0.08, skill: 4, depth: 5, movetime: 200, minDelay: 450 },   // 4
  { random: 0.03, skill: 7, depth: 7, movetime: 300, minDelay: 400 },   // 5
  { random: 0, skill: 10, depth: 9, movetime: 400, minDelay: 350 },     // 6
  { random: 0, skill: 13, depth: 11, movetime: 600, minDelay: 300 },    // 7
  { random: 0, skill: 16, depth: 13, movetime: 800, minDelay: 250 },    // 8
  { random: 0, skill: 18, depth: 16, movetime: 1000, minDelay: 200 },   // 9
  { random: 0, skill: 20, depth: 22, movetime: 1500, minDelay: 200 },   // 10
];

const randomMove = (moves: string[]) => {
  const c = new Chess();
  for (const m of moves) c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
  const legal = c.moves({ verbose: true });
  if (!legal.length) return null;
  const m = legal[Math.floor(Math.random() * legal.length)];
  return m.from + m.to + (m.promotion ?? '');
};

/** One shared Stockfish process for all computer games, separate from the fair-play analysis engine. */
export class Bot {
  private engine: Engine | null = null;
  private starting: Promise<Engine | null> | null = null;

  private async getEngine() {
    if (this.engine) return this.engine;
    this.starting ??= (async () => {
      const path = enginePath();
      if (!path) { console.warn('Stockfish not found: the computer opponent will play random moves.'); return null; }
      const e = new Engine(path);
      try { await e.init(); this.engine = e; return e; } catch (x) { console.error('Computer opponent engine failed to start:', (x as Error).message); e.quit(); return null; }
      finally { this.starting = null; }
    })();
    return this.starting;
  }

  /** Pick the computer's move for the position after `moves`. Never throws: falls back to a random legal move. */
  async move(moves: string[], level: number): Promise<string | null> {
    const L = LEVELS[Math.min(LEVELS.length, Math.max(1, level)) - 1];
    if (Math.random() < L.random) return randomMove(moves);
    const e = await this.getEngine();
    if (e) {
      try { const best = await e.bestMove(moves, L); if (best) return best; }
      catch (x) { console.error('Computer opponent engine error:', (x as Error).message); e.quit(); this.engine = null; }
    }
    return randomMove(moves);
  }
  quit() { this.engine?.quit(); this.engine = null; }
}
