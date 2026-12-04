const test = require('node:test');
const assert = require('node:assert/strict');
const { startIsolatedServer, apiRequest } = require('../helpers/test-server.js');

const q = (text = 'Secret question') => ({ text, choices: ['A', 'B', 'C', 'D'], correct: 1, points: 100, timeLimit: 30 });
async function fixture(t) {
  const ctx = await startIsolatedServer(); t.after(() => ctx.close());
  async function register(username) {
    const r = await apiRequest(ctx.baseUrl, 'POST', '/api/auth/register', {
      body: { username, displayName: username, password: 'Password123!', confirmPassword: 'Password123!' },
    });
    assert.equal(r.status, 200); return r.cookieHeader;
  }
  const host = await register('audit_host'); const student = await register('audit_student'); const outsider = await register('audit_outsider');
  const call = (method, path, body, cookie) => apiRequest(ctx.baseUrl, method, path, { body, cookie });
  async function room(questions = [q('Q1'), q('Q2'), q('Q3')]) {
    const r = await call('POST', '/api/rooms', { title: 'Audit room', questions }, host); assert.equal(r.status, 200);
    const pin = r.json.pin;
    const j = await call('POST', `/api/rooms/${pin}/join`, { nick: 'Victim' }, student); assert.equal(j.json.success, true);
    return { pin, player: j.json.player, raw: ctx.roomsManager.getRawRoom(pin) };
  }
  return { ...ctx, host, student, outsider, call, room };
}

test('AUD-01 student history request must not finish a multi-question room during first result', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  f.roomsManager.advanceQuestion(pin, 0, 'result');
  const r = await f.call('POST', '/api/history', { pin, playerId: player.id, playerToken: player.playerToken }, f.student);
  t.diagnostic(JSON.stringify({ status: r.status, success: r.json.success, roomStatus: raw.status, currentQ: raw.currentQ }));
  assert.notEqual(raw.status, 'finished', 'A student can terminate the whole room from first-question results');
});

test('AUD-02 archived history must not let another account claim a victim result without player token', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 1 });
  await f.roomsManager.finishAndArchiveRoom(pin); f.roomsManager.deleteRoom(pin); // mimic RAM eviction/restart
  const r = await f.call('POST', '/api/history', { pin, playerId: player.id, nick: 'Victim' }, f.outsider);
  const mine = await f.call('GET', '/api/history', undefined, f.outsider);
  t.diagnostic(JSON.stringify({ status: r.status, attackerHistory: mine.json.history?.map(h => ({ score: h.score, roomTitle: h.roomTitle })) }));
  assert.ok(r.status === 401 || r.status === 403, 'Archived candidate identity is trusted from public id/nickname only');
  assert.equal(mine.json.history.length, 0);
});

test('AUD-03 history API must not expose another teacher private questions and correct answers', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/private', { exam: { id: 'private-audit', title: 'Private secret', questions: [q()] } }, f.host);
  assert.equal(saved.status, 200);
  const r = await f.call('POST', '/api/history', { quizId: saved.json.exam.id, details: [{ userChoice: 0 }] }, f.outsider);
  t.diagnostic(JSON.stringify({ status: r.status, returnedDetails: r.json.historyItem?.details, responseKeys: Object.keys(r.json) }));
  assert.ok(r.status === 403 || r.status === 404, 'History grades a private quiz with internal:true instead of checking caller ownership');
});

test('AUD-04 copying public questions must preserve original question ownership metadata', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/public/share', { exam: { id: 'public-audit', title: 'Published', questions: [{ ...q(), id: 'owner-question' }] } }, f.host);
  assert.equal(saved.status, 200);
  const before = (await f.sqlitePool.query('SELECT owner_id, owner_user_id FROM questions WHERE id=$1', ['owner-question'])).rows[0];
  const copied = await f.call('POST', '/api/storage/public/save-to-private', { examId: saved.json.exam.id }, f.outsider);
  assert.equal(copied.status, 200);
  const after = (await f.sqlitePool.query('SELECT owner_id, owner_user_id FROM questions WHERE id=$1', ['owner-question'])).rows[0];
  t.diagnostic(JSON.stringify({ before, after }));
  assert.deepEqual(after, before, 'Copy upsert overwrites owner_user_id of the original question');
});

test('AUD-05 finished archived rooms must reject brand-new student joins', async t => {
  const f = await fixture(t); const { pin } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin);
  const r = await f.call('POST', `/api/rooms/${pin}/join`, { nick: 'New late player' });
  t.diagnostic(JSON.stringify({ status: r.status, success: r.json.success, roomStatus: r.json.room?.status }));
  assert.equal(r.json.success, false, 'A new candidate can join an already finished room');
});

