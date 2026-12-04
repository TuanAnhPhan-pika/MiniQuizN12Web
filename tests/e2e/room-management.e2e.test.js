const test = require('node:test'); const assert = require('node:assert/strict');
const { setup } = require('../helpers/business-e2e.cjs');

test('BIZ-13 host locks and unlocks via UI; new student is rejected then can join', { timeout: 25000 }, async t => {
  const f = await setup(t); const host = await f.client('host'); const pin = await f.room(host);
  const p = host.page; await p.goto(f.base + '/waiting-for-host.html?pin=' + pin);
  await p.waitForFunction(() => document.getElementById('room-name-display').textContent === 'Browser room');
  const locked = p.waitForResponse(r => r.url().endsWith('/lock')); await p.click('#btn-toggle-lock'); await locked;
  assert.equal(f.roomsManager.getRawRoom(pin).isLocked, true);
  const guest = await f.client(); await guest.page.goto(f.base); await guest.page.fill('#pin-input', pin);
  await guest.page.click('#step-pin button.btn-join');
  await guest.page.waitForFunction(() => document.getElementById('error-msg').textContent.length > 0);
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
  await c.page.waitForFunction(() => document.getElementById('error-msg').textContent.length > 0);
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
