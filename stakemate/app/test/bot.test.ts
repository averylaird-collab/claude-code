// A game against the computer over the real server: it answers moves, isn't rated, and isn't saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../server/app.ts';
import type { ServerMsg, GameView } from '../shared/protocol.ts';

test('play the computer: it replies, no clock, not rated, not saved', async () => {
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-')), 'bot.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const port = (app.server.address() as { port: number }).port, base = `http://localhost:${port}`;
  try {
    const r = await fetch(base + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'carol', email: 'carol@example.com', password: 'password123', agree: true }) });
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { cookie } });
    const games: GameView[] = []; const errors: string[] = [];
    ws.on('message', d => { const m = JSON.parse(String(d)) as ServerMsg; if (m.t === 'game') games.push(m.game); if (m.t === 'error') errors.push(m.message); });
    await new Promise(res => ws.on('open', res));
    const until = async (pred: () => boolean, ms = 10_000) => { const end = Date.now() + ms; while (!pred()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); } };

    ws.send(JSON.stringify({ t: 'bot', level: 11, tc: 'none', color: 'w' }));
    await until(() => errors.length > 0); assert.match(errors[0], /level from 1 to 10/);

    ws.send(JSON.stringify({ t: 'bot', level: 3, tc: 'none', color: 'w' }));
    await until(() => games.length > 0);
    const id = games[0].id;
    assert.equal(games[0].source, 'bot'); assert.equal(games[0].rated, false); assert.equal(games[0].tc, 'none');
    assert.equal(games[0].white.name, 'carol'); assert.equal(games[0].black.name, 'Stockfish level 3');
    ws.send(JSON.stringify({ t: 'move', gameId: id, uci: 'e2e4' }));
    await until(() => (games.at(-1)?.moves.length ?? 0) >= 2);
    assert.equal(games.at(-1)!.turn, 'w', 'computer replied, my turn again');
    ws.send(JSON.stringify({ t: 'draw', gameId: id }));
    await until(() => errors.length > 1); assert.match(errors[1], /doesn't take draws/);
    ws.send(JSON.stringify({ t: 'resign', gameId: id }));
    await until(() => games.at(-1)!.status === 'ended');
    assert.equal(games.at(-1)!.result, '0-1');

    const me = await fetch(base + '/api/me', { headers: { cookie } }).then(r => r.json());
    assert.equal(me.ratings.rapid.rating, 1500); assert.equal(me.ratings.rapid.games, 0);
    assert.equal((app.db.prepare('SELECT COUNT(*) AS n FROM games').get() as { n: number }).n, 0);

    // Computer as white moves first, on a clock.
    ws.send(JSON.stringify({ t: 'bot', level: 1, tc: '5+0', color: 'b' }));
    await until(() => games.some(g => g.id !== id && g.moves.length === 1));
    ws.close();
  } finally { await app.close(); }
});
