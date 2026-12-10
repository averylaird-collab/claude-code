// Attempts to cheat through the server itself: moving for someone else, interfering with other people's games,
// malformed messages and clock tricks. Every attempt must be refused and leave the game unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../server/app.ts';
import type { ServerMsg, GameView } from '../shared/protocol.ts';

type Client = { ws: WebSocket; msgs: ServerMsg[]; next: (f: (m: ServerMsg) => boolean, ms?: number) => Promise<ServerMsg>; send: (m: unknown) => void; raw: (s: string) => void };

async function setup() {
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const port = (app.server.address() as { port: number }).port, base = `http://localhost:${port}`;
  const signup = async (username: string) => {
    const r = await fetch(base + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, email: username + '@example.com', password: 'password123', agree: true }) });
    assert.equal(r.status, 200);
    return (r.headers.get('set-cookie') ?? '').split(';')[0];
  };
  const connect = (cookie: string) => new Promise<Client>((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { cookie } });
    const msgs: ServerMsg[] = []; const waiters: { f: (m: ServerMsg) => boolean; r: (m: ServerMsg) => void }[] = [];
    ws.on('message', d => { const m = JSON.parse(String(d)) as ServerMsg; msgs.push(m); for (const w of [...waiters]) if (w.f(m)) { waiters.splice(waiters.indexOf(w), 1); w.r(m); } });
    ws.on('open', () => resolve({
      ws, msgs,
      next: (f, ms = 4000) => new Promise((r, j) => { const hit = msgs.find(f); if (hit) { msgs.splice(msgs.indexOf(hit), 1); return r(hit); } const t = setTimeout(() => j(new Error('timeout')), ms); waiters.push({ f, r: m => { clearTimeout(t); msgs.splice(msgs.indexOf(m), 1); r(m); } }); }),
      send: m => ws.send(JSON.stringify(m)), raw: s => ws.send(s),
    }));
    ws.on('error', reject);
  });
  return { app, base, signup, connect };
}

test('players cannot move for others, interfere with other games, or break the server with bad messages', async () => {
  const { app, signup, connect } = await setup();
  try {
    const A = await connect(await signup('alice')), B = await connect(await signup('bob')), C = await connect(await signup('carl'));
    A.send({ t: 'queue', tc: '5+0' }); B.send({ t: 'queue', tc: '5+0' });
    const g = (await A.next(m => m.t === 'game') as { game: GameView }).game;
    const [W, Bk] = g.white.name === 'alice' ? [A, B] : [B, A];
    const live = () => app.hub.activeGame(g.white.id)!;
    const err = async (c: Client) => (await c.next(m => m.t === 'error') as { message: string }).message;

    // Black tries to move first, and tries to play White's move for them.
    Bk.send({ t: 'move', gameId: g.id, uci: 'e7e5' }); assert.match(await err(Bk), /not your turn/);
    Bk.send({ t: 'move', gameId: g.id, uci: 'e2e4' }); assert.match(await err(Bk), /not your turn/);
    // An outsider tries every action on a game they are not in.
    for (const m of [{ t: 'move', uci: 'e2e4' }, { t: 'resign' }, { t: 'abort' }, { t: 'draw' }]) {
      C.send({ ...m, gameId: g.id }); assert.ok(await err(C));
    }
    assert.equal(live().moves.length, 0); assert.equal(live().status, 'started');

    // Malformed moves: wrong types, junk, injection-looking strings, a king "promotion", a huge payload.
    for (const uci of [['e2e4'], 1234, { from: 'e2', to: 'e4' }, null, 'e2e4; DROP TABLE users', 'e7e8k', 'e2e9', 'x'.repeat(2000)]) {
      W.send({ t: 'move', gameId: g.id, uci }); assert.ok(await err(W), `refused: ${JSON.stringify(uci).slice(0, 40)}`);
    }
    W.raw('{not json'); W.raw(''); W.send({ t: 'nonsense' }); W.send({ t: 'move' }); W.send({ t: 'move', gameId: { $ne: 1 }, uci: 'e2e4' });
    await new Promise(r => setTimeout(r, 150)); W.msgs.length = 0; // drop the replies to the junk above
    assert.equal(live().moves.length, 0);

    // A real move still works afterwards: the server survived all of the above.
    W.send({ t: 'move', gameId: g.id, uci: 'e2e4' });
    await W.next(m => m.t === 'game' && m.game.moves.length === 1);
    // Offering a draw and "accepting" your own offer does nothing.
    Bk.send({ t: 'move', gameId: g.id, uci: 'e7e5' }); await W.next(m => m.t === 'game' && m.game.moves.length === 2);
    W.send({ t: 'draw', gameId: g.id }); await W.next(m => m.t === 'game' && m.game.drawOffer === 'w');
    W.send({ t: 'draw', gameId: g.id }); await new Promise(r => setTimeout(r, 100));
    assert.equal(live().status, 'started');
    // Too late to abort once both sides have moved (no escaping a bad position for free).
    W.send({ t: 'abort', gameId: g.id }); assert.match(await err(W), /Too late/);
    // While in a rated game you can't start a computer game (no engine help on the side) or queue again.
    W.send({ t: 'bot', level: 10, tc: 'none', color: 'w' }); assert.match(await err(W), /Finish your current game/);
    W.send({ t: 'queue', tc: '3+2' }); assert.match(await err(W), /Finish your current game/);
    // An oversized message closes only the sender's connection; the server and the game carry on.
    const D = await connect(await signup('dave'));
    const closed = new Promise(r => D.ws.on('close', r));
    D.raw('x'.repeat(100_000)); await closed;
    W.msgs.length = 0; W.send({ t: 'move', gameId: g.id, uci: 'g1f3' }); await W.next(m => m.t === 'game' && m.game.moves.length === 3);
    A.ws.close(); B.ws.close(); C.ws.close();
  } finally { await app.close(); }
});

