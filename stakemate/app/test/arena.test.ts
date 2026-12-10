// Arena tournaments: players who join are paired again and again; wins score 2, draws 1, two wins in a row put you
// "on fire" (wins count double), quick draws score nothing, a pause stops your pairings, and the arena ends on time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../server/app.ts';
import type { ServerMsg, GameView, ArenaView } from '../shared/protocol.ts';

test('an arena pairs, scores, streaks, pauses and ends', async () => {
  process.env.ADMIN_USERNAMES = 'alice';
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-arena-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
  let n = 1;
  const post = async (path: string, body: unknown, cookie = '') => {
    const r = await fetch(base + '/api' + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-forwarded-for': `10.4.0.${n++}` }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() as Record<string, any>, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const get = async (path: string, cookie = '') => (await (await fetch(base + '/api' + path, { headers: { cookie } })).json()) as Record<string, any>;
  const connect = (cookie: string) => new Promise<{ id: number; msgs: ServerMsg[]; send(m: unknown): void; close(): void }>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie } });
    const msgs: ServerMsg[] = [];
    ws.on('message', d => { const m = JSON.parse(String(d)) as ServerMsg; msgs.push(m); if (m.t === 'hello') resolve({ id: m.userId, msgs, send: x => ws.send(JSON.stringify(x)), close: () => ws.close() }); });
    ws.on('error', reject);
  });
  const until = async <T>(f: () => T | undefined | null | false, ms = 15_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 50)); }
  };
  try {
    const names = ['alice', 'bob', 'carl', 'dave'];
    const cookies: Record<string, string> = {};
    for (const u of names) cookies[u] = (await post('/signup', { username: u, email: u + '@example.com', password: 'password123', agree: true })).cookie;
    const P: Record<string, Awaited<ReturnType<typeof connect>>> = {};
    for (const u of names) P[u] = await connect(cookies[u]);
    const byId = (id: number) => names.find(u => P[u].id === id)!;

    // An hourly arena is scheduled on its own.
    const list = await get('/arenas', cookies.bob);
    const hourly = (list.open as ArenaView[]).find(a => a.startsAt % 3_600_000 === 0);
    assert.ok(hourly && hourly.endsAt - hourly.startsAt === 30 * 60_000, 'hourly arena scheduled: ' + JSON.stringify(list));
    // Only admins start arenas by hand.
    assert.equal((await post('/arenas', { tc: '3+2', minutes: 15, startsIn: 0 }, cookies.bob)).status, 403);
    assert.equal((await post('/arenas', { tc: '3+2', minutes: 7, startsIn: 0 }, cookies.alice)).status, 400);
    const arena = (await post('/arenas', { tc: '3+2', minutes: 15, startsIn: 0 }, cookies.alice)).data as ArenaView;
    assert.equal(arena.status, 'created');
    // Guests can't join.
    const guest = (await post('/guest', { agree: true })).cookie, G = await connect(guest);
    G.send({ t: 'arena-join', id: arena.id });
    await until(() => G.msgs.find(m => m.t === 'error' && /account/.test(m.message)));
    G.close();

    for (const u of names) P[u].send({ t: 'arena-join', id: arena.id });
    // Play one round: every arena game gets 1. e4 e5, then the player named first alphabetically... no: Black resigns.
    const seen = new Set<string>();
    const playRound = async (loser: (g: GameView) => 'w' | 'b') => {
      const games = await until(() => {
        const live = new Map<string, GameView>();
        for (const u of names) for (const m of P[u].msgs) if (m.t === 'game' && m.game.source === 'arena' && m.game.status === 'started' && !seen.has(m.game.id)) live.set(m.game.id, m.game);
        return live.size >= 2 ? [...live.values()] : null;
      });
      for (const g of games) {
        seen.add(g.id);
        assert.equal(g.arena?.id, arena.id); assert.equal(g.tc, '3+2'); assert.equal(g.rated, true);
        const W = P[byId(g.white.id)], B = P[byId(g.black.id)];
        W.send({ t: 'move', gameId: g.id, uci: 'e2e4' });
        await until(() => B.msgs.find(m => m.t === 'game' && m.game.id === g.id && m.game.moves.length === 1));
        B.send({ t: 'move', gameId: g.id, uci: 'e7e5' });
        await until(() => W.msgs.find(m => m.t === 'game' && m.game.id === g.id && m.game.moves.length === 2));
        (loser(g) === 'w' ? W : B).send({ t: 'resign', gameId: g.id });
      }
      await until(() => games.every(g => P[byId(g.white.id)].msgs.some(m => m.t === 'game' && m.game.id === g.id && m.game.status === 'ended')));
      return games;
    };
    // Round 1: alice and whoever she plays — alice always wins; otherwise White wins.
    const aliceWins = (g: GameView): 'w' | 'b' => (byId(g.white.id) === 'alice' ? 'b' : byId(g.black.id) === 'alice' ? 'w' : 'b');
    await playRound(aliceWins);
    await playRound(aliceWins);
    let v = (await get('/arenas/' + arena.id, cookies.bob)) as ArenaView;
    const a2 = v.standings.find(s => s.name === 'alice')!;
    assert.deepEqual([a2.score, a2.wins, a2.fire, a2.sheet], [4, 2, true, '22'], 'two wins in a row: on fire');
    // Round 3: alice on fire, her win counts double.
    await playRound(aliceWins);
    v = (await get('/arenas/' + arena.id, cookies.bob)) as ArenaView;
    const a3 = v.standings.find(s => s.name === 'alice')!;
    assert.deepEqual([a3.score, a3.sheet, a3.rank], [8, '224', 1]);
    assert.equal(v.standings.reduce((t, s) => t + s.games, 0), 12, 'six games, two players each');
    // Live standings are pushed to the players.
    await until(() => P.bob.msgs.some(m => m.t === 'arena' && m.arena.id === arena.id && m.arena.standings.some(s => s.score === 8)));

    // A quick draw scores nothing and ends a streak.
    const ids = Object.fromEntries(names.map(u => [u, P[u].id]));
    const before = v.standings.find(s => s.name === 'alice')!;
    app.hub.arenas.gameOver(arena.id, { whiteId: ids.alice, blackId: ids.bob, result: '1/2-1/2', plies: 8 });
    v = (await get('/arenas/' + arena.id, cookies.bob)) as ArenaView;
    const after = v.standings.find(s => s.name === 'alice')!;
    assert.deepEqual([after.score, after.draws, after.fire], [before.score, 1, false]);

    // Pausing: carl stops being paired; joining again brings him back.
    P.carl.send({ t: 'arena-pause', id: arena.id });
    await until(() => (app.hub.arenas.view(arena.id)!.standings.find(s => s.name === 'carl')!.paused));
    // Let any games started meanwhile finish, then end the arena on time.
    for (const g of app.hub.games.values()) if (g.arena && g.status === 'started') g.abandon();
    app.db.prepare('UPDATE arenas SET ends_at = ? WHERE id = ?').run(Date.now() - 1, arena.id);
    await until(() => app.hub.arenas.get(arena.id)!.status === 'finished');
    const fin = (await get('/arenas', cookies.bob)) as { recent: ArenaView[] };
    assert.equal(fin.recent[0].id, arena.id); assert.equal(fin.recent[0].standings[0].name, 'alice');
    P.dave.send({ t: 'arena-join', id: arena.id });
    await until(() => P.dave.msgs.find(m => m.t === 'error' && /finished/.test(m.message)));
    // Games are saved with their arena.
    assert.ok((app.db.prepare('SELECT COUNT(*) AS c FROM games WHERE arena_id = ?').get(arena.id) as { c: number }).c >= 6);
    for (const u of names) P[u].close();
  } finally { await app.close(); delete process.env.ADMIN_USERNAMES; }
});
