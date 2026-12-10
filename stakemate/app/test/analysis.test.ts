// Real Stockfish: the side using the engine scores as engine-like; a weaker, error-prone side does not get flagged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { Engine, enginePath, analyseGame, screen } from '../server/analysis.ts';
import { scores, judge, evidence, addEvidence, EMPTY, MODEL } from '../server/fairplay.ts';

test('Stockfish screen tells engine play from human-like play', { skip: !enginePath() && 'Stockfish not installed' }, async () => {
  const engine = new Engine(enginePath()!); await engine.init();
  try {
    // White plays Stockfish's best move; black stands in for a club player: picks among the top few moves, with slips.
    let seed = 7; const rand = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n; };
    const chess = new Chess(), moves: string[] = [];
    while (!chess.isGameOver() && moves.length < 90) {
      let uci: string;
      if (chess.turn() === 'w') uci = (await engine.evaluate(moves, 10)).best!;
      else if (rand(20) >= 1) { const top = await engine.topMoves(moves, { depth: 10, multipv: 3 }); uci = top[rand(top.length)].uci; }
      else { const legal = chess.moves({ verbose: true }); const m = legal[rand(legal.length)]; uci = m.from + m.to + (m.promotion ?? ''); }
      chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); moves.push(uci);
    }
    const s = await analyseGame(engine, moves, { w: 1200, b: 1200 }, 10);
    assert.ok(s.w.top1Rate >= s.b.top1Rate && s.w.acpl < s.b.acpl);
    assert.ok(!screen(s.b, 1200).flagged);
    // New evidence scores: the engine side stands out from a 1200 player and is flagged; the error-prone side is not.
    assert.ok(scores(s.w.evidence).z > scores(s.b.evidence).z);
    assert.ok(judge(s.w.evidence, 1200, 'game').flagged, `engine side flagged (score ${scores(s.w.evidence).z.toFixed(1)})`);
    assert.ok(!judge(s.b.evidence, 1200, 'game').flagged);
  } finally { engine.quit(); }
});

test('a broken Stockfish fails with an error instead of hanging', async () => {
  const engine = new Engine('/bin/false');
  await assert.rejects(engine.init(), /Stockfish stopped/);
  const missing = new Engine('/nonexistent/stockfish');
  await assert.rejects(missing.init());
});

test('computer opponent plays a legal move at every level', async () => {
  const { Bot } = await import('../server/bot.ts');
  const bot = new Bot();
  try {
    const moves = ['e2e4', 'e7e5', 'g1f3'];
    for (let level = 1; level <= 10; level++) {
      const uci = await bot.move(moves, level);
      const c = new Chess(); for (const m of moves) c.move({ from: m.slice(0, 2), to: m.slice(2, 4) });
      assert.ok(uci && c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }), `level ${level} played ${uci}`);
    }
  } finally { bot.quit(); }
});

test('fair-play evidence: typical play scores near zero, adds up across games, and short games are not judged', () => {
  // Moves that look like a typical 1500 player: some top moves, some losses.
  const typical = Array.from({ length: 30 }, (_, i) => ({ loss: i % 3 === 0 ? 0 : i % 7 === 0 ? 150 : 40, top1: i % 3 === 0, gap: 30 }));
  const e = evidence(typical, 1500);
  assert.ok(Math.abs(scores(e).z) < 2, `typical play scores ${scores(e).z.toFixed(2)}`);
  // Perfect play: every move the engine's, no loss.
  const perfect = Array.from({ length: 30 }, () => ({ loss: 0, top1: true, gap: 30 }));
  const p = evidence(perfect, 1500);
  assert.ok(judge(p, 1500, 'game').flagged);
  assert.match(judge(p, 1500, 'game').reason, /matched Stockfish's first choice on 100%/);
  // Two half-games of mild engine use add up to more evidence than either alone.
  const mild = Array.from({ length: 15 }, (_, i) => ({ loss: i % 2 ? 0 : 30, top1: i % 2 === 1, gap: 30 }));
  const one = scores(evidence(mild, 1500)).z, two = scores(addEvidence(evidence(mild, 1500), evidence(mild, 1500))).z;
  assert.ok(two > one);
  assert.ok(!judge(evidence(perfect.slice(0, MODEL.minGameMoves - 1), 1500), 1500, 'game').flagged, 'too few moves to judge one game');
  assert.equal(scores(EMPTY).z, 0);
});
