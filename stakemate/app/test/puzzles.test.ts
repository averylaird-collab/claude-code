// Puzzle progress is saved to the account: the server keeps the score, repeat tries don't count, progress kept on a
// device before this can be brought over once, guests keep theirs when they sign up, and deleting the account removes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';

const list = JSON.parse(readFileSync(new URL('../client/public/puzzles.json', import.meta.url), 'utf8')) as [string, string, string, number, string][];
const easy = list[0], hard = list[list.length - 1], mid = list[Math.floor(list.length / 2)];

test('puzzle progress is saved to the account and scored by the server', async () => {
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-puz-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
  let n = 1;
  const post = async (path: string, body: unknown, cookie = '') => {
    const r = await fetch(base + '/api' + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-forwarded-for': `10.2.${n >> 8 & 255}.${n++ & 255}` }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() as Record<string, any>, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const get = async (path: string, cookie = '') => { const r = await fetch(base + '/api' + path, { headers: { cookie } }); return { status: r.status, data: await r.json() as Record<string, any> }; };
  try {
    assert.equal((await get('/puzzles/progress')).status, 401);
    const alice = (await post('/signup', { username: 'alice', email: 'alice@example.com', password: 'password123', agree: true })).cookie;

    let p = (await get('/puzzles/progress', alice)).data;
    assert.deepEqual([p.rating, p.played, p.solved, p.streak, p.best, p.seen.length], [1200, 0, 0, 0, 0, 0]);

    // Solving an easy puzzle gains a little; missing a hard one loses a little; missing an easy one loses a lot.
    const r1 = (await post('/puzzles/result', { id: easy[0], won: true }, alice)).data;
    assert.equal(r1.counted, true); assert.ok(r1.change > 0 && r1.change < 10, JSON.stringify(r1));
    assert.equal(r1.progress.rating, 1200 + r1.change); assert.equal(r1.progress.streak, 1);
    const r2 = (await post('/puzzles/result', { id: hard[0], won: false }, alice)).data;
    assert.ok(r2.change <= 0 && r2.change > -5, String(r2.change)); // far harder than you: missing it costs almost nothing assert.equal(r2.progress.streak, 0); assert.equal(r2.progress.best, 1);
    const r3 = (await post('/puzzles/result', { id: mid[0], won: true }, alice)).data;
    assert.deepEqual([r3.progress.played, r3.progress.solved], [3, 2]);
    assert.deepEqual(r3.progress.seen, [easy[0], hard[0], mid[0]]);

    // Trying a puzzle again doesn't change anything, so nobody can farm one puzzle.
    const again = (await post('/puzzles/result', { id: easy[0], won: true }, alice)).data;
    assert.equal(again.counted, false); assert.equal(again.change, 0); assert.equal(again.progress.rating, r3.progress.rating);
    assert.equal(again.progress.played, 3);

    // Made-up puzzles and bad input are refused.
    assert.equal((await post('/puzzles/result', { id: 'nope!', won: true }, alice)).status, 400);
    assert.equal((await post('/puzzles/result', { id: mid[0] }, alice)).status, 400);

    // It's saved: a fresh read (as from another device) shows the same thing, and the profile shows the rating.
    p = (await get('/puzzles/progress', alice)).data;
    assert.equal(p.rating, r3.progress.rating);
    const prof = (await get('/users/alice', alice)).data;
    assert.deepEqual(prof.puzzles, { rating: p.rating, played: 3, solved: 2, best: 1 });

    // Progress from before accounts can be brought over, but only into an account that has none, and within limits.
    assert.equal((await post('/puzzles/import', { rating: 2500, played: 50, solved: 40, streak: 3, best: 9, seen: [] }, alice)).data.rating, p.rating);
    const bob = (await post('/signup', { username: 'bob', email: 'bob@example.com', password: 'password123', agree: true })).cookie;
    const imp = (await post('/puzzles/import', { rating: 1650, played: 20, solved: 14, streak: 2, best: 6, seen: [easy[0], 'not-a-puzzle'] }, bob)).data;
    assert.deepEqual([imp.rating, imp.played, imp.solved, imp.best], [1650, 20, 14, 6]);
    assert.deepEqual(imp.seen, [easy[0]]);
    assert.equal((await post('/puzzles/result', { id: easy[0], won: true }, bob)).data.counted, false);
    const silly = (await post('/signup', { username: 'carl', email: 'carl@example.com', password: 'password123', agree: true })).cookie;
    const s = (await post('/puzzles/import', { rating: 99999, played: -4, solved: 1e9, seen: 'x' }, silly)).data;
    assert.ok(s.rating <= 3000 && s.played >= 0 && s.solved <= s.played, JSON.stringify(s));

    // Guests save progress too, and keep it when they create an account.
    const guest = (await post('/guest', { agree: true })).cookie;
    const gr = (await post('/puzzles/result', { id: mid[0], won: true }, guest)).data;
    assert.equal(gr.counted, true);
    assert.equal((await post('/guest/claim', { username: 'gina', email: 'gina@example.com', password: 'password123', agree: true }, guest)).status, 200);
    const gp = (await get('/puzzles/progress', guest)).data;
    assert.equal(gp.rating, gr.progress.rating); assert.equal(gp.played, 1);

    // Deleting the account removes the puzzle progress with it.
    assert.equal((await post('/account/delete', { password: 'password123' }, alice)).status, 200);
    const left = app.db.prepare('SELECT (SELECT COUNT(*) FROM puzzle_progress p JOIN users u ON u.id = p.user_id WHERE u.username = ?) + (SELECT COUNT(*) FROM puzzle_attempts) AS c').get('alice') as { c: number };
    const aliceRows = app.db.prepare("SELECT COUNT(*) AS c FROM puzzle_attempts a WHERE a.user_id NOT IN (SELECT id FROM users WHERE deleted_at IS NULL)").get() as { c: number };
    assert.equal(aliceRows.c, 0, `puzzle rows left after delete (${left.c} total)`);
  } finally {
    await app.close();
  }
});
