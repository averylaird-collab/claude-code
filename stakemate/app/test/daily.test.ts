// The daily puzzle: the same puzzle for everyone each day, one saved result per day, and streaks over consecutive days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { Daily, dayKey, puzzleFor } from '../server/daily.ts';

test('the daily puzzle changes each day without repeats, at midnight Central time', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) seen.add(puzzleFor(new Date(Date.UTC(2026, 11, 10) + i * 86_400_000).toISOString().slice(0, 10))[0]);
  assert.equal(seen.size, 200, 'no repeats in 200 days');
  // 11:30 pm and 12:30 am Central on either side of midnight are different days; 3 am UTC is still the evening before.
  assert.equal(dayKey(Date.parse('2026-12-11T05:30:00Z')), '2026-12-10');
  assert.equal(dayKey(Date.parse('2026-12-11T06:30:00Z')), '2026-12-11');
});

test('one result per day, streaks, and stats', async () => {
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-daily-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
  let n = 1;
  const post = async (path: string, body: unknown, cookie = '') => {
    const r = await fetch(base + '/api' + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-forwarded-for': `10.3.0.${n++}` }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() as Record<string, any>, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const get = async (path: string, cookie = '') => (await (await fetch(base + '/api' + path, { headers: { cookie } })).json()) as Record<string, any>;
  try {
    const alice = (await post('/signup', { username: 'alice', email: 'a@example.com', password: 'password123', agree: true })).cookie;
    const v = await get('/daily', alice);
    assert.equal(v.mine, null); assert.equal(v.streak, 0); assert.ok(v.nextAt > Date.now() && v.nextAt - Date.now() <= 25 * 3_600_000);
    assert.equal(v.number, Math.round((Date.parse(v.day + 'T00:00:00Z') - Date.parse('2026-12-10T00:00:00Z')) / 86_400_000) + 1);
    const need = Math.floor(v.puzzle[2].split(' ').length / 2);
    // Results that don't fit the puzzle, or are for another day, are refused.
    assert.equal((await post('/daily', { day: v.day, solved: true, marks: 'g'.repeat(need + 1) }, alice)).status, 400);
    assert.equal((await post('/daily', { day: v.day, solved: true, marks: 'x'.repeat(need) }, alice)).status, 400);
    assert.equal((await post('/daily', { day: '2020-01-01', solved: true, marks: 'g'.repeat(need) }, alice)).status, 409);
    // A good result is saved, and only the first one counts.
    const marks = 'r' + 'g'.repeat(need - 1);
    const s = (await post('/daily', { day: v.day, solved: true, marks }, alice)).data;
    assert.deepEqual([s.mine.solved, s.mine.marks, s.streak, s.best, s.stats.players, s.stats.solved, s.stats.clean], [true, marks, 1, 1, 1, 1, 0]);
    const again = (await post('/daily', { day: v.day, solved: false, marks: 'x'.repeat(need) }, alice)).data;
    assert.equal(again.mine.solved, true, 'first result stands');
    // Streaks: solved the two days before as well -> 3; a gap breaks it but the best is kept.
    const daily = new Daily(app.db), shift = (k: string, d: number) => new Date(Date.parse(k + 'T00:00:00Z') + d * 86_400_000).toISOString().slice(0, 10);
    const ins = app.db.prepare("INSERT INTO daily_puzzle (user_id, day, solved, marks, at) VALUES (1, ?, 1, 'g', 0)");
    ins.run(shift(v.day, -1)); ins.run(shift(v.day, -2)); ins.run(shift(v.day, -5)); ins.run(shift(v.day, -6)); ins.run(shift(v.day, -7)); ins.run(shift(v.day, -8));
    assert.deepEqual((({ streak, best }) => ({ streak, best }))(daily.view(1)), { streak: 3, best: 4 });
    // Yesterday solved but not yet today: the streak is still alive.
    app.db.prepare('DELETE FROM daily_puzzle WHERE user_id = 1 AND day = ?').run(v.day);
    assert.equal(daily.view(1).streak, 2);
    // Showing the solution is a result too, and doesn't extend the streak.
    const bob = (await post('/signup', { username: 'bob', email: 'b@example.com', password: 'password123', agree: true })).cookie;
    const b = (await post('/daily', { day: v.day, solved: false, marks: 'g'.repeat(need - 1) + 'x' }, bob)).data;
    assert.deepEqual([b.mine.solved, b.streak], [false, 0]);
    // Guests play too; deleting an account removes its results.
    const guest = (await post('/guest', { agree: true })).cookie;
    assert.equal((await post('/daily', { day: v.day, solved: true, marks: 'g'.repeat(need) }, guest)).data.stats.clean, 1);
    assert.equal((await post('/account/delete', { password: 'password123' }, bob)).status, 200);
    assert.equal((app.db.prepare('SELECT COUNT(*) AS c FROM daily_puzzle WHERE user_id = 2').get() as { c: number }).c, 0);
  } finally { await app.close(); }
});
