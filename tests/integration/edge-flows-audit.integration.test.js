const test = require('node:test');
const assert = require('node:assert/strict');
const { startIsolatedServer, apiRequest } = require('../helpers/test-server.js');
const q = (text = 'Edge question') => ({ text, choices: ['A', 'B'], correct: 0, points: 100, timeLimit: 30 });
async function fixture(t) {
  const f = await startIsolatedServer(); t.after(() => f.close());
  async function account(username) {
    const r = await apiRequest(f.baseUrl, 'POST', '/api/auth/register', { body: {
      username, displayName: username, password: 'Password123!', confirmPassword: 'Password123!',
    } });
    assert.equal(r.status, 200); return r.cookieHeader;
  }
  const host = await account('edge_host'); const student = await account('edge_student'); const other = await account('edge_other');
  const call = (method, path, body, cookie) => apiRequest(f.baseUrl, method, path, { body, cookie });
  async function room() {
    const c = await call('POST', '/api/rooms', { title: 'Edge room', questions: [q(), q('Q2')] }, host);
    assert.equal(c.status, 200);
    const pin = c.json.pin;
    const j = await call('POST', `/api/rooms/${pin}/join`, { nick: 'Student' }, student);
    assert.equal(j.json.success, true);
    return { pin, player: j.json.player, raw: f.roomsManager.getRawRoom(pin) };
  }
  const history = (pin, player, cookie = student, extra = {}) => call('POST', '/api/history', {
    pin, playerId: player.id, playerToken: player.playerToken, ...extra,
  }, cookie);
  return { ...f, host, student, other, call, room, history };
}

test('EDGE-01 final rank and participant count must stay immutable after another player leaves', async t => {
  const f = await fixture(t); const { pin, player } = await f.room();
  const second = await f.call('POST', `/api/rooms/${pin}/join`, { nick: 'Winner' }, f.other);
  const winner = second.json.player;
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: winner.id, playerToken: winner.playerToken, qIdx: 0, choice: 0 });
  await f.roomsManager.finishAndArchiveRoom(pin);
  const before = await f.history(pin, player); assert.equal(before.status, 200);
  const left = await f.call('POST', `/api/rooms/${pin}/leave`, { id: winner.id, playerToken: winner.playerToken }, f.other);
  assert.equal(left.status, 200);
  const after = await f.history(pin, player); assert.equal(after.status, 200);
  t.diagnostic(JSON.stringify({ before: [before.json.historyItem.rank, before.json.historyItem.totalPlayers], after: [after.json.historyItem.rank, after.json.historyItem.totalPlayers] }));
  assert.equal(after.json.historyItem.rank, before.json.historyItem.rank);
  assert.equal(after.json.historyItem.totalPlayers, before.json.historyItem.totalPlayers);
});

test('EDGE-02 duplicate create with the active PIN must not reset an ongoing game and its players', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 0 });
  const duplicate = await f.call('POST', '/api/rooms', { pin, title: 'Duplicate create', questions: [q()] }, f.host);
  const current = f.roomsManager.getRawRoom(pin);
  t.diagnostic(JSON.stringify({ status: duplicate.status, oldSession: raw.sessionId, newSession: current.sessionId, state: current.status, players: current.players.length }));
  assert.equal(current.sessionId, raw.sessionId);
  assert.equal(current.status, 'started'); assert.ok(current.players.some(p => p.id === player.id));
});

test('EDGE-03 account-only history lookup must honor an explicit player ID when the account joined twice', async t => {
  const f = await fixture(t); const { pin, raw } = await f.room();
  const second = await f.call('POST', `/api/rooms/${pin}/join`, { nick: 'Student second tab' }, f.student);
  const player2 = second.json.player;
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: player2.id, playerToken: player2.playerToken, qIdx: 0, choice: 0 });
  await f.roomsManager.finishAndArchiveRoom(pin);
  const r = await f.call('POST', '/api/history', { pin, playerId: player2.id }, f.student);
  assert.equal(r.status, 200);
  t.diagnostic(JSON.stringify({ requestedPlayer: player2.id, returnedAttempt: r.json.historyItem.id, score: r.json.historyItem.score }));
  assert.equal(r.json.historyItem.id, `attempt-${raw.sessionId}-${player2.id}`);
});

test('EDGE-04 a saved session remains addressable after its PIN is reused by a newer session', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin); f.roomsManager.deleteRoom(pin);
  const newer = await f.call('POST', '/api/rooms', { pin, title: 'New session same PIN', questions: [q()] }, f.host);
  assert.equal(newer.status, 200); assert.notEqual(newer.json.room.sessionId, raw.sessionId);
  await f.roomsManager.finishAndArchiveRoom(pin); f.roomsManager.deleteRoom(pin);
  const old = await f.history(pin, player, f.student, { gameSessionId: raw.sessionId });
  t.diagnostic(JSON.stringify({ status: old.status, suppliedSession: raw.sessionId, message: old.json.message }));
  assert.equal(old.status, 200); assert.equal(old.json.historyItem.gameSessionId, raw.sessionId);
});

test('EDGE-05 malformed practice answer entries must return 400 instead of crashing into HTTP 500', async t => {
  const f = await fixture(t);
  const r = await f.call('POST', '/api/history', { details: [null] }, f.student);
  t.diagnostic(JSON.stringify({ status: r.status, message: r.json?.message }));
  assert.equal(r.status, 400);
});

