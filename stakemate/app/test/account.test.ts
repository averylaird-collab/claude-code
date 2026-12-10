// Sign-up agreement, the public config, and deleting an account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';

test('terms agreement, config and account deletion', async () => {
  delete process.env.CONTACT_EMAIL;
  const app = createApp(join(mkdtempSync(join(tmpdir(), 'sm-')), 'test.db'));
  await new Promise<void>(r => app.server.listen(0, r));
  const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
  const post = (path: string, body: unknown, cookie = '') =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  try {
    // Sign-up is refused without agreeing to the terms.
    const user = { username: 'carol', email: 'carol@example.com', password: 'password123' };
    assert.equal((await post('/api/signup', user)).status, 400);
    assert.equal((await post('/api/signup', { ...user, agree: 'yes' })).status, 400);
    const r = await post('/api/signup', { ...user, agree: true });
    assert.equal(r.status, 200);
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    const row = app.db.prepare('SELECT terms_version, terms_accepted_at FROM users WHERE username = ?').get('carol') as { terms_version: string; terms_accepted_at: number };
    assert.ok(row.terms_version && row.terms_accepted_at > 0);

    // Public config: no contact email unless one is set.
    assert.deepEqual(await (await fetch(base + '/api/config')).json(), { contactEmail: null });

    // A friend to check the deleted account disappears from their list.
    const d = await post('/api/signup', { username: 'dave', email: 'dave@example.com', password: 'password123', agree: true });
    const cd = (d.headers.get('set-cookie') ?? '').split(';')[0];
    await post('/api/friends', { username: 'dave' }, cookie);

    // Deleting needs the right password.
    assert.equal((await post('/api/account/delete', { password: 'wrong-password' }, cookie)).status, 401);
    assert.equal((await fetch(base + '/api/me', { headers: { cookie } })).status, 200);
    assert.equal((await post('/api/account/delete', { password: 'password123' }, cookie)).status, 200);

    // Logged out, can't log back in, name and email are gone.
    assert.equal((await fetch(base + '/api/me', { headers: { cookie } })).status, 401);
    assert.equal((await post('/api/login', { login: 'carol', password: 'password123' })).status, 401);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM users WHERE username = ? OR email = ?').get('carol', 'carol@example.com')!.n, 0);
    assert.equal((await post('/api/friends', { username: 'carol' }, cd)).status, 404);
    const fr = await (await fetch(base + '/api/friends', { headers: { cookie: cd } })).json() as { incoming: unknown[] };
    assert.equal(fr.incoming.length, 0);
    // The name can be reused by someone new.
    assert.equal((await post('/api/signup', { ...user, agree: true })).status, 200);
  } finally { await app.close(); }
});
