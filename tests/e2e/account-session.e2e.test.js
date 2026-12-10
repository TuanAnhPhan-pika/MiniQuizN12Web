const test = require('node:test'); const assert = require('node:assert/strict');
const { setup, PASSWORD } = require('../helpers/business-e2e.cjs');

test('BIZ-19 change password in settings keeps current session and revokes the second browser session', { timeout: 60000 }, async t => {
  const f = await setup(t); const first = await f.client('teacher'); const second = await f.client('teacher');
  t.diagnostic('Both authenticated browser sessions created');
  const p = first.page; await p.goto(f.base + '/dashboard.html', { waitUntil: 'domcontentloaded', timeout: 10000 }); await p.click('#user-chip');
  await p.fill('#settings-current-pass', PASSWORD);
  await p.fill('#settings-new-pass', 'ChangedPassword456!'); await p.fill('#settings-confirm-pass', 'ChangedPassword456!');
  const changed = p.waitForResponse(r => r.url().endsWith('/api/auth/change-profile'));
  await p.locator('#settings-modal button[onclick="handleSaveSettings()"]').click();
  const changedResponse = await changed;
  const originalStatus = changedResponse.status();
  const originalBody = await changedResponse.text();
  t.diagnostic('Password change response received: ' + originalStatus);
  // Exercise revocation as well, while retaining the failing assertion for blank optional name.
  if (originalStatus !== 200) {
    await p.fill('#settings-name', 'teacher');
    const workaround = p.waitForResponse(r => r.url().endsWith('/api/auth/change-profile'));
    await p.locator('#settings-modal button[onclick="handleSaveSettings()"]').click();
    assert.equal((await workaround).status(), 200);
  }
  await second.page.goto(f.base + '/create-exam.html', { waitUntil: 'domcontentloaded', timeout: 10000 });
  await second.page.waitForURL(/index\.html/, { timeout: 5000 });
  t.diagnostic('Second browser session revoked');
  assert.match(second.page.url(), /index\.html/);
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 10000 });
  await p.waitForFunction(() => document.getElementById('user-chip-label').textContent.includes('teacher'), null, { timeout: 5000 });
  assert.equal((await first.context.request.get(f.base + '/api/auth/me')).status(), 200);
  assert.equal(originalStatus, 200, 'Password-only update must accept blank optional display name: ' + originalBody);
});

test('BIZ-20 logout and expired session both block protected pages and show login UI', { timeout: 25000 }, async t => {
  const f = await setup(t); const c = await f.client('teacher'); const p = c.page;
  await p.goto(f.base + '/dashboard.html'); await p.click('.btn-logout');
  await p.waitForURL(/index\.html/);
  await p.goto(f.base + '/create-exam.html'); assert.match(p.url(), /index\.html/);
  if (!await p.locator('#login-modal').evaluate(el => el.classList.contains('show'))) await p.click('.btn-login');
  await p.fill('#login-user', 'teacher'); await p.fill('#login-pass', PASSWORD);
  const login = p.waitForResponse(r => r.url().endsWith('/api/auth/login'));
  await p.click('#form-login .btn-join');
  assert.equal((await login).status(), 200);
  await p.waitForURL(url => /\/(create-exam|dashboard)\.html$/.test(url.pathname));
  const token = (await c.context.cookies()).find(cookie => cookie.name === 'mqc_session')?.value;
  const session = f.auth.getSession(token); assert.ok(session);
  session.expiresAt = Date.now() - 1; // expire the persisted fixture, not the browser clock
  await f.sqlitePool.query('UPDATE user_sessions SET expires_at = $1 WHERE token = $2', [session.expiresAt, token]);
  await p.goto(f.base + '/create-room.html'); assert.match(p.url(), /index\.html/);
  assert.equal((await c.context.request.get(f.base + '/api/auth/me')).status(), 401);
});