test('EDGE-06 custom practice cannot persist impossible counts, accuracy or negative scores', async t => {
  const f = await fixture(t);
  const r = await f.call('POST', '/api/history', {
    score: -500, correctCount: 99, accuracyPct: 900, details: [{ isCorrect: false, userChoice: 1, correctChoice: 0 }],
  }, f.student);
  t.diagnostic(JSON.stringify({ status: r.status, result: r.json.historyItem && { score: r.json.historyItem.score, correct: r.json.historyItem.correctCount, questions: r.json.historyItem.totalQuestions, accuracy: r.json.historyItem.accuracyPct } }));
  if (r.status === 200) {
    const h = r.json.historyItem;
    assert.ok(h.score >= 0); assert.ok(h.correctCount >= 0 && h.correctCount <= h.totalQuestions);
    assert.ok(h.accuracyPct >= 0 && h.accuracyPct <= 100);
  } else assert.equal(r.status, 400);
});

test('EDGE-07 rejected account-switch reconnect must not change the original player avatar or metadata', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  const original = raw.players.find(p => p.id === player.id); const avatar = original.av;
  const r = await f.call('POST', `/api/rooms/${pin}/join`, { id: player.id, nick: 'Student', playerToken: player.playerToken, av: '99' }, f.other);
  assert.equal(r.json.success, false);
  t.diagnostic(JSON.stringify({ success: r.json.success, before: avatar, after: original.av }));
  assert.equal(original.av, avatar);
});

test('EDGE-08 a history write failure followed by retry persists exactly one authoritative attempt', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin);
  const real = f.db.saveAttempt; let calls = 0;
  f.db.saveAttempt = async (...args) => { if (++calls === 1) throw new Error('Injected history DB outage'); return real(...args); };
  assert.equal((await f.history(pin, player)).status, 500);
  assert.equal((await f.history(pin, player)).status, 200);
  assert.equal((await f.history(pin, player)).status, 200);
  const rows = await f.sqlitePool.query('SELECT * FROM attempts WHERE game_session_id = $1', [raw.sessionId]);
  assert.equal(rows.rows.length, 1);
});

test('EDGE-09 archive DB failure can be retried and never accepts answers while persistence is pending', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  const real = f.db.saveHostedGameSession; let calls = 0;
  f.db.saveHostedGameSession = async (...args) => { if (++calls === 1) throw new Error('Injected archive outage'); return real(...args); };
  await assert.rejects(f.roomsManager.finishAndArchiveRoom(pin), /Injected archive outage/);
  assert.equal(raw.status, 'finished'); assert.notEqual(raw.isArchived, true);
  assert.notEqual(f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 0 }).answerAccepted, true);
  await f.roomsManager.finishAndArchiveRoom(pin); assert.equal(raw.isArchived, true);
  assert.equal((await f.history(pin, player)).status, 200);
});

test('EDGE-10 account switch cannot claim another bound account result before or after RAM eviction', async t => {
  const f = await fixture(t); const { pin, player } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin);
  assert.equal((await f.history(pin, player, f.other)).status, 403);
  f.roomsManager.deleteRoom(pin);
  assert.equal((await f.history(pin, player, f.other)).status, 403);
  assert.equal((await f.call('GET', '/api/history', undefined, f.other)).json.history.length, 0);
});

test('EDGE-11 concurrent final-history retries are idempotent for the same account and player', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin); f.roomsManager.deleteRoom(pin);
  const rs = await Promise.all(Array.from({ length: 12 }, () => f.history(pin, player)));
  assert.ok(rs.every(r => r.status === 200));
  const rows = await f.sqlitePool.query('SELECT * FROM attempts WHERE game_session_id = $1', [raw.sessionId]);
  assert.equal(rows.rows.length, 1);
});

test('EDGE-12 negative question points and negative time limits must be rejected before room or exam creation', async t => {
  const f = await fixture(t);
  const statuses = [];
  for (const change of [{ points: -100 }, { timeLimit: -1 }]) {
    const questions = [{ ...q(), ...change }];
    const room = await f.call('POST', '/api/rooms', { title: 'Invalid numeric rules', questions }, f.host);
    const exam = await f.call('POST', '/api/storage/private', { exam: { title: 'Invalid numeric rules', questions } }, f.host);
    t.diagnostic(JSON.stringify({ change, roomStatus: room.status, examStatus: exam.status }));
    statuses.push(room.status, exam.status);
  }
  assert.ok(statuses.every(status => status === 400));
});

test('EDGE-13 sharing and copying do not preserve another account private question ownership', async t => {
  const f = await fixture(t);
  const own = await f.call('POST', '/api/storage/private', { exam: { title: 'Original private', questions: [{ ...q(), id: 'edge-original-q' }] } }, f.host);
  const foreign = await f.call('POST', '/api/storage/private', { exam: { title: 'Foreign collision', questions: [{ ...q('Changed'), id: 'edge-original-q' }] } }, f.other);
  assert.equal(foreign.status, 200); assert.notEqual(foreign.json.exam.questions[0].id, 'edge-original-q');
  const original = await f.db.getQuizById(own.json.exam.id, { requestingUser: 'edge_host', includeCorrect: true });
  assert.equal(original.questions[0].text, 'Edge question');
});


test('EDGE-14 final snapshot stays stable after host kick and repeated archive retries', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin);
  const before = await f.history(pin, player);
  assert.equal((await f.call('POST', `/api/rooms/${pin}/kick`, { playerId: player.id }, f.host)).status, 200);
  await f.roomsManager.finishAndArchiveRoom(pin);
  const after = await f.history(pin, player);
  assert.equal(after.status, 200); assert.deepEqual(after.json.historyItem, before.json.historyItem);
  assert.equal(raw.players.filter(p => !p.isHost).length, 1);
});

