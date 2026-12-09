import { test } from 'node:test';
import assert from 'node:assert/strict';
import { update, START, matchRating } from '../server/glicko.ts';
import { MatchQueue, bandFor, maxBand } from '../server/matchmaking.ts';
import { LiveGame, FIRST_MOVE_MS, type Timers } from '../server/game.ts';
import { screen, expectedAcpl } from '../server/analysis.ts';

test('Glicko-2: Glickman paper example', () => {
  // Player 1500/200 beats a 1400/30 player: rating rises, uncertainty falls.
  const r = update({ rating: 1500, rd: 200, vol: 0.06 }, { rating: 1400, rd: 30, vol: 0.06 }, 1);
  assert.ok(r.rating > 1550 && r.rating < 1580, `rating ${r.rating}`);
  assert.ok(r.rd < 200);
});
test('Glicko-2: new players move a lot, settled players move little', () => {
  const fresh = update(START, START, 1).rating - 1500;
  const settled = update({ rating: 1500, rd: 50, vol: 0.06 }, { rating: 1500, rd: 50, vol: 0.06 }, 1).rating - 1500;
  assert.ok(fresh > 150 && settled < 15, `${fresh} vs ${settled}`);
  assert.equal(update({ rating: 401, rd: 350, vol: 0.06 }, START, 0).rating, 400); // floor
});
test('anti-sandbagging: queue rating never drops more than 100 below peak', () => {
  assert.equal(matchRating(1200, 1800), 1700);
  assert.equal(matchRating(1500, 1550), 1500);
});

test('matchmaking: band widens with waiting time, capped', () => {
  assert.equal(bandFor(0), 50);
  assert.equal(bandFor(15_000), 100);
  assert.equal(bandFor(10 * 60_000), maxBand());
});
test('matchmaking: pairs closest rating in the same time control only', () => {
  const q = new MatchQueue();
  q.join({ userId: 1, tc: '5+0', rating: 1500, joinedAt: 0 });
  q.join({ userId: 2, tc: '5+0', rating: 1540, joinedAt: 1 });
  q.join({ userId: 3, tc: '5+0', rating: 1510, joinedAt: 2 });
  q.join({ userId: 4, tc: '3+2', rating: 1500, joinedAt: 3 });
  assert.deepEqual(q.pairs(5).map(([a, b]) => [a.userId, b.userId]), [[1, 3]]);
  assert.ok(q.has(2) && q.has(4) && !q.has(1));
});
test('matchmaking: a 2000 never meets a 300', () => {
  const q = new MatchQueue();
  q.join({ userId: 1, tc: '5+0', rating: 2000, joinedAt: 0 });
  q.join({ userId: 2, tc: '5+0', rating: 400, joinedAt: 0 });
  assert.equal(q.pairs(60 * 60_000).length, 0);
});

function fakeTimers() {
  let now = 0, id = 0; const jobs = new Map<number, { at: number; fn: () => void }>();
  const t: Timers = { now: () => now, set: (fn, ms) => { jobs.set(++id, { at: now + ms, fn }); return id; }, clear: h => { jobs.delete(h as number); } };
  const advance = (ms: number) => { now += ms; for (const [k, j] of [...jobs]) if (j.at <= now) { jobs.delete(k); j.fn(); } };
  return { t, advance };
}
const seat = (id: number) => ({ id, name: 'p' + id, rating: 1500, provisional: true });
const newGame = (t: Timers, ended: LiveGame[] = []) => new LiveGame('3+2', seat(1), seat(2), 'queue', () => {}, g => ended.push(g), t);

test('game: checkmate ends it, increment applies after first moves', () => {
  const { t, advance } = fakeTimers(); const ended: LiveGame[] = []; const g = newGame(t, ended);
  for (const [u, m] of [[1, 'f2f3'], [2, 'e7e5'], [1, 'g2g4']] as const) { advance(1000); assert.equal(g.move(u, m), null); }
  assert.equal(g.clocks.w, 180_000 - 1000 + 2000);
  advance(1000); assert.equal(g.move(2, 'd8h4'), null);
  assert.equal(g.result, '0-1'); assert.equal(g.reason, 'checkmate'); assert.equal(ended.length, 1);
});
test('game: illegal and out-of-turn moves are refused', () => {
  const { t } = fakeTimers(); const g = newGame(t);
  assert.ok(g.move(2, 'e7e5')); assert.ok(g.move(1, 'e2e5')); assert.ok(g.move(1, 'zz')); assert.ok(g.move(3, 'e2e4'));
  assert.equal(g.moves.length, 0);
});
test('game: aborts if nobody moves, flags on time', () => {
  const a = fakeTimers(); const g1 = newGame(a.t); a.advance(FIRST_MOVE_MS + 1);
  assert.equal(g1.result, 'aborted');
  const b = fakeTimers(); const g2 = newGame(b.t);
  g2.move(1, 'e2e4'); g2.move(2, 'e7e5'); b.advance(180_000 + 100);
  assert.equal(g2.result, '0-1'); assert.equal(g2.reason, 'time');
});
test('game: early resign is an abort, draw needs both sides', () => {
  const { t } = fakeTimers(); const g = newGame(t);
  g.resign(1); assert.equal(g.result, 'aborted');
  const g2 = newGame(fakeTimers().t); g2.move(1, 'e2e4'); g2.move(2, 'e7e5');
  g2.draw(1); assert.equal(g2.status, 'started'); assert.equal(g2.drawOffer, 'w');
  g2.draw(2); assert.equal(g2.result, '1/2-1/2');
});

test('fair play screen: engine-like play is flagged, human play is not', () => {
  assert.ok(screen({ movesAnalyzed: 30, acpl: 6, top1Rate: 0.9 }, 1500).flagged);
  assert.ok(!screen({ movesAnalyzed: 30, acpl: 45, top1Rate: 0.5 }, 1500).flagged);
  assert.ok(!screen({ movesAnalyzed: 8, acpl: 0, top1Rate: 1 }, 1500).flagged, 'too few moves to judge');
  assert.ok(expectedAcpl(800) > expectedAcpl(2200));
});