test('AUD-06 archived rooms must not reopen and accept new answers through host advance', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin);
  const r = await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'question' }, f.host);
  const answer = await f.call('POST', `/api/rooms/${pin}/answer`, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 1 });
  t.diagnostic(JSON.stringify({ advanceStatus: r.status, archived: raw.isArchived, currentStatus: raw.status, answerAccepted: answer.json.answerAccepted }));
  assert.equal(raw.status, 'finished', 'advance reactivates finished rooms while isArchived stays true');
  assert.notEqual(answer.json.answerAccepted, true);
});

test('AUD-07 private exam containing only null questions must be rejected without a stored empty exam', async t => {
  const f = await fixture(t);
  const r = await f.call('POST', '/api/storage/private', { exam: { title: 'Looks nonempty', questions: [null] } }, f.host);
  const rows = await f.call('GET', '/api/storage/private', undefined, f.host);
  t.diagnostic(JSON.stringify({ status: r.status, storedQuestionCounts: rows.json.exams.map(e => e.questions.length) }));
  assert.equal(r.status, 400, 'Validation counts raw array length, then persistence silently drops null entries');
  assert.equal(rows.json.exams.length, 0);
});

test('AUD-08 room creation with zero usable questions must be rejected at API boundary', async t => {
  const f = await fixture(t);
  const r = await f.call('POST', '/api/rooms', { title: 'No questions', questions: [] }, f.host);
  t.diagnostic(JSON.stringify({ status: r.status, success: r.json.success, questionCount: r.json.room?.questions?.length }));
  assert.equal(r.status, 400, 'Direct API creates a room that cannot run an exam');
});

test('AUD-09 unanswered intervening question should break a consecutive-correct streak (policy check)', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 1 });
  f.roomsManager.advanceQuestion(pin, 1, 'question');
  // Question 2 expires without an answer, then host reveals and opens question 3.
  raw.questionStartedAt = Date.now() - 40000;
  f.roomsManager.advanceQuestion(pin, 1, 'result');
  f.roomsManager.advanceQuestion(pin, 2, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: 2, choice: 1 });
  t.diagnostic(JSON.stringify({ streakAfter: raw.answers[2][player.id].streakAfter, score: raw.answers[2][player.id].scoreAwarded }));
  assert.equal(raw.answers[2][player.id].streakAfter, 1, 'Skipping an entire question currently keeps and rewards the old streak');
});

test('AUD-10 reserved player ids are refused without adding a player', async t => {
  const f = await fixture(t); const { pin, raw } = await f.room();
  const count = raw.players.length;
  for (const id of ['__proto__', 'constructor', 'toString']) {
    const joined = await f.call('POST', `/api/rooms/${pin}/join`, { id, nick: 'ReservedId' });
    assert.equal(joined.json.success, false);
  }
  assert.equal(raw.players.length, count);
});

test('AUD-C01 non-host cannot advance or kick another candidate', async t => {
  const f = await fixture(t); const { pin, player } = await f.room();
  assert.equal((await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 1 }, f.student)).status, 403);
  assert.equal((await f.call('POST', `/api/rooms/${pin}/kick`, { playerId: player.id }, f.outsider)).status, 403);
});
test('AUD-C02 late answer is refused using server time even when client claims zero elapsed', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  f.roomsManager.advanceQuestion(pin, 0, 'question'); raw.questionStartedAt = Date.now() - 40000;
  const r = await f.call('POST', `/api/rooms/${pin}/answer`, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 1, responseTimeMs: 0 });
  assert.equal(r.json.timedOut, true); assert.equal(raw.players.find(p => p.id === player.id).score, 0);
});
test('AUD-C03 wrong player token cannot submit or read another player result', async t => {
  const f = await fixture(t); const { pin, player } = await f.room(); f.roomsManager.advanceQuestion(pin, 0, 'question');
  assert.equal((await f.call('POST', `/api/rooms/${pin}/answer`, { playerId: player.id, playerToken: 'fake', qIdx: 0, choice: 1 })).json.success, false);
  f.roomsManager.advanceQuestion(pin, 0, 'result');
  const r = await apiRequest(f.baseUrl, 'GET', `/api/rooms/${pin}/result?q=0&playerId=${player.id}`, { headers: { 'x-player-token': 'fake' } });
  assert.equal(r.status, 403);
});
test('AUD-C04 duplicate answers preserve the first choice and award points once', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room(); f.roomsManager.advanceQuestion(pin, 0, 'question');
  const payload = { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 1 };
  assert.equal((await f.call('POST', `/api/rooms/${pin}/answer`, payload)).json.answerAccepted, true);
  const score = raw.players.find(p => p.id === player.id).score;
  assert.equal((await f.call('POST', `/api/rooms/${pin}/answer`, { ...payload, choice: 0 })).json.duplicate, true);
  assert.equal(raw.players.find(p => p.id === player.id).score, score); assert.equal(raw.answers[0][player.id].choice, 1);
});