test('EDGE-15 ambiguous account-only history is rejected both in RAM and in archive', async t => {
  const f = await fixture(t); const { pin } = await f.room();
  await f.call('POST', `/api/rooms/${pin}/join`, { nick: 'Second identity' }, f.student);
  await f.roomsManager.finishAndArchiveRoom(pin);
  assert.equal((await f.call('POST', '/api/history', { pin }, f.student)).status, 403);
  f.roomsManager.deleteRoom(pin);
  assert.equal((await f.call('POST', '/api/history', { pin }, f.student)).status, 403);
});

test('EDGE-16 exact session selection works while a newer room uses the same PIN and never bypasses identity checks', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin); f.roomsManager.deleteRoom(pin);
  await f.call('POST', '/api/rooms', { pin, title: 'New session', questions: [q()] }, f.host);
  assert.equal((await f.history(pin, player, f.student, { gameSessionId: raw.sessionId })).status, 200);
  assert.equal((await f.history(pin, player, f.other, { gameSessionId: raw.sessionId })).status, 403);
  assert.equal((await f.history(pin, player, f.student, { gameSessionId: 'missing-session' })).status, 404);
});

test('EDGE-17 practice malformed types and inconsistent summaries return 400 while valid practice persists', async t => {
  const f = await fixture(t);
  const good = { details: [{ isCorrect: true, earned: 100 }, { isCorrect: false, earned: 0 }], score: 100, correctCount: 1, accuracyPct: 50 };
  assert.equal((await f.call('POST', '/api/history', good, f.student)).status, 200);
  for (const data of [null, [], { details: [null] }, { details: ['bad'] }, { details: [{ isCorrect: 'true' }] },
    { ...good, score: -1 }, { ...good, score: 200 }, { ...good, accuracyPct: 200 }, { ...good, correctCount: 3 },
    { details: [{ isCorrect: true, earned: -1 }] }]) {
    const r = await f.call('POST', '/api/history', data, f.student);
    t.diagnostic(JSON.stringify({ input: data, status: r.status }));
    assert.equal(r.status, 400);
  }
});

test('EDGE-18 rejected reconnect leaves all original player properties untouched', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  const original = raw.players.find(p => p.id === player.id);
  original.lastUpdated = 123;
  const before = JSON.stringify(original);
  for (const data of [{ playerToken: 'wrong' }, { playerToken: player.playerToken }]) {
    const r = await f.call('POST', `/api/rooms/${pin}/join`, { id: player.id, nick: 'Student', av: '88', ...data }, f.other);
    assert.equal(r.json.success, false); assert.equal(JSON.stringify(original), before);
  }
});

test('EDGE-19 candidate ID cannot collide with the host ID', async t => {
  const f = await fixture(t); const { pin, raw } = await f.room();
  const r = await f.call('POST', `/api/rooms/${pin}/join`, { id: raw.players[0].id, nick: 'Host ID collision' }, f.student);
  assert.equal(r.json.success, false);
  assert.equal(new Set(raw.players.map(p => p.id)).size, raw.players.length);
});

test('EDGE-20 question numeric boundaries reject zero, negative and nonnumeric values without rejecting positive configurations', async t => {
  const f = await fixture(t);
  for (const value of [-1, 0, '30', true, null]) {
    const r = await f.call('POST', '/api/storage/private', { exam: { title: 'Boundary', questions: [{ ...q(), timeLimit: value }] } }, f.host);
    assert.equal(r.status, 400);
  }
  const valid = await f.call('POST', '/api/storage/private', { exam: { title: 'Boundary valid', questions: [{ ...q(), points: 50, timeLimit: 5 }] } }, f.host);
  assert.equal(valid.status, 200);
});


test('EDGE-21 explicit zero earned points in valid custom practice stay zero', async t => {
  const f = await fixture(t);
  const r = await f.call('POST', '/api/history', { score: 0, correctCount: 1, accuracyPct: 100, details: [{ isCorrect: true, earned: 0 }] }, f.student);
  assert.equal(r.status, 200); assert.equal(r.json.historyItem.score, 0);
});

test('EDGE-22 creating a second session with a countdown or finished PIN cannot replace the existing room', async t => {
  const f = await fixture(t); const { pin, raw, player } = await f.room();
  for (const status of ['countdown', 'finished']) {
    raw.status = status;
    const result = await f.call('POST', '/api/rooms', { pin, title: 'Replace session', questions: [q()] }, f.host);
    assert.equal(result.status, 409); assert.equal(f.roomsManager.getRawRoom(pin).sessionId, raw.sessionId);
    assert.ok(f.roomsManager.getRawRoom(pin).players.some(p => p.id === player.id));
  }
});

test('EDGE-23 unknown player ID cannot fall back to the first identity owned by the account', async t => {
  const f = await fixture(t); const { pin } = await f.room();
  await f.roomsManager.finishAndArchiveRoom(pin);
  for (const archived of [false, true]) {
    if (archived) f.roomsManager.deleteRoom(pin);
    const result = await f.call('POST', '/api/history', { pin, playerId: 'not-my-player' }, f.student);
    assert.equal(result.status, 403);
  }
});


test('EDGE-24 generated quiz IDs remain distinct when two saves share the same millisecond', async t => {
  const f = await fixture(t);
  const { loadIsolatedModule } = require('../helpers/test-server.js');
  const db = loadIsolatedModule('src/db/index.js', { './pool.js': f.sqlitePool }, 'Date.now = () => 1800000000000;');
  const first = await db.saveQuiz({ title: 'First new exam', questions: [q('First content')] }, 'edge_host');
  const second = await db.saveQuiz({ title: 'Second new exam', questions: [q('Second content')] }, 'edge_host');
  t.diagnostic(JSON.stringify({ first: first.id, second: second.id }));
  assert.notEqual(second.id, first.id);
  assert.equal((await db.getQuizById(first.id, { requestingUser: 'edge_host', includeCorrect: true })).title, 'First new exam');
});

