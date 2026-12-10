// Two real players over HTTP + WebSocket: sign up, get matched, play to mate, check ratings and the saved game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../server/app.ts';
import type { ServerMsg, GameView } from '../shared/protocol.ts';

test('signup, matchmaking, a full game, ratings and friends', async () => {
  process.env.ADMIN_USERNAMES = 'alice';
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const port = (app.server.address() as { port: number }).port, base = `http://localhost:${port}`;
  try {
    const signup = async (username: string) => {
      const r = await fetch(base + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, email: username + '@example.com', password: 'password123', agree: true }) });
      assert.equal(r.status, 200, await r.clone().text());
      return r.headers.get('set-cookie')!.split(';')[0];
    };
    const [ca, cb] = [await signup('alice'), await signup('bob')];
    assert.equal((await fetch(base + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ALICE', email: 'x@example.com', password: 'password123', agree: true }) })).status, 409);
    const get = (path: string, cookie: string) => fetch(base + path, { headers: { cookie } }).then(r => r.json());
    assert.equal((await get('/api/me', ca)).ratings.blitz.rating, 1500);
    assert.equal((await fetch(base + '/api/me')).status, 401);

    const open = (cookie: string) => new Promise<{ ws: WebSocket; msgs: ServerMsg[]; next: (pred: (m: ServerMsg) => boolean) => Promise<ServerMsg> }>((resolve, reject) => {
      const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { cookie } }), msgs: ServerMsg[] = [], waiters: [(m: ServerMsg) => boolean, (m: ServerMsg) => void][] = [];
      ws.on('message', d => { const m = JSON.parse(String(d)); msgs.push(m); for (const w of [...waiters]) if (w[0](m)) { waiters.splice(waiters.indexOf(w), 1); w[1](m); } });
      ws.on('open', () => resolve({ ws, msgs, next: pred => new Promise(res => { const hit = msgs.find(pred); if (hit) { msgs.splice(msgs.indexOf(hit), 1); return res(hit); } waiters.push([pred, res]); }) }));
      ws.on('error', reject);
    });
    const A = await open(ca), B = await open(cb);
    A.ws.send(JSON.stringify({ t: 'queue', tc: '5+0' })); B.ws.send(JSON.stringify({ t: 'queue', tc: '5+0' }));
    const isGame = (m: ServerMsg) => m.t === 'game';
    const g0 = (await A.next(isGame) as { game: GameView }).game; await B.next(isGame);
    const white = g0.white.name === 'alice' ? A : B, black = white === A ? B : A;
    // Fool's mate: black wins.
    let last: GameView = g0;
    for (const [side, uci] of [[white, 'f2f3'], [black, 'e7e5'], [white, 'g2g4'], [black, 'd8h4']] as const) {
      side.ws.send(JSON.stringify({ t: 'move', gameId: g0.id, uci }));
      last = (await A.next(m => m.t === 'game' && m.game.moves.at(-1) === uci) as { game: GameView }).game;
    }
    assert.equal(last.result, '0-1'); assert.equal(last.reason, 'checkmate');
    assert.ok(last.ratingDiff && last.ratingDiff.b > 0 && last.ratingDiff.w < 0);
    const blackName = g0.black.name, whiteName = g0.white.name;
    const pb = await get('/api/users/' + blackName, ca), pw = await get('/api/users/' + whiteName, ca);
    assert.ok(pb.ratings.blitz.rating > 1500 && pw.ratings.blitz.rating < 1500);
    assert.equal(pb.games.length, 1);

    // Friends: request, accept, challenge, accept.
    const bobId = (await get('/api/users/bob', ca)).id, aliceId = (await get('/api/users/alice', ca)).id;
    await fetch(base + '/api/friends', { method: 'POST', headers: { cookie: ca, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'bob' }) });
    assert.equal((await get('/api/friends', cb)).incoming[0].name, 'alice');
    await fetch(base + `/api/friends/${aliceId}/accept`, { method: 'POST', headers: { cookie: cb } });
    const fa = await get('/api/friends', ca);
    assert.equal(fa.friends[0].name, 'bob'); assert.equal(fa.friends[0].online, true);
    A.ws.send(JSON.stringify({ t: 'challenge', to: bobId, tc: '10+0' }));
    const ch = await B.next(m => m.t === 'challenge') as { challenge: { id: string } };
    B.ws.send(JSON.stringify({ t: 'challenge-accept', id: ch.challenge.id }));
    const fg = (await A.next(m => m.t === 'game' && m.game.source === 'friend') as { game: GameView }).game;
    assert.equal(fg.tc, '10+0');

    // Reviewer page: alice is an admin, bob is not.
    assert.equal((await fetch(base + '/api/review', { headers: { cookie: cb } })).status, 403);
    assert.ok(Array.isArray((await get('/api/review', ca)).flags));
    // The finished game is analysed by Stockfish in the background.
    await app.hub.analysisIdle();
    const st = app.db.prepare('SELECT analysis_status FROM games WHERE id = ?').get(g0.id) as { analysis_status: string };
    assert.equal(st.analysis_status, 'done');
    A.ws.close(); B.ws.close();
  } finally { await app.close(); }
});
