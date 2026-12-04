const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, question } = require('../helpers/business-e2e.cjs');

test('AUD-E01 host controls completion, finished student reconnects and archived history survives RAM eviction', { timeout: 60000 }, async t => {
  const f = await setup(t);
  const host = await f.client('host'); const student = await f.client('student');
  const pin = await f.room(host, { questions: [question('Audit browser Q1'), question('Audit browser Q2')] });
  await f.join(student, pin, 'AuditStudent');
  const room = f.roomsManager.getRawRoom(pin);
  const player = room.players.find(p => !p.isHost);
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  await host.page.goto(f.base + '/host-monitor.html?pin=' + pin);
  await student.page.goto(f.base + '/room.html?pin=' + pin + '&nick=AuditStudent');
  for (let i = 0; i < 2; i++) {
    await student.page.waitForFunction(text => document.getElementById('question-text').textContent === text, 'Audit browser Q' + (i + 1));
    await student.page.locator('.choice-btn').first().click();
    await student.page.locator('#result-panel.show').waitFor();
    await host.page.locator('#leaderboard-panel.show').waitFor();
    const premature = await student.context.request.post(f.base + '/api/history', {
      data: { pin, playerId: player.id, playerToken: player.playerToken },
    });
    assert.equal(premature.status(), 409);
    assert.equal(room.status, 'started');
    await host.page.click('#btn-next-now');
  }
  await host.page.locator('#final-stats-panel.show').waitFor();
  await student.page.locator('#final-panel.show').waitFor();
  await student.page.reload();
  await student.page.locator('#final-panel.show').waitFor();
  assert.equal(await student.page.textContent('#total-score'), String(player.score));
  const newcomer = await f.client('late_student');
  const join = await newcomer.context.request.post(f.base + `/api/rooms/${pin}/join`, { data: { nick: 'Newcomer' } });
  assert.equal((await join.json()).success, false);
  const reopen = await host.context.request.post(f.base + `/api/rooms/${pin}/advance`, { data: { nextQ: 0, phase: 'question' } });
  assert.equal((await reopen.json()).success, false);
  f.roomsManager.deleteRoom(pin);
  const archived = await student.context.request.post(f.base + '/api/history', {
    data: { pin, playerId: player.id, playerToken: player.playerToken, score: 999999 },
  });
  assert.equal(archived.status(), 200);
  assert.equal((await archived.json()).historyItem.score, player.score);
  await student.page.goto(f.base + '/dashboard.html');
  await student.page.locator('#hist-list .history-item').first().click();
  assert.equal(await student.page.locator('.detail-q-card').count(), 2);
});


test('AUD-E02 logout failures preserve credentials, show a warning and allow explicit retry', { timeout: 45000 }, async t => {
  const f = await setup(t); const student = await f.client('student');
  const url = f.base + '/api/auth/logout';
  await student.page.goto(f.base + '/index.html');
  await student.page.locator('[onclick*=logoutOnHome]').waitFor();
  await student.page.evaluate(token => window.MQC_Auth.setToken(token), student.token);
  await student.context.route(url, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false }) }));
  await student.page.evaluate(() => window.logoutOnHome());
  assert.equal(await student.page.evaluate(() => window.MQC_Auth.getToken()), student.token);
  assert.match(await student.page.textContent('#error-login'), /Chưa thể đăng xuất/);
  assert.ok(f.auth.getSession(student.token));
  await student.page.goto(f.base + '/dashboard.html');
  await student.page.evaluate(token => window.MQC_Auth.setToken(token), student.token);
  await student.page.click('.btn-logout'); await student.page.locator('#logout-error').waitFor();
  assert.match(student.page.url(), /dashboard.html/);
  assert.equal(await student.page.evaluate(() => window.MQC_Auth.getToken()), student.token);
  assert.ok(f.auth.getSession(student.token));
  await student.context.unroute(url);
  await student.page.click('.btn-logout'); await student.page.waitForURL(/index.html/);
  assert.equal(f.auth.getSession(student.token), null);
  assert.equal(await student.page.evaluate(() => window.MQC_Auth.getToken()), '');
});