test('EDGE-25 solo maximum score matches configured question points', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/private', { exam: { title: 'Custom points', questions: [{ ...q(), points: 250 }] } }, f.host);
  assert.equal(saved.status, 200);
  const result = await f.call('POST', '/api/history', { quizId: saved.json.exam.id, details: [{ userChoice: 0 }] }, f.host);
  assert.equal(result.status, 200);
  t.diagnostic(JSON.stringify({ score: result.json.historyItem.score, maximum: result.json.historyItem.maxScore }));
  assert.equal(result.json.historyItem.score, 250); assert.equal(result.json.historyItem.maxScore, 250);
});

test('EDGE-26 solo single-choice grading cannot award credit for submitting all choices', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/private', { exam: { title: 'Single choice', questions: [q()] } }, f.host);
  const result = await f.call('POST', '/api/history', { quizId: saved.json.exam.id, details: [{ userChoices: [0, 1] }] }, f.host);
  t.diagnostic(JSON.stringify({ status: result.status, score: result.json.historyItem?.score }));
  if (result.status === 200) assert.equal(result.json.historyItem.score, 0);
  else assert.equal(result.status, 400);
});

test('EDGE-27 invalid exam-level numeric settings are refused instead of reaching DB or active rooms', async t => {
  const f = await fixture(t);
  for (const config of [{ timePerQ: -1 }, { pointsPerQ: -100 }, { timePerQ: 'bad' }, { pointsPerQ: true }]) {
    const result = await f.call('POST', '/api/storage/private', { exam: { title: 'Bad exam settings', questions: [q()], ...config } }, f.host);
    t.diagnostic(JSON.stringify({ config, status: result.status }));
    assert.equal(result.status, 400);
  }
});

test('EDGE-28 expired login cannot access private storage or create rooms', async t => {
  const f = await fixture(t);
  const sessions = f.auth;
  const login = await f.call('POST', '/api/auth/login', { username: 'edge_host', password: 'Password123!' });
  assert.equal(login.status, 200);
  const session = sessions.getSession(login.json.token); session.expiresAt = Date.now() - 1000;
  await f.sqlitePool.query('UPDATE user_sessions SET expires_at = $1 WHERE token = $2', [session.expiresAt, login.json.token]);
  assert.equal((await f.call('GET', '/api/storage/private', undefined, login.cookieHeader)).status, 401);
  assert.equal((await f.call('POST', '/api/rooms', { title: 'Expired', questions: [q()] }, login.cookieHeader)).status, 401);
});


test('EDGE-29 repeated same-question command must preserve the original answer deadline', async t => {
  const f = await fixture(t); const { pin, raw } = await f.room();
  await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'question' }, f.host);
  raw.questionStartedAt = Date.now() - 12000;
  raw.phaseStartedAt = raw.questionStartedAt;
  const original = raw.questionStartedAt;
  const repeated = await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'question' }, f.host);
  assert.equal(repeated.json.success, true);
  t.diagnostic(JSON.stringify({ original, after: raw.questionStartedAt }));
  assert.equal(raw.questionStartedAt, original);
});

test('EDGE-30 multi-choice solo grading rejects out-of-range or nonnumeric extra choices', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/private', { exam: { title: 'Multiple choice', questions: [{ ...q(), choices: ['A', 'B', 'C'], correctChoices: [0, 2], isMultiple: true }] } }, f.host);
  assert.equal(saved.status, 200);
  for (const userChoices of [[0, 2, 999], [0, 2, null], [0, 2, 'bad']]) {
    const r = await f.call('POST', '/api/history', { quizId: saved.json.exam.id, details: [{ userChoices }] }, f.host);
    t.diagnostic(JSON.stringify({ userChoices, status: r.status, score: r.json.historyItem?.score }));
    if (r.status === 200) assert.equal(r.json.historyItem.score, 0);
    else assert.equal(r.status, 400);
  }
});

test('EDGE-31 changing only the public quiz identifier cannot retrieve private quiz answers', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/private', { exam: { title: 'Secret identifier', questions: [q()] } }, f.host);
  for (const quizId of [saved.json.exam.id, saved.json.exam.code]) {
    const denied = await f.call('POST', '/api/history', { quizId, details: [{ userChoice: 0 }] }, f.other);
    assert.equal(denied.status, 404); assert.equal(denied.json.historyItem, undefined);
    const copy = await f.call('POST', '/api/storage/public/save-to-private', { examId: quizId }, f.other);
    assert.equal(copy.status, 404);
  }
});


test('EDGE-32 a delayed command from a past question must not rewind the HTTP room state', async t => {
  const f = await fixture(t); const { pin, raw } = await f.room();
  await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'question' }, f.host);
  await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'result' }, f.host);
  await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 1, phase: 'question' }, f.host);
  const delayed = await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'result' }, f.host);
  t.diagnostic(JSON.stringify({ status: delayed.status, currentQ: raw.currentQ, phase: raw.phase }));
  assert.equal(raw.currentQ, 1); assert.equal(raw.phase, 'question');
  assert.equal(delayed.status, 409);
});

test('EDGE-33 delayed reopen cannot turn a revealed question back into an answer window', async t => {
  const f = await fixture(t); const { pin, raw } = await f.room();
  await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'result' }, f.host);
  const result = await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'question' }, f.host);
  t.diagnostic(JSON.stringify({ status: result.status, phase: raw.phase }));
  assert.equal(raw.phase, 'result'); assert.equal(result.status, 409);
  const invalidPhase = await f.call('POST', `/api/rooms/${pin}/advance`, { nextQ: 0, phase: 'invalid' }, f.host);
  assert.equal(invalidPhase.status, 400); assert.equal(raw.phase, 'result');
});

