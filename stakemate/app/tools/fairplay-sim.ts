// Fair-play test bench. Plays simulated games with honest and cheating players, and records Stockfish's view of
// every position so detection rules can be measured and tuned without re-running the engine.
//
//   npx tsx tools/fairplay-sim.ts gen <out.ndjson> <shard> <shards> [gamesPerCell]
//   npx tsx tools/fairplay-sim.ts real <lichess-games.ndjson> <out.ndjson> <shard> <shards> [maxGames]
//
// "gen" output and "real" output share one format (one game per line): who played each side, the moves (UCI),
// seconds spent per move when known, and for every position Stockfish's top 3 moves with scores.
import { appendFileSync } from 'node:fs';
import { existsSync, readFileSync } from 'node:fs';
import { Chess } from 'chess.js';
import { Engine, enginePath } from '../server/analysis.ts';

export interface Line { uci: string; cp: number }
export interface SideInfo { kind: string; rating: number; player: string }
export interface Record_ { id: string; white: SideInfo; black: SideInfo; moves: string[]; secs?: number[]; tc?: number; pos: Line[][] }

const ANALYSIS_DEPTH = 12, ANALYSIS_PV = 3;

// ---------- a simple human model ----------
// Picks among Stockfish's top moves, preferring better ones; weaker players spread their choices wider and
// sometimes blunder outright. Temperatures were tuned so average centipawn loss lands near real games' values.
const temperature = (r: number) => 18 * 2 ** ((2200 - r) / 450);
const blunderRate = (r: number) => Math.min(0.12, Math.max(0.005, 0.05 * 2 ** ((1500 - r) / 400)));
const rnd = (n: number) => Math.floor(Math.random() * n);

function humanPick(cands: Line[], legal: string[], rating: number, ply: number): string {
  if (ply < 8) return cands[rnd(Math.min(4, cands.length))].uci; // varied, book-like openings
  if (Math.random() < blunderRate(rating)) return legal[rnd(legal.length)];
  const best = cands[0].cp, T = temperature(rating);
  const w = cands.map(c => Math.exp(-(best - c.cp) / T));
  let x = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < cands.length; i++) { x -= w[i]; if (x <= 0) return cands[i].uci; }
  return cands[0].uci;
}

// ---------- cheater types ----------
// Each decides, from the human's intended move, whether to consult the engine; then which engine move to play.
type Ctx = { human: string; humanLoss: number; ply: number };
interface Cheat { useEngine: (c: Ctx) => boolean; pick: (engine: Line[]) => string }
const best: Cheat['pick'] = e => e[0].uci;
const CHEATS: Record<string, Cheat> = {
  honest: { useEngine: () => false, pick: best },
  engine: { useEngine: () => true, pick: best },                                   // every move from the engine
  half: { useEngine: () => Math.random() < 0.5, pick: best },                      // engine on half the moves
  third: { useEngine: () => Math.random() < 0.3, pick: best },                     // engine on 30% of moves
  fifth: { useEngine: () => Math.random() < 0.15, pick: best },                    // engine on 15% of moves
  blundercheck: { useEngine: c => c.humanLoss >= 120, pick: best },                // plays normally, engine only to avoid mistakes
  second: { useEngine: () => true, pick: e => (e[1] && e[0].cp - e[1].cp <= 40 ? e[1].uci : e[0].uci) }, // avoids the top move when it can
};

async function playGame(eng: Engine, wKind: string, bKind: string, rating: number, id: string): Promise<{ moves: string[]; secs: number[] }> {
  const chess = new Chess(), moves: string[] = [], secs: number[] = [];
  let decided = 0;
  while (!chess.isGameOver() && moves.length < 100) {
    const kind = chess.turn() === 'w' ? wKind : bKind;
    const legal = chess.moves({ verbose: true }).map(m => m.lan);
    const cands = await eng.topMoves(moves, { depth: 8, multipv: Math.min(10, legal.length) });
    if (!cands.length) break;
    const human = humanPick(cands, legal, rating, moves.length);
    const humanLoss = cands[0].cp - (cands.find(c => c.uci === human)?.cp ?? cands[cands.length - 1].cp - 150);
    let mv = human;
    if (CHEATS[kind].useEngine({ human, humanLoss, ply: moves.length })) {
      const strong = await eng.topMoves(moves, { depth: 16, multipv: 2 });
      mv = CHEATS[kind].pick(strong.length ? strong : cands);
    }
    const r = chess.move({ from: mv.slice(0, 2), to: mv.slice(2, 4), promotion: mv[4] || undefined });
    moves.push(r.lan); secs.push(0);
    decided = Math.abs(cands[0].cp) >= 900 ? decided + 1 : 0;
    if (decided >= 6) break; // clearly decided: the rest says nothing about engine use
  }
  void id;
  return { moves, secs };
}

