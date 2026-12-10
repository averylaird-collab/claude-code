// Playing without an account: guests get casual games only, no friends or camera matches, and can save their
// progress as a real account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../server/app.ts';
import type { ServerMsg, GameView } from '../shared/protocol.ts';

test('guests play casual games, can save their account, and leave no trace when they leave', async () => {
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-guest-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
  let n = 1;
  const post = async (path: string, body: unknown, cookie = '') => {
    // a different address each call, so the per-address login limits don't get in the way
    const r = await fetch(base + '/api' + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-forwarded-for': `10.1.${n >> 8 & 255}.${n++ & 255}` }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() as Record<string, any>, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const get = async (path: string, cookie = '') => { const r = await fetch(base + '/api' + path, { headers: { cookie } }); return { status: r.status, data: await r.json() as Record<string, any> }; };
  const connect = (cookie: string) => new Promise<{ msgs: ServerMsg[]; send(m: unknown): void; next(f: (m: ServerMsg) => boolean): Promise<ServerMsg> }>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie } });
    const msgs: ServerMsg[] = [];
    ws.on('message', d => msgs.push(JSON.parse(String(d))));
    ws.on('open', () => resolve({ msgs, send: m => ws.send(JSON.stringify(m)), next: async f => { for (let i = 0; i < 80; i++) { const k = msgs.findIndex(f); if (k >= 0) return msgs.splice(k, 1)[0]; await new Promise(r => setTimeout(r, 50)); } throw new Error('timeout'); } }));
    ws.on('error', reject);
  });
  try {
    // Starting a guest needs the Terms box.
    assert.equal((await post('/guest', {})).status, 400);
    const g1 = await post('/guest', { agree: true });
    assert.equal(g1.status, 200); assert.equal(g1.data.guest, true); assert.match(g1.data.username, /^Guest-\d{6}$/);
    const guest = g1.cookie;
    assert.equal((await get('/me', guest)).data.guest, true);

    const alice = (await post('/signup', { username: 'alice', email: 'alice@example.com', password: 'password123', agree: true })).cookie;
    const bob = (await post('/signup', { username: 'bob', email: 'bob@example.com', password: 'password123', agree: true })).cookie;
    // Nobody can take a guest-style name.
    assert.equal((await post('/signup', { username: 'Guest-123456', email: 'x@example.com', password: 'password123', agree: true })).status, 400);

    // Guests: no friends, can't be added, no camera consent, no appeals.
    assert.equal((await get('/friends', guest)).status, 403);
    assert.equal((await post('/friends', { username: 'alice' }, guest)).status, 403);
    assert.equal((await post('/friends', { username: g1.data.username }, alice)).status, 404);
    assert.equal((await post('/proctor/consent', { adult: true, agree: true }, guest)).status, 403);

    const [G, A, B] = [await connect(guest), await connect(alice), await connect(bob)];
    const err = async (x: typeof G) => (await x.next(m => m.t === 'error') as { message: string }).message;
    G.send({ t: 'queue', tc: '5+0', camera: true }); assert.match(await err(G), /free account/);

    // Bob wants a rated game; the guest is always casual, so they aren't paired. Alice picks casual and is.
    B.send({ t: 'queue', tc: '5+0' }); await B.next(m => m.t === 'queue' && m.status === 'searching');
    G.send({ t: 'queue', tc: '5+0' });
    const searching = await G.next(m => m.t === 'queue' && m.status === 'searching') as { casual?: boolean };
    assert.equal(searching.casual, true);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(G.msgs.some(m => m.t === 'game'), false, 'guest not paired with a rated player');
    A.send({ t: 'queue', tc: '5+0', casual: true });
    const game = (await G.next(m => m.t === 'game') as { game: GameView }).game;
    assert.equal(game.rated, false);
    assert.ok(app.hub.queue.has(app.store.userByName('bob')!.id), 'bob still waiting for a rated game');
    B.send({ t: 'unqueue' });

    // Play two moves and resign: nobody's rating moves.
    const guestWhite = game.white.name.startsWith('Guest-');
    const [W, Bl] = guestWhite ? [G, A] : [A, G];
    W.send({ t: 'move', gameId: game.id, uci: 'e2e4' }); await Bl.next(m => m.t === 'game' && m.game.moves.length === 1);
    Bl.send({ t: 'move', gameId: game.id, uci: 'e7e5' }); await W.next(m => m.t === 'game' && m.game.moves.length === 2);
    A.send({ t: 'resign', gameId: game.id });
    await G.next(m => m.t === 'game' && m.game.status === 'ended');
    await new Promise(r => setTimeout(r, 100));
    assert.equal((await get('/me', alice)).data.ratings.blitz.games, 0);
    assert.equal((await get('/me', alice)).data.ratings.blitz.rating, 1500);
    const row = app.db.prepare('SELECT rated, white_diff, black_diff FROM games WHERE id = ?').get(game.id) as { rated: number; white_diff: number; black_diff: number };
    assert.deepEqual([row.rated, row.white_diff, row.black_diff], [0, 0, 0]);

    // Saving progress: same account and games, a real name, and login works.
    assert.equal((await post('/guest/claim', { username: 'Guest-999999', email: 'g@example.com', password: 'password123', agree: true }, guest)).status, 400);
    assert.equal((await post('/guest/claim', { username: 'alice', email: 'g@example.com', password: 'password123', agree: true }, guest)).status, 409);
    assert.equal((await post('/guest/claim', { username: 'gina', email: 'alice@example.com', password: 'password123', agree: true }, guest)).status, 409);
    const id = app.store.userByName(g1.data.username)!.id;
    const claimed = await post('/guest/claim', { username: 'gina', email: 'gina@example.com', password: 'password123', agree: true }, guest);
    assert.equal(claimed.status, 200); assert.equal(claimed.data.guest, false); assert.equal(claimed.data.id, id);
    assert.equal(((await get('/users/gina', alice)).data.games as unknown[]).length, 1);
    assert.equal((await post('/guest/claim', { username: 'gina2', email: 'g2@example.com', password: 'password123', agree: true }, guest)).status, 400);
    assert.equal((await post('/login', { login: 'gina', password: 'password123' })).status, 200);
    assert.equal((await get('/friends', guest)).status, 200);

    // A second guest leaves: the account ends; an idle guest with no games is cleaned up later.
    const g2 = await post('/guest', { agree: true });
    const g2id = g2.data.id as number;
    assert.equal((await post('/logout', {}, g2.cookie)).status, 200);
    assert.equal((await get('/me', g2.cookie)).status, 401);
    assert.ok(app.store.userById(g2id)?.deleted_at, 'left guest is deleted');
    const g3 = await post('/guest', { agree: true });
    app.db.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(Date.now() - 2 * 864e5, g3.data.id);
    assert.equal(app.store.pruneGuests(), 0, 'kept while logged in');
    app.db.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, g3.data.id);
    assert.equal(app.store.pruneGuests(), 1);
    assert.equal(app.store.userById(g3.data.id), null);
  } finally { await app.close(); }
});