test('EDGE-34 numeric quiz settings must fit PostgreSQL integer columns before persistence', async t => {
  const f = await fixture(t);
  const statuses = [];
  for (const config of [{ pointsPerQ: 0.5 }, { timePerQ: 2147483648 }]) {
    const result = await f.call('POST', '/api/storage/private', { exam: { title: 'Integer bounds', questions: [q()], ...config } }, f.host);
    t.diagnostic(JSON.stringify({ config, status: result.status })); statuses.push(result.status);
  }
  for (const change of [{ points: 0.5 }, { timeLimit: 2147483648 }]) {
    const result = await f.call('POST', '/api/storage/private', { exam: { title: 'Question integer bounds', questions: [{ ...q(), ...change }] } }, f.host);
    t.diagnostic(JSON.stringify({ change, status: result.status })); statuses.push(result.status);
  }
  assert.ok(statuses.every(status => status === 400));
});

test('EDGE-35 two solo submissions must not erase the earlier history entry', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/private', { exam: { title: 'Repeated solo', questions: [q()] } }, f.host);
  const quizId = saved.json.exam.id;
  const first = await f.call('POST', '/api/history', { quizId, submissionId: 'attempt-one', details: [{ userChoice: 0 }] }, f.host);
  const second = await f.call('POST', '/api/history', { quizId, submissionId: 'attempt-two', details: [{ userChoice: 1 }] }, f.host);
  assert.equal(first.status, 200); assert.equal(second.status, 200);
  t.diagnostic(JSON.stringify({ firstId: first.json.historyItem.id, secondId: second.json.historyItem.id }));
  assert.notEqual(first.json.historyItem.id, second.json.historyItem.id);
  const history = await f.call('GET', '/api/history', undefined, f.host);
  assert.equal(history.json.history.length, 2);
  assert.equal(history.json.history.find(h => h.id === first.json.historyItem.id).score, 100);
});


test('EDGE-36 retrying the same solo submission ID is idempotent while a fresh ID creates a new result', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/private', { exam: { title: 'Solo retry', questions: [q()] } }, f.host);
  const payload = { quizId: saved.json.exam.id, submissionId: 'stable-client-attempt', details: [{ userChoice: 0 }] };
  const first = await f.call('POST', '/api/history', payload, f.host);
  const again = await f.call('POST', '/api/history', payload, f.host);
  assert.equal(first.status, 200); assert.equal(again.status, 200);
  assert.equal(first.json.historyItem.id, again.json.historyItem.id);
  assert.equal((await f.call('GET', '/api/history', undefined, f.host)).json.history.length, 1);
  const invalid = await f.call('POST', '/api/history', { ...payload, submissionId: { invalid: true } }, f.host);
  assert.equal(invalid.status, 400);
  assert.equal((await f.call('GET', '/api/history', undefined, f.host)).json.history.length, 1);
});

test('EDGE-37 question version updates do not change an already saved multiplayer history', async t => {
  const f = await fixture(t);
  const saved = await f.call('POST', '/api/storage/private', { exam: { title: 'Versioned quiz', questions: [q()] } }, f.host);
  const created = await f.call('POST', '/api/rooms', { title: 'Snapshot room', examId: saved.json.exam.id }, f.host);
  assert.equal(created.status, 200); const pin = created.json.pin;
  const joined = await f.call('POST', `/api/rooms/${pin}/join`, { nick: 'Snapshot player' }, f.student);
  const player = joined.json.player;
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 0 });
  await f.roomsManager.finishAndArchiveRoom(pin);
  const before = await f.history(pin, player);
  const exam = saved.json.exam; exam.questions[0].text = 'Changed after exam'; exam.questions[0].correct = 1;
  assert.equal((await f.call('POST', '/api/storage/private', { exam }, f.host)).status, 200);
  f.roomsManager.deleteRoom(pin);
  const after = await f.history(pin, player);
  assert.equal(after.status, 200); assert.deepEqual(after.json.historyItem.details, before.json.historyItem.details);
  assert.equal(after.json.historyItem.score, before.json.historyItem.score);
});


test('EDGE-38 total configured points must fit the INT history columns even when each question fits', async t => {
  const f = await fixture(t);
  const questions = [{ ...q('Large 1'), points: 1500000000 }, { ...q('Large 2'), points: 1500000000 }];
  const saved = await f.call('POST', '/api/storage/private', { exam: { title: 'Aggregate overflow', questions } }, f.host);
  const room = await f.call('POST', '/api/rooms', { title: 'Aggregate overflow', questions }, f.host);
  t.diagnostic(JSON.stringify({ saveStatus: saved.status, roomStatus: room.status }));
  assert.equal(saved.status, 400); assert.equal(room.status, 400);
});

test('EDGE-39 point validation accounts for streak bonuses near the INT boundary', async t => {
  const f = await fixture(t);
  const questions = [{ ...q('Bonus boundary 1'), points: 1073741820 }, { ...q('Bonus boundary 2'), points: 1073741820 }];
  const room = await f.call('POST', '/api/rooms', { title: 'Bonus overflow', questions }, f.host);
  t.diagnostic(JSON.stringify({ status: room.status })); assert.equal(room.status, 400);
});

