// Measures the fair-play rules (server/fairplay.ts) on annotated games from tools/fairplay-sim.ts:
// false flags on real human games, and how often each kind of simulated cheater is caught, per game and over a
// run of games. Also reports the old rule (server/analysis.ts screen) for comparison.
//
//   npx tsx tools/fairplay-eval.ts real-annotated.ndjson sim-annotated.ndjson [more sim files] [--half test]
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { MODEL, moveFacts, evidence, addEvidence, scores, judge, EMPTY, type Evidence, type MoveFact } from '../server/fairplay.ts';
import { screen, expectedAcpl } from '../server/analysis.ts';
import type { Record_ } from './fairplay-sim.ts';

// Simulated players play a little above their label (see fairplay-sim.ts). They are judged as if rated higher,
// so the model expects better play from them: that makes cheaters harder to catch and keeps the test honest.
const SIM_RATING: Record<number, number> = { 1000: 1000, 1400: 1600, 1800: 2200, 2200: 2600 };

interface Side { id: string; kind: string; rating: number; player: string; facts: MoveFact[] }
const args = process.argv.slice(2);
const half = args.includes('--half') ? args[args.indexOf('--half') + 1] : null;
const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--half');
const seen = new Set<string>();
function load(file: string): Side[] {
  const out: Side[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line) as Record_;
    if (seen.has(r.id)) continue; seen.add(r.id);
    if (r.white.kind === 'real' && half) { const even = crc32(r.id) % 2 === 0; if ((half === 'test') === even) continue; }
    for (const c of ['w', 'b'] as const) {
      const s = c === 'w' ? r.white : r.black;
      if (s.kind === 'honest') continue; // the simulated honest opponents are not the subject here
      // NEW_ACCOUNTS=1 judges simulated cheaters as brand-new accounts (rating floor of 1900, as the server does).
      const simRating = Math.max(SIM_RATING[s.rating] ?? s.rating, process.env.NEW_ACCOUNTS ? 1900 : 0);
      out.push({ id: r.id, kind: s.kind, rating: s.kind === 'real' ? s.rating : simRating, player: s.player, facts: moveFacts(r.pos, r.moves, c) });
    }
  }
  return out;
}
const real = load(files[0]).filter(s => s.facts.length >= 5);
const sims = files.slice(1).flatMap(load).filter(s => s.facts.length >= 5);

const oldRule = (f: MoveFact[], rating: number, min = 15) => {
  const n = f.length; if (n < min) return false;
  const acpl = f.reduce((a, x) => a + x.loss, 0) / n, top1 = f.filter(x => x.top1).length / n;
  return screen({ movesAnalyzed: n, acpl, top1Rate: top1 }, rating).flagged || (n >= min && acpl < expectedAcpl(rating) * 0.4 && top1 >= 0.7);
};
const pctS = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');

console.log(`Flag lines: one game ${MODEL.flagGame} (needs ${MODEL.minGameMoves}+ judged moves), run of games ${MODEL.flagPattern} (needs ${MODEL.minPatternMoves}+).`);
console.log(`\nREAL PLAYERS (${real.length} player-games${half ? `, ${half} half` : ''})`);
// The live system flags a game if the new evidence score crosses the line OR the old blatant-engine rule fires.
const live = (s: Side) => judge(evidence(s.facts, s.rating), s.rating, 'game').flagged || oldRule(s.facts, s.rating);
const realFlags = real.filter(live);
console.log(`  wrongly flagged on one game:  live system ${pctS(realFlags.length, real.length)}   old rule alone ${pctS(real.filter(s => oldRule(s.facts, s.rating)).length, real.length)}`);
for (const f of realFlags) { const e = evidence(f.facts, f.rating); console.log(`    - game ${f.id}, ${f.player} (${f.rating}): ${judge(e, f.rating, 'game').reason}`); }
// Runs of games: groups of real games at similar ratings stand in for one player's history.
for (const N of [5, 10]) {
  const sorted = [...real].sort((a, b) => a.rating - b.rating); let flagged = 0, groups = 0;
  for (let i = 0; i + N <= sorted.length; i += N) {
    const g = sorted.slice(i, i + N); let e: Evidence = EMPTY;
    for (const s of g) e = addEvidence(e, evidence(s.facts, s.rating));
    groups++; if (judge(e, g[0].rating, 'pattern', N).flagged) flagged++;
  }
  console.log(`  wrongly flagged over ${N} games: ${flagged} of ${groups} groups`);
}

console.log(`\nSIMULATED CHEATERS (${sims.length} games)`);
console.log('  cheater       rating  games  caught in 1 game (live / old)  avg score   accounts caught over their games (live / old)');
const cells = new Map<string, Side[]>();
for (const s of sims) { const k = `${s.kind}|${s.rating}`; cells.set(k, [...(cells.get(k) ?? []), s]); }
const order = ['engine', 'second', 'half', 'third', 'fifth', 'blundercheck'];
for (const k of [...cells.keys()].sort((a, b) => order.indexOf(a.split('|')[0]) - order.indexOf(b.split('|')[0]) || Number(a.split('|')[1]) - Number(b.split('|')[1]))) {
  const ss = cells.get(k)!, [kind, rating] = k.split('|');
  const one = ss.filter(live).length;
  const old = ss.filter(s => oldRule(s.facts, s.rating)).length;
  const avg = ss.reduce((a, s) => a + scores(evidence(s.facts, s.rating)).z, 0) / ss.length;
  const players = new Map<string, Side[]>(); for (const s of ss) players.set(s.player, [...(players.get(s.player) ?? []), s]);
  let pn = 0, po = 0;
  for (const g of players.values()) {
    let e: Evidence = EMPTY; const all: MoveFact[] = [];
    for (const s of g) { e = addEvidence(e, evidence(s.facts, s.rating)); all.push(...s.facts); }
    if (judge(e, g[0].rating, 'pattern', g.length).flagged || g.some(live)) pn++;
    if (oldRule(all, g[0].rating, 40) || g.some(s => oldRule(s.facts, s.rating))) po++;
  }
  console.log(`  ${kind.padEnd(13)} ${rating.padStart(6)}  ${String(ss.length).padStart(5)}  ${pctS(one, ss.length).padStart(7)} / ${pctS(old, ss.length).padEnd(18)} ${avg.toFixed(1).padStart(8)}   ${pn}/${players.size} / ${po}/${players.size}`);
}
