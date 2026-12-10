// Fair-play analysis: replay each finished game through Stockfish and measure how engine-like each side played.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { evidence, moveFacts, type Evidence, type Line } from './fairplay.ts';

export interface SideStats { movesAnalyzed: number; acpl: number; top1Rate: number }
export interface Verdict { flagged: boolean; reason: string }

const OPENING_PLIES = 10;   // book moves say nothing about engine use
const DECIDED_CP = 500;     // positions already won or lost are skipped
const CLAMP = 1000;

export function enginePath(): string | null {
  for (const p of [process.env.STOCKFISH_PATH, '/usr/games/stockfish', '/usr/bin/stockfish', '/usr/local/bin/stockfish']) if (p && existsSync(p)) return p;
  return null;
}

/** A long-running Stockfish process speaking UCI. Commands are serialised. */
export class Engine {
  private proc: ChildProcessWithoutNullStreams;
  private waiters: { test: (l: string) => boolean; resolve: () => void; reject: (e: Error) => void }[] = [];
  private dead: Error | null = null;
  private lines: string[] = [];
  private chain: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    this.proc = spawn(path, [], { stdio: 'pipe' });
    createInterface({ input: this.proc.stdout }).on('line', l => {
      this.lines.push(l);
      const w = this.waiters[0];
      if (w && w.test(l)) { this.waiters.shift(); w.resolve(); }
    });
    // If Stockfish can't start or crashes, fail loudly instead of waiting forever.
    const fail = (e: Error) => { this.dead ??= e; for (const w of this.waiters.splice(0)) w.reject(this.dead); };
    this.proc.on('error', fail);
    this.proc.on('exit', code => fail(new Error(`Stockfish stopped (exit code ${code}).`)));
    this.proc.stdin.on('error', () => {});
  }
  private send(cmd: string) { if (!this.dead) this.proc.stdin.write(cmd + '\n'); }
  private until(test: (l: string) => boolean, ms = 60_000) {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.proc.kill(); reject(new Error('Stockfish did not answer in time.')); }, ms);
      this.waiters.push({ test, resolve: () => { clearTimeout(timer); resolve(); }, reject: e => { clearTimeout(timer); reject(e); } });
    });
  }

  async init() {
    this.send('uci'); await this.until(l => l === 'uciok');
    this.send('setoption name Threads value 1'); this.send('setoption name Hash value 32');
    this.send('isready'); await this.until(l => l === 'readyok');
  }

  /** Best move and score (centipawns, from the side to move) for the position after `moves`. */
  evaluate(moves: string[], depth: number): Promise<{ best: string; cp: number }> {
    const job = this.chain.then(async () => {
      this.lines = [];
      this.send(`position startpos${moves.length ? ' moves ' + moves.join(' ') : ''}`);
      this.send(`go depth ${depth}`);
      await this.until(l => l.startsWith('bestmove'));
      let cp = 0;
      for (const l of this.lines) {
        const m = / score (cp|mate) (-?\d+)/.exec(l);
        if (m && !/ multipv [2-9]/.test(l)) cp = m[1] === 'cp' ? Number(m[2]) : (Number(m[2]) > 0 ? CLAMP : -CLAMP);
      }
      const best = this.lines.find(l => l.startsWith('bestmove'))!.split(' ')[1];
      return { best, cp: Math.max(-CLAMP, Math.min(CLAMP, cp)) };
    });
    this.chain = job.catch(() => {});
    return job;
  }
  /** The top `multipv` moves with scores (centipawns, side to move), best first. */
  topMoves(moves: string[], o: { depth: number; multipv: number; skill?: number }): Promise<{ uci: string; cp: number }[]> {
    const job = this.chain.then(async () => {
      this.lines = [];
      this.send(`setoption name MultiPV value ${o.multipv}`);
      this.send(`setoption name Skill Level value ${o.skill ?? 20}`);
      this.send(`position startpos${moves.length ? ' moves ' + moves.join(' ') : ''}`);
      this.send(`go depth ${o.depth}`);
      await this.until(l => l.startsWith('bestmove'));
      this.send('setoption name MultiPV value 1');
      const byRank = new Map<number, { uci: string; cp: number }>();
      for (const l of this.lines) {
        const m = / depth (\d+) .*?multipv (\d+) .*?score (cp|mate) (-?\d+).*? pv (\S+)/.exec(l);
        if (!m || / (upper|lower)bound/.test(l)) continue;
        const cp = m[3] === 'cp' ? Number(m[4]) : (Number(m[4]) > 0 ? CLAMP : -CLAMP);
        byRank.set(Number(m[2]), { uci: m[5], cp: Math.max(-CLAMP, Math.min(CLAMP, cp)) });
      }
      return [...byRank.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
    });
    this.chain = job.catch(() => {});
    return job;
  }
  /** The move Stockfish would play at a given skill (0-20), depth and time limit, for the computer opponent. */
  bestMove(moves: string[], o: { skill: number; depth: number; movetime: number }): Promise<string | null> {
    const job = this.chain.then(async () => {
      this.lines = [];
      this.send(`setoption name Skill Level value ${o.skill}`);
      this.send(`position startpos${moves.length ? ' moves ' + moves.join(' ') : ''}`);
      this.send(`go depth ${o.depth} movetime ${o.movetime}`);
      await this.until(l => l.startsWith('bestmove'), o.movetime + 15_000);
      const best = this.lines.find(l => l.startsWith('bestmove'))?.split(' ')[1];
      return best && best !== '(none)' ? best : null;
    });
    this.chain = job.catch(() => {});
    return job;
  }
  quit() { this.send('quit'); this.proc.kill(); }
}