test('the server keeps the clocks: a client cannot claim extra time', async () => {
  const { app, signup, connect } = await setup();
  try {
    const A = await connect(await signup('dora')), B = await connect(await signup('eve'));
    A.send({ t: 'queue', tc: '3+2' }); B.send({ t: 'queue', tc: '3+2' });
    const g = (await A.next(m => m.t === 'game') as { game: GameView }).game;
    const [W, Bk] = g.white.name === 'dora' ? [A, B] : [B, A];
    W.send({ t: 'move', gameId: g.id, uci: 'e2e4' }); await W.next(m => m.t === 'game' && m.game.moves.length === 1);
    Bk.send({ t: 'move', gameId: g.id, uci: 'e7e5' }); await W.next(m => m.t === 'game' && m.game.moves.length === 2);
    await new Promise(r => setTimeout(r, 300));
    // Extra fields such as a clock value are ignored; the server measures the time itself.
    W.send({ t: 'move', gameId: g.id, uci: 'g1f3', clock: 999_999, clocks: { w: 999_999 }, time: 0 });
    const v = (await W.next(m => m.t === 'game' && m.game.moves.length === 3) as { game: GameView }).game;
    assert.ok(v.clocks.w <= 180_000 + 2000 - 250, `white's clock was charged for the think time (${v.clocks.w})`);
    A.ws.close(); B.ws.close();
  } finally { await app.close(); }
});

