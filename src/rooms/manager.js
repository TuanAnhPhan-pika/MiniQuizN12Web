// Quản lý phòng thi Multiplayer (Room Manager Abstraction)
// Lưu trữ trạng thái realtime trong memory, sẵn sàng chuyển đổi sang Redis khi scale lớn.
// Persistent data được lưu tự động vào PostgreSQL: game_sessions & game_players.

const crypto = require('crypto');
const db = require('../db/index.js');

const ROOM_EXPIRE_MS = 4 * 60 * 60 * 1000; // 4 giờ
const MAX_ROOMS_PER_HOST = 3;
const ANSWER_GRACE_MS = 2000; // 2 giây ân hạn trễ mạng phía server
const activeRooms = new Map(); // pin -> room object

function parseStrictInt(val) {
  if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'object') {
    return NaN;
  }
  if (typeof val === 'string' && !val.trim()) {
    return NaN;
  }
  const num = Number(val);
  return Number.isInteger(num) ? num : NaN;
}

function sanitizeAvatar(av) {
  const clean = typeof av === 'string' ? av.trim() : '';
  return /^[a-zA-Z0-9_-]{1,16}$/.test(clean) ? clean : '01';
}

function getCorrectChoices(question) {
  if (!question || typeof question !== 'object') return [];
  const maxLen = Array.isArray(question.choices) ? question.choices.length : 100;
  if (Array.isArray(question.correctChoices) && question.correctChoices.length > 0) {
    const uniq = Array.from(new Set(
      question.correctChoices.map(parseStrictInt).filter(n => Number.isInteger(n) && n >= 0 && n < maxLen)
    )).sort((a, b) => a - b);
    if (uniq.length > 0) return uniq;
  }
  if (typeof question.correct === 'number' && Number.isInteger(question.correct) && question.correct >= 0 && question.correct < maxLen) {
    return [question.correct];
  }
  return [];
}

function isMultiChoiceQuestion(question) {
  if (!question) return false;
  return Boolean(question.isMultiple || getCorrectChoices(question).length > 1);
}

function isUnnaturalTriplet(numStr) {
  if (numStr[0] === numStr[1] && numStr[1] === numStr[2]) return true; // Tránh 111, 222...
  const d1 = Number(numStr[0]);
  const d2 = Number(numStr[1]);
  const d3 = Number(numStr[2]);
  if (d2 === d1 + 1 && d3 === d2 + 1) return true; // Tránh 123, 234...
  if (d2 === d1 - 1 && d3 === d2 - 1) return true; // Tránh 321, 432...
  return false;
}

function generateTriplet() {
  for (let i = 0; i < 50; i++) {
    const val = Math.floor(124 + Math.random() * 860);
    const s = String(val);
    if (!isUnnaturalTriplet(s)) return s;
  }
  return String(Math.floor(100 + Math.random() * 900));
}

function generatePin() {
  for (let attempts = 0; attempts < 100; attempts++) {
    const part1 = generateTriplet();
    const part2 = generateTriplet();
    if (part1 === part2) continue;
    const candidate = `${part1}-${part2}`;
    if (!activeRooms.has(candidate)) {
      return candidate;
    }
  }
  return `${Math.floor(100 + Math.random() * 900)}-${Math.floor(100 + Math.random() * 900)}`;
}

function cleanupExpiredRooms() {
  const now = Date.now();
  for (const [pin, room] of activeRooms.entries()) {
    if (room.createdAt && (now - room.createdAt > ROOM_EXPIRE_MS)) {
      activeRooms.delete(pin);
    }
  }
}