/**
 * Replay a finished game through Stockfish: for every position, the top 3 moves with scores. From that come the
 * classic numbers (average centipawn loss, engine-match rate) and the fair-play evidence (server/fairplay.ts).
 */
/** Stockfish's top 3 moves, with scores, in every position of a game (the final one included). */
export async function positions(engine: Engine, moves: string[], depth = Number(process.env.ANALYSIS_DEPTH) || 12): Promise<Line[][]> {
  const pos: Line[][] = [];
  for (let i = 0; i <= moves.length; i++) pos.push(await engine.topMoves(moves.slice(0, i), { depth, multipv: 3 }));
  return pos;
}

export async function analyseGame(engine: Engine, moves: string[], ratings: { w: number; b: number }, depth = Number(process.env.ANALYSIS_DEPTH) || 12,
  out?: { pos?: Line[][] }): Promise<Record<'w' | 'b', SideStats & { evidence: Evidence }>> {
  const pos = await positions(engine, moves, depth);
  if (out) out.pos = pos;
  const side = (c: 'w' | 'b') => {
    // Classic numbers, as before: centipawns, skipping the opening and positions already won or lost.
    let n = 0, loss = 0, top1 = 0;
    for (let i = c === 'w' ? 0 : 1; i < moves.length; i += 2) {
      if (i < OPENING_PLIES || !pos[i]?.length || !pos[i + 1]?.length || Math.abs(pos[i][0].cp) >= DECIDED_CP) continue;
      n++; loss += Math.max(0, pos[i][0].cp + pos[i + 1][0].cp); if (moves[i] === pos[i][0].uci) top1++;
    }
    return { movesAnalyzed: n, acpl: n ? loss / n : 0, top1Rate: n ? top1 / n : 0, evidence: evidence(moveFacts(pos, moves, c), ratings[c]) };
  };
  return { w: side('w'), b: side('b') };
}

/** Rough average centipawn loss for a human at a given rating. A starting point to tune with real games. */
export const expectedAcpl = (rating: number) => Math.max(15, 120 - rating * 0.04);

/** Phase 1 screening rule. A flag only sends the game to a person for review; it never bans anyone by itself. */
export function screen(s: SideStats, rating: number): Verdict {
  if (s.movesAnalyzed < 15) return { flagged: false, reason: '' };
  const exp = expectedAcpl(rating);
  if (s.acpl <= 10 && s.top1Rate >= 0.8)
    return { flagged: true, reason: `Near-perfect play: ${s.acpl.toFixed(0)} average loss, ${(s.top1Rate * 100).toFixed(0)}% engine moves` };
  if (s.acpl < exp * 0.4 && s.top1Rate >= 0.7)
    return { flagged: true, reason: `Far above rating: ${s.acpl.toFixed(0)} average loss vs about ${exp.toFixed(0)} expected at ${Math.round(rating)}, ${(s.top1Rate * 100).toFixed(0)}% engine moves` };
  return { flagged: false, reason: '' };
}
