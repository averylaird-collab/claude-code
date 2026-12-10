// Forgotten and changed passwords.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { setMailer, type Mail } from '../server/mail.ts';

test('a reset link sets a new password once, expires, and logs out other devices', async () => {
  process.env.PUBLIC_URL = 'https://stakemate.example';
  const sent: Mail[] = [];
  setMailer(async m => { sent.push(m); });
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-pw-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}/api`;
  const post = async (path: string, body: unknown, cookie = '') => {
    const r = await fetch(base + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.' + Math.floor(Math.random() * 250) }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() as Record<string, any>, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const get = async (path: string, cookie = '') => {
    const r = await fetch(base + path, { headers: { cookie, 'x-forwarded-for': '10.0.1.' + Math.floor(Math.random() * 250) } });
    return { status: r.status, data: await r.json() as Record<string, any> };
  };
  const tick = () => new Promise(r => setTimeout(r, 20));
  try {
    const phone = (await post('/signup', { username: 'maya', email: 'Maya@Example.com', password: 'oldpassword', agree: true })).cookie;
    const laptop = (await post('/login', { login: 'maya', password: 'oldpassword' })).cookie;
    assert.equal((await get('/me', phone)).status, 200);

    // Same answer for an unknown address, and nothing is sent.
    const nobody = await post('/password/forgot', { email: 'nobody@example.com' });
    assert.deepEqual(nobody.data, { ok: true, minutes: 60 });
    await tick(); assert.equal(sent.length, 0);
    assert.equal((await post('/password/forgot', { email: 'not an email' })).status, 400);

    // Any letter case of the email works; the link points at the public address, never the request's Host.
    const asked = await post('/password/forgot', { email: 'maya@EXAMPLE.com' });
    assert.deepEqual(asked.data, nobody.data);
    await tick();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'maya@example.com');
    const link = sent[0].text.match(/https:\/\/stakemate\.example\/#\/reset\/([A-Za-z0-9_-]+)/);
    assert.ok(link, 'email has the reset link'); const token = link[1];
    assert.match(sent[0].html, /Choose a new password/);

    // Asking again straight away doesn't send another email (stops someone flooding an inbox).
    await post('/password/forgot', { email: 'maya@example.com' }); await tick();
    assert.equal(sent.length, 1);

    // The link names the account; a made-up link doesn't work.
    assert.equal((await get('/password/reset/' + token)).data.username, 'maya');
    assert.equal((await get('/password/reset/madeup')).status, 410);
    // Only a hash of the link is stored.
    assert.equal((app.db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE token_hash = ?').get(token) as { n: number }).n, 0);

    assert.equal((await post('/password/reset', { token, password: 'short' })).status, 400);
    const done = await post('/password/reset', { token, password: 'newpassword' });
    assert.equal(done.status, 200); assert.equal(done.data.username, 'maya'); assert.ok(done.cookie);
    // Logged in on this device, logged out everywhere else.
    assert.equal((await get('/me', done.cookie)).status, 200);
    assert.equal((await get('/me', phone)).status, 401);
    assert.equal((await get('/me', laptop)).status, 401);
    assert.equal((await post('/login', { login: 'maya', password: 'oldpassword' })).status, 401);
    assert.equal((await post('/login', { login: 'maya', password: 'newpassword' })).status, 200);
    // A link works once.
    assert.equal((await post('/password/reset', { token, password: 'anotherpass' })).status, 410);

    // Links expire after an hour.
    const id = app.store.userByName('maya')!.id;
    const clear = () => app.db.prepare('DELETE FROM password_resets').run(); // skip the 2-minute wait between emails
    clear();
    const old = app.store.createPasswordReset(id, Date.now() - 2 * 3600_000)!;
    assert.equal(app.store.checkPasswordReset(old), null);
    assert.equal((await post('/password/reset', { token: old, password: 'anotherpass' })).status, 410);

    // A newer link replaces an older unused one.
    clear();
    const a = app.store.createPasswordReset(id, Date.now() - 10 * 60_000)!;
    app.db.prepare('UPDATE password_resets SET created_at = ?').run(Date.now() - 10 * 60_000);
    const b = app.store.createPasswordReset(id)!;
    assert.equal(app.store.checkPasswordReset(a), null); assert.equal(app.store.checkPasswordReset(b), 'maya');

    // Changing the password from Settings needs the current one and keeps only this device logged in.
    const other = (await post('/login', { login: 'maya', password: 'newpassword' })).cookie;
    assert.equal((await post('/password/change', { current: 'wrong', password: 'thirdpassword' }, done.cookie)).status, 403);
    assert.equal((await post('/password/change', { current: 'newpassword', password: 'thirdpassword' }, done.cookie)).status, 200);
    assert.equal((await get('/me', done.cookie)).status, 200);
    assert.equal((await get('/me', other)).status, 401);
    assert.equal((await post('/login', { login: 'maya@example.com', password: 'thirdpassword' })).status, 200);

    // Deleted accounts can't be reset, and their links stop working.
    clear();
    const c = app.store.createPasswordReset(id)!;
    app.store.deleteAccount(id);
    assert.equal(app.store.checkPasswordReset(c), null);
    await post('/password/forgot', { email: 'maya@example.com' }); await tick();
    assert.equal(sent.length, 1);
  } finally {
    setMailer(null);
    await app.close();
  }
});
