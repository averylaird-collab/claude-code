// Real Stockfish: the side using the engine scores as engine-like; a weaker, error-prone side does not get flagged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { Engine, enginePath, analyseGame, screen } from '../server/analysis.ts';

test('Stockfish screen tells engine play from human-like play', { skip: !enginePath() && 'Stockfish not installed' }, async () => {
  const engine = new Engine(enginePath()!); await engine.init();
  try {
    // White plays Stockfish's best move; black is a weak stand-in for a human: a shallow engine with frequent random slips.
    let seed = 7; const rand = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n; };
    const chess = new Chess(), moves: string[] = [];
    while (!chess.isGameOver() && moves.length < 70) {
      let uci: string;
      if (chess.turn() === 'w') uci = (await engine.evaluate(moves, 10)).best!;
      else if (rand(10) >= 2) uci = (await engine.evaluate(moves, 1)).best!;
      else { const legal = chess.moves({ verbose: true }); const m = legal[rand(legal.length)]; uci = m.from + m.to + (m.promotion ?? ''); }
      chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); moves.push(uci);
    }
    const s = await analyseGame(engine, moves, 10);
    console.log('engine side', s.w, 'random side', s.b);
    assert.ok(s.w.top1Rate > s.b.top1Rate && s.w.acpl < s.b.acpl);
    assert.ok(!screen(s.b, 1500).flagged);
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
