// Playing the computer while waiting for a person: you keep your place in line, and the computer game ends when
// the match is found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../server/app.ts';
import type { ServerMsg, GameView } from '../shared/protocol.ts';

test('a computer game while you wait keeps your place, and ends when the match starts', async () => {
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-wait-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
  let n = 1;
  const signup = async (username: string) => (await fetch(base + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.2.0.${n++}` }, body: JSON.stringify({ username, email: username + '@example.com', password: 'password123', agree: true }) })).headers.get('set-cookie')!.split(';')[0];
  const connect = (cookie: string) => new Promise<{ msgs: ServerMsg[]; send(m: unknown): void; next(f: (m: ServerMsg) => boolean): Promise<ServerMsg> }>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie } });
    const msgs: ServerMsg[] = [];
    ws.on('message', d => msgs.push(JSON.parse(String(d))));
    ws.on('open', () => resolve({ msgs, send: m => ws.send(JSON.stringify(m)), next: async f => { for (let i = 0; i < 100; i++) { const k = msgs.findIndex(f); if (k >= 0) return msgs.splice(k, 1)[0]; await new Promise(r => setTimeout(r, 50)); } throw new Error('timeout'); } }));
    ws.on('error', reject);
  });
  try {
    const [A, B] = [await connect(await signup('ann')), await connect(await signup('ben'))];
    const annId = app.store.userByName('ann')!.id;
    // Without keepQueue, a computer game takes you out of line (as before).
    A.send({ t: 'queue', tc: '3+2' }); await A.next(m => m.t === 'queue' && m.status === 'searching');
    A.send({ t: 'bot', level: 1, tc: 'none', color: 'w' });
    const g0 = (await A.next(m => m.t === 'game' && !!m.game.bot) as { game: GameView }).game;
    assert.equal(app.hub.queue.has(annId), false);
    A.send({ t: 'resign', gameId: g0.id }); await A.next(m => m.t === 'game' && m.game.id === g0.id && m.game.status === 'ended');

    // With keepQueue, Ann stays in line while she plays the computer.
    A.send({ t: 'queue', tc: '3+2' }); await A.next(m => m.t === 'queue' && m.status === 'searching');
    A.send({ t: 'bot', level: 1, tc: 'none', color: 'w', keepQueue: true });
    const bot = (await A.next(m => m.t === 'game' && !!m.game.bot && m.game.id !== g0.id) as { game: GameView }).game;
    assert.ok(app.hub.queue.has(annId), 'still in line');
    A.send({ t: 'move', gameId: bot.id, uci: 'e2e4' });
    await A.next(m => m.t === 'game' && m.game.id === bot.id && m.game.moves.length >= 2);

    // Ben looks for the same game: the real game starts and the computer game ends.
    B.send({ t: 'queue', tc: '3+2' });
    const real = (await B.next(m => m.t === 'game' && !m.game.bot) as { game: GameView }).game;
    assert.deepEqual([real.white.name, real.black.name].sort(), ['ann', 'ben']);
    const ended = (await A.next(m => m.t === 'game' && m.game.id === bot.id && m.game.status === 'ended') as { game: GameView }).game;
    assert.equal(ended.reason, 'abandoned');
    assert.equal(app.hub.activeGame(annId)?.id, real.id);
  } finally { await app.close(); }
});
