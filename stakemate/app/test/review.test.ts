// Game review: a real game through Stockfish gets a label for every move, the better move where there was one, an
// evaluation for every position and an accuracy for each side; and the server saves it for each finished game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine, enginePath, positions } from '../server/analysis.ts';
import { buildReview, winPct } from '../server/review.ts';
import { createApp } from '../server/app.ts';

const skip = !enginePath() && 'Stockfish not installed';
// Scholar's mate: 1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6?? 4. Qxf7#
const SCHOLAR = ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'];

test('a review labels the blunder, finds the defence and scores both sides', { skip }, async () => {
  const engine = new Engine(enginePath()!); await engine.init();
  try {
    const r = buildReview(await positions(engine, SCHOLAR, 12), SCHOLAR);
    assert.equal(r.moves.length, 7); assert.equal(r.evals.length, 8);
    assert.equal(r.moves[5].c, 'blunder', 'Nf6 allows mate');
    assert.ok(['Qe7', 'Qf6', 'g6'].includes(r.moves[5].bestSan!), 'a move that stops mate: ' + r.moves[5].bestSan);
    assert.ok(r.moves[5].good!.includes(r.moves[5].best!));
    assert.ok(['best', 'great'].includes(r.moves[6].c), 'Qxf7# is the best move');
    assert.equal(r.evals[7], 1000, 'checkmate: White has won');
    assert.ok(r.accuracy.w > r.accuracy.b, JSON.stringify(r.accuracy));
    assert.equal(r.counts.b.blunder, 1);
    const total = (s: 'w' | 'b') => Object.values(r.counts[s]).reduce((a, b) => a + b, 0);
    assert.equal(total('w'), 4); assert.equal(total('b'), 3);
    assert.ok(Math.abs(winPct(0) - 50) < 1e-9 && winPct(1000) > 95 && winPct(-1000) < 5);
  } finally { engine.quit(); }
});

test('the server saves a review with each finished game', { skip }, async () => {
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-review-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
  try {
    const r = await fetch(base + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.0.1' }, body: JSON.stringify({ username: 'alice', email: 'a@example.com', password: 'password123', agree: true }) });
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    await fetch(base + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.0.2' }, body: JSON.stringify({ username: 'bob', email: 'b@example.com', password: 'password123', agree: true }) });
    // A finished game as the hub saves it, then queued for analysis the way the server does at startup.
    app.db.prepare(`INSERT INTO games (id, white_id, black_id, tc, perf, rated, source, moves, result, reason, white_rating, black_rating, started_at, ended_at, analysis_status)
      VALUES ('g1', 1, 2, '5+0', 'blitz', 1, 'queue', ?, '1-0', 'checkmate', 1500, 1500, ?, ?, 'pending')`).run(SCHOLAR.join(' '), Date.now() - 60_000, Date.now());
    const get = async () => (await (await fetch(base + '/api/games/g1', { headers: { cookie } })).json()) as { game: { review: ReturnType<typeof buildReview> | null; review_pending: number } };
    assert.equal((await get()).game.review_pending, 1);
    (app.hub as unknown as { analysisQueue: string[]; runAnalysis(): void }).analysisQueue.push('g1');
    (app.hub as unknown as { runAnalysis(): void }).runAnalysis();
    let g = await get();
    for (let i = 0; i < 100 && !g.game.review; i++) { await new Promise(r => setTimeout(r, 200)); g = await get(); }
    assert.ok(g.game.review, 'review saved');
    assert.equal(g.game.review.moves[5].c, 'blunder');
    assert.equal(g.game.review_pending, 0);
    // A game already checked for fair play before reviews existed gets a review, and nothing else about it changes.
    app.db.prepare("UPDATE games SET review = NULL WHERE id = 'g1'").run();
    app.db.prepare("UPDATE analysis SET review_status = 'cleared' WHERE game_id = 'g1'").run();
    (app.hub as unknown as { analysisQueue: string[] }).analysisQueue.push('g1');
    (app.hub as unknown as { runAnalysis(): void }).runAnalysis();
    g = await get();
    for (let i = 0; i < 100 && !g.game.review; i++) { await new Promise(r => setTimeout(r, 200)); g = await get(); }
    assert.ok(g.game.review, 'review added later');
    const st = app.db.prepare("SELECT review_status FROM analysis WHERE game_id = 'g1'").all() as { review_status: string }[];
    assert.ok(st.length === 2 && st.every(x => x.review_status === 'cleared'), 'fair-play decisions untouched');
  } finally { await app.close(); }
});
