const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startIsolatedServer } = require('../helpers/test-server.js');

// Isolated fault injection: no deployed app, production DB or external AI calls.
async function fixture(t) {
  const ctx = await startIsolatedServer();
  let browser;
  t.after(async () => {
    if (browser) await browser.close();
    await ctx.close();
  });
  for (const channel of ['msedge', 'chrome', undefined]) {
    try { browser = await chromium.launch({ channel, headless: true }); break; } catch (_) {}
  }
  assert.ok(browser, 'A Chromium browser is required');
  await ctx.auth.createUser({ username: 'network_host', displayName: 'Network Host', password: 'Password123!' });
  const room = await ctx.roomsManager.createRoom({ hostUsername: 'network_host', title: 'Network test', exam: {
    questions: [1, 2].map(i => ({ text: `Network Q${i}`, choices: ['A', 'B'], correct: 0, timeLimit: 60 })),
  } });
  const player = ctx.roomsManager.addPlayer(room.pin, { nick: 'Network Student' }).player;
  ctx.roomsManager.addPlayer(room.pin, { nick: 'Other Student' }); // do not auto-close after one answer
  ctx.roomsManager.advanceQuestion(room.pin, 0, 'question');
  async function context() {
    const bc = await browser.newContext();
    await bc.route('https://fonts.googleapis.com/**', r => r.abort());
    await bc.route('https://fonts.gstatic.com/**', r => r.abort());
    return bc;
  }
  async function student() {
    const bc = await context();
    await bc.addInitScript(({ pin, player }) => {
      sessionStorage.setItem('mqc_my_player_id_' + pin, player.id);
      sessionStorage.setItem('mqc_my_player_token_' + pin, player.playerToken);
    }, { pin: room.pin, player });
    const page = await bc.newPage();
    await page.goto(`${ctx.baseUrl}/room.html?pin=${room.pin}&nick=Network%20Student`);
    await page.waitForFunction(() => document.getElementById('question-text').textContent === 'Network Q1');
    return { bc, page };
  }
  async function host(waiting = false, failInitialRead = false) {
    const bc = await context();
    await bc.request.post(`${ctx.baseUrl}/api/auth/login`, {
      data: { username: 'network_host', password: 'Password123!' },
    });
    const page = await bc.newPage();
    if (failInitialRead) {
      // First read verifies access; fail the controller's subsequent initialization read.
      let reads = 0;
      await page.route(`${ctx.baseUrl}/api/rooms/${room.pin}`, route => ++reads === 2
        ? route.fulfill({ status: 503, json: { success: false } })
        : route.continue(), { times: 2 });
    }
    await page.goto(`${ctx.baseUrl}/${waiting ? 'waiting-for-host' : 'host-monitor'}.html?pin=${room.pin}`);
    if (failInitialRead) await page.locator('#host-network-warning').waitFor({ state: 'visible' });
    else if (waiting) await page.waitForFunction(() => document.getElementById('count-curr').textContent === '2');
    else await page.waitForFunction(() => document.getElementById('q-text').textContent === 'Network Q1');
    return { bc, page };
  }
  return { ...ctx, room, player, student, host };
}

test('NET-S01 student recovers after two failed state polls and catches the current host question', async t => {
  const f = await fixture(t); const { page } = await f.student();
  let failed = 0;
  let recovered;
  const recoveryPoll = new Promise(resolve => { recovered = resolve; });
  await page.route('**/state', async route => {
    if (++failed <= 2) return route.fulfill({ status: 503, json: { success: false } });
    await route.continue(); recovered();
  });
  f.roomsManager.advanceQuestion(f.room.pin, 1, 'question');
  await recoveryPoll; // an already-in-flight poll can otherwise update the UI before injected failures finish
  await page.waitForFunction(() => document.getElementById('question-text').textContent === 'Network Q2');
  assert.ok(failed >= 3);
  assert.equal(await page.locator('#question-card').isVisible(), true);
});

test('NET-S02 student goes offline, misses a question transition, then reconnects without reload', async t => {
  const f = await fixture(t); const { bc, page } = await f.student();
  await bc.setOffline(true);
  f.roomsManager.advanceQuestion(f.room.pin, 1, 'question');
  await page.waitForTimeout(700);
  await bc.setOffline(false);
  await page.waitForFunction(() => document.getElementById('question-text').textContent === 'Network Q2');
  assert.equal(await page.locator('.choice-btn:enabled').count(), 2);
});