test('AUD-R01 archived identity proof restores exact server answers and rejects forged fields and tokens', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 1 });
  await f.roomsManager.finishAndArchiveRoom(pin);
  const expected = JSON.parse(JSON.stringify(f.roomsManager.getPlayerHistory(raw, raw.players.find(p => p.id === player.id))));
  const hosted = await f.call('GET', '/api/history/hosted', undefined, f.host);
  assert.ok(!JSON.stringify(hosted.json).includes(player.playerToken));
  assert.ok(!JSON.stringify(hosted.json).includes('tokenHash'));
  f.roomsManager.deleteRoom(pin);
  const forged = { pin, playerId: player.id, score: 999999, details: [{ isCorrect: true, userChoice: 0, earned: 999999 }] };
  assert.equal((await f.call('POST', '/api/history', { ...forged, playerToken: 'fake' }, f.student)).status, 403);
  assert.equal((await f.call('POST', '/api/history', { ...forged, playerToken: player.playerToken }, f.outsider)).status, 403);
  assert.equal((await f.call('POST', '/api/history', forged, f.outsider)).status, 403);
  for (const cookie of [f.student, undefined]) {
    const good = await f.call('POST', '/api/history', { ...forged, playerToken: player.playerToken }, cookie);
    assert.equal(good.status, 200); assert.equal(good.json.historyItem.score, expected.score);
    assert.deepEqual(good.json.historyItem.details, expected.details);
  }
  const own = await f.call('POST', '/api/history', forged, f.student);
  assert.equal(own.status, 200); assert.deepEqual(own.json.historyItem.details, expected.details);
  assert.equal((await f.call('GET', '/api/history', undefined, f.student)).json.history.length, 1);
});

test('AUD-R02 legacy archives without identity proof and unknown PIN cannot fall back to client practice results', async t => {
  const f = await fixture(t); const { pin, raw } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin); f.roomsManager.deleteRoom(pin);
  await f.sqlitePool.query('DELETE FROM game_result_claims WHERE game_session_id = $1', [raw.sessionId]);
  const legacy = await f.call('POST', '/api/history', { pin, details: [{ isCorrect: true }], score: 99999 }, f.outsider);
  assert.equal(legacy.status, 403);
  const missing = await f.call('POST', '/api/history', { pin: '000-000', details: [{ isCorrect: true }] }, f.student);
  assert.equal(missing.status, 404);
});

test('AUD-R03 history stays read-only even during the final question and final result', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  for (const phase of ['question', 'result']) {
    f.roomsManager.advanceQuestion(pin, 2, phase);
    const r = await f.call('POST', '/api/history', { pin, playerId: player.id, playerToken: player.playerToken }, f.student);
    assert.equal(r.status, 409); assert.equal(raw.status, 'started'); assert.notEqual(raw.isArchived, true);
  }
  await f.roomsManager.finishAndArchiveRoom(pin);
  const valid = await f.call('POST', '/api/history', { pin, playerId: player.id, playerToken: player.playerToken, rank: 99, totalPlayers: 999, details: [{ userChoice: 1 }] }, f.student);
  assert.equal(valid.status, 200); assert.equal(valid.json.historyItem.rank, 1);
  assert.equal(valid.json.historyItem.totalPlayers, 1); assert.equal(valid.json.historyItem.details[0].userChoice, -1);
});

test('AUD-R04 solo grading enforces ownership, allows public quizzes and blocks fallback for denied quiz IDs', async t => {
  const f = await fixture(t);
  const privateExam = await f.call('POST', '/api/storage/private', { exam: { title: 'Owner only', questions: [q()] } }, f.host);
  const quizId = privateExam.json.exam.id;
  for (const cookie of [f.outsider, undefined]) {
    const denied = await f.call('POST', '/api/history', { quizId, details: [{ isCorrect: true, userChoice: 1 }] }, cookie);
    assert.equal(denied.status, 404); assert.equal(denied.json.historyItem, undefined);
  }
  const own = await f.call('POST', '/api/history', { quizId, details: [{ userChoice: 1 }] }, f.host);
  assert.equal(own.status, 200); assert.equal(own.json.historyItem.score, 100);
  const pub = await f.call('POST', '/api/storage/public/share', { exam: { title: 'Public quiz', questions: [q()] } }, f.host);
  const publicResult = await f.call('POST', '/api/history', { quizId: pub.json.exam.id, details: [{ userChoice: 1 }] }, f.outsider);
  assert.equal(publicResult.status, 200); assert.equal(publicResult.json.historyItem.score, 100);
});

