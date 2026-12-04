const test = require('node:test'); const assert = require('node:assert/strict');
const { setup } = require('../helpers/business-e2e.cjs');

for (const file of ['waiting-for-host.html', 'host-monitor.html']) {
  test(`host access: ${file} redirects anonymous and unrelated accounts to nickname entry`, { timeout: 30000 }, async t => {
    const f = await setup(t);
    const host = await f.client('owner');
    const pin = await f.room(host);
    for (const username of [undefined, 'other_user']) {
      const visitor = await f.client(username);
      const mutations = [];
      visitor.page.on('request', r => {
        if (r.url().includes('/api/rooms') && r.method() !== 'GET') mutations.push(r.url());
      });
      await visitor.page.goto(f.base + '/' + file + '?pin=' + pin);
      await visitor.page.waitForURL('**/index.html?pin=' + pin);
      await visitor.page.locator('#nickname-input').waitFor({ state: 'visible' });
      assert.deepEqual(mutations, [], 'Guest must not start host controllers or recreate a room');
      assert.equal(f.roomsManager.getRawRoom(pin).status, 'waiting');
      const state = await (await visitor.context.request.get(f.base + '/api/rooms/' + pin)).json();
      assert.equal(state.canControl, false);
      assert.equal(state.room.questions[0].correct, undefined);
      for (const action of ['start', 'lock', 'kick', 'advance']) {
        const blocked = await visitor.context.request.post(f.base + '/api/rooms/' + pin + '/' + action, { data: {} });
        assert.equal(blocked.status(), username ? 403 : 401);
      }
    }
  });

  test(`host access: ${file} keeps controls hidden on 503 and recovers on retry`, { timeout: 25000 }, async t => {
    const f = await setup(t);
    const host = await f.client('owner');
    const pin = await f.room(host);
    const roomUrl = f.base + '/api/rooms/' + pin;
    await host.page.route(roomUrl, r => r.fulfill({ status: 503, json: { success: false } }));
    await host.page.goto(f.base + '/' + file + '?pin=' + pin);
    await host.page.locator('#host-access-status button').waitFor({ state: 'visible' });
    assert.match(await host.page.textContent('#host-access-status'), /kết nối gián đoạn/);
    assert.equal(await host.page.locator('main').isVisible(), false);
    assert.equal(await host.page.locator('script[src$="' + file.replace('.html', '.js') + '"]').count(), 0);
    await host.page.unroute(roomUrl);
    await host.page.locator('#host-access-status button').click();
    // Monitor redirects a waiting owner back to their host lobby.
    await host.page.waitForURL('**/waiting-for-host.html?pin=' + pin);
    await host.page.locator('main').waitFor({ state: 'visible' });
    await host.page.getByRole('heading', { name: 'Browser room', exact: true }).waitFor();
    assert.equal(await host.page.locator('#room-name-display').textContent(), 'Browser room');
    assert.equal((await (await host.context.request.get(roomUrl)).json()).canControl, true);
  });
}

test('host access: expired session redirects, missing room stays hidden with a clear message', { timeout: 25000 }, async t => {
  const f = await setup(t);
  const host = await f.client('owner');
  const pin = await f.room(host);
  await host.context.request.post(f.base + '/api/auth/logout');
  await host.page.goto(f.base + '/waiting-for-host.html?pin=' + pin);
  await host.page.waitForURL('**/index.html?pin=' + pin);
  await host.page.locator('#nickname-input').waitFor({ state: 'visible' });
  for (const file of ['waiting-for-host.html', 'host-monitor.html']) {
    await host.page.goto(f.base + '/' + file + '?pin=999-998');
    await host.page.getByText('Phòng thi không tồn tại hoặc đã hết hạn.', { exact: true }).waitFor();
    assert.equal(await host.page.locator('main').isVisible(), false);
  }
});

