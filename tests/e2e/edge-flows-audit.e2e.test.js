const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/business-e2e.cjs');

test('EDGE-E01 final rank shown in the browser must not improve when the winner leaves a completed room', { timeout: 45000 }, async t => {
  const f = await setup(t);
  const host = await f.client('host'); const student = await f.client('student'); const winner = await f.client('winner');
  const pin = await f.room(host);
  await f.join(student, pin, 'Student'); await f.join(winner, pin, 'Winner');
  const raw = f.roomsManager.getRawRoom(pin);
  const winningPlayer = raw.players.find(p => p.nick === 'Winner');
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  // Enter during started phase, so the waiting-page unload beacon preserves both players.
  await student.page.goto(f.base + '/room.html?pin=' + pin + '&nick=Student');
  await winner.page.goto(f.base + '/room.html?pin=' + pin + '&nick=Winner');
  await student.page.locator('.choice-btn').first().waitFor();
  const answer = await winner.context.request.post(f.base + `/api/rooms/${pin}/answer`, {
    data: { playerId: winningPlayer.id, playerToken: winningPlayer.playerToken, qIdx: 0, choice: 0 },
  });
  assert.equal((await answer.json()).answerAccepted, true);
  assert.equal((await host.context.request.post(f.base + '/api/history/hosted', { data: { pin } })).status(), 200);
  await student.page.locator('#final-panel.show').waitFor();
  const before = await student.page.textContent('#final-rank');
  assert.match(before, /2\s*\/\s*2/);
  const left = await winner.context.request.post(f.base + `/api/rooms/${pin}/leave`, {
    data: { id: winningPlayer.id, playerToken: winningPlayer.playerToken },
  });
  assert.equal(left.status(), 200);
  await student.page.reload(); await student.page.locator('#final-panel.show').waitFor();
  const after = await student.page.textContent('#final-rank');
  t.diagnostic(JSON.stringify({ before, after }));
  assert.equal(after, before);
});