async function annotate(eng: Engine, moves: string[]): Promise<Line[][]> {
  const pos: Line[][] = [];
  for (let i = 0; i <= moves.length; i++) pos.push(await eng.topMoves(moves.slice(0, i), { depth: ANALYSIS_DEPTH, multipv: ANALYSIS_PV }));
  return pos;
}

async function gen(out: string, shard: number, shards: number, perCell: number) {
  const eng = new Engine(enginePath()!); await eng.init();
  // KINDS=engine,half limits which player types this process makes (to spread work over more processes).
  const kinds = process.env.KINDS ? process.env.KINDS.split(',') : Object.keys(CHEATS);
  const ratings = process.env.RATINGS ? process.env.RATINGS.split(',').map(Number) : [1000, 1400, 1800, 2200];
  // Resume: skip games already in the output file.
  const done = new Set(existsSync(out) ? readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).id) : []);
  let n = 0;
  for (const kind of kinds) for (const rating of ratings) for (let i = 0; i < perCell; i++) {
    if (n++ % shards !== shard) continue;
    if (done.has(`${kind}-${rating}-${i}`)) continue;
    const color = i % 2 === 0 ? 'w' : 'b';
    const player = `${kind}-${rating}-${Math.floor(i / 6)}`; // groups of six games = one "account" for pattern checks
    const id = `${kind}-${rating}-${i}`;
    const g = await playGame(eng, color === 'w' ? kind : 'honest', color === 'b' ? kind : 'honest', rating, id);
    const side = (k: string, me: boolean): SideInfo => ({ kind: me ? k : 'honest', rating, player: me ? player : `opp-${id}` });
    const rec: Record_ = { id, white: side(kind, color === 'w'), black: side(kind, color === 'b'), moves: g.moves, pos: await annotate(eng, g.moves) };
    appendFileSync(out, JSON.stringify(rec) + '\n');
    console.log(`[${shard}] ${id} ${g.moves.length} plies`);
  }
  eng.quit();
}

async function real(src: string, out: string, shard: number, shards: number, max: number) {
  const eng = new Engine(enginePath()!); await eng.init();
  const lines = readFileSync(src, 'utf8').split('\n').filter(Boolean);
  // SKIP=file: games already annotated (in that file) are not repeated.
  const skip = new Set(process.env.SKIP && existsSync(process.env.SKIP) ? readFileSync(process.env.SKIP, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).id) : []);
  let n = 0;
  for (const l of lines) {
    const g = JSON.parse(l);
    if (g.variant !== 'standard' || !g.moves || !g.clocks) continue;
    const sans: string[] = g.moves.split(' ');
    if (sans.length < 30) continue;
    if (n >= max) break;
    if (skip.has(g.id)) continue;
    if (n++ % shards !== shard) continue;
    const chess = new Chess(); const moves: string[] = [];
    try { for (const s of sans) moves.push(chess.move(s).lan); } catch { continue; }
    // Lichess clocks are centiseconds left after each move; time spent = previous - now + increment.
    const inc = g.clock?.increment ?? 0, cl: number[] = g.clocks;
    const secs = moves.map((_, i) => (i < 2 ? 0 : Math.max(0, (cl[i - 2] - cl[i]) / 100 + inc)));
    const side = (c: 'white' | 'black'): SideInfo => ({ kind: 'real', rating: g.players[c].rating ?? 1500, player: g.players[c].user?.id ?? 'anon' });
    const rec: Record_ = { id: g.id, white: side('white'), black: side('black'), moves, secs, tc: g.clock?.initial, pos: await annotate(eng, moves) };
    appendFileSync(out, JSON.stringify(rec) + '\n');
    if (n % 20 === 0) console.log(`[${shard}] ${n} real games`);
  }
  eng.quit();
}

const [mode, ...a] = process.argv.slice(2);
if (mode === 'gen') await gen(a[0], Number(a[1]), Number(a[2]), Number(a[3] ?? 10));
else if (mode === 'real') await real(a[0], a[1], Number(a[2]), Number(a[3]), Number(a[4] ?? 600));
else console.log('usage: gen <out> <shard> <shards> [perCell] | real <src> <out> <shard> <shards> [max]');