test('EDGE-40 quiz metadata longer than PostgreSQL VARCHAR columns is refused before writing', async t => {
  const f = await fixture(t); const statuses = [];
  for (const data of [{ code: '#'+ 'x'.repeat(50) }, { subject: 'x'.repeat(101) }, { author: 'x'.repeat(101) }, { parentCode: 'x'.repeat(51) }]) {
    const r = await f.call('POST', '/api/storage/private', { exam: { title: 'Metadata bounds', questions: [q()], ...data } }, f.host);
    t.diagnostic(JSON.stringify({ field: Object.keys(data)[0], status: r.status })); statuses.push(r.status);
  }
  assert.ok(statuses.every(status => status === 400));
});

test('EDGE-41 boundary metadata and a valid high score configuration remain supported', async t => {
  const f = await fixture(t);
  const valid = await f.call('POST', '/api/storage/private', { exam: {
    title: 'Valid metadata boundary', code: '#'+ 'x'.repeat(49), subject: 'x'.repeat(100), author: 'x'.repeat(100), parentCode: 'x'.repeat(50),
    questions: [{ ...q(), points: 1000000 }],
  } }, f.host);
  assert.equal(valid.status, 200); assert.equal(valid.json.exam.questions[0].points, 1000000);
});


test('EDGE-42 custom practice score fields must fit integer storage and reject aggregate overflow', async t => {
  const f = await fixture(t); const statuses = [];
  for (const body of [
    { details: [{ isCorrect: true, earned: 0.5 }] },
    { details: [{ isCorrect: true, earned: 2147483648 }] },
    { details: [{ isCorrect: true, earned: 1500000000 }, { isCorrect: true, earned: 1500000000 }] },
    { maxScore: 2147483648, details: [{ isCorrect: false }] },
  ]) {
    const r = await f.call('POST', '/api/history', body, f.student);
    t.diagnostic(JSON.stringify({ body, status: r.status })); statuses.push(r.status);
  }
  assert.ok(statuses.every(status => status === 400));
});


test('EDGE-43 a maximum-length quiz ID still generates question IDs that fit the SQL column', async t => {
  const f = await fixture(t);
  const r = await f.call('POST', '/api/storage/private', { exam: { id: 'q'.repeat(100), title: 'Long quiz ID', questions: [q()] } }, f.host);
  assert.equal(r.status, 200);
  t.diagnostic(JSON.stringify({ quizLength: r.json.exam.id.length, questionLength: r.json.exam.questions[0].id.length }));
  assert.ok(r.json.exam.questions[0].id.length <= 100);
});

test('EDGE-44 maximum-length player IDs produce attempt IDs within the SQL limit', async t => {
  const f = await fixture(t); const { pin } = await f.room();
  const joined = await f.call('POST', `/api/rooms/${pin}/join`, { id: 'p'.repeat(100), nick: 'Long player ID' }, f.other);
  assert.equal(joined.json.success, true);
  const player = joined.json.player;
  await f.roomsManager.finishAndArchiveRoom(pin);
  const r = await f.history(pin, player, f.other);
  assert.equal(r.status, 200);
  t.diagnostic(JSON.stringify({ playerLength: player.id.length, attemptLength: r.json.historyItem.id.length }));
  assert.ok(r.json.historyItem.id.length <= 100);
});


test('EDGE-45 password change must roll back if persistent session revocation fails', async t => {
  const f = await fixture(t);
  const login = await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' });
  assert.equal(login.status, 200);
  const before = await f.db.findUserByUsername('edge_student');
  const poolQuery = f.sqlitePool.query; const transaction = f.sqlitePool.withTransaction;
  const fail = sql => { if (/DELETE FROM user_sessions/i.test(sql)) throw new Error('Injected persistent revocation failure'); };
  f.sqlitePool.query = async (sql, ...args) => { fail(sql); return poolQuery(sql, ...args); };
  f.sqlitePool.withTransaction = fn => transaction(client => fn({ query: async (sql, ...args) => { fail(sql); return client.query(sql, ...args); } }));
  const changed = await f.call('POST', '/api/auth/change-profile', {
    currentPassword: 'Password123!', newPassword: 'ChangedPassword456!', confirmNewPassword: 'ChangedPassword456!',
  }, f.student);
  f.sqlitePool.query = poolQuery; f.sqlitePool.withTransaction = transaction;
  const after = await f.db.findUserByUsername('edge_student');
  const { loadIsolatedModule } = require('../helpers/test-server.js');
  const restarted = loadIsolatedModule('src/auth.js', { './db/index.js': f.db, './db/pool.js': f.sqlitePool });
  await restarted.initAuth();
  t.diagnostic(JSON.stringify({ status: changed.status, passwordChanged: before.passwordHash !== after.passwordHash,
    oldSessionActiveAfterReload: !!restarted.getSession(login.json.token) }));
  assert.equal(changed.status, 500);
  assert.equal(after.passwordHash, before.passwordHash, 'Password and revocations must commit together');
  assert.ok(f.auth.getSession(login.json.token), 'Rollback preserves the prior sessions');
});

test('EDGE-46 logout must not report success if the persistent session could not be deleted', async t => {
  const f = await fixture(t);
  const login = await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' });
  const original = f.sqlitePool.query;
  f.sqlitePool.query = async (sql, ...args) => {
    if (/DELETE FROM user_sessions/i.test(sql)) throw new Error('Injected logout DB failure');
    return original(sql, ...args);
  };
  const logout = await f.call('POST', '/api/auth/logout', {}, login.cookieHeader);
  f.sqlitePool.query = original;
  t.diagnostic(JSON.stringify({ status: logout.status }));
  assert.equal(logout.status, 500);
  assert.equal((await f.call('POST', '/api/auth/logout', {}, login.cookieHeader)).status, 200);
  const { loadIsolatedModule } = require('../helpers/test-server.js');
  const restarted = loadIsolatedModule('src/auth.js', { './db/index.js': f.db, './db/pool.js': f.sqlitePool });
  await restarted.initAuth(); assert.equal(restarted.getSession(login.json.token), null);
});