test('NET-S03 answer clicked offline shows a warning and stays locked without automatic retry', async t => {
  const f = await fixture(t); const { bc, page } = await f.student();
  await bc.setOffline(true);
  await page.locator('.choice-btn').first().click();
  await page.waitForTimeout(150);
  assert.equal(f.room.answers[0]?.[f.player.id], undefined);
  await bc.setOffline(false);
  await page.waitForTimeout(800);
  assert.equal(f.room.answers[0]?.[f.player.id], undefined);
  assert.equal(await page.locator('.choice-btn:enabled').count(), 0);
  assert.equal(await page.locator('#answer-network-warning').isVisible(), true);
});

test('NET-S04 HTTP 503 on answer shows a warning without enabling another submission', async t => {
  const f = await fixture(t); const { page } = await f.student();
  await page.route('**/answer', route => route.fulfill({ status: 503, json: { success: false, message: 'Temporarily unavailable' } }));
  const failed = page.waitForResponse(r => r.url().endsWith('/answer'));
  await page.locator('.choice-btn').first().click(); await failed;
  await page.waitForTimeout(150);
  await page.unroute('**/answer');
  assert.equal(f.room.answers[0]?.[f.player.id], undefined);
  assert.equal(await page.locator('.choice-btn:enabled').count(), 0);
  assert.equal(await page.locator('#answer-network-warning').isVisible(), true);
});

test('NET-S05 answer accepted by server but response lost is not scored twice after reconnect/retry', async t => {
  const f = await fixture(t); const { page } = await f.student();
  let signal;
  const received = new Promise(resolve => { signal = resolve; });
  await page.route('**/answer', async route => { await route.fetch(); await route.abort('failed'); signal(); });
  await page.locator('.choice-btn').first().click(); await received;
  const score = f.room.players.find(p => p.id === f.player.id).score;
  assert.ok(score > 0);
  await page.unroute('**/answer');
  await page.reload();
  await page.waitForSelector('.choice-btn:enabled');
  const retry = page.waitForResponse(r => r.url().endsWith('/answer'));
  await page.locator('.choice-btn').first().click();
  assert.equal((await (await retry).json()).duplicate, true);
  assert.equal(f.room.players.find(p => p.id === f.player.id).score, score);
  assert.equal(Object.keys(f.room.answers[0]).length, 1);
});