// Chạy dọn dẹp phòng hết hạn mỗi 10 phút
const cleanupTimer = setInterval(cleanupExpiredRooms, 10 * 60 * 1000);
if (cleanupTimer && typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

async function createRoom({ pin: requestedPin, hostUsername, exam, capacity = 40, isLocked = false, title = '', showLiveStats = true }) {
  cleanupExpiredRooms();
  let pin = '';
  let replacedRoom = null;
  // Nếu host gửi mã PIN cũ (ví dụ khi reload trang hoặc khôi phục phòng của chính mình)
  if (requestedPin && /^\d{3}-\d{3}$/.test(String(requestedPin).trim())) {
    const cleanReqPin = String(requestedPin).trim();
    const existing = activeRooms.get(cleanReqPin);
    if (!existing || existing.hostUsername === String(hostUsername || 'admin').toLowerCase()) {
      pin = cleanReqPin;
      if (existing) {
        if (existing.status !== 'waiting') {
          const error = new Error('Phòng đã bắt đầu hoặc kết thúc, không thể tạo lại bằng PIN này.');
          error.status = 409;
          throw error;
        }
        replacedRoom = existing;
        activeRooms.delete(cleanReqPin);
      }
    }
  }

  // Mặc định: Server sinh mã PIN ngẫu nhiên tự nhiên và kiểm tra không trùng lặp 100%
  if (!pin) {
    pin = generatePin();
    let attempts = 0;
    while (activeRooms.has(pin) && attempts < 100) {
      pin = generatePin();
      attempts++;
    }
  }

  const now = Date.now();
  const safeExam = (exam && typeof exam === 'object' && !Array.isArray(exam)) ? exam : {};
  const roomTitle = title || safeExam.title || 'Phòng thi trực tuyến';
  const questions = (Array.isArray(safeExam.questions) ? safeExam.questions : [])
    .filter(q => q && typeof q === 'object' && !Array.isArray(q))
    .map(q => ({
      ...q,
      // Resolve once so both clients, scoring and server deadlines use the exam setting.
      timeLimit: q.timeLimit ?? safeExam.timePerQ ?? safeExam.time_per_q ?? 15,
      choices: Array.isArray(q.choices) ? q.choices : [],
    }));
  const hostToken = crypto.randomBytes(32).toString('hex');
  const sessionId = crypto.randomUUID();

  const parsedCap = Number(capacity);
  const truncCap = Number.isFinite(parsedCap) ? Math.trunc(parsedCap) : NaN;
  const safeCapacity = truncCap >= 1 ? Math.min(truncCap, 500) : 40;

  const room = {
    sessionId,
    pin,
    examId: safeExam.id || null,
    title: roomTitle,
    capacity: safeCapacity,
    showLiveStats: showLiveStats !== false,
    isLocked: !!isLocked,
    hostUsername: String(hostUsername || 'admin').toLowerCase(),
    hostToken,
    status: 'waiting', // waiting, countdown, started, finished
    phase: 'question',
    currentQ: 0,
    phaseStartedAt: now,
    questionStartedAt: now,
    countdownEnd: 0,
    createdAt: now,
    questions: questions,
    players: [
      {
        id: `host-${hostUsername}`,
        playerToken: hostToken,
        nick: hostUsername,
        av: '01',
        score: 0,
        currentQ: 0,
        isHost: true,
        accountUsername: hostUsername,
        joinedAt: now,
        lastUpdated: now,
      }
    ],
    scoreSnapshots: new Map(), // question index -> player score/streak/rank snapshot
    answers: {}, // qIdx -> { [playerId]: record }
  };

  // Reserve PIN synchronously before awaiting DB so concurrent calls see this slot and PIN immediately
  activeRooms.set(pin, room);
  if (db && typeof db.createWaitingGameSession === 'function') {
    try {
      await db.createWaitingGameSession(room);
    } catch (err) {
      if (activeRooms.get(pin) === room) {
        if (replacedRoom) activeRooms.set(pin, replacedRoom);
        else activeRooms.delete(pin);
      }
      throw err;
    }
  }
  return room;
}

function getRawRoom(pin) {
  cleanupExpiredRooms();
  return activeRooms.get(pin) || null;
}

/**
 * Helper sanitize thông tin người chơi:
 * TUYỆT ĐỐI KHÔNG để lộ playerToken, hostToken ra ngoài!
 */
function captureScoreSnapshot(room, qIdx) {
  room.scoreSnapshots = room.scoreSnapshots || new Map();
  if (room.scoreSnapshots.has(qIdx)) return;
  room.scoreSnapshots.set(qIdx, new Map((room.players || []).map(player => [player.id, {
    score: Number(player.score) || 0,
    streak: Number(player.streak) || 0,
    lastUpdated: player.lastUpdated || 0,
  }])));
}

function visiblePlayerScore(room, player, isHost = false) {
  if (!isHost && room && room.status !== 'finished' && room.phase === 'question') {
    return room.scoreSnapshots?.get(room.currentQ)?.get(player.id) || { score: 0, streak: 0, lastUpdated: player.joinedAt || 0 };
  }
  return { score: Number(player.score) || 0, streak: Number(player.streak) || 0, lastUpdated: player.lastUpdated || 0 };
}

function sanitizePlayer(player, room, isHost = false) {
  if (!player) return null;
  return {
    id: player.id,
    nick: player.nick,
    av: sanitizeAvatar(player.av),
    score: visiblePlayerScore(room, player, isHost).score,
    currentQ: Number(player.currentQ) || 0,
    streak: visiblePlayerScore(room, player, isHost).streak,
    isHost: !!player.isHost,
    joinedAt: player.joinedAt,
    lastUpdated: visiblePlayerScore(room, player, isHost).lastUpdated,
  };
}

/**
 * So sánh token bảo mật chống timing-attack
 */
function safeCompareTokens(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Trả về thông tin phòng đã được sanitize bảo mật:
 * 1. KHÔNG gửi `correct` hoặc `is_correct` xuống client thí sinh trước khi bài thi kết thúc!
 * 2. KHÔNG BAO GIỜ để lộ `playerToken` của bất kỳ người chơi nào trong danh sách players!
 */
function getRoomForClient(pin, isHost = false) {
  const room = getRawRoom(pin);
  if (!room) return null;

  // Sanitize danh sách players: bảo mật tuyệt đối playerToken
  const sanitizedPlayers = (room.players || []).map(p => sanitizePlayer(p, room, isHost)).filter(Boolean);

  const now = Date.now();
  const activeQ = (room.questions && room.questions[room.currentQ]) || null;
  const qTimeLimitMs = ((activeQ && activeQ.timeLimit) || 15) * 1000;
  const qStartedAt = room.questionStartedAt || room.phaseStartedAt || 0;
  const qDeadline = qStartedAt ? (qStartedAt + qTimeLimitMs) : 0;

  if (isHost) {
    return {
      showLiveStats: room.showLiveStats !== false,
      isArchived: room.isArchived === true,
      sessionId: room.sessionId,
      pin: room.pin,
      examId: room.examId,
      title: room.title,
      capacity: room.capacity,
      isLocked: room.isLocked,
      hostUsername: room.hostUsername,
      status: room.status,
      phase: room.phase,
      currentQ: room.currentQ,
      phaseStartedAt: room.phaseStartedAt,
      questionStartedAt: qStartedAt,
      questionDeadline: qDeadline,
      serverNow: now,
      countdownEnd: room.countdownEnd,
      createdAt: room.createdAt,
      players: sanitizedPlayers,
      questions: room.questions,
    };
  }

  // Sanitize cho thí sinh: ẩn đáp án đúng
  const sanitizedQuestions = (room.questions || []).filter(q => q && typeof q === 'object').map(q => {
    const isMulti = isMultiChoiceQuestion(q);
    const correctList = getCorrectChoices(q);
    return {
      id: q.id,
      versionId: q.versionId,
      text: q.text,
      choices: Array.isArray(q.choices) ? q.choices : [],
      ...(isMulti ? { isMultiple: true } : {}),
      ...(room.status === 'finished' ? { explanation: q.explanation || '' } : {}),
      image: q.image || '',
      points: q.points || 100,
      timeLimit: q.timeLimit || 15,
      ...(room.status === 'finished' ? {
        correct: q.correct,
        ...(isMulti ? { correctChoices: correctList } : {})
      } : {})
    };
  });

  return {
    sessionId: room.sessionId,
    pin: room.pin,
    examId: room.examId,
    title: room.title,
    capacity: room.capacity,
    isLocked: room.isLocked,
    hostUsername: room.hostUsername,
    status: room.status,
    phase: room.phase,
    currentQ: room.currentQ,
    phaseStartedAt: room.phaseStartedAt,
    questionStartedAt: qStartedAt,
    questionDeadline: qDeadline,
    serverNow: now,
    countdownEnd: room.countdownEnd,
    createdAt: room.createdAt,
    players: sanitizedPlayers,
    questions: sanitizedQuestions,
  };
}

function verifyPlayer(room, playerId, playerToken) {
  if (!room || !playerToken) return null;
  let player = (room.players || []).find(p => p.id === playerId);
  if (!player && typeof playerToken === 'string') {
    player = (room.players || []).find(p => p.playerToken && safeCompareTokens(p.playerToken, playerToken));
  }
  if (!player || !player.playerToken) return null;
  if (!safeCompareTokens(player.playerToken, playerToken)) {
    return null;
  }
  return player;
}

function addPlayer(pin, { id, nick, av = '01', playerToken, isHost = false, accountUserId = null, accountUsername = null }) {
  const room = getRawRoom(pin);
  if (!room) return { success: false, message: 'Phòng thi không tồn tại' };

  const now = Date.now();
  const nickClean = (typeof nick === 'string' ? nick.trim() : '').slice(0, 25) || 'Thí sinh';
  const nickLower = nickClean.toLowerCase();

  // 1. Reconnect case: Kiểm tra xem thí sinh đã có trong phòng chưa
  const existingById = id ? room.players.find(p => !p.isHost && p.id === id) : null;
  const existingByToken = playerToken ? room.players.find(p => !p.isHost && p.playerToken && safeCompareTokens(p.playerToken, playerToken)) : null;
  const existingByNick = room.players.find(p => !p.isHost && p.nick.toLowerCase() === nickLower);
  const existing = existingById || existingByToken || existingByNick;

  if (existing) {
    // Reconnect case: bắt buộc phải có playerToken và khớp token cũ
    if (!playerToken || !safeCompareTokens(existing.playerToken, playerToken)) {
      return { success: false, message: 'Nickname này đã có người sử dụng trong phòng!' };
    }
    // Reconnect must preserve the account bound at the original join.
    if (existing.accountUserId && accountUserId && existing.accountUserId !== accountUserId) {
      return { success: false, message: 'Player belongs to another account.' };
    }
    existing.lastUpdated = now;
    if (av !== undefined && av !== null && av !== '') existing.av = sanitizeAvatar(av);

    return {
      success: true,
      player: {
        id: existing.id,
        nick: existing.nick,
        av: existing.av,
        playerToken: existing.playerToken,
      },
      room: getRoomForClient(pin, isHost)
    };
  }

  if (room.status === 'finished' || room.isArchived || room.status === 'cancelled') {
    return { success: false, message: 'Phòng thi đã kết thúc, không thể tham gia mới.' };
  }
  if (id !== undefined && (typeof id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(id) || Object.hasOwn(Object.prototype, id))) {
    return { success: false, message: 'ID thí sinh không hợp lệ.' };
  }
  if (id && room.players.some(p => p.id === id)) {
    return { success: false, message: 'ID thí sinh đã được sử dụng.' };
  }

  // 2. Thí sinh mới: Kiểm tra xem phòng có bị khóa hoặc đầy không
  if (room.isLocked && !isHost) {
    return { success: false, locked: true, message: 'Phòng thi đang bị khóa' };
  }

  const candidates = (room.players || []).filter(p => !p.isHost);
  if (!isHost && candidates.length >= room.capacity) {
    return { success: false, full: true, message: 'Phòng đã đạt giới hạn người tham gia' };
  }

  // Thí sinh mới: sinh playerToken ngẫu nhiên
  const newToken = crypto.randomBytes(32).toString('hex');
  const newPlayer = {
    id: id || `p-${now}-${Math.random().toString(36).slice(2, 6)}`,
    playerToken: newToken,
    nick: nickClean,
    av: sanitizeAvatar(av),
    score: 0,
    currentQ: 0,
    streak: 0,
    maxStreak: 0,
    isHost: !!isHost,
    accountUserId: accountUserId || null,
    accountUsername: accountUsername || null,
    joinedAt: now,
    lastUpdated: now,
  };
  room.players.push(newPlayer);
  const snapshot = room.scoreSnapshots?.get(room.currentQ);
  if (snapshot && !snapshot.has(newPlayer.id)) snapshot.set(newPlayer.id, { score: 0, streak: 0, lastUpdated: now });

  return {
    success: true,
    player: {
      id: newPlayer.id,
      nick: newPlayer.nick,
      av: newPlayer.av,
      playerToken: newPlayer.playerToken, // Chỉ trả token bí mật này về cho đúng người vừa join
    },
    room: getRoomForClient(pin, isHost)
  };
}

function removePlayer(pin, { id, playerToken, isHost = false }) {
  const room = getRawRoom(pin);
  if (!room || !id) return { success: false, message: 'Phòng không tồn tại hoặc thiếu id' };

  // Xác thực quyền rời phòng: thí sinh chỉ được rời chính mình với token hợp lệ
  if (!isHost) {
    const verified = verifyPlayer(room, id, playerToken);
    if (!verified) {
      return { success: false, message: 'Không có quyền thao tác' };
    }
    // Khi đang trong giai đoạn đếm ngược hoặc đang diễn ra bài thi, không xóa thí sinh khỏi danh sách làm bài
    if (room.status === 'countdown' || room.status === 'started') {
      return { success: true, preserved: true };
    }
  }

  if (room.status === 'finished' || room.isArchived) return { success: true, preserved: true };

  room.players = (room.players || []).filter(p => {
    if (p.isHost) return true;
    if (id && p.id === id) return false;
    return true;
  });

  return { success: true };
}

function setRoomLock(pin, isLocked) {
  const room = getRawRoom(pin);
  if (!room) return { success: false, message: 'Phòng không tồn tại' };
  room.isLocked = Boolean(isLocked);
  return { success: true, isLocked: room.isLocked };
}

function startRoom(pin, countdownSec = 5) {
  const room = getRawRoom(pin);
  if (!room) return { success: false, message: 'Phòng không tồn tại' };
  if (!(room.players || []).some(player => !player.isHost)) {
    return { success: false, emptyRoom: true, message: 'Phòng không có thí sinh, không thể bắt đầu.' };
  }
  if (room.status !== 'waiting' && room.status !== 'countdown') {
    return { success: false, message: 'Phòng thi không ở trạng thái có thể bắt đầu' };
  }
  const sec = Math.max(1, Math.min(60, Number(countdownSec) || 5));
  captureScoreSnapshot(room, 0);
  room.status = 'countdown';
  room.countdownEnd = Date.now() + (sec * 1000);
  room.currentQ = 0;
  room.phase = 'question';
  room.phaseStartedAt = room.countdownEnd;
  room.questionStartedAt = room.countdownEnd;
  return { success: true };
}

function advanceQuestion(pin, nextQIndex, phase = 'question') {
  const room = getRawRoom(pin);
  if (!room) return { success: false, message: 'Phòng không tồn tại' };
  if (room.status === 'finished' || room.isArchived || room.status === 'cancelled') {
    return { success: false, message: 'Phòng thi đã kết thúc.' };
  }
  const validPhases = ['question', 'result'];
  const targetPhase = validPhases.includes(phase) ? phase : 'question';
  const qNum = parseStrictInt(nextQIndex);
  const totalQuestions = (room.questions || []).length;
  if (!Number.isInteger(qNum) || qNum < 0 || (totalQuestions > 0 && qNum >= totalQuestions)) {
    return { success: false, message: 'Chỉ số câu hỏi không hợp lệ' };
  }
  // Retrying an acknowledged transition must not grant another answer window.
  if (room.status === 'started' && room.currentQ === qNum && room.phase === targetPhase) {
    return { success: true };
  }
  const now = Date.now();
  if (targetPhase === 'result') {
    for (const player of room.players || []) {
      if (!Object.hasOwn(room.answers?.[qNum] || {}, player.id)) player.streak = 0;
    }
  }
  if (targetPhase === 'question') {
    captureScoreSnapshot(room, qNum);
    room.questionStartedAt = now;
  }
  room.currentQ = qNum;
  room.phase = targetPhase;
  room.phaseStartedAt = now;
  if (room.status !== 'started') room.status = 'started';
  return { success: true };
}

/**
 * Xử lý nộp câu trả lời từ thí sinh với logic Server-authoritative:
 * 1. Chống submit duplicate: một player chỉ nộp 1 lần cho 1 câu hỏi.
 * 2. Xác thực Player Authorization qua playerToken bí mật.
 * 3. Kiểm tra trạng thái phòng: status='started', phase='question', qIdx===room.currentQ.
 * 4. Không tin responseTimeMs từ client: Server tự đo đạc và clamp vào [0, timeLimit*1000].
 * 5. Validate choice: phải là số nguyên nằm trong dải [0, question.choices.length - 1].
 * 6. Tính điểm độc quyền ở backend.
 */
function submitAnswer(pin, { playerId, playerToken, qIdx, choice, choices }) {
  const room = getRawRoom(pin);
  if (!room) return { success: false, message: 'Phòng thi không tồn tại' };

  // 1. Xác thực danh tính thí sinh qua token
  const player = verifyPlayer(room, playerId, playerToken);
  if (!player) {
    return { success: false, unauthorized: true, message: 'Thí sinh không hợp lệ hoặc token không đúng!' };
  }

  const qIdxNum = parseStrictInt(qIdx);

  // 2. Chỉ mở câu hỏi khi đồng hồ server đã đến thời điểm kết thúc countdown.
  if (room.status === 'countdown') {
    if (!Number.isFinite(room.countdownEnd) || Date.now() < room.countdownEnd) {
      return { success: false, rejected: true, message: 'Phòng thi đang đếm ngược, vui lòng chờ bắt đầu!' };
    }
    room.status = 'started';
    if (!room.phaseStartedAt) room.phaseStartedAt = Date.now();
    if (!room.questionStartedAt) room.questionStartedAt = Date.now();
  }

  // Kiểm tra trạng thái phòng thi và câu hỏi
  if (room.status !== 'started') {
    return { success: false, rejected: true, message: 'Phòng thi chưa bắt đầu hoặc đã kết thúc!' };
  }

  if (room.phase !== 'question') {
    return { success: false, rejected: true, message: 'Hiện không ở giai đoạn trả lời câu hỏi!' };
  }

  if (!Number.isInteger(qIdxNum) || qIdxNum !== Number(room.currentQ)) {
    return { success: false, rejected: true, message: `Câu hỏi ${Number(qIdx) + 1} không khớp với câu đang mở (${room.currentQ + 1})!` };
  }

  const question = (room.questions && room.questions[qIdxNum]) || null;
  if (!question || !Array.isArray(question.choices)) {
    return { success: false, message: 'Dữ liệu câu hỏi không hợp lệ!' };
  }

  // 3. Validate đáp án choice / choices
  const isMulti = isMultiChoiceQuestion(question);
  let userChoices = [];
  if (Array.isArray(choices)) {
    if (choices.length === 0) {
      return { success: false, invalidChoice: true, message: 'Lựa chọn đáp án nằm ngoài phạm vi câu hỏi!' };
    }
    const parsed = choices.map(parseStrictInt);
    if (parsed.some(c => !Number.isInteger(c) || c < 0 || c >= question.choices.length)) {
      return { success: false, invalidChoice: true, message: 'Lựa chọn đáp án nằm ngoài phạm vi câu hỏi!' };
    }
    userChoices = Array.from(new Set(parsed)).sort((a, b) => a - b);
  } else {
    const choiceNum = parseStrictInt(choice);
    if (!Number.isInteger(choiceNum) || choiceNum < 0 || choiceNum >= question.choices.length) {
      return { success: false, invalidChoice: true, message: 'Lựa chọn đáp án nằm ngoài phạm vi câu hỏi!' };
    }
    userChoices = [choiceNum];
  }

  // 4. Chống nộp trùng lặp (Anti-duplicate submission)
  room.answers = room.answers || {};
  room.answers[qIdxNum] = room.answers[qIdxNum] || Object.create(null);

  if (Object.hasOwn(room.answers[qIdxNum], player.id)) {
    return { success: false, duplicate: true, message: 'Bạn đã nộp đáp án cho câu này rồi!' };
  }

  // 5. Server tự tính responseTimeMs & kiểm tra thời hạn (cho phép trễ mạng tối đa ANSWER_GRACE_MS = 2s)
  const now = Date.now();
  const startTs = room.questionStartedAt || room.phaseStartedAt || now;
  const rawElapsed = now - startTs;
  const timeLimitMs = (question.timeLimit || 15) * 1000;
  if (rawElapsed > timeLimitMs + ANSWER_GRACE_MS) {
    return { success: false, rejected: true, timedOut: true, message: 'Đã hết thời gian trả lời câu hỏi!' };
  }
  const serverResponseTimeMs = Math.max(0, Math.min(rawElapsed, timeLimitMs));

  captureScoreSnapshot(room, room.currentQ);

  // 6. Chấm điểm server-authoritative (All-or-Nothing cho câu nhiều đáp án)
  const correctChoices = getCorrectChoices(question);
  let isCorrect = false;
  if (isMulti) {
    isCorrect = correctChoices.length > 0 &&
      userChoices.length === correctChoices.length &&
      userChoices.every((val, i) => val === correctChoices[i]);
  } else {
    isCorrect = correctChoices.length > 0 ? (correctChoices[0] === userChoices[0]) : false;
  }

  let scoreAwarded = 0;
  const previousAnswer = room.answers[qIdxNum - 1]?.[player.id];
  const streakBefore = qIdxNum > 0 && previousAnswer?.isCorrect ? (previousAnswer.streakAfter || 0) : 0;
  let streakAfter = 0;

  if (isCorrect) {
    streakAfter = streakBefore + 1;
    player.streak = streakAfter;
    if (streakAfter > (player.maxStreak || 0)) {
      player.maxStreak = streakAfter;
    }

    const basePoints = question.points || 100;
    const timeElapsedSec = serverResponseTimeMs / 1000;
    const timeLimitSec = question.timeLimit || 15;
    const speedFactor = Math.max(0.5, 1 - (timeElapsedSec / (timeLimitSec * 2)));
    const streakBonus = Math.min(50, (streakAfter - 1) * 10);
    scoreAwarded = Math.round((basePoints * speedFactor) + streakBonus);

    player.score = (player.score || 0) + scoreAwarded;
  } else {
    player.streak = 0;
    streakAfter = 0;
    scoreAwarded = 0;
  }

  player.currentQ = qIdxNum;
  player.lastUpdated = now;

  const primaryChoice = userChoices[0] ?? -1;
  const record = {
    playerId: player.id,
    nick: player.nick,
    choice: primaryChoice,
    ...(isMulti ? { choices: userChoices } : {}),
    isCorrect,
    scoreAwarded,
    totalScoreAfter: Number(player.score) || 0,
    responseTimeMs: serverResponseTimeMs,
    streakBefore,
    streakAfter,
    answeredAt: now,
  };

  room.answers[qIdxNum][player.id] = record;

  return {
    success: true,
    qIdx: qIdxNum,
    choice: primaryChoice,
    ...(isMulti ? { choices: userChoices } : {}),
    answerAccepted: true,
  };
}

/**
 * Cập nhật Metadata hiển thị (Avatar, UI State).
 * TUYỆT ĐỐI KHÔNG NHẬN `score`, `streak` TỪ CLIENT!
 */
function updatePlayerMetadata(pin, { playerId, playerToken, av }) {
  const room = getRawRoom(pin);
  if (!room) return { success: false, message: 'Phòng không tồn tại' };

  const player = verifyPlayer(room, playerId, playerToken);
  if (!player) {
    return { success: false, unauthorized: true, message: 'Không thể xác thực thí sinh' };
  }

  if (av !== undefined && av !== null && av !== '') player.av = sanitizeAvatar(av);
  player.lastUpdated = Date.now();

  return {
    success: true,
    player: {
      id: player.id,
      nick: player.nick,
      av: sanitizeAvatar(player.av),
      ...(room.phase !== 'question' || room.status === 'finished' ? { score: player.score } : {}),
    },
    leaderboard: getLeaderboard(pin)
  };
}

function getLeaderboard(pin, isHost = false) {
  const room = getRawRoom(pin);
  if (!room) return [];

  return (room.players || [])
    .filter(p => !p.isHost)
    .map(p => ({
      id: p.id,
      nick: p.nick,
      av: sanitizeAvatar(p.av),
      score: visiblePlayerScore(room, p, isHost).score,
      currentQ: Number(p.currentQ) || 0,
      streak: visiblePlayerScore(room, p, isHost).streak,
      lastUpdated: visiblePlayerScore(room, p, isHost).lastUpdated,
    }))
    .sort((a, b) => (b.score - a.score) || (a.lastUpdated - b.lastUpdated));
}

function calculateExamStats(room) {
  const candidates = (room.players || []).filter(p => !p.isHost);
  const totalQuestions = (room.questions || []).length;
  const maxPossibleScore = totalQuestions * 100;
  const scores = candidates.map(c => Number(c.score) || 0);
  const avgScore = candidates.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / candidates.length) : 0;
  const maxScore = candidates.length > 0 ? Math.max(...scores) : 0;
  const topCandidate = candidates.find(c => (Number(c.score) || 0) === maxScore);

  const questionsStats = (room.questions || []).map((q, qIdx) => {
    const answersForQ = (room.answers && room.answers[qIdx]) || {};
    const countedIds = new Set();
    let correctCount = 0;
    Object.values(answersForQ).forEach(ans => {
      const idKey = ans.playerId;
      if (idKey && !countedIds.has(idKey)) {
        countedIds.add(idKey);
        if (ans.isCorrect) correctCount++;
      }
    });
    const totalCount = candidates.length;
    const ratioPct = totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0;
    const correctList = getCorrectChoices(q);
    const isMulti = isMultiChoiceQuestion(q);
    const correctText = correctList
      .map(idx => (q.choices && q.choices[idx] !== undefined) ? q.choices[idx] : '')
      .filter(Boolean)
      .join(', ');
    return {
      qIdx: qIdx + 1,
      text: q.text || ('Câu ' + (qIdx + 1)),
      correctIndex: correctList[0] ?? q.correct,
      ...(isMulti ? { correctIndices: correctList, isMultiple: true } : {}),
      correctText,
      correctCount,
      totalCount,
      ratioPct,
    };
  });

  const candidatesMatrix = candidates.map(c => {
    const answersMap = [];
    let correctCount = 0;
    for (let qIdx = 0; qIdx < totalQuestions; qIdx++) {
      const ans = room.answers && room.answers[qIdx] && room.answers[qIdx][c.id];
      const isCorrect = ans ? !!ans.isCorrect : false;
      if (isCorrect) correctCount++;
      answersMap.push(isCorrect);
    }
    const ratioPct = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;
    return {
      id: c.id,
      nick: c.nick,
      av: sanitizeAvatar(c.av),
      score: Number(c.score) || 0,
      answersMap,
      correctCount,
      totalQuestions,
      ratioPct,
    };
  });

  candidatesMatrix.sort((a, b) => b.score - a.score);

  return {
    totalCandidates: candidates.length,
    capacity: Number(room.capacity) || 40,
    avgScore,
    maxScore,
    maxPossibleScore,
    topCandidateNick: topCandidate ? topCandidate.nick : '',
    questionsStats,
    candidatesMatrix,
  };
}

/**
 * Kết thúc phòng thi và lưu trữ dài hạn vào PostgreSQL
 */
async function finishAndArchiveRoom(pin) {
  const room = getRawRoom(pin);
  if (!room) return null;

  room.status = 'finished';
  room.finishedAt = room.finishedAt || Date.now();
  if (!room.sessionId) room.sessionId = crypto.randomUUID();
  room.finalStats = room.finalStats || calculateExamStats(room);
  const stats = room.finalStats;
  room.finalHistories = room.finalHistories || new Map((room.players || []).filter(p => !p.isHost).map(p => [p.id, getPlayerHistory(room, p, room.finishedAt)]));

  // Chỉ lưu trữ vào database 1 lần duy nhất, tránh duplicate game session
  if (room.isArchived) {
    return { room, stats };
  }
  if (room.archivePromise) return room.archivePromise;

  const now = room.finishedAt;
  let sessionId = room.sessionId;
  if (!sessionId) {
    console.warn(`⚠️ [Room ${room.pin}] Legacy room missing sessionId, falling back to generated id.`);
    sessionId = crypto.randomUUID();
    room.sessionId = sessionId;
  }

  const sessionRecord = {
    id: sessionId,
    pin: room.pin,
    quizId: room.examId,
    roomTitle: room.title,
    capacity: room.capacity,
    createdAt: room.createdAt,
    finishedAt: now,
    formattedTime: new Date(now).toLocaleString('vi-VN'),
    stats: stats,
    resultClaims: (room.players || []).filter(p => !p.isHost).map(player => ({
      playerId: player.id,
      accountUserId: player.accountUserId || null,
      tokenHash: crypto.createHash('sha256').update(player.playerToken).digest('hex'),
      record: getPlayerHistory(room, player, now),
    })),
  };

  room.archivePromise = (async () => {
    await db.saveHostedGameSession(room.hostUsername, sessionRecord);
    room.isArchived = true;
    return { room, stats };
  })();
  try {
    return await room.archivePromise;
  } finally {
    delete room.archivePromise;
  }

}

function getPlayerHistory(room, player, finishedAt = room.finishedAt || Date.now()) {
  if (room.finalHistories?.has(player.id)) return JSON.parse(JSON.stringify(room.finalHistories.get(player.id)));
  const candidates = room.players.filter(p => !p.isHost).sort((a, b) => (b.score || 0) - (a.score || 0));
  const details = room.questions.map((q, i) => {
    const ans = Object.hasOwn(room.answers?.[i] || {}, player.id) ? room.answers[i][player.id] : null;
    const correctChoices = getCorrectChoices(q);
    const userChoices = ans ? (ans.choices || [ans.choice]) : [];
    return {
      questionIndex: i, questionType: isMultiChoiceQuestion(q) ? 'multiple' : 'single',
      questionText: q.text || '', choices: q.choices || [], correctChoice: correctChoices[0] ?? -1,
      correctChoices, questionVersionId: q.versionId || null, userChoice: ans?.choice ?? -1,
      userChoices, isCorrect: !!ans?.isCorrect, earned: ans?.scoreAwarded || 0,
      scoreAwarded: ans?.scoreAwarded || 0, responseTimeMs: ans?.responseTimeMs || 0,
      streakBefore: ans?.streakBefore || 0, streakAfter: ans?.streakAfter || 0,
    };
  });
  const correctCount = details.filter(a => a.isCorrect).length;
  const ratioPct = details.length ? Math.round(correctCount / details.length * 100) : 0;
  const rawAttemptId = `attempt-${room.sessionId}-${player.id}`;
  const attemptId = rawAttemptId.length <= 100 ? rawAttemptId
    : 'attempt-' + crypto.createHash('sha256').update(JSON.stringify([room.sessionId, player.id])).digest('hex');
  return {
    id: attemptId, gameSessionId: room.sessionId,
    username: player.accountUsername || 'guest', accountUserId: player.accountUserId || null,
    quizId: room.examId || null, pin: room.pin, roomTitle: room.title, examTitle: room.title,
    score: Number(player.score) || 0, maxScore: room.questions.reduce((sum, q) => sum + (q.points || 100), 0),
    correctCount, wrongCount: details.length - correctCount, totalQuestions: details.length,
    ratioPct, accuracyPct: ratioPct, rank: candidates.findIndex(p => p.id === player.id) + 1,
    totalPlayers: candidates.length, finishedAt, formattedTime: new Date(finishedAt).toLocaleString('vi-VN'),
    details, answersDetail: details,
  };
}

function deleteRoom(pin) {
  return activeRooms.delete(pin);
}

function countActiveRoomsByHost(hostUsername) {
  cleanupExpiredRooms();
  const target = String(hostUsername || 'admin').toLowerCase();
  let count = 0;
  for (const room of activeRooms.values()) {
    if (room.hostUsername === target && room.status !== 'finished' && room.status !== 'cancelled') {
      count++;
    }
  }
  return count;
}

module.exports = {
  getPlayerHistory,
  MAX_ROOMS_PER_HOST,
  ANSWER_GRACE_MS,
  getCorrectChoices,
  isMultiChoiceQuestion,
  createRoom,
  getRawRoom,
  getRoomForClient,
  countActiveRoomsByHost,
  sanitizePlayer,
  verifyPlayer,
  addPlayer,
  removePlayer,
  setRoomLock,
  startRoom,
  advanceQuestion,
  submitAnswer,
  updatePlayerMetadata,
  updatePlayerScore: updatePlayerMetadata, // Alias backwards-compatible
  getLeaderboard,
  calculateExamStats,
  finishAndArchiveRoom,
  deleteRoom,
};