test('EDGE-47 profile update returns committed data rather than a stale read on another connection', async () => {
  const { loadIsolatedModule } = require('../helpers/test-server.js');
  let committed = false;
  const row = { id: 1, username: 'profile_user', username_lower: 'profile_user', display_name: 'Old name', created_at: 1 };
  const pool = {
    async query(sql) { return { rows: [{ ...row, display_name: committed ? 'New name' : 'Old name' }] }; },
    async withTransaction(fn) {
      const result = await fn({ async query(sql) { return { rows: /SELECT/.test(sql) ? [{ ...row, display_name: 'New name' }] : [] }; } }); committed = true; return result;
    },
  };
  const db = loadIsolatedModule('src/db/index.js', { './pool.js': pool });
  const result = await db.updateUser('profile_user', { displayName: 'New name' });
  assert.equal(result.displayName, 'New name');
});


test('EDGE-48 successful password change preserves only the current session across auth reload', async t => {
  const f = await fixture(t);
  const login1 = await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' });
  const login2 = await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' });
  const change = await f.call('POST', '/api/auth/change-profile', { currentPassword: 'Password123!', newPassword: 'ChangedPassword456!', confirmNewPassword: 'ChangedPassword456!' }, login1.cookieHeader);
  assert.equal(change.status, 200); assert.ok(f.auth.getSession(login1.json.token)); assert.equal(f.auth.getSession(login2.json.token), null);
  const { loadIsolatedModule } = require('../helpers/test-server.js');
  const restarted = loadIsolatedModule('src/auth.js', { './db/index.js': f.db, './db/pool.js': f.sqlitePool });
  await restarted.initAuth();
  assert.ok(restarted.getSession(login1.json.token)); assert.equal(restarted.getSession(login2.json.token), null);
  assert.equal((await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' })).status, 401);
  assert.equal((await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'ChangedPassword456!' })).status, 200);
});


test('EDGE-49 public quiz attribution must not grant access to somebody else private copy', async t => {
  const f = await fixture(t);
  const pub = await f.call('POST', '/api/storage/public/share', { exam: { title: 'Published original', questions: [q()] } }, f.host);
  assert.equal(pub.status, 200);
  const copied = await f.call('POST', '/api/storage/public/save-to-private', { examId: pub.json.exam.id }, f.other);
  assert.equal(copied.status, 200); const quizId = copied.json.exam.id;
  assert.equal(copied.json.exam.sharedBy, '');
  // Historical copies may already contain inherited attribution; it must grant no permissions.
  await f.sqlitePool.query('UPDATE quizzes SET shared_by = $1 WHERE id = $2', ['edge_host', quizId]);
  const read = await f.call('POST', '/api/history', { quizId, details: [{ userChoice: 0 }] }, f.host);
  const deleted = await f.call('DELETE', '/api/storage/private/' + quizId, undefined, f.host);
  t.diagnostic(JSON.stringify({ actualOwner: copied.json.exam.ownerUsername, inheritedSharedBy: copied.json.exam.sharedBy,
    originalAuthorReadStatus: read.status, originalAuthorDeleteStatus: deleted.status }));
  assert.ok(read.status === 403 || read.status === 404);
  assert.equal(deleted.json.success, false);
  assert.ok(await f.db.getQuizById(quizId, { requestingUser: 'edge_other' }));
});

test('EDGE-50 two live auth instances sharing DB must revoke the old session and password after change', async t => {
  const f = await fixture(t);
  const login = await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' });
  assert.equal(login.status, 200);
  const { loadIsolatedModule } = require('../helpers/test-server.js');
  const secondProcess = loadIsolatedModule('src/auth.js', { './db/index.js': f.db, './db/pool.js': f.sqlitePool });
  await secondProcess.initAuth(); assert.ok(secondProcess.getSession(login.json.token));
  const changed = await f.call('POST', '/api/auth/change-profile', {
    currentPassword: 'Password123!', newPassword: 'ChangedPassword456!', confirmNewPassword: 'ChangedPassword456!',
  }, f.student);
  assert.equal(changed.status, 200);
  const staleUser = await secondProcess.findUserByUsernameFresh('edge_student');
  const oldPasswordStillMatches = await secondProcess.verifyPasswordAsync('Password123!', staleUser.salt, staleUser.passwordHash);
  const oldSessionStillActive = !!(await secondProcess.getSessionPersisted(login.json.token));
  t.diagnostic(JSON.stringify({ oldPasswordStillMatches, oldSessionStillActive }));
  assert.equal(oldPasswordStillMatches, false);
  assert.equal(oldSessionStillActive, false);
});


test('EDGE-51 logout must fail honestly during a complete session DB outage and allow retry', async t => {
  const f = await fixture(t);
  const login = await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' });
  const query = f.sqlitePool.query;
  f.sqlitePool.query = async (sql, ...args) => { if (/user_sessions/i.test(sql)) throw new Error('Session DB unavailable'); return query(sql, ...args); };
  const failed = await f.call('POST', '/api/auth/logout', {}, login.cookieHeader);
  f.sqlitePool.query = query;
  assert.equal(failed.status, 500); assert.ok(await f.db.getSession(login.json.token));
  assert.equal((await f.call('POST', '/api/auth/logout', {}, login.cookieHeader)).status, 200);
  assert.equal(await f.db.getSession(login.json.token), null);
});