test('AUD-R05 copying then editing and submitting a foreign question ID cannot mutate original questions or versions', async t => {
  const f = await fixture(t);
  const pub = await f.call('POST', '/api/storage/public/share', { exam: { title: 'Original', questions: [{ ...q(), id: 'shared-owner-q' }] } }, f.host);
  const original = await f.db.getQuizById(pub.json.exam.id, { includeCorrect: true, requestingUser: 'audit_host' });
  const copied = await f.call('POST', '/api/storage/public/save-to-private', { examId: original.id }, f.outsider);
  assert.notEqual(copied.json.exam.questions[0].id, original.questions[0].id);
  const copy = copied.json.exam; copy.questions[0].text = 'Edited copy';
  assert.equal((await f.call('POST', '/api/storage/private', { exam: copy }, f.outsider)).status, 200);
  const collision = await f.call('POST', '/api/storage/private', { exam: { title: 'Foreign ID', questions: [{ ...q('Forged content'), id: original.questions[0].id }] } }, f.outsider);
  assert.equal(collision.status, 200); assert.notEqual(collision.json.exam.questions[0].id, original.questions[0].id);
  assert.deepEqual((await f.db.getQuizById(original.id, { includeCorrect: true, requestingUser: 'audit_host' })).questions, original.questions);
});

test('AUD-R06 invalid questions never create partial quizzes or rooms', async t => {
  const f = await fixture(t);
  for (const questions of [[], [null], [q(), null], [{}], [{ ...q(), text: ' ' }], [{ ...q(), choices: ['A'] }], [{ ...q(), correct: 9 }]]) {
    assert.equal((await f.call('POST', '/api/storage/private', { exam: { title: 'Invalid', questions } }, f.host)).status, 400);
    assert.equal((await f.call('POST', '/api/storage/public/share', { exam: { title: 'Invalid', questions } }, f.host)).status, 400);
    assert.equal((await f.call('POST', '/api/rooms', { title: 'Invalid', questions }, f.host)).status, 400);
  }
  assert.equal((await f.call('GET', '/api/storage/private', undefined, f.host)).json.exams.length, 0);
  assert.equal(f.roomsManager.countActiveRoomsByHost('audit_host'), 0);
});

test('AUD-R07 terminal rooms preserve scores, admit only reconnects and archive once under concurrent finish', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  await Promise.all(Array.from({ length: 5 }, () => f.roomsManager.finishAndArchiveRoom(pin)));
  const record = f.roomsManager.getPlayerHistory(raw, raw.players.find(p => p.id === player.id));
  const reconnect = await f.call('POST', `/api/rooms/${pin}/join`, { id: player.id, nick: 'Victim', playerToken: player.playerToken }, f.student);
  assert.equal(reconnect.json.success, true); assert.equal(reconnect.json.room.status, 'finished');
  assert.equal((await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0 }, f.host)).json.success, false);
  assert.equal((await f.call('POST', `/api/rooms/${pin}/answer`, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 1 })).json.answerAccepted, undefined);
  assert.deepEqual(f.roomsManager.getPlayerHistory(raw, raw.players.find(p => p.id === player.id)), record);
  const rows = await f.sqlitePool.query('SELECT * FROM game_result_claims WHERE game_session_id = $1', [raw.sessionId]);
  assert.equal(rows.rows.length, 1); assert.notEqual(rows.rows[0].token_hash, player.playerToken);
});

test('AUD-R08 consecutive streak survives normal transitions but a skipped question resets the next bonus', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room([q(), q(), q(), q()]);
  for (const i of [0, 1, 3]) {
    f.roomsManager.advanceQuestion(pin, i, 'question');
    assert.equal(f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: i, choice: 1 }).answerAccepted, true);
    assert.equal(raw.answers[i][player.id].streakAfter, i === 1 ? 2 : 1);
    const score = raw.players.find(p => p.id === player.id).score;
    f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: i, choice: 1 });
    assert.equal(raw.players.find(p => p.id === player.id).score, score);
    f.roomsManager.advanceQuestion(pin, i, 'result');
    if (i === 1) { f.roomsManager.advanceQuestion(pin, 2, 'question'); f.roomsManager.advanceQuestion(pin, 2, 'result'); }
  }
});