test('BIZ-13 host locks and unlocks via UI; new student is rejected then can join', { timeout: 25000 }, async t => {
  const f = await setup(t); const host = await f.client('host'); const pin = await f.room(host);
  const p = host.page; await p.goto(f.base + '/waiting-for-host.html?pin=' + pin);
  await p.waitForFunction(() => document.getElementById('room-name-display').textContent === 'Browser room');
  const locked = p.waitForResponse(r => r.url().endsWith('/lock')); await p.click('#btn-toggle-lock'); await locked;
  assert.equal(f.roomsManager.getRawRoom(pin).isLocked, true);
  const guest = await f.client(); await guest.page.goto(f.base); await guest.page.fill('#pin-input', pin);
  await guest.page.click('#step-pin button.btn-join');
  await guest.page.locator('#error-msg.show').waitFor({ state: 'visible' });
  assert.match(await guest.page.textContent('#error-msg'), /khóa/);
  const unlocked = p.waitForResponse(r => r.url().endsWith('/lock')); await p.click('#btn-toggle-lock'); await unlocked;
  await f.join(guest, pin, 'Allowed');
  assert.equal(f.roomsManager.getRawRoom(pin).players.filter(p => !p.isHost).length, 1);
});
test('BIZ-14 full room refuses a second browser without exceeding capacity', { timeout: 25000 }, async t => {
  const f = await setup(t); const host = await f.client('host'); const pin = await f.room(host, { capacity: 1 });
  await f.join(await f.client(), pin, 'First');
  const c = await f.client(); await c.page.goto(f.base); await c.page.fill('#pin-input', pin);
  await c.page.click('#step-pin button.btn-join');
  await c.page.locator('#error-msg.show').waitFor({ state: 'visible' });
  assert.match(await c.page.textContent('#error-msg'), /đầy|chỗ/);
  assert.equal(f.roomsManager.getRawRoom(pin).players.filter(p => !p.isHost).length, 1);
});
test('BIZ-15 host kick is available in host UI and removes the guest from the room', { timeout: 25000 }, async t => {
  const f = await setup(t); const host = await f.client('host'); const pin = await f.room(host);
  const guest = await f.client(); await f.join(guest, pin, 'KickMe');
  await host.page.goto(f.base + '/waiting-for-host.html?pin=' + pin);
  await host.page.locator('.host-member-card').filter({ hasText: 'KickMe' }).waitFor();
  const kick = host.page.locator('.host-member-card').filter({ hasText: 'KickMe' }).getByRole('button', { name: /kick|đuổi|loại|xóa/i });
  assert.ok(await kick.count(), 'FEATURE GAP: API supports kick but host UI has no kick control');
  const nativeDialogs = [];
  host.page.on('dialog', d => nativeDialogs.push(d.type()));
  guest.page.on('dialog', d => nativeDialogs.push(d.type()));
  await kick.click(); await host.page.locator('#kick-confirm-overlay').waitFor({ state: 'visible' });
  assert.match(await host.page.textContent('#kick-confirm-message'), /KickMe/);
  await host.page.click('#kick-confirm-cancel');
  assert.equal(f.roomsManager.getRawRoom(pin).players.filter(p => !p.isHost).length, 1);
  await host.page.route('**/kick', route => route.fulfill({ status: 503, json: { success: false, message: 'Temporarily unavailable' } }));
  await kick.click(); await host.page.click('#kick-confirm-submit');
  await host.page.locator('#start-error-overlay').waitFor({ state: 'visible' });
  assert.equal(f.roomsManager.getRawRoom(pin).players.filter(p => !p.isHost).length, 1);
  assert.equal(await kick.isEnabled(), true);
  await host.page.click('#start-error-close'); await host.page.unroute('**/kick');
  await kick.click(); await host.page.click('#kick-confirm-submit');
  await guest.page.locator('#cancelled-modal.show').waitFor();
  assert.match(await guest.page.textContent('#guest-notice-title'), /bị loại/);
  assert.match(guest.page.url(), /waiting-room-for-guests/);
  await guest.page.click('#cancelled-modal .btn-cancelled-ok');
  await guest.page.waitForURL(/index\.html|dashboard\.html/);
  assert.equal(f.roomsManager.getRawRoom(pin).players.filter(p => !p.isHost).length, 0);
  assert.deepEqual(nativeDialogs, []);
});
test('BIZ-16 reload after accepted answer preserves one submission and cannot award points twice', { timeout: 25000 }, async t => {
  const f = await setup(t); const host = await f.client('host'); const pin = await f.room(host);
  const guest = await f.client(); await f.join(guest, pin, 'ReloadStudent');
  const room = f.roomsManager.getRawRoom(pin); f.roomsManager.advanceQuestion(pin, 0, 'question');
  await guest.page.goto(f.base + '/room.html?pin=' + pin + '&nick=ReloadStudent');
  await guest.page.locator('.choice-btn').first().click();
  await guest.page.waitForFunction(() => document.getElementById('question-meta').textContent === 'Đã ghi nhận đáp án');
  const score = room.players.find(p => !p.isHost).score;
  await guest.page.reload(); await guest.page.locator('.choice-btn').first().waitFor();
  if (await guest.page.locator('.choice-btn:enabled').count()) {
    const response = guest.page.waitForResponse(r => r.url().endsWith('/answer'));
    await guest.page.locator('.choice-btn').last().click();
    assert.equal((await (await response).json()).duplicate, true);
  }
  assert.equal(Object.keys(room.answers[0]).length, 1);
  assert.equal(room.players.find(p => !p.isHost).score, score);
  assert.equal(Object.values(room.answers[0])[0].choice, 0);
});