test('EDGE-52 separate HTTP servers sharing DB reject revoked sessions and stale passwords immediately', async t => {
  const f = await fixture(t);
  const second = await startIsolatedServer({ sqlitePool: f.sqlitePool }); t.after(() => second.close());
  const login = await f.call('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' });
  const cookie = login.cookieHeader;
  const onSecond = (method, path, body, sessionCookie = cookie) => apiRequest(second.baseUrl, method, path, { body, cookie: sessionCookie });
  assert.equal((await onSecond('GET', '/api/auth/me')).status, 200);
  const changed = await f.call('POST', '/api/auth/change-profile', { currentPassword: 'Password123!', newPassword: 'ChangedPassword456!', confirmNewPassword: 'ChangedPassword456!' }, f.student);
  assert.equal(changed.status, 200);
  assert.equal((await onSecond('GET', '/api/auth/me')).status, 401);
  assert.equal((await onSecond('POST', '/api/auth/login', { username: 'edge_student', password: 'Password123!' })).status, 401);
  const newLogin = await onSecond('POST', '/api/auth/login', { username: 'edge_student', password: 'ChangedPassword456!' });
  assert.equal(newLogin.status, 200);
  assert.equal((await f.call('GET', '/api/auth/me', undefined, newLogin.cookieHeader)).status, 200);
  assert.equal((await f.call('POST', '/api/auth/logout', {}, newLogin.cookieHeader)).status, 200);
  assert.equal((await onSecond('GET', '/api/auth/me', undefined, newLogin.cookieHeader)).status, 401);
});


test('EDGE-53 deleting the original public quiz preserves another teacher private copy and its answers', async t => {
  const f = await fixture(t);
  const source = await f.call('POST', '/api/storage/public/share', { exam: { title: 'Original to delete', questions: [q()] } }, f.host);
  assert.equal(source.status, 200);
  const copied = await f.call('POST', '/api/storage/public/save-to-private', { examId: source.json.exam.id }, f.other);
  assert.equal(copied.status, 200); const copy = copied.json.exam;
  const deleted = await f.call('DELETE', '/api/storage/public/' + source.json.exam.id, undefined, f.host);
  assert.equal(deleted.status, 200); assert.equal(deleted.json.success, true);
  assert.equal(await f.db.getPublicQuizById(source.json.exam.id), null);
  const preserved = await f.db.getQuizById(copy.id, { requestingUser: 'edge_other', includeCorrect: true });
  assert.ok(preserved); assert.deepEqual(JSON.parse(JSON.stringify(preserved.questions)), copy.questions);
  const grade = await f.call('POST', '/api/history', { quizId: copy.id, details: [{ userChoice: 0 }] }, f.other);
  assert.equal(grade.status, 200); assert.equal(grade.json.historyItem.score, 100);
  const room = await f.call('POST', '/api/rooms', { title: 'Use preserved copy', examId: copy.id }, f.other);
  assert.equal(room.status, 200); assert.equal(room.json.room.questions[0].correct, 0);
});

test('EDGE-54 deleting one private copy cannot affect the source or a different private copy', async t => {
  const f = await fixture(t);
  const source = await f.call('POST', '/api/storage/public/share', { exam: { title: 'Independent copies', questions: [q()] } }, f.host);
  const a = await f.call('POST', '/api/storage/public/save-to-private', { examId: source.json.exam.id }, f.other);
  const b = await f.call('POST', '/api/storage/public/save-to-private', { examId: source.json.exam.id }, f.student);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.notEqual(a.json.exam.id, b.json.exam.id);
  const deletion = await f.call('DELETE', '/api/storage/private/' + a.json.exam.id, undefined, f.other);
  assert.equal(deletion.json.success, true);
  assert.ok(await f.db.getPublicQuizById(source.json.exam.id));
  const preserved = await f.db.getQuizById(b.json.exam.id, { requestingUser: 'edge_student', includeCorrect: true });
  assert.ok(preserved); assert.equal(preserved.questions[0].correct, 0);
});

test('EDGE-55 archive failure after claim inserts rolls back partial records and retries consistently', async t => {
  const f = await fixture(t); const { pin, player, raw } = await f.room();
  f.roomsManager.advanceQuestion(pin, 0, 'question');
  f.roomsManager.submitAnswer(pin, { playerId: player.id, playerToken: player.playerToken, qIdx: 0, choice: 0 });
  const transaction = f.sqlitePool.withTransaction;
  f.sqlitePool.withTransaction = fn => transaction(client => fn({ query: async (sql, ...args) => {
    if (/INSERT INTO game_players/i.test(sql)) throw new Error('Injected mid-archive failure');
    return client.query(sql, ...args);
  } }));
  await assert.rejects(f.roomsManager.finishAndArchiveRoom(pin), /Injected mid-archive failure/);
  f.sqlitePool.withTransaction = transaction;
  assert.notEqual(raw.isArchived, true);
  const partial = await f.sqlitePool.query('SELECT * FROM game_result_claims WHERE game_session_id = $1', [raw.sessionId]);
  assert.equal(partial.rows.length, 0);
  const persisted = await f.sqlitePool.query('SELECT status FROM game_sessions WHERE id = $1', [raw.sessionId]);
  assert.equal(persisted.rows[0].status, 'waiting');
  await f.roomsManager.finishAndArchiveRoom(pin); assert.equal(raw.isArchived, true);
  f.roomsManager.deleteRoom(pin);
  const result = await f.history(pin, player); assert.equal(result.status, 200);
  assert.equal(result.json.historyItem.correctCount, 1);
  const claims = await f.sqlitePool.query('SELECT * FROM game_result_claims WHERE game_session_id = $1', [raw.sessionId]);
  assert.equal(claims.rows.length, 1);
});