test('NET-S06 delayed acknowledgement of an old answer does not overwrite the next question UI', async t => {
  const f = await fixture(t); const { page } = await f.student();
  let release; let signal;
  const held = new Promise(resolve => { signal = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  try {
    await page.route('**/answer', async route => {
      const response = await route.fetch(); signal(); await gate; await route.fulfill({ response });
    });
    await page.locator('.choice-btn').first().click(); await held;
    f.roomsManager.advanceQuestion(f.room.pin, 1, 'question');
    await page.waitForFunction(() => document.getElementById('question-text').textContent === 'Network Q2');
    const ack = page.waitForResponse(r => r.url().endsWith('/answer'));
    release(); await ack; await page.waitForTimeout(150);
    assert.match(await page.textContent('#question-meta'), /Câu 2/);
    assert.equal(await page.locator('.choice-btn:enabled').count(), 2);
  } finally { release(); }
});

test('NET-S07 answer deadline expires offline; reconnect still advances to the next question', async t => {
  const f = await fixture(t); f.room.questions[0].timeLimit = 1;
  const { bc, page } = await f.student();
  await bc.setOffline(true); await page.waitForTimeout(1400);
  assert.equal(await page.locator('.choice-btn:enabled').count(), 0);
  f.roomsManager.advanceQuestion(f.room.pin, 1, 'question');
  await bc.setOffline(false);
  await page.waitForFunction(() => document.getElementById('question-text').textContent === 'Network Q2');
  assert.equal(await page.locator('.choice-btn:enabled').count(), 2);
});

test('NET-H01 host start while offline shows an error and does not start countdown', async t => {
  const f = await fixture(t); f.room.status = 'waiting';
  const { bc, page } = await f.host(true);
  await bc.setOffline(true); await page.click('#btn-start-now');
  await page.locator('#start-error-overlay').waitFor({ state: 'visible' });
  assert.equal(f.room.status, 'waiting');
  assert.equal(await page.locator('#countdown-overlay').evaluate(e => e.classList.contains('show')), false);
  assert.equal(await page.locator('#btn-start-now').isEnabled(), true);
});

test('NET-H02 delayed start response does not enter local countdown before server acknowledgement', async t => {
  const f = await fixture(t); f.room.status = 'waiting';
  const { page } = await f.host(true);
  let release; let signal;
  const held = new Promise(resolve => { signal = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  try {
    await page.route('**/start', async route => {
      const response = await route.fetch(); signal(); await gate; await route.fulfill({ response });
    });
    await page.click('#btn-start-now'); await held;
    assert.equal(f.room.status, 'countdown');
    assert.equal(await page.locator('#btn-start-now').isDisabled(), true);
    assert.equal(await page.locator('#countdown-overlay').evaluate(e => e.classList.contains('show')), false);
    release(); await page.locator('#countdown-overlay.show').waitFor();
  } finally { release(); }
});

test('NET-H03 host next-question request fails offline without moving ahead of server', async t => {
  const f = await fixture(t); const { bc, page } = await f.host();
  await bc.setOffline(true); await page.evaluate(() => handleHostNextNow());
  assert.equal(f.room.currentQ, 0);
  assert.equal(await page.textContent('#q-text'), 'Network Q1', 'Host moves to Q2 even though server remains at Q1');
});

test('NET-H04 host next-question HTTP 503 does not advance the host UI', async t => {
  const f = await fixture(t); const { page } = await f.host();
  await page.route('**/advance', route => route.fulfill({ status: 503, json: { success: false } }));
  await page.evaluate(() => handleHostNextNow());
  assert.equal(f.room.currentQ, 0);
  assert.equal(await page.textContent('#q-text'), 'Network Q1', 'Failed HTTP response is treated as successful advancement');
});

test('NET-H05 host reload/rejoin at Q2 preserves the server question instead of restarting Q1', async t => {
  const f = await fixture(t); const { page } = await f.host();
  const advanced = page.waitForResponse(r => r.url().endsWith('/advance'));
  await page.evaluate(() => handleHostNextNow()); await advanced;
  assert.equal(f.room.currentQ, 1);
  await page.reload(); await page.waitForFunction(() => document.getElementById('q-text').textContent.length > 0);
  assert.equal(await page.textContent('#q-text'), 'Network Q2', 'Reload unconditionally loads Q1 and sends /advance for Q1');
  assert.equal(f.room.currentQ, 1);
});

test('NET-H06 host cannot report completion when final archive request fails offline', async t => {
  const f = await fixture(t); const { bc, page } = await f.host();
  const advanced = page.waitForResponse(r => r.url().endsWith('/advance'));
  await page.evaluate(() => handleHostNextNow()); await advanced;
  await bc.setOffline(true); await page.evaluate(() => handleHostNextNow());
  assert.notEqual(f.room.status, 'finished');
  assert.equal(await page.locator('#final-stats-panel').evaluate(e => e.classList.contains('show')), false,
    'Host displays final statistics and marks local completion even though server has not finished');
});

test('NET-H07 temporary live-stat failures recover on the next successful poll', async t => {
  const f = await fixture(t); const { page } = await f.host();
  let failed = 0;
  let recovered;
  const recoveryPoll = new Promise(resolve => { recovered = resolve; });
  await page.route('**/question-stats?*', async route => {
    if (++failed <= 2) return route.fulfill({ status: 503, json: { success: false } });
    await route.continue(); recovered();
  });
  f.roomsManager.submitAnswer(f.room.pin, { playerId: f.player.id, playerToken: f.player.playerToken, qIdx: 0, choice: 0 });
  // An in-flight poll may update the badge before the injected failures finish.
  await recoveryPoll;
  await page.waitForFunction(() => document.getElementById('choice-badge-0').textContent.includes('100%'));
  assert.ok(failed >= 3);
});

test('NET-H08 next command applied but response lost: retry reads server without reopening the question', async t => {
  const f = await fixture(t); const { page } = await f.host();
  let commands = 0;
  await page.route('**/advance', async route => {
    commands++; await route.fetch(); await route.abort('failed');
  });
  await page.evaluate(() => handleHostNextNow());
  assert.equal(f.room.currentQ, 1);
  assert.equal(await page.textContent('#q-text'), 'Network Q1');
  const startedAt = f.room.questionStartedAt;
  await page.click('#host-network-retry');
  await page.waitForFunction(() => document.getElementById('q-text').textContent === 'Network Q2');
  assert.equal(commands, 1);
  assert.equal(f.room.questionStartedAt, startedAt);
});

test('NET-H09 reload during result phase restores leaderboard without another advance command', async t => {
  const f = await fixture(t); const { page } = await f.host();
  f.roomsManager.advanceQuestion(f.room.pin, 1, 'result');
  const phaseStartedAt = f.room.phaseStartedAt;
  let commands = 0;
  page.on('request', r => { if (r.url().endsWith('/advance')) commands++; });
  await page.reload(); await page.locator('#leaderboard-panel.show').waitFor();
  assert.match(await page.textContent('#lb-heading-title'), /Câu 2/);
  assert.equal(commands, 0);
  assert.equal(f.room.currentQ, 1);
  assert.equal(f.room.phaseStartedAt, phaseStartedAt);
});

test('NET-H10 concurrent next clicks send one command and open only the next question once', async t => {
  const f = await fixture(t); const { page } = await f.host();
  let commands = 0;
  page.on('request', r => { if (r.url().endsWith('/advance')) commands++; });
  await page.evaluate(() => Promise.all([handleHostNextNow(), handleHostNextNow(), handleHostNextNow()]));
  assert.equal(commands, 1);
  assert.equal(f.room.currentQ, 1);
  assert.equal(await page.textContent('#q-text'), 'Network Q2');
});

test('NET-H11 archive accepted but response lost: retry confirms saved result without another archive', async t => {
  const f = await fixture(t); const { page } = await f.host();
  await page.evaluate(() => handleHostNextNow());
  let archives = 0;
  await page.route('**/history/hosted', async route => {
    archives++; await route.fetch(); await route.abort('failed');
  });
  await page.evaluate(() => handleHostNextNow());
  assert.equal(f.room.isArchived, true);
  assert.equal(await page.locator('#final-stats-panel').evaluate(e => e.classList.contains('show')), false);
  await page.click('#host-network-retry');
  await page.locator('#final-stats-panel.show').waitFor();
  assert.equal(archives, 1);
});

test('NET-H12 failed DB archive remains unconfirmed and can be saved on retry', async t => {
  const f = await fixture(t); const { page } = await f.host();
  await page.evaluate(() => handleHostNextNow());
  const save = f.db.saveHostedGameSession;
  let attempts = 0;
  f.db.saveHostedGameSession = async (...args) => {
    if (++attempts === 1) throw new Error('Injected DB outage');
    return save(...args);
  };
  await page.evaluate(() => handleHostNextNow());
  assert.equal(f.room.isArchived, undefined);
  assert.equal(await page.locator('#final-stats-panel').evaluate(e => e.classList.contains('show')), false);
  await page.click('#host-network-retry');
  await page.locator('#final-stats-panel.show').waitFor();
  assert.equal(attempts, 2);
  assert.equal(f.room.isArchived, true);
});

test('NET-H13 delayed statistics from the old question cannot close the new question', async t => {
  const f = await fixture(t); const { page } = await f.host();
  let release; let signal;
  const held = new Promise(resolve => { signal = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  try {
    await page.route('**/question-stats?q=0', async route => {
      signal(); await gate;
      await route.fulfill({ json: { success: true, allAnswered: true, totalCandidates: 2, totalAnswered: 2, choicesCount: [2, 0] } });
    });
    await page.evaluate(() => startLiveStatsTracking(0)); await held;
    await page.evaluate(() => handleHostNextNow());
    const response = page.waitForResponse(r => r.url().includes('/question-stats?q=0'));
    release(); await response; await page.waitForTimeout(200);
    assert.equal(f.room.currentQ, 1);
    assert.equal(f.room.phase, 'question');
    assert.equal(await page.locator('.reveal-correct').count(), 0);
    assert.equal(await page.textContent('#q-text'), 'Network Q2');
  } finally { release(); }
});

test('NET-H14 host reconnect preserves question deadline instead of granting a fresh time limit', async t => {
  const f = await fixture(t);
  f.room.questionStartedAt -= 20000;
  f.room.phaseStartedAt = f.room.questionStartedAt;
  const deadline = f.room.questionStartedAt + 60000;
  const { page } = await f.host();
  await page.waitForFunction(() => Number(document.getElementById('timer-secs').textContent) <= 40);
  await page.reload();
  await page.waitForFunction(() => Number(document.getElementById('timer-secs').textContent) <= 40);
  assert.equal(f.room.questionStartedAt + 60000, deadline);
});

test('NET-H15 reconnect after an unsent command only reconciles; explicit retry advances once', async t => {
  const f = await fixture(t); const { bc, page } = await f.host();
  await bc.setOffline(true); await page.evaluate(() => handleHostNextNow());
  await bc.setOffline(false);
  await page.waitForFunction(() => document.getElementById('host-network-message').textContent.includes('Đã kết nối lại'));
  assert.equal(f.room.currentQ, 0);
  await page.click('#host-network-retry');
  await page.waitForFunction(() => document.getElementById('q-text').textContent === 'Network Q2');
  assert.equal(f.room.currentQ, 1);
});

test('NET-H16 initial room request fails: retry loads server questions and current question without rewinding', async t => {
  const f = await fixture(t);
  f.roomsManager.advanceQuestion(f.room.pin, 1, 'question');
  const { page } = await f.host(false, true);
  let commands = 0;
  page.on('request', r => { if (r.url().endsWith('/advance')) commands++; });
  await page.click('#host-network-retry');
  await page.waitForFunction(() => document.getElementById('q-text').textContent === 'Network Q2');
  assert.equal(f.room.currentQ, 1);
  assert.equal(commands, 0);
  assert.equal(await page.locator('.monitor-choice-item').count(), 2);
});

