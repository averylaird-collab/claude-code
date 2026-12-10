// Suspensions, appeals and one-account-per-person alerts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';

test('a suspended player sees why, appeals once, and a different reviewer can restore them', async () => {
  process.env.ADMIN_USERNAMES = 'alice,ruth';
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-appeal-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}/api`;
  const signup = async (username: string) => {
    const r = await fetch(base + '/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, email: username + '@example.com', password: 'password123', agree: true }) });
    assert.equal(r.status, 200);
    return (r.headers.get('set-cookie') ?? '').split(';')[0];
  };
  const call = async (cookie: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: await r.json() as Record<string, any> };
  };
  try {
    const [alice, ruth, carl, dana] = [await signup('alice'), await signup('ruth'), await signup('carl'), await signup('dana')];
    const id = (n: string) => app.store.userByName(n)!.id;
    const db = app.db;
    db.prepare(`INSERT INTO games (id, white_id, black_id, tc, perf, rated, source, moves, result, reason, white_rating, black_rating, white_diff, black_diff, started_at, ended_at, analysis_status)
      VALUES ('g1', ?, ?, '5+0', 'blitz', 1, 'queue', 'e2e4 e7e5', '1-0', 'resignation', 1500, 1500, 12, -12, ?, ?, 'done')`).run(id('carl'), id('dana'), Date.now() - 1000, Date.now());
    db.prepare("INSERT INTO analysis (game_id, color, user_id, moves_analyzed, acpl, top1_rate, flagged, flag_reason, review_status) VALUES ('g1', 'w', ?, 30, 5, 0.9, 1, 'Engine-like.', 'open')").run(id('carl'));

    // Both players see the game is under review (without saying who is suspected).
    assert.equal((await call(dana, '/games/g1')).data.game.under_review, 1);
    assert.equal(((await call(dana, '/users/dana')).data.games as { under_review: number }[])[0].under_review, 1);

    // Alice suspends Carl with a note; Dana gets her rating points back.
    const ban = await call(alice, '/review/g1/w', { action: 'ban', note: 'Your moves matched the engine on 90% of moves.' });
    assert.equal(ban.data.refunded, 1);
    assert.equal((await call(dana, '/games/g1')).data.game.under_review, 0);
    const s = (await call(carl, '/me')).data.suspension;
    assert.match(s.reason, /chess engine.*90%/); assert.equal(s.game, 'g1'); assert.equal(s.appeal, null);
    assert.equal((await call(dana, '/users/carl')).data.suspension, undefined, 'other players never see the reason');

    // One appeal, with a real explanation.
    assert.equal((await call(carl, '/appeal', { message: 'no' })).status, 400);
    assert.equal((await call(carl, '/appeal', { message: 'I played this game myself, I study this opening a lot.' })).status, 200);
    assert.equal((await call(carl, '/appeal', { message: 'Please look again, I really did play it myself.' })).status, 409);
    assert.equal((await call(carl, '/me')).data.suspension.appeal.status, 'open');
    assert.equal((await call(dana, '/appeal', { message: 'I am not suspended but here is a message.' })).status, 400);

    // Reviewers only, and not the reviewer who suspended them.
    assert.equal((await call(carl, '/appeals')).status, 403);
    const list = (await call(alice, '/appeals')).data.appeals as { id: number; flags: unknown[]; banned_by_name: string }[];
    assert.equal(list.length, 1); assert.equal(list[0].flags.length, 1); assert.equal(list[0].banned_by_name, 'alice');
    assert.equal((await call(alice, `/appeals/${list[0].id}`, { action: 'overturn' })).status, 403);
    assert.equal((await call(ruth, `/appeals/${list[0].id}`, { action: 'overturn', note: 'Checked his older games: consistent.' })).status, 200);
    assert.equal((await call(ruth, `/appeals/${list[0].id}`, { action: 'uphold' })).status, 409);
    const after = (await call(carl, '/me')).data;
    assert.equal(after.banned, false); assert.equal(after.suspension, null);
    assert.equal((db.prepare("SELECT review_status FROM analysis WHERE game_id = 'g1'").get() as { review_status: string }).review_status, 'cleared');

    // One account per person: a new account on a suspended player's connection goes to the reviewers.
    app.store.suspend(id('carl'), 'Fair-play violation.', id('alice'));
    const carl2 = await signup('carl2');
    const alerts = (await call(ruth, '/alerts')).data.alerts as { id: number; username: string; other_name: string }[];
    const mine = alerts.find(a => a.username === 'carl2' && a.other_name === 'carl');
    assert.ok(mine, 'carl2 flagged as a possible second account of carl');
    assert.equal((await call(ruth, `/alerts/${mine!.id}`, { action: 'suspend' })).status, 200);
    assert.match((await call(carl2, '/me')).data.suspension.reason, /One account per person/);

    // Appeals close after 30 days.
    app.store.suspend(id('dana'), 'Fair-play violation.', id('alice'), null, Date.now() - 31 * 864e5);
    assert.equal((await call(dana, '/appeal', { message: 'I only just saw this, please reconsider.' })).status, 400);
  } finally { await app.close(); }
});
