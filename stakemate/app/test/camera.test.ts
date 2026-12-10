// Camera-checked matches: separate matchmaking, picture uploads only from the players, the forfeit rule when the
// camera or screen stops, the reviewer's viewer, and picture clean-up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../server/app.ts';
import { CAMERA, type ServerMsg, type GameView } from '../shared/protocol.ts';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);

async function setup() {
  process.env.ADMIN_USERNAMES = 'alice';
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-cam-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
  const signup = async (username: string) => {
    const r = await fetch(base + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, email: username + '@example.com', password: 'password123', agree: true }) });
    assert.equal(r.status, 200);
    return (r.headers.get('set-cookie') ?? '').split(';')[0];
  };
  const req = (cookie: string, path: string, init: RequestInit = {}) => fetch(base + '/api' + path, { ...init, headers: { cookie, ...(init.headers ?? {}) } });
  const consent = (cookie: string) => req(cookie, '/proctor/consent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adult: true, agree: true }) });
  const snap = (cookie: string, gameId: string, kind: string, body: Buffer = JPEG, ok = '1') =>
    req(cookie, `/proctor/${gameId}/snap?kind=${kind}&ok=${ok}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: new Uint8Array(body) });
  const connect = (cookie: string) => new Promise<{ msgs: ServerMsg[]; send(m: unknown): void; next(f: (m: ServerMsg) => boolean): Promise<ServerMsg> }>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie } });
    const msgs: ServerMsg[] = [];
    ws.on('message', d => msgs.push(JSON.parse(String(d))));
    ws.on('open', () => resolve({ msgs, send: m => ws.send(JSON.stringify(m)), next: async f => { for (let i = 0; i < 80; i++) { const k = msgs.findIndex(f); if (k >= 0) return msgs.splice(k, 1)[0]; await new Promise(r => setTimeout(r, 50)); } throw new Error('timeout'); } }));
    ws.on('error', reject);
  });
  return { app, signup, req, consent, snap, connect };
}

test('camera matches: consent, separate queue, uploads only from the players, viewer for reviewers', async () => {
  const { app, signup, req, consent, snap, connect } = await setup();
  try {
    const [ka, kb, kc] = [await signup('alice'), await signup('bob'), await signup('carl')];
    const [A, B, C] = [await connect(ka), await connect(kb), await connect(kc)];
    const err = async (x: typeof A) => (await x.next(m => m.t === 'error') as { message: string }).message;

    // No camera queue without the one-time 18+ and recording consent.
    A.send({ t: 'queue', tc: '5+0', camera: true }); assert.match(await err(A), /camera check/);
    assert.equal((await req(ka, '/proctor/consent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"adult":true}' })).status, 400);
    for (const k of [ka, kc]) assert.equal((await consent(k)).status, 200);

    // Bob looks for a normal game; Alice and Carl want camera games: only they are paired.
    B.send({ t: 'queue', tc: '5+0' });
    await B.next(m => m.t === 'queue' && m.status === 'searching');
    A.send({ t: 'queue', tc: '5+0', camera: true });
    C.send({ t: 'queue', tc: '5+0', camera: true });
    const g = (await A.next(m => m.t === 'game') as { game: GameView }).game;
    assert.equal(g.camera, true);
    assert.deepEqual([g.white.name, g.black.name].sort(), ['alice', 'carl']);
    assert.ok(app.hub.queue.has(app.store.userByName('bob')!.id), 'bob still waiting for a normal game');

    // Uploads: only the two players, only JPEGs, not too often, and only for camera games.
    assert.equal((await snap(ka, g.id, 'cam')).status, 200);
    assert.equal((await snap(ka, g.id, 'cam')).status, 429);
    assert.equal((await snap(ka, g.id, 'screen')).status, 200);
    assert.equal((await snap(kb, g.id, 'cam')).status, 403);
    assert.equal((await snap('', g.id, 'cam')).status, 401);
    assert.equal((await snap(kc, g.id, 'mic')).status, 400);
    assert.equal((await snap(kc, g.id, 'cam', Buffer.from('<svg onload=alert(1)>'.padEnd(200)))).status, 400);
    assert.equal((await snap(kc, 'nosuchgame', 'cam')).status, 404);
    assert.equal((await snap(kc, g.id, 'cam', JPEG, '0')).status, 200); // covered camera: stored, but doesn't count

    // Reviewers can list and open the pictures; players can't.
    assert.equal((await req(kc, '/proctor/' + g.id)).status, 403);
    const view = await (await req(ka, '/proctor/' + g.id)).json() as { snaps: { id: number; kind: string; color: string; ok: number }[] };
    assert.equal(view.snaps.length, 3);
    assert.equal(view.snaps.filter(s => !s.ok).length, 1);
    const img = await req(ka, '/proctor/snap/' + view.snaps[0].id);
    assert.equal(img.headers.get('content-type'), 'image/jpeg');
    assert.equal(Buffer.from(await img.arrayBuffer()).length, JPEG.length);
    assert.equal((await req(kc, '/proctor/snap/' + view.snaps[0].id)).status, 403);
  } finally { await app.close(); }
});

test('camera matches: a side whose pictures stop gets a warning, then loses (or the game is aborted before it starts)', async () => {
  const { app, signup, consent } = await setup();
  try {
    const ids = [];
    for (const n of ['wendy', 'blake', 'wyatt', 'bella']) { const k = await signup(n); await consent(k); ids.push(app.store.userByName(n)!.id); }
    // Before the first two moves: aborted, nobody's rating moves.
    const g1 = app.hub.startGame('5+0', ids[0], ids[1], 'friend', true);
    g1.seen.w = { cam: Date.now(), screen: Date.now() };
    g1.seen.b = { cam: Date.now() - CAMERA.warnAfterMs - 1000, screen: Date.now() };
    app.hub.pairTick();
    assert.equal(g1.status, 'started');
    assert.ok(g1.view().cameraOff?.b && !g1.view().cameraOff?.w, 'black is warned, white is not');
    g1.seen.b.cam = Date.now() - CAMERA.forfeitAfterMs - 1000;
    app.hub.pairTick();
    assert.equal(g1.result, 'aborted'); assert.equal(g1.reason, 'camera check failed'); assert.equal(g1.abortedBy, ids[1]);

    // Mid-game: the player whose screen sharing stopped loses.
    const g2 = app.hub.startGame('5+0', ids[2], ids[3], 'friend', true);
    assert.equal(g2.move(ids[2], 'e2e4'), null); assert.equal(g2.move(ids[3], 'e7e5'), null);
    g2.seen.b = { cam: Date.now(), screen: Date.now() };
    g2.seen.w = { cam: Date.now(), screen: Date.now() - CAMERA.forfeitAfterMs - 1000 };
    app.hub.pairTick();
    assert.equal(g2.result, '0-1'); assert.equal(g2.reason, 'camera off');

    // A normal game never forfeits for the camera.
    const g3 = app.hub.startGame('5+0', ids[0], ids[3], 'friend');
    g3.seen.w.cam = 0; app.hub.pairTick();
    assert.equal(g3.status, 'started'); assert.equal(g3.view().camera, undefined);
    await app.hub.analysisIdle();
  } finally { await app.close(); }
});

test('camera pictures are deleted after 30 days or when space runs out, but kept while a game is under review', async () => {
  const { app, signup } = await setup();
  try {
    await signup('dana'); const uid = app.store.userByName('dana')!.id;
    const db = app.db, now = Date.now(), day = 864e5;
    const add = (game: string, at: number, size = 1000) => db.prepare("INSERT INTO proctor_snaps (game_id, user_id, kind, at, ply, ok, data) VALUES (?, ?, 'cam', ?, 0, 1, ?)").run(game, uid, at, Buffer.alloc(size));
    db.prepare(`INSERT INTO games (id, white_id, black_id, tc, perf, rated, source, moves, result, reason, white_rating, black_rating, started_at, ended_at)
      VALUES ('flagged', ?, ?, '5+0', 'blitz', 1, 'queue', '', '1-0', 'checkmate', 1500, 1500, 0, 0)`).run(uid, uid);
    db.prepare("INSERT INTO analysis (game_id, color, user_id, moves_analyzed, acpl, top1_rate, flagged, review_status) VALUES ('flagged', 'w', ?, 0, 0, 0, 1, 'open')").run(uid);
    add('old', now - 40 * day); add('flagged', now - 40 * day); add('new1', now - 2 * day); add('new2', now - day);
    app.store.pruneSnaps(now, 1e9);
    const left = () => (db.prepare('SELECT game_id FROM proctor_snaps ORDER BY at, game_id').all() as { game_id: string }[]).map(r => r.game_id);
    assert.deepEqual(left(), ['flagged', 'new1', 'new2']);
    app.store.pruneSnaps(now, 2000); // over budget: oldest unprotected first
    assert.deepEqual(left(), ['flagged', 'new2']);
    app.store.deleteAccount(uid);
    assert.deepEqual(left(), []);
  } finally { await app.close(); }
});

test('camera friend challenges: both players need the camera check, and the game is camera-checked', async () => {
  const { app, signup, consent, connect } = await setup();
  try {
    const [ke, kf] = [await signup('erin'), await signup('finn')];
    const [E, F] = [await connect(ke), await connect(kf)];
    const [e, f] = [app.store.userByName('erin')!.id, app.store.userByName('finn')!.id];
    app.store.requestFriend(e, f); app.store.acceptFriend(f, e);
    const err = async (x: typeof E) => (await x.next(m => m.t === 'error') as { message: string }).message;
    E.send({ t: 'challenge', to: f, tc: '5+0', camera: true }); assert.match(await err(E), /camera check/);
    await consent(ke);
    E.send({ t: 'challenge', to: f, tc: '5+0', camera: true });
    const c = (await F.next(m => m.t === 'challenge') as { challenge: { id: string; camera?: boolean } }).challenge;
    assert.equal(c.camera, true);
    F.send({ t: 'challenge-accept', id: c.id }); assert.match(await err(F), /camera check/);
    await consent(kf);
    F.send({ t: 'challenge-accept', id: c.id });
    const g = (await F.next(m => m.t === 'game') as { game: GameView }).game;
    assert.equal(g.camera, true); assert.equal(g.source, 'friend');
  } finally { await app.close(); }
});