test('rating farming between two accounts: only 3 rated games a day, and the pair is flagged for review', async () => {
  const { app, signup, connect } = await setup();
  try {
    const A = await connect(await signup('farmer')), B = await connect(await signup('feeder'));
    const games: GameView[] = [];
    const ids = { farmer: app.store.userByName?.('farmer')?.id ?? 1, feeder: app.store.userByName?.('feeder')?.id ?? 2 };
    // The feeder (a friend or second account) loses on purpose five times in a row: one move each, then resigns.
    for (let i = 0; i < 5; i++) {
      const [w, b] = i % 2 ? [ids.feeder, ids.farmer] : [ids.farmer, ids.feeder];
      app.hub.startGame('3+2', w, b, 'friend');
      const g = (await A.next(m => m.t === 'game' && m.game.status === 'started' && m.game.moves.length === 0) as { game: GameView }).game;
      const [W, Bk] = g.white.name === 'farmer' ? [A, B] : [B, A];
      W.send({ t: 'move', gameId: g.id, uci: 'e2e4' }); await W.next(m => m.t === 'game' && m.game.id === g.id && m.game.moves.length === 1);
      Bk.send({ t: 'move', gameId: g.id, uci: 'e7e5' }); await W.next(m => m.t === 'game' && m.game.id === g.id && m.game.moves.length === 2);
      B.send({ t: 'resign', gameId: g.id });
      games.push((await A.next(m => m.t === 'game' && m.game.id === g.id && m.game.status === 'ended') as { game: GameView }).game);
      A.msgs.length = 0; B.msgs.length = 0;
    }
    assert.deepEqual(games.map(g => g.rated), [true, true, true, false, false]);
    const farmerId = games[0].white.name === 'farmer' ? games[0].white.id : games[0].black.id;
    const rating = () => (app.db.prepare("SELECT rating FROM ratings WHERE user_id = ? AND perf = 'blitz'").get(farmerId) as { rating: number }).rating;
    const before = rating();
    assert.equal(games[3].ratingDiff?.w ?? 0, 0); assert.equal(games[4].ratingDiff?.b ?? 0, 0);
    assert.equal(rating(), before, 'casual games did not move the rating');
    // Fair-play review: both accounts connect from the same machine here, and the results are one-sided and quick.
    await app.hub.analysisIdle();
    const flag = app.db.prepare("SELECT flag_reason FROM analysis WHERE user_id = ? AND flagged = 1 ORDER BY rowid DESC LIMIT 1").get(farmerId) as { flag_reason: string } | undefined;
    assert.ok(flag, 'the farming account was flagged');
    assert.match(flag!.flag_reason, /same internet connection/);
    const openFlags = (app.db.prepare("SELECT COUNT(*) AS n FROM analysis WHERE user_id = ? AND review_status = 'open'").get(farmerId) as { n: number }).n;
    assert.equal(openFlags, 1, 'flagged once, not again for every later game');
    // With five quick one-sided games, the win-trading pattern is spotted too.
    assert.match(app.hub.collusion(games[4].id) ?? '', /win-trading/);
    // Suspending the farmer gives the feeder back the rating lost in the rated games, once.
    const feederId = farmerId === ids.farmer ? ids.feeder : ids.farmer;
    const feederRating = () => (app.db.prepare("SELECT rating FROM ratings WHERE user_id = ? AND perf = 'blitz'").get(feederId) as { rating: number }).rating;
    const lost = games.slice(0, 3).reduce((sum, g) => sum + (g.white.id === feederId ? g.ratingDiff!.w : g.ratingDiff!.b), 0);
    const r0 = feederRating();
    assert.equal(app.store.refundVictims(farmerId), 1);
    assert.ok(Math.abs(feederRating() - (r0 - lost)) < 0.01, `feeder got ${-lost} points back`);
    assert.equal(app.store.refundVictims(farmerId), 0, 'each game is refunded only once');
    A.ws.close(); B.ws.close();
  } finally { await app.close(); }
});

test('aborting game after game to dodge opponents pauses matchmaking', async () => {
  const { app, signup, connect } = await setup();
  try {
    const A = await connect(await signup('dodger')), B = await connect(await signup('patient'));
    for (let i = 0; i < 3; i++) {
      A.send({ t: 'queue', tc: '5+0' }); B.send({ t: 'queue', tc: '5+0' });
      const g = (await A.next(m => m.t === 'game' && m.game.status === 'started') as { game: GameView }).game;
      A.send({ t: 'abort', gameId: g.id });
      await A.next(m => m.t === 'game' && m.game.id === g.id && m.game.status === 'ended');
      A.msgs.length = 0; B.msgs.length = 0;
    }
    A.send({ t: 'queue', tc: '5+0' });
    assert.match((await A.next(m => m.t === 'error') as { message: string }).message, /aborted several games/);
    // The other player is not penalised.
    B.send({ t: 'queue', tc: '5+0' }); await B.next(m => m.t === 'queue' && m.status === 'searching');
    assert.equal(app.hub.abortCooldown(app.store.userById(1)!.id) > 0, true);
    A.ws.close(); B.ws.close();
  } finally { await app.close(); }
});
