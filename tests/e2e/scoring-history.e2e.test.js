const test = require('node:test'); const assert = require('node:assert/strict');
const { setup, question } = require('../helpers/business-e2e.cjs');

async function play(t, checkScores = false) {
  const f = await setup(t); const host = await f.client('host'); const guest = await f.client('student');
  const pin = await f.room(host, { questions: [1, 2, 3, 4].map(i => question('Scoring Q' + i)) });
  await f.join(guest, pin, 'ScoreStudent');
  const room = f.roomsManager.getRawRoom(pin);
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  await host.page.goto(f.base + '/host-monitor.html?pin=' + pin);
  await guest.page.goto(f.base + '/room.html?pin=' + pin + '&nick=ScoreStudent');
  for (let i = 0; i < 4; i++) {
    await guest.page.waitForFunction(text => document.getElementById('question-text').textContent === text, 'Scoring Q' + (i + 1));
    // Controlled server fixture: simulate half the time elapsed, without trusting a client timestamp.
    if (i === 0) { room.questionStartedAt = Date.now() - 15000; room.phaseStartedAt = room.questionStartedAt; }
    await guest.page.locator('.choice-btn').nth(i === 2 ? 1 : 0).click();
    await guest.page.waitForFunction(() => document.getElementById('question-meta').textContent === 'Đã ghi nhận đáp án');
    if (checkScores) {
      const answer = Object.values(room.answers[i])[0];
      assert.equal(answer.streakAfter, [1, 2, 0, 1][i]);
      const expected = i === 2 ? 0 : Math.round(100 * Math.max(0.5, 1 - answer.responseTimeMs / 60000) + [0, 10, 0, 0][i]);
      assert.equal(answer.scoreAwarded, expected);
      if (i === 0) assert.ok(answer.scoreAwarded >= 74 && answer.scoreAwarded <= 75);
    }
    await guest.page.locator('#result-panel.show').waitFor();
    await host.page.locator('#leaderboard-panel.show').waitFor();
    await host.page.click('#btn-next-now');
  }
  await host.page.locator('#final-stats-panel.show').waitFor();
  await guest.page.locator('#final-panel.show').waitFor();
  return { f, host, guest, room };
}

test('BIZ-17 four-question browser game verifies speed points, streak bonus and reset after wrong answer', { timeout: 45000 }, async t => {
  const { guest, room } = await play(t, true);
  assert.equal(room.isArchived, true);
  const total = Object.values(room.answers).reduce((sum, records) => sum + Object.values(records)[0].scoreAwarded, 0);
  assert.equal(room.players.find(p => !p.isHost).score, total);
  assert.equal(await guest.page.textContent('#total-score'), String(total));
});

test('BIZ-18 completed game appears in student history and host report with authoritative scores', { timeout: 45000 }, async t => {
  const { f, host, guest, room } = await play(t);
  await guest.page.goto(f.base + '/dashboard.html');
  await guest.page.locator('#hist-list .history-item').first().waitFor();
  await guest.page.locator('#hist-list .history-item').first().click();
  assert.match(await guest.page.textContent('#hist-modal-meta'), new RegExp(String(room.players.find(p => !p.isHost).score)));
  assert.equal(await guest.page.locator('.detail-q-card').count(), 4);
  await host.page.goto(f.base + '/dashboard.html');
  await host.page.locator('#hosted-list .history-item').first().click();
  await host.page.locator('#hosted-stats-modal.show').waitFor();
  assert.equal(await host.page.textContent('#d-stat-candidates'), '1 / 10');
  assert.equal(Number(await host.page.textContent('#d-stat-max-score')), room.players.find(p => !p.isHost).score);
  assert.equal(await host.page.locator('#d-questions-tbody tr').count(), 4);
});
