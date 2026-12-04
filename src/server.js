try { require('dotenv').config(); } catch (e) {}
const http = require('http');
const fs   = require('fs');
const path = require('path');
const os   = require('os');
const auth = require('./auth.js');
const db   = require('./db/index.js');
const { runMigration } = require('./db/migrate.js');
const roomsManager = require('./rooms/manager.js');
const aiService = require('./ai/gemini.js');

const ROOT = path.resolve(__dirname, '..');
const STATIC_DIR = path.join(ROOT, 'public');
const PORT = process.env.PORT || 3000;
const DEFAULT_APP_URL = 'https://miniquizn12web.ai.studio';

// Lấy địa chỉ IP mạng nội bộ (LAN) của máy chủ - ưu tiên card Wi-Fi thật, bỏ qua card VPN ảo
function getServerLanIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  
  for (const [name, list] of Object.entries(nets)) {
    const lowerName = name.toLowerCase();
    if (lowerName.includes('virtual') || lowerName.includes('vpn') || lowerName.includes('wireguard') || lowerName.includes('vethernet') || lowerName.includes('radmin') || lowerName.includes('hamachi')) {
      continue;
    }
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        if (net.address.startsWith('192.168.56.')) continue;
        if (lowerName.includes('wi-fi') || lowerName.includes('wifi') || lowerName.includes('wlan') || lowerName.includes('wireless')) {
          return net.address;
        }
        candidates.push({ name, ip: net.address });
      }
    }
  }

  const homeNet = candidates.find(c => c.ip.startsWith('192.168.'));
  if (homeNet) return homeNet.ip;
  if (candidates.length > 0) return candidates[0].ip;
  return '127.0.0.1';
}

function sortExamsByCode(exams) {
  return (exams || []).slice().sort((a, b) => {
    const codeA = String(a.code || '').trim();
    const codeB = String(b.code || '').trim();
    return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function canonicalizeQuestion(q) {
  if (!q || typeof q !== 'object') return '';
  const text = String(q.text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const rawChoices = Array.isArray(q.choices) ? q.choices : [];
  const choices = rawChoices.map(c => String(c || '').trim().toLowerCase().replace(/\s+/g, ' '));
  const correctList = Array.isArray(q.correctChoices) && q.correctChoices.length > 0
    ? [...q.correctChoices].sort((a, b) => a - b)
    : (typeof q.correct === 'number' ? [q.correct] : []);
  const correctText = correctList.map(i => choices[i] || '').sort().join('|');
  const sortedChoices = [...choices].sort().join('|');
  return `q:${text}#c:${correctText}#ch:${sortedChoices}`;
}

function getCanonicalExamString(exam) {
  if (!exam || typeof exam !== 'object') return '';
  const title = String(exam.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const rawQuestions = Array.isArray(exam.questions) ? exam.questions : [];
  const canonicalQuestions = rawQuestions.map(canonicalizeQuestion).sort();
  return `title:${title}\nquestions:\n${canonicalQuestions.join('\n')}`;
}

function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const v0 = new Int32Array(b.length + 1);
  const v1 = new Int32Array(b.length + 1);
  for (let i = 0; i <= b.length; i++) v0[i] = i;
  for (let i = 0; i < a.length; i++) {
    v1[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const cost = (a[i] === b[j]) ? 0 : 1;
      v1[j + 1] = Math.min(v1[j] + 1, v0[j + 1] + 1, v0[j] + cost);
    }
    for (let j = 0; j <= b.length; j++) v0[j] = v1[j];
  }
  return v0[b.length];
}

const MIN_COPY_DIFF_PERCENT = 10;

function calculateExamDiffPercent(parentExam, currentExam) {
  const s1 = getCanonicalExamString(parentExam);
  const s2 = getCanonicalExamString(currentExam);
  if (s1 === s2) return 0;
  const dist = levenshteinDistance(s1, s2);
  const maxLen = Math.max(s1.length, s2.length);
  return maxLen > 0 ? (dist / maxLen) * 100 : 0;
}

// MIME types cho static files
const MIME = {
  '.html': 'text/html;charset=utf-8',
  '.css':  'text/css;charset=utf-8',
  '.js':   'application/javascript;charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.svg':  'image/svg+xml',
  '.json': 'application/json;charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls':  'application/vnd.ms-excel',
  '.csv':  'text/csv;charset=utf-8',
  '.txt':  'text/plain;charset=utf-8',
};

// Đọc JSON body từ request (giới hạn 2MB UTF-8 bytes, phân biệt 400 / 413 rõ ràng)
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', chunk => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > 2e6) { // 2MB limit
        settled = true;
        if (typeof req.pause === 'function') req.pause();
        const err = new Error('Payload too large');
        err.status = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : '';
        const parsed = raw ? JSON.parse(raw) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const typeErr = new Error('Dữ liệu JSON phải là một đối tượng hợp lệ.');
          typeErr.status = 400;
          typeErr.code = 'INVALID_JSON';
          reject(typeErr);
          return;
        }
        resolve(parsed);
      } catch (_err) {
        const parseErr = new Error('Dữ liệu JSON không hợp lệ.');
        parseErr.status = 400;
        parseErr.code = 'INVALID_JSON';
        reject(parseErr);
      }
    });
    req.on('aborted', () => {
      const abortErr = new Error('Kết nối gửi dữ liệu bị ngắt giữa chừng.');
      abortErr.status = 400;
      abortErr.code = 'REQUEST_ABORTED';
      fail(abortErr);
    });
    req.on('close', () => {
      if (!settled && !req.complete) {
        const closeErr = new Error('Kết nối đã đóng trước khi truyền xong dữ liệu.');
        closeErr.status = 400;
        closeErr.code = 'REQUEST_ABORTED';
        fail(closeErr);
      }
    });
    req.on('error', err => fail(err));
  });
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const parts = forwarded.split(',');
    if (parts.length > 0) {
      const first = parts[0].trim();
      if (first) return first;
    }
  }
  const realIp = req.headers['x-real-ip'];
  if (realIp && typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

function getRequestProto(req) {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (forwardedProto && typeof forwardedProto === 'string') {
    const candidate = forwardedProto.split(',')[0].trim().toLowerCase();
    if (candidate === 'https' || candidate === 'http') return candidate;
  }
  return 'http';
}

function getRequestHost(req) {
  const rawHost = req.headers['x-forwarded-host'] || req.headers.host || '';
  const candidate = String(rawHost).split(',')[0].trim();
  if (candidate && /^[a-zA-Z0-9.\-:[\]]+$/.test(candidate)) {
    try {
      const check = new URL(`http://${candidate}`);
      if (check.host === candidate.toLowerCase() || check.hostname) return candidate;
    } catch (_) {}
  }
  return `localhost:${PORT}`;
}

// Lấy user đang đăng nhập từ token header hoặc cookie session; null nếu không hợp lệ
function getSessionUser(req) {
  let token = null;
  const authHeader = req.headers['authorization'];
  if (authHeader && typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    token = authHeader.slice(7).trim();
  }
  if (!token && req.headers['x-session-token']) {
    token = String(req.headers['x-session-token']).trim();
  }
  if (!token) {
    const cookies = auth.parseCookies(req.headers.cookie);
    token = cookies[auth.SESSION_COOKIE];
  }
  if (!token) return null;
  const session = auth.getSession(token);
  if (!session) return null;

  const user = auth.findUserByUsernameSync(session.username);
  const role = user?.role || 'teacher';

  return {
    username: session.username,
    token,
    userId: user?.id || null,
    role
  };
}

function isAdmin(sessionUser) {
  return !!sessionUser && sessionUser.role === 'admin';
}

function isRoomHost(sessionUser, room) {
  return !!sessionUser && !!room && (
    (sessionUser.username && room.hostUsername && sessionUser.username.toLowerCase() === room.hostUsername.toLowerCase()) ||
    isAdmin(sessionUser)
  );
}

function getAllowedOrigins() {
  const lanIp = getServerLanIp();
  return new Set(
    [
      process.env.APP_URL,
      DEFAULT_APP_URL,
      'https://mini-quiz-classroom-n12.ai.studio',
      ...(process.env.CORS_ORIGINS || '')
        .split(',')
        .map(x => x.trim())
        .filter(Boolean),
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      `http://localhost:${PORT}`,
      `http://127.0.0.1:${PORT}`,
      lanIp ? `http://${lanIp}:${PORT}` : null,
      lanIp ? `http://${lanIp}:3000` : null,
    ].filter(Boolean)
  );
}

function isOriginAllowed(origin, reqProto, reqHost) {
  if (!origin) return false;
  try {
    const currentHostOrigin = `${reqProto}://${reqHost}`;
    if (origin === currentHostOrigin) return true;

    const allowedOrigins = getAllowedOrigins();
    if (allowedOrigins.has(origin)) return true;

    const url = new URL(origin);
    const hostname = url.hostname.toLowerCase();
    if (hostname.endsWith('.ai.studio') || hostname.endsWith('.run.app')) {
      return true;
    }
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return true;
    }
  } catch (e) {}
  return false;
}

function sendJSON(res, status, obj, extraHeaders) {
  res.writeHead(status, { 'Content-Type': 'application/json;charset=utf-8', ...(extraHeaders || {}) });
  res.end(JSON.stringify(obj));
}

function sendRequestError(res, err) {
  if (!res || res.writableEnded || res.destroyed) return;
  const isUriErr = err instanceof URIError;
  const status = isUriErr
    ? 400
    : ((err && (err.status === 400 || err.status === 403 || err.status === 408 || err.status === 413)) ? err.status : 500);
  const headers = status === 413 ? { Connection: 'close' } : undefined;
  const message = isUriErr ? 'Đường dẫn URL không hợp lệ.' : (err?.message || 'Lỗi máy chủ nội bộ.');
  if (!res.headersSent) {
    sendJSON(res, status, { success: false, message }, headers);
    if (status === 413 && res.socket && !res.socket.destroyed) {
      res.once('finish', () => { try { res.socket.destroy(); } catch {} });
    }
  } else {
    try { res.end(); } catch {}
  }
}

const hostRoomCreateLocks = new Map();
function withHostRoomCreateLock(hostUsername, fn) {
  const key = String(hostUsername || 'admin').toLowerCase();
  const prev = hostRoomCreateLocks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  hostRoomCreateLocks.set(key, tail);
  tail.then(() => {
    if (hostRoomCreateLocks.get(key) === tail) {
      hostRoomCreateLocks.delete(key);
    }
  });
  return run;
}

async function handleHttpRequest(req, res) {
  const proto = getRequestProto(req);
  const host = getRequestHost(req);
  const isSecure = proto === 'https';
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, `${proto}://${host}`);
  } catch (_urlErr) {
    sendJSON(res, 400, { success: false, message: 'Đường dẫn URL không hợp lệ.' });
    return;
  }
  const pathname = parsedUrl.pathname;
  const method = req.method.toUpperCase();

  // CORS Handling: Whitelist nghiêm ngặt từ ENV & Domain của App - KHÔNG reflect mọi origin!
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Vary', 'Origin');
    if (isOriginAllowed(origin, proto, host)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Session-Token, X-Player-Token');
    } else if (['OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Origin không nằm trong CORS whitelist.' }));
      return;
    }
  }

  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // ══════════════════════════════════════════════════════════
  // AUTH ENDPOINTS
  // ══════════════════════════════════════════════════════════

  // [GET] /api/auth/check-username
  if (method === 'GET' && pathname === '/api/auth/check-username') {
    const u = (parsedUrl.searchParams.get('u') || '').trim();
    if (!u) {
      sendJSON(res, 400, { exists: false, valid: false, message: 'Tài khoản không được rỗng.' });
      return;
    }
    const err = auth.validateUsername(u);
    if (err) {
      sendJSON(res, 200, { exists: false, valid: false, message: err });
      return;
    }
    let exists = !!(await auth.findUserByUsername(u));
    sendJSON(res, 200, {
      exists,
      valid: !exists,
      message: exists ? 'Tài khoản này đã được sử dụng!' : 'Tài khoản hợp lệ và có thể đăng ký.'
    });
    return;
  }

  // [POST] /api/auth/register
  if (method === 'POST' && pathname === '/api/auth/register') {
    try {
      const ip = getClientIp(req);
      const limit = auth.checkRegisterLimit(ip);
      if (!limit.allowed) {
        const waitMin = Math.ceil((limit.retryAt - Date.now()) / 60000);
        sendJSON(res, 429, { success: false, message: `Đã đăng ký quá nhiều lần từ mạng này. Vui lòng thử lại sau khoảng ${waitMin} phút.` });
        return;
      }

      const body = await readJsonBody(req);
      const { username, displayName, password, confirmPassword } = body;

      const usernameErr = auth.validateUsername(username);
      if (usernameErr) { sendJSON(res, 400, { success: false, message: usernameErr }); return; }
      const nameErr = auth.validateDisplayName(displayName);
      if (nameErr) { sendJSON(res, 400, { success: false, message: nameErr }); return; }
      const passErr = auth.validatePassword(password);
      if (passErr) { sendJSON(res, 400, { success: false, message: passErr }); return; }
      if (password !== confirmPassword) {
        sendJSON(res, 400, { success: false, message: 'Xác nhận mật khẩu không khớp.' });
        return;
      }
      const existing = await auth.findUserByUsername(username);
      if (existing) {
        sendJSON(res, 409, { success: false, message: 'Tài khoản đã tồn tại. Vui lòng chuyển sang tab Đăng nhập.' });
        return;
      }

      try {
        await auth.createUser({ username, displayName, password });
      } catch (createErr) {
        if (createErr.message && (createErr.message.includes('unique constraint') || createErr.message.includes('duplicate key'))) {
          sendJSON(res, 409, { success: false, message: 'Tài khoản này đã tồn tại. Vui lòng chuyển sang tab Đăng nhập!' });
          return;
        }
        throw createErr;
      }

      auth.recordRegister(ip);
      const token = typeof auth.createSessionPersisted === 'function'
        ? await auth.createSessionPersisted(username)
        : auth.createSession(username);
      sendJSON(res, 200, {
        success: true,
        token,
        username,
        displayName: displayName.trim(),
        user: {
          username,
          displayName: displayName.trim(),
          role: 'teacher',
        }
      }, { 'Set-Cookie': auth.sessionCookieHeader(token, isSecure) });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // [POST] /api/auth/login
  if (method === 'POST' && pathname === '/api/auth/login') {
    try {
      const ip = getClientIp(req);
      const lock = auth.checkLoginLock(ip);
      if (lock.locked) {
        sendJSON(res, 429, {
          success: false,
          code: 'LOGIN_LOCKED',
          message: `Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ${lock.waitSeconds} giây.`
        });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (parseErr) {
        if (parseErr.status !== 400) {
          sendRequestError(res, parseErr);
          return;
        }
        sendJSON(res, 400, {
          success: false,
          code: 'INVALID_JSON',
          message: 'Dữ liệu yêu cầu không đúng định dạng JSON.'
        });
        return;
      }

      const username = body && typeof body.username === 'string' ? body.username.trim() : '';
      const password = body && typeof body.password === 'string' ? body.password : '';
      if (!username || !password) {
        sendJSON(res, 400, {
          success: false,
          code: 'MISSING_CREDENTIALS',
          message: !username ? 'Vui lòng nhập tài khoản.' : 'Vui lòng nhập mật khẩu.'
        });
        return;
      }

      const user = await auth.findUserByUsername(username);
      if (!user) {
        const fail = auth.recordLoginFailure(ip);
        sendJSON(res, 401, {
          success: false,
          code: 'INVALID_CREDENTIALS',
          message: fail.warning || 'Tài khoản hoặc mật khẩu không chính xác.'
        });
        return;
      }

      const ok = typeof auth.verifyPasswordAsync === 'function'
        ? await auth.verifyPasswordAsync(password, user.salt, user.passwordHash)
        : auth.verifyPassword(password, user.salt, user.passwordHash);
      if (!ok) {
        const fail = auth.recordLoginFailure(ip);
        sendJSON(res, 401, {
          success: false,
          code: 'INVALID_CREDENTIALS',
          message: fail.warning || 'Tài khoản hoặc mật khẩu không chính xác.'
        });
        return;
      }

      auth.recordLoginSuccess(ip);
      const token = typeof auth.createSessionPersisted === 'function'
        ? await auth.createSessionPersisted(user.username)
        : auth.createSession(user.username);
      sendJSON(res, 200, {
        success: true,
        token,
        username: user.username,
        displayName: user.displayName,
        user: {
          username: user.username,
          displayName: user.displayName,
          role: user.role || 'teacher',
          avatar: user.avatar || '01',
        }
      }, { 'Set-Cookie': auth.sessionCookieHeader(token, isSecure) });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // [POST] /api/auth/logout
  if (method === 'POST' && pathname === '/api/auth/logout') {
    const sessionUser = getSessionUser(req);
    if (sessionUser && sessionUser.token) {
      auth.deleteSession(sessionUser.token);
    }
    sendJSON(res, 200, { success: true }, { 'Set-Cookie': auth.clearSessionCookieHeader(isSecure) });
    return;
  }

  // [GET] /api/auth/me
  if (method === 'GET' && pathname === '/api/auth/me') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { authenticated: false, success: false, user: null });
      return;
    }
    const user = await auth.findUserByUsername(sessionUser.username);
    if (!user) {
      auth.deleteSession(sessionUser.token);
      sendJSON(res, 401, { authenticated: false, success: false, user: null }, { 'Set-Cookie': auth.clearSessionCookieHeader(isSecure) });
      return;
    }
    const nameCooldown = auth.cooldownInfo(user.lastNameChangeAt, auth.NAME_CHANGE_COOLDOWN_MS);
    const passCooldown = auth.cooldownInfo(user.lastPasswordChangeAt, auth.PASSWORD_CHANGE_COOLDOWN_MS);
    sendJSON(res, 200, {
      authenticated: true,
      success: true,
      token: sessionUser.token,
      username: user.username,
      displayName: user.displayName,
      createdAt: user.createdAt,
      avatar: user.avatar || '01',
      role: user.role || 'teacher',
      nameCooldown,
      passCooldown,
      user: {
        username: user.username,
        displayName: user.displayName,
        createdAt: user.createdAt,
        avatar: user.avatar || '01',
        role: user.role || 'teacher',
        nameCooldown,
        passCooldown,
      }
    });
    return;
  }

  // [POST] /api/auth/change-profile
  if (method === 'POST' && pathname === '/api/auth/change-profile') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập.' });
      return;
    }
    const user = await auth.findUserByUsername(sessionUser.username);
    if (!user) {
      sendJSON(res, 401, { success: false, message: 'Tài khoản không tồn tại.' });
      return;
    }

    try {
      const body = await readJsonBody(req);
      const { newDisplayName, currentPassword, newPassword, confirmNewPassword } = body;
      const patch = {};
      const now = Date.now();

      if (newDisplayName !== undefined && newDisplayName !== null && newDisplayName !== '') {
        if (typeof newDisplayName !== 'string') {
          sendJSON(res, 400, { success: false, message: auth.validateDisplayName('') });
          return;
        }
        if (newDisplayName.trim() !== user.displayName) {
          const nameErr = auth.validateDisplayName(newDisplayName);
          if (nameErr) { sendJSON(res, 400, { success: false, message: nameErr }); return; }
          const nameCd = auth.cooldownInfo(user.lastNameChangeAt, auth.NAME_CHANGE_COOLDOWN_MS);
          if (!nameCd.allowed) {
            const daysLeft = Math.ceil((nameCd.nextAllowedAt - now) / (24 * 60 * 60 * 1000));
            sendJSON(res, 429, { success: false, message: `Bạn chỉ có thể đổi tên hiển thị 1 lần mỗi 7 ngày. Vui lòng quay lại sau ${daysLeft} ngày.` });
            return;
          }
          patch.displayName = newDisplayName.trim();
          patch.lastNameChangeAt = now;
        }
      }

      if (newPassword !== undefined && newPassword !== null && newPassword !== '') {
        if (typeof newPassword !== 'string') {
          sendJSON(res, 400, { success: false, message: auth.validatePassword('') });
          return;
        }
        if (!currentPassword || typeof currentPassword !== 'string') {
          sendJSON(res, 400, { success: false, message: 'Vui lòng nhập mật khẩu hiện tại để đổi mật khẩu.' });
          return;
        }
        const currentOk = typeof auth.verifyPasswordAsync === 'function'
          ? await auth.verifyPasswordAsync(currentPassword, user.salt, user.passwordHash)
          : auth.verifyPassword(currentPassword, user.salt, user.passwordHash);
        if (!currentOk) {
          sendJSON(res, 400, { success: false, message: 'Mật khẩu hiện tại không chính xác.' });
          return;
        }
        const passErr = auth.validatePassword(newPassword);
        if (passErr) { sendJSON(res, 400, { success: false, message: passErr }); return; }
        if (newPassword !== confirmNewPassword) {
          sendJSON(res, 400, { success: false, message: 'Xác nhận mật khẩu mới không khớp.' });
          return;
        }
        const passCd = auth.cooldownInfo(user.lastPasswordChangeAt, auth.PASSWORD_CHANGE_COOLDOWN_MS);
        if (!passCd.allowed) {
          const daysLeft = Math.ceil((passCd.nextAllowedAt - now) / (24 * 60 * 60 * 1000));
          sendJSON(res, 429, { success: false, message: `Bạn chỉ có thể đổi mật khẩu 1 lần mỗi 7 ngày. Vui lòng quay lại sau ${daysLeft} ngày.` });
          return;
        }
        const { salt, hash } = typeof auth.hashPasswordAsync === 'function'
          ? await auth.hashPasswordAsync(newPassword)
          : auth.hashPassword(newPassword);
        patch.salt = salt;
        patch.passwordHash = hash;
        patch.lastPasswordChangeAt = now;
      }

      if (Object.keys(patch).length === 0) {
        sendJSON(res, 200, { success: true, message: 'Không có thay đổi nào.' });
        return;
      }

      const updated = await auth.updateUser(user.username, patch);
      if (patch.passwordHash) {
        auth.deleteOtherSessions(user.username, sessionUser.token);
      }

      sendJSON(res, 200, {
        success: true,
        displayName: updated.displayName,
        nameCooldown: auth.cooldownInfo(updated.lastNameChangeAt, auth.NAME_CHANGE_COOLDOWN_MS),
        passCooldown: auth.cooldownInfo(updated.lastPasswordChangeAt, auth.PASSWORD_CHANGE_COOLDOWN_MS),
        message: 'Cập nhật thông tin thành công!'
      });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // ══════════════════════════════════════════════════════════
  // USER HISTORY ENDPOINTS (attempts & attempt_answers)
  // ══════════════════════════════════════════════════════════

  // [GET] /api/history - Lấy danh sách lịch sử thi của user (Bắt buộc authenticated session)
  if (method === 'GET' && pathname === '/api/history') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Vui lòng đăng nhập để xem lịch sử làm bài.' });
      return;
    }
    try {
      const history = await db.getUserAttempts(sessionUser.username);
      sendJSON(res, 200, { success: true, history });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // [POST] /api/history - Ghi lại kết quả bài thi sau khi hoàn thành (Server-Authoritative Only)
  if (method === 'POST' && pathname === '/api/history') {
    try {
      const body = await readJsonBody(req);
      const sessionUser = getSessionUser(req);
      // BẢO MẬT: Guest không được phép khai username của account khác!
      const username = sessionUser ? sessionUser.username : 'guest';
      const pin = body.pin || '';

      let authoritativeRecord = null;

      // 1. Multiplayer: Tạo history từ server room state nếu phòng tồn tại
      const rawRoom = pin ? roomsManager.getRawRoom(pin) : null;
      if (rawRoom) {
        const playerId = body.playerId || body.id;
        const playerToken = body.playerToken || req.headers['x-player-token'];
        let player = null;

        // A. Ưu tiên: Xác thực qua playerId + playerToken bí mật
        if (playerId && playerToken) {
          player = roomsManager.verifyPlayer(rawRoom, playerId, playerToken);
        }

        // B. Nếu là logged-in user và không có token: CHỈ match qua account binding do server gán lúc join
        if (!playerToken && sessionUser) {
          player = (rawRoom.players || []).find(p =>
            (p.accountUserId && sessionUser.userId && p.accountUserId === sessionUser.userId) ||
            (p.accountUsername && sessionUser.username && p.accountUsername.toLowerCase() === sessionUser.username.toLowerCase())
          );
        }

        // Tuyệt đối KHÔNG fallback theo p.nick! Nếu không xác minh được danh tính -> Từ chối!
        if (!player) {
          sendJSON(res, 403, {
            success: false,
            message: 'Không thể xác minh danh tính người chơi trong phòng thi.'
          });
          return;
        }

        if (rawRoom.status !== 'finished') {
          if (rawRoom.currentQ >= (rawRoom.questions || []).length - 1 || rawRoom.phase === 'result') {
            await roomsManager.finishAndArchiveRoom(pin);
          } else {
            sendJSON(res, 409, { success: false, message: 'Phòng thi chưa kết thúc.' });
            return;
          }
        }
        await roomsManager.finishAndArchiveRoom(pin);

        if (sessionUser) {
          player.accountUsername = sessionUser.username;
          player.accountUserId = sessionUser.userId || player.accountUserId;
        }

        const candidatePlayers = (rawRoom.players || []).filter(p => !p.isHost).sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
        const playerRankIndex = candidatePlayers.findIndex(p => p.id === player.id);
        const rank = playerRankIndex >= 0 ? playerRankIndex + 1 : (Number(body.rank) || 1);
        const totalPlayers = Math.max(candidatePlayers.length, Number(body.totalPlayers) || 1);

        const questions = rawRoom.questions || [];
        let serverScore = Number(player.score) || 0;
        let correctCount = 0;
        const answersDetail = [];

        for (let qIdx = 0; qIdx < questions.length; qIdx++) {
          const q = questions[qIdx];
          const ansRecord = rawRoom.answers && rawRoom.answers[qIdx] && rawRoom.answers[qIdx][player.id];
          const isCorrect = ansRecord ? !!ansRecord.isCorrect : false;
          if (isCorrect) correctCount++;
          const isMulti = roomsManager.isMultiChoiceQuestion(q);
          const correctChoices = roomsManager.getCorrectChoices(q);
          const fallbackAns = (body.details && body.details[qIdx]) || {};
          const userChoices = ansRecord
            ? (Array.isArray(ansRecord.choices) ? ansRecord.choices : (typeof ansRecord.choice === 'number' && ansRecord.choice >= 0 ? [ansRecord.choice] : []))
            : (Array.isArray(fallbackAns.userChoices) ? fallbackAns.userChoices : (typeof fallbackAns.userChoice === 'number' && fallbackAns.userChoice >= 0 ? [fallbackAns.userChoice] : []));
          answersDetail.push({
            questionIndex: qIdx,
            questionType: isMulti ? 'multiple' : 'single',
            questionText: q.text || q.questionText || '',
            choices: Array.isArray(q.choices) ? q.choices : [],
            correctChoice: correctChoices[0] ?? (typeof q.correct === 'number' ? q.correct : (q.correctChoice ?? -1)),
            correctChoices: correctChoices,
            questionVersionId: q.versionId || null,
            userChoice: ansRecord ? ansRecord.choice : (fallbackAns.userChoice !== undefined ? fallbackAns.userChoice : -1),
            userChoices: userChoices,
            isCorrect: isCorrect,
            earned: ansRecord ? ansRecord.scoreAwarded : 0,
            scoreAwarded: ansRecord ? ansRecord.scoreAwarded : 0,
            responseTimeMs: ansRecord ? ansRecord.responseTimeMs : 0,
            streakBefore: ansRecord ? ansRecord.streakBefore : 0,
            streakAfter: ansRecord ? ansRecord.streakAfter : 0,
          });
        }

        const totalQuestions = questions.length;
        const ratioPct = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;

        authoritativeRecord = {
          id: `attempt-${rawRoom.sessionId}-${player.id}`,
          gameSessionId: rawRoom.sessionId,
          username: player.accountUsername || (sessionUser ? sessionUser.username : 'guest'),
          accountUserId: player.accountUserId || (sessionUser ? sessionUser.userId : null),
          quizId: rawRoom.examId || null,
          pin: rawRoom.pin,
          roomTitle: rawRoom.title,
          examTitle: rawRoom.title,
          score: serverScore,
          maxScore: totalQuestions * 100,
          correctCount,
          wrongCount: totalQuestions - correctCount,
          totalQuestions,
          ratioPct,
          accuracyPct: ratioPct,
          rank,
          totalPlayers,
          formattedTime: new Date().toLocaleString('vi-VN'),
          finishedAt: Date.now(),
          details: answersDetail,
          answersDetail,
        };
      }

      // 2. Tra cứu Game Session đã lưu nếu phòng không còn active trong bộ nhớ
      if (!authoritativeRecord && pin) {
        try {
          const pool = require('./db/pool.js');
          const sessRes = await pool.query(
            `SELECT * FROM game_sessions WHERE room_code = $1 ORDER BY created_at DESC LIMIT 1`,
            [pin]
          );
          if (sessRes.rows.length > 0) {
            const sess = sessRes.rows[0];
            const stats = typeof sess.stats === 'string' ? JSON.parse(sess.stats) : (sess.stats || {});
            const matrix = stats.candidatesMatrix || [];
            const cand = matrix.find(c => c.id === (body.playerId || body.id) || (body.nick && c.nick === body.nick));
            if (cand || sessionUser) {
              const candScore = cand ? cand.score : Number(body.score) || 0;
              const candRank = cand ? (matrix.indexOf(cand) + 1) : (Number(body.rank) || 1);
              const qStats = stats.questionsStats || [];
              const incomingAns = Array.isArray(body.details) ? body.details : [];
              const questionsDetail = qStats.map((qs, i) => {
                const inAns = incomingAns[i] || {};
                const corrChoices = Array.isArray(qs.correctIndices) && qs.correctIndices.length > 0
                  ? qs.correctIndices
                  : (qs.correctIndex !== undefined ? [qs.correctIndex] : (Array.isArray(inAns.correctChoices) ? inAns.correctChoices : []));
                const usrChoices = Array.isArray(inAns.userChoices)
                  ? inAns.userChoices
                  : (typeof inAns.userChoice === 'number' && inAns.userChoice >= 0 ? [inAns.userChoice] : []);
                return {
                  questionIndex: i,
                  questionType: (qs.isMultiple || corrChoices.length > 1) ? 'multiple' : 'single',
                  questionText: qs.text || '',
                  choices: inAns.choices || [],
                  correctChoice: qs.correctIndex !== undefined ? qs.correctIndex : inAns.correctChoice,
                  correctChoices: corrChoices,
                  userChoice: inAns.userChoice !== undefined ? inAns.userChoice : -1,
                  userChoices: usrChoices,
                  isCorrect: inAns.isCorrect !== undefined ? !!inAns.isCorrect : (cand && cand.answersMap ? cand.answersMap[i] : false),
                  earned: inAns.earned || 0
                };
              });

              authoritativeRecord = {
                id: `attempt-${sess.id}-${body.playerId || (sessionUser ? sessionUser.userId : Date.now())}`,
                gameSessionId: sess.id,
                username: sessionUser ? sessionUser.username : (cand ? cand.nick : 'guest'),
                accountUserId: sessionUser ? sessionUser.userId : null,
                quizId: sess.quiz_id,
                pin: sess.room_code,
                roomTitle: sess.room_title,
                examTitle: sess.room_title,
                score: candScore,
                maxScore: (qStats.length || 10) * 100,
                correctCount: cand ? cand.correctCount : (Number(body.correctCount) || 0),
                totalQuestions: qStats.length || Number(body.totalQuestions) || 10,
                ratioPct: cand ? cand.ratioPct : (Number(body.accuracyPct) || 0),
                accuracyPct: cand ? cand.ratioPct : (Number(body.accuracyPct) || 0),
                rank: candRank,
                totalPlayers: sess.total_players || matrix.length || 1,
                formattedTime: sess.formatted_time || new Date().toLocaleString('vi-VN'),
                finishedAt: Number(sess.ended_at || Date.now()),
                details: questionsDetail,
                answersDetail: questionsDetail,
              };
            }
          }
        } catch (e) {}
      }

      // 3. Solo Quiz / Custom Exam: Server tự chấm lại theo Database Quiz
      if (!authoritativeRecord) {
        const quizId = body.quizId || body.examId;
        let quiz = quizId ? await db.getQuizById(quizId, { internal: true, includeCorrect: true, requestingUser: sessionUser }) : null;
        const incomingAnswers = Array.isArray(body.answersDetail) ? body.answersDetail : (Array.isArray(body.details) ? body.details : []);

        if (quiz && Array.isArray(quiz.questions) && quiz.questions.length > 0) {
          let calculatedScore = 0;
          let correctCount = 0;
          const totalQuestions = quiz.questions.length;
          const answersDetail = [];

          for (let i = 0; i < totalQuestions; i++) {
            const q = quiz.questions[i];
            const ans = incomingAnswers[i] || {};
            const isMulti = roomsManager.isMultiChoiceQuestion(q);
            const correctChoices = roomsManager.getCorrectChoices(q);
            const rawChoices = Array.isArray(ans.userChoices)
              ? ans.userChoices
              : (typeof ans.userChoice === 'number' && ans.userChoice >= 0 ? [ans.userChoice] : (typeof ans.choice === 'number' && ans.choice >= 0 ? [ans.choice] : []));
            const toChoiceInt = v => (v === null || v === undefined || typeof v === 'boolean' || typeof v === 'object' || (typeof v === 'string' && !v.trim())) ? NaN : Number(v);
            const userChoices = Array.from(new Set(rawChoices.map(toChoiceInt).filter(n => Number.isInteger(n) && n >= 0 && n < (q.choices || []).length))).sort((a, b) => a - b);
            const userChoice = userChoices.length > 0 ? userChoices[0] : -1;
            const isCorrect = isMulti
              ? (correctChoices.length > 0 && userChoices.length === correctChoices.length && userChoices.every((v, idx) => v === correctChoices[idx]))
              : (correctChoices.length > 0 && userChoice === correctChoices[0]);
            const points = q.points || quiz.pointsPerQ || 100;
            const earned = isCorrect ? points : 0;
            if (isCorrect) correctCount++;
            calculatedScore += earned;

            answersDetail.push({
              questionIndex: i,
              questionType: isMulti ? 'multiple' : 'single',
              questionText: q.text || '',
              choices: Array.isArray(q.choices) ? q.choices : [],
              correctChoice: correctChoices[0] ?? (typeof q.correct === 'number' ? q.correct : -1),
              correctChoices,
              questionVersionId: q.versionId || null,
              userChoice,
              userChoices,
              isCorrect,
              earned,
              scoreAwarded: earned,
              responseTimeMs: Number(ans.responseTimeMs) || 0,
              streakBefore: Number(ans.streakBefore) || 0,
              streakAfter: Number(ans.streakAfter) || 0,
            });
          }

          const ratioPct = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;
          authoritativeRecord = {
            id: `attempt-solo-${quiz.id}-${sessionUser ? sessionUser.userId : Date.now()}`,
            username,
            accountUserId: sessionUser ? sessionUser.userId : null,
            quizId: quiz.id,
            pin: body.pin || '',
            roomTitle: body.roomTitle || quiz.title,
            examTitle: quiz.title,
            score: calculatedScore,
            maxScore: totalQuestions * 100,
            correctCount,
            wrongCount: totalQuestions - correctCount,
            totalQuestions,
            ratioPct,
            accuracyPct: ratioPct,
            rank: 1,
            totalPlayers: 1,
            formattedTime: new Date().toLocaleString('vi-VN'),
            finishedAt: Date.now(),
            details: answersDetail,
            answersDetail,
          };
        }
      }

      // 4. Luyện tập / Đề thi tùy chỉnh của người dùng (Bắt buộc tài khoản đã đăng nhập)
      if (!authoritativeRecord && sessionUser && Array.isArray(body.details) && body.details.length > 0) {
        const incomingAnswers = body.details;
        let calculatedScore = 0;
        let correctCount = 0;
        const totalQuestions = incomingAnswers.length;
        const answersDetail = incomingAnswers.map((ans, i) => {
          const isCorrect = !!ans.isCorrect;
          const earned = isCorrect ? (Number(ans.earned) || 100) : 0;
          if (isCorrect) correctCount++;
          calculatedScore += earned;
          const corrChoices = Array.isArray(ans.correctChoices)
            ? ans.correctChoices
            : (typeof ans.correctChoice === 'number' && ans.correctChoice >= 0 ? [ans.correctChoice] : []);
          const usrChoices = Array.isArray(ans.userChoices)
            ? ans.userChoices
            : (typeof ans.userChoice === 'number' && ans.userChoice >= 0 ? [ans.userChoice] : []);
          return {
            questionIndex: i,
            questionType: (ans.questionType === 'multiple' || corrChoices.length > 1) ? 'multiple' : 'single',
            questionText: ans.questionText || `Câu ${i + 1}`,
            choices: Array.isArray(ans.choices) ? ans.choices : [],
            correctChoice: typeof ans.correctChoice === 'number' ? ans.correctChoice : (corrChoices[0] ?? -1),
            correctChoices: corrChoices,
            userChoice: typeof ans.userChoice === 'number' ? ans.userChoice : (usrChoices[0] ?? -1),
            userChoices: usrChoices,
            isCorrect,
            earned,
            responseTimeMs: Number(ans.responseTimeMs) || 0
          };
        });

        const ratioPct = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;
        const hasExplicitCorrectCount = body.correctCount !== undefined && body.correctCount !== null && body.correctCount !== '' && Number.isFinite(Number(body.correctCount));
        const hasExplicitAccuracy = body.accuracyPct !== undefined && body.accuracyPct !== null && body.accuracyPct !== '' && Number.isFinite(Number(body.accuracyPct));
        authoritativeRecord = {
          id: `attempt-practice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          username,
          accountUserId: sessionUser.userId || null,
          quizId: body.quizId || body.examId || null,
          pin: body.pin || '',
          roomTitle: body.roomTitle || 'Bài làm luyện tập',
          examTitle: body.roomTitle || 'Bài làm luyện tập',
          score: Number(body.score) || calculatedScore,
          maxScore: Number(body.maxScore) || (totalQuestions * 100),
          correctCount: hasExplicitCorrectCount ? Number(body.correctCount) : correctCount,
          wrongCount: totalQuestions - correctCount,
          totalQuestions,
          ratioPct: hasExplicitAccuracy ? Number(body.accuracyPct) : ratioPct,
          accuracyPct: hasExplicitAccuracy ? Number(body.accuracyPct) : ratioPct,
          rank: Number(body.rank) || 1,
          totalPlayers: Number(body.totalPlayers) || 1,
          formattedTime: new Date().toLocaleString('vi-VN'),
          finishedAt: Date.now(),
          details: answersDetail,
          answersDetail,
        };
      }

      // Nếu không thể verify từ server room hoặc database quiz -> Từ chối kết quả không có kiểm chứng!
      if (!authoritativeRecord) {
        sendJSON(res, 400, {
          success: false,
          message: 'Không thể xác minh bài thi.'
        });
        return;
      }

      const saved = await db.saveAttempt(authoritativeRecord);
      sendJSON(res, 200, { success: true, historyItem: saved });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // [GET] /api/history/hosted - Lấy danh sách phòng thi đã tổ chức của chủ phòng (Bắt buộc authenticated session)
  if (method === 'GET' && pathname === '/api/history/hosted') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Vui lòng đăng nhập để xem lịch sử tổ chức phòng.' });
      return;
    }
    try {
      const rooms = await db.getHostedGameSessions(sessionUser.username);
      sendJSON(res, 200, { success: true, rooms });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // [POST] /api/history/hosted - Kết thúc và lưu trữ phòng thi từ server room state (Chỉ Host thật sự)
  if (method === 'POST' && pathname === '/api/history/hosted') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Yêu cầu đăng nhập tài khoản Host.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const pin = body.pin;
      if (!pin) {
        sendJSON(res, 400, { success: false, message: 'Thiếu mã PIN phòng thi.' });
        return;
      }
      const rawRoom = roomsManager.getRawRoom(pin);
      if (!rawRoom) {
        sendJSON(res, 404, { success: false, message: 'Phòng thi không tồn tại hoặc đã kết thúc.' });
        return;
      }
      const isHost = isRoomHost(sessionUser, rawRoom);
      if (!isHost) {
        sendJSON(res, 403, { success: false, message: 'Bạn không phải là host của phòng thi này.' });
        return;
      }
      const archiveResult = await roomsManager.finishAndArchiveRoom(pin);
      sendJSON(res, 200, { success: true, record: archiveResult ? archiveResult.stats : null });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // ══════════════════════════════════════════════════════════
  // STORAGE ENDPOINTS (quizzes, questions, versions, options)
  // ══════════════════════════════════════════════════════════

  // 1. [GET] /api/storage/private
  if (method === 'GET' && pathname === '/api/storage/private') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập. Vui lòng đăng nhập để xem kho đề thi cá nhân.' });
      return;
    }
    try {
      const exams = await db.getPrivateQuizzes(sessionUser.username);
      sendJSON(res, 200, { success: true, exams: sortExamsByCode(exams) });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // 2. [POST] /api/storage/private
  if (method === 'POST' && pathname === '/api/storage/private') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập. Vui lòng đăng nhập để lưu đề thi vào kho cá nhân.' });
      return;
    }
    try {
      const rawBody = await readJsonBody(req);
      const examData = (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) && rawBody.exam) ? rawBody.exam : rawBody;
      if (
        !examData ||
        typeof examData !== 'object' ||
        Array.isArray(examData) ||
        typeof examData.title !== 'string' ||
        !examData.title.trim() ||
        !Array.isArray(examData.questions) ||
        examData.questions.length === 0
      ) {
        sendJSON(res, 400, { success: false, message: 'Dữ liệu đề thi không hợp lệ! Đề thi cần có tiêu đề và ít nhất 1 câu hỏi.' });
        return;
      }
      const saved = await db.saveQuiz(examData, sessionUser.username, false);
      sendJSON(res, 200, { success: true, exam: saved });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // 3. [DELETE] /api/storage/private/:id
  if (method === 'DELETE' && pathname.startsWith('/api/storage/private/')) {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập.' });
      return;
    }
    const examId = decodeURIComponent(pathname.replace('/api/storage/private/', ''));
    try {
      const deleted = await db.deleteQuiz(examId, sessionUser.username);
      sendJSON(res, 200, { success: deleted });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // 4. [GET] /api/storage/public
  if (method === 'GET' && pathname === '/api/storage/public') {
    try {
      const exams = await db.getPublicQuizzes();
      sendJSON(res, 200, { success: true, exams: sortExamsByCode(exams) });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  async function evaluateCopySimilarity(incomingExam, sessionUser) {
    let parentCode = String(incomingExam.parentCode || '').trim();
    if (!parentCode && incomingExam.id && typeof db.getQuizById === 'function') {
      const savedPrivate = await db.getQuizById(incomingExam.id, { includeCorrect: false, requestingUser: sessionUser });
      if (savedPrivate && savedPrivate.parentCode) {
        parentCode = String(savedPrivate.parentCode).trim();
      }
    }
    if (!parentCode) {
      const examCode = String(incomingExam.code || '').trim();
      const lastDashIdx = examCode.lastIndexOf('-');
      if (lastDashIdx > 0) {
        parentCode = examCode.substring(0, lastDashIdx);
      }
    }

    if (!parentCode || typeof db.getPublicQuizById !== 'function') {
      return {
        checked: false,
        allowed: true,
        diffPercent: 100,
        minDiffPercent: MIN_COPY_DIFF_PERCENT,
        parentCode: '',
        parentTitle: ''
      };
    }

    // Luôn tải đề gốc công khai kèm đáp án đúng ở phía server để so sánh chính xác, không trả đáp án ra ngoài
    const parentExam = await db.getPublicQuizById(parentCode, { includeCorrect: true });
    if (!parentExam) {
      return {
        checked: false,
        allowed: true,
        diffPercent: 100,
        minDiffPercent: MIN_COPY_DIFF_PERCENT,
        parentCode,
        parentTitle: ''
      };
    }

    const rawDiff = calculateExamDiffPercent(parentExam, incomingExam);
    const diffPercent = Math.round(rawDiff * 10) / 10;
    return {
      checked: true,
      allowed: rawDiff >= MIN_COPY_DIFF_PERCENT,
      diffPercent,
      minDiffPercent: MIN_COPY_DIFF_PERCENT,
      parentCode: parentExam.code || parentCode,
      parentTitle: parentExam.title || ''
    };
  }

  // 4b. [POST] /api/storage/public/check-share - Kiểm tra tỷ lệ khác biệt trước khi chia sẻ
  if (method === 'POST' && pathname === '/api/storage/public/check-share') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập. Vui lòng đăng nhập để chia sẻ đề thi.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const incomingExam = (body && typeof body === 'object' && !Array.isArray(body) && body.exam) ? body.exam : body;
      if (
        !incomingExam ||
        typeof incomingExam !== 'object' ||
        Array.isArray(incomingExam) ||
        typeof incomingExam.title !== 'string' ||
        !incomingExam.title.trim() ||
        !Array.isArray(incomingExam.questions) ||
        incomingExam.questions.length === 0
      ) {
        sendJSON(res, 400, { success: false, message: 'Dữ liệu đề thi không hợp lệ! Đề thi cần có tiêu đề và ít nhất 1 câu hỏi.' });
        return;
      }
      const check = await evaluateCopySimilarity(incomingExam, sessionUser);
      sendJSON(res, 200, { success: true, ...check });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // 5. [POST] /api/storage/public/share
  if (method === 'POST' && pathname === '/api/storage/public/share') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập. Vui lòng đăng nhập để chia sẻ đề thi.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const incomingExam = (body && typeof body === 'object' && !Array.isArray(body) && body.exam) ? body.exam : body;
      if (
        !incomingExam ||
        typeof incomingExam !== 'object' ||
        Array.isArray(incomingExam) ||
        typeof incomingExam.title !== 'string' ||
        !incomingExam.title.trim() ||
        !Array.isArray(incomingExam.questions) ||
        incomingExam.questions.length === 0
      ) {
        sendJSON(res, 400, { success: false, message: 'Dữ liệu đề thi không hợp lệ! Đề thi cần có tiêu đề và ít nhất 1 câu hỏi.' });
        return;
      }

      const similarity = await evaluateCopySimilarity(incomingExam, sessionUser);
      if (!similarity.allowed) {
        sendJSON(res, 409, {
          success: false,
          code: 'COPY_SIMILARITY_TOO_HIGH',
          diffPercent: similarity.diffPercent,
          minDiffPercent: similarity.minDiffPercent,
          parentCode: similarity.parentCode,
          parentTitle: similarity.parentTitle,
          message: `Đề thi là bản sao của "${similarity.parentTitle}" (${similarity.parentCode}) và mới khác biệt ${similarity.diffPercent}%. Cần chỉnh sửa khác biệt ít nhất ${similarity.minDiffPercent}% mới có thể chia sẻ lại!`
        });
        return;
      }

      const publicExams = await db.getPublicQuizzes();

      // Đề mới hoặc bản sao đã chỉnh sửa đạt ngưỡng 10%
      const rawCodeStr = typeof incomingExam.code === 'string' ? incomingExam.code.trim() : '';
      let baseCode = rawCodeStr ? rawCodeStr.replace(/^#/, '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) : '';
      if (!baseCode) baseCode = Math.random().toString(16).slice(2, 6);
      let newCode = `#${baseCode}`;
      if (publicExams.some(e => e.code === newCode)) {
        newCode = `#${baseCode}-${Date.now().toString().slice(-4)}`;
      }

      const sharedExam = {
        ...incomingExam,
        id: `exam-${Date.now()}`,
        code: newCode,
        isPublic: true,
        parentCode: similarity.parentCode || incomingExam.parentCode || '',
        copiesIssued: 0,
        sharedBy: sessionUser.username,
        sharedAt: new Date().toISOString(),
      };

      const saved = await db.saveQuiz(sharedExam, sessionUser.username, true);
      sendJSON(res, 200, {
        success: true,
        isOriginal: false,
        shareCode: saved.code,
        exam: saved,
        message: 'Đã xuất bản đề thi lên kho công khai thành công!'
      });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // 6. [DELETE] /api/storage/public/:id - Chỉ cho phép chủ sở hữu thực hoặc admin xóa đề thi công khai
  if (method === 'DELETE' && pathname.startsWith('/api/storage/public/')) {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập.' });
      return;
    }
    const examId = decodeURIComponent(pathname.replace('/api/storage/public/', ''));
    try {
      const deleted = await db.deleteQuiz(examId, sessionUser);
      if (!deleted) {
        sendJSON(res, 403, { success: false, message: 'Bạn không có quyền xóa đề thi này hoặc đề thi không tồn tại.' });
        return;
      }
      sendJSON(res, 200, { success: true });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // 7. [POST] /api/storage/public/save-to-private
  if (method === 'POST' && pathname === '/api/storage/public/save-to-private') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập. Vui lòng đăng nhập để lưu đề về máy.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const examId = body.id || body.examId;
      // Dùng hàm chuyên biệt chỉ cho phép đề công khai: không cho phép sao chép đề riêng tư
      const targetExam = await db.getPublicQuizById(examId, { includeCorrect: true });

      if (!targetExam) {
        sendJSON(res, 404, { success: false, message: 'Không tìm thấy đề thi hoặc đề thi không công khai!' });
        return;
      }

      // Tăng số bản sao phát hành trực tiếp trong DB mà không saveQuiz() toàn bộ đề

      // Tạo bản sao cho Private Storage của giáo viên
      const newPrivateExam = {
        ...targetExam,
        id: `exam-${Date.now()}`,
        code: `#${Math.random().toString(16).slice(2, 6)}`,
        parentCode: targetExam.code,
        copiesIssued: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const saved = await db.saveQuiz(newPrivateExam, sessionUser.username, false);
      await db.incrementQuizCopiesIssued(targetExam.id);
      sendJSON(res, 200, {
        success: true,
        exam: saved,
        message: 'Đã lưu đề thi vào kho cá nhân thành công!'
      });
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // ══════════════════════════════════════════════════════════
  // MULTIPLAYER ROOM ENDPOINTS
  // ══════════════════════════════════════════════════════════

  function requireRoomHost(req, pin) {
    const rawRoom = roomsManager.getRawRoom(pin);
    if (!rawRoom) {
      return { ok: false, status: 404, message: 'Phòng thi không tồn tại hoặc đã hết hạn!' };
    }
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      return { ok: false, status: 401, message: 'Yêu cầu đăng nhập tài khoản Host.' };
    }
    if (!isRoomHost(sessionUser, rawRoom)) {
      return { ok: false, status: 403, message: 'Bạn không có quyền điều khiển phòng này.' };
    }
    return { ok: true, room: rawRoom, sessionUser };
  }

  // [POST] /api/rooms - Tạo phòng thi (Bắt buộc authenticated session)
  if (method === 'POST' && pathname === '/api/rooms') {
    try {
      const sessionUser = getSessionUser(req);
      if (!sessionUser) {
        sendJSON(res, 401, { success: false, message: 'Chưa đăng nhập. Vui lòng đăng nhập để tạo phòng thi.' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJSON(res, 400, { success: false, message: 'Dữ liệu yêu cầu không hợp lệ!' });
        return;
      }
      const hostUsername = sessionUser.username;

      const rawRoomName = Object.hasOwn(body, 'name') ? body.name : body.title;
      const roomTitle = typeof rawRoomName === 'string' ? rawRoomName.trim() : '';
      if (!roomTitle) {
        sendJSON(res, 400, { success: false, message: 'Tên phòng thi không được để trống!' });
        return;
      }
      if (
        (body.questions !== undefined && !Array.isArray(body.questions)) ||
        (body.exam !== undefined && body.exam !== null && (
          typeof body.exam !== 'object' ||
          Array.isArray(body.exam) ||
          (body.exam.questions !== undefined && !Array.isArray(body.exam.questions))
        ))
      ) {
        sendJSON(res, 400, { success: false, message: 'Dữ liệu đề thi của phòng không hợp lệ!' });
        return;
      }

      let validatedCapacity = 40;
      const rawCap = body.capacity;
      const isCapOmitted = rawCap === undefined || rawCap === null || (typeof rawCap === 'string' && !rawCap.trim());
      if (!isCapOmitted) {
        if (typeof rawCap === 'boolean' || typeof rawCap === 'object') {
          sendJSON(res, 400, { success: false, message: 'Số lượng thành viên phải là số nguyên từ 1 đến 500!' });
          return;
        }
        const parsedCap = Number(rawCap);
        if (!Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 500) {
          sendJSON(res, 400, { success: false, message: 'Số lượng thành viên phải là số nguyên từ 1 đến 500!' });
          return;
        }
        validatedCapacity = parsedCap;
      }

      const createdPayload = await withHostRoomCreateLock(hostUsername, async () => {
        const cleanReqPin = body.pin && /^\d{3}-\d{3}$/.test(String(body.pin).trim())
          ? String(body.pin).trim()
          : '';
        const existingReqRoom = cleanReqPin ? roomsManager.getRawRoom(cleanReqPin) : null;
        const isUpdatingOwnRoom = existingReqRoom && existingReqRoom.hostUsername === String(hostUsername || 'admin').toLowerCase();
        if (!isUpdatingOwnRoom && typeof roomsManager.countActiveRoomsByHost === 'function') {
          const limit = roomsManager.MAX_ROOMS_PER_HOST || 3;
          if (roomsManager.countActiveRoomsByHost(hostUsername) >= limit) {
            sendJSON(res, 409, { success: false, message: 'Số phòng bạn có thể giữ chỗ đã đạt giới hạn' });
            return null;
          }
        }

        let exam = body.exam || {};
        if (!exam.questions && body.questions && Array.isArray(body.questions)) {
          exam = {
            id: body.examId || 'custom',
            title: body.title || body.name || 'Bài thi trắc nghiệm',
            questions: body.questions,
            timePerQ: body.timePerQ || 15
          };
        } else if (body.examId && (!exam.questions || exam.questions.length === 0)) {
          const found = await db.getQuizById(body.examId, { includeCorrect: true, requestingUser: sessionUser });
          if (found) {
            exam = found;
          } else if (body.questions && Array.isArray(body.questions) && body.questions.length > 0) {
            exam = {
              id: body.examId,
              title: body.title || body.name || 'Bài thi trắc nghiệm',
              questions: body.questions,
              timePerQ: body.timePerQ || 15
            };
          } else {
            sendJSON(res, 403, { success: false, message: 'Không tìm thấy đề thi hoặc bạn không có quyền sử dụng đề thi này!' });
            return null;
          }
        }

        const room = await roomsManager.createRoom({
          pin: body.pin,
          hostUsername,
          exam,
          capacity: validatedCapacity,
          showLiveStats: body.showLiveStats !== false,
          isLocked: !!body.isLocked,
          title: roomTitle
        });

        return { success: true, room: roomsManager.getRoomForClient(room.pin, true), pin: room.pin };
      });

      if (!createdPayload) return;
      sendJSON(res, 200, createdPayload);
      return;
    } catch (err) {
      sendRequestError(res, err);
      return;
    }
  }

  // [GET] /api/rooms/:pin - Lấy dữ liệu phòng thi theo mã PIN
  if (method === 'GET' && pathname.startsWith('/api/rooms/')) {
    const cleanPath = pathname.replace('/api/rooms/', '');
    const parts = cleanPath.split('/');
    const pin = decodeURIComponent(parts[0]);
    const subAction = parts[1] ? decodeURIComponent(parts[1]) : '';

    const sessionUser = getSessionUser(req);
    const rawRoom = roomsManager.getRawRoom(pin);
    if (!rawRoom) {
      sendJSON(res, 404, { success: false, message: 'Phòng thi không tồn tại hoặc đã hết hạn!' });
      return;
    }

    const isHost = isRoomHost(sessionUser, rawRoom);

    // Kiểm tra nhanh điều kiện vào phòng
    if (parsedUrl.searchParams.get('check') === '1') {
      if (rawRoom.isLocked) {
        sendJSON(res, 200, { success: false, locked: true, message: 'Phòng thi đang khóa, không thể vào' });
        return;
      }
      const currentCandidates = (rawRoom.players || []).filter(p => !p.isHost).length;
      if (currentCandidates >= rawRoom.capacity) {
        sendJSON(res, 200, { success: false, full: true, message: 'Phòng không còn chỗ trống' });
        return;
      }
      const safeRoom = roomsManager.getRoomForClient(pin, isHost);
      sendJSON(res, 200, { success: true, room: safeRoom });
      return;
    }

    // Results are public only after the server closes this question.
    if (subAction === 'result') {
      const rawQ = parsedUrl.searchParams.get('q');
      const qIdx = rawQ !== null && /^\d+$/.test(rawQ) ? Number(rawQ) : NaN;
      if (!Number.isSafeInteger(qIdx) || qIdx < 0 || qIdx >= rawRoom.questions.length) {
        sendJSON(res, 400, { success: false, message: 'Invalid question index.' });
        return;
      }
      if (rawRoom.status !== 'finished' &&
          !(rawRoom.status === 'started' && rawRoom.phase === 'result' && qIdx === rawRoom.currentQ)) {
        sendJSON(res, 403, { success: false, message: 'Question results are not available yet.' });
        return;
      }
      const playerId = parsedUrl.searchParams.get('playerId');
      const playerToken = req.headers['x-player-token'];
      let playerResult;
      if (playerId !== null || playerToken !== undefined) {
        const player = roomsManager.verifyPlayer(rawRoom, playerId, playerToken);
        if (!player || player.isHost) {
          sendJSON(res, 403, { success: false, message: 'Invalid player credentials.' });
          return;
        }
        const answer = rawRoom.answers[qIdx]?.[player.id];
        const before = rawRoom.scoreSnapshots?.get(qIdx)?.get(player.id);
        const questionForPlayer = rawRoom.questions[qIdx];
        const isMultiForPlayer = roomsManager.isMultiChoiceQuestion(questionForPlayer);
        playerResult = {
          choice: answer ? answer.choice : -1,
          ...(isMultiForPlayer ? { choices: answer && Array.isArray(answer.choices) ? answer.choices : [] } : {}),
          isCorrect: answer ? answer.isCorrect : false,
          scoreEarned: answer ? answer.scoreAwarded : 0,
          totalScore: answer ? answer.totalScoreAfter : (before?.score || 0),
          streak: answer ? answer.streakAfter : (before?.streak || 0),
        };
      }
      const question = rawRoom.questions[qIdx];
      const choicesArr = Array.isArray(question?.choices) ? question.choices : [];
      const isMulti = roomsManager.isMultiChoiceQuestion(question);
      const correctChoices = roomsManager.getCorrectChoices(question);
      const distribution = new Array(choicesArr.length).fill(0);
      for (const answer of Object.values(rawRoom.answers[qIdx] || {})) {
        const picked = Array.isArray(answer.choices) ? answer.choices : (Number.isInteger(answer.choice) ? [answer.choice] : []);
        for (const c of picked) {
          if (Number.isInteger(c) && c >= 0 && c < distribution.length) distribution[c]++;
        }
      }
      const correctText = isMulti
        ? correctChoices.map(idx => choicesArr[idx] || '').filter(Boolean).join(', ')
        : (choicesArr[question.correct] || '');
      sendJSON(res, 200, {
        success: true, qIdx, correctChoice: correctChoices[0] ?? question.correct,
        ...(isMulti ? { isMultiple: true, correctChoices } : {}),
        correctText,
        explanation: question.explanation || '', distribution,
        ...(playerResult ? { playerResult } : {}),
      });
      return;
    }

    // [GET] /api/rooms/:pin/status - BẢO MẬT: Tuyệt đối không leak playerToken!
    if (subAction === 'status') {
      let currentStatus = rawRoom.status || 'waiting';
      let remainingSec = 0;
      if (currentStatus === 'countdown') {
        const diffMs = (rawRoom.countdownEnd || 0) - Date.now();
        if (diffMs <= 0) {
          rawRoom.status = 'started';
          currentStatus = 'started';
        } else {
          remainingSec = Math.max(1, Math.ceil(diffMs / 1000));
        }
      }

      sendJSON(res, 200, {
        success: true,
        status: currentStatus,
        countdown: remainingSec,
        serverNow: Date.now(),
        title: rawRoom.title,
        pin: rawRoom.pin,
        isLocked: !!rawRoom.isLocked,
        capacity: rawRoom.capacity,
        players: (rawRoom.players || []).map(p => roomsManager.sanitizePlayer(p, rawRoom, isHost)).filter(Boolean)
      });
      return;
    }

    // [GET] /api/rooms/:pin/leaderboard
    if (subAction === 'leaderboard') {
      const leaderboard = roomsManager.getLeaderboard(pin, isHost);
      sendJSON(res, 200, { success: true, leaderboard });
      return;
    }

    // [GET] /api/rooms/:pin/question-stats - Chỉ trả số lượng lựa chọn, KHÔNG trả đáp án đúng
    if (subAction === 'question-stats') {
      const q = Number(parsedUrl.searchParams.get('q')) || 0;
      const question = (rawRoom.questions && rawRoom.questions[q]) || null;
      const choicesLen = (question && Array.isArray(question.choices)) ? question.choices.length : 4;
      const choicesCount = new Array(choicesLen).fill(0);
      const answersForQ = (rawRoom.answers && rawRoom.answers[q]) || {};

      const countedIds = new Set();
      Object.values(answersForQ).forEach(ans => {
        const idKey = ans.playerId || ans.nick;
        if (idKey && !countedIds.has(idKey)) {
          countedIds.add(idKey);
          const picked = Array.isArray(ans.choices)
            ? ans.choices
            : (typeof ans.choice === 'number' ? [ans.choice] : []);
          picked.forEach(c => {
            if (Number.isInteger(c) && c >= 0 && c < choicesLen) {
              choicesCount[c]++;
            }
          });
        }
      });

      const candidateListCount = (rawRoom.players || []).filter(p => !p.isHost).length;
      const totalCandidates = Math.max(candidateListCount, countedIds.size);

      sendJSON(res, 200, {
        success: true,
        q,
        choicesCount,
        totalAnswered: countedIds.size,
        totalCandidates,
        allAnswered: totalCandidates > 0 && countedIds.size >= totalCandidates
      });
      return;
    }

    // [GET] /api/rooms/:pin/state
    if (subAction === 'state') {
      const candidates = (rawRoom.players || []).filter(p => !p.isHost);
      const q = typeof rawRoom.currentQ === 'number' ? rawRoom.currentQ : 0;
      const currentAnswers = (rawRoom.answers && rawRoom.answers[q]) || {};
      const countedIds = new Set();
      Object.values(currentAnswers).forEach(ans => {
        const idKey = ans.playerId || ans.nick;
        if (idKey) countedIds.add(idKey);
      });
      const answeredCount = countedIds.size;
      const totalCandidates = Math.max(candidates.length, answeredCount);
      const now = Date.now();
      const activeQ = (rawRoom.questions && rawRoom.questions[q]) || null;
      const qTimeLimitMs = ((activeQ && activeQ.timeLimit) || 15) * 1000;
      const qStartedAt = rawRoom.questionStartedAt || rawRoom.phaseStartedAt || 0;
      const qDeadline = qStartedAt ? (qStartedAt + qTimeLimitMs) : 0;

      sendJSON(res, 200, {
        success: true,
        status: rawRoom.status || 'waiting',
        currentQ: q,
        phase: rawRoom.phase || 'question',
        allAnswered: totalCandidates > 0 && answeredCount >= totalCandidates,
        totalAnswered: answeredCount,
        totalCandidates,
        totalQuestions: (rawRoom.questions || []).length,
        phaseStartedAt: rawRoom.phaseStartedAt || 0,
        questionStartedAt: qStartedAt,
        questionDeadline: qDeadline,
        serverNow: now
      });
      return;
    }

    // [GET] /api/rooms/:pin/exam-stats - Chỉ Host hoặc phòng đã finished mới được xem
    if (subAction === 'exam-stats') {
      if (rawRoom.status !== 'finished' && !isHost) {
        sendJSON(res, 403, { success: false, message: 'Chỉ host mới có quyền xem thống kê khi phòng đang diễn ra.' });
        return;
      }
      const stats = roomsManager.calculateExamStats(rawRoom);
      sendJSON(res, 200, { success: true, stats });
      return;
    }

    // [GET] /api/rooms/:pin (Phục vụ thông tin phòng - bảo mật sanitized)
    const clientRoom = roomsManager.getRoomForClient(pin, isHost);
    sendJSON(res, 200, { success: true, room: clientRoom });
    return;
  }

  // [POST] /api/rooms/:pin/leave
  if (method === 'POST' && pathname.includes('/leave')) {
    const match = pathname.match(/^\/api\/rooms\/([^/]+)\/leave$/);
    if (!match) { sendJSON(res, 400, { success: false, message: 'Đường dẫn không hợp lệ' }); return; }
    const pin = decodeURIComponent(match[1]);
    const body = await readJsonBody(req);
    const sessionUser = getSessionUser(req);
    const rawRoom = roomsManager.getRawRoom(pin);
    const isHost = isRoomHost(sessionUser, rawRoom);
    const result = roomsManager.removePlayer(pin, {
      id: body.id || body.playerId,
      playerToken: body.playerToken || req.headers['x-player-token'],
      isHost: !!isHost,
    });
    if (!result.success) {
      sendJSON(res, 403, result);
      return;
    }
    sendJSON(res, 200, { success: true });
    return;
  }

  // [POST] /api/rooms/:pin/kick - Host kick thí sinh
  if (method === 'POST' && pathname.includes('/kick')) {
    const match = pathname.match(/^\/api\/rooms\/([^/]+)\/kick$/);
    if (!match) { sendJSON(res, 400, { success: false, message: 'Đường dẫn không hợp lệ' }); return; }
    const pin = decodeURIComponent(match[1]);
    const hostCheck = requireRoomHost(req, pin);
    if (!hostCheck.ok) {
      sendJSON(res, hostCheck.status, { success: false, message: hostCheck.message });
      return;
    }
    const body = await readJsonBody(req);
    const playerId = body.playerId || body.id;
    const result = roomsManager.removePlayer(pin, { id: playerId, isHost: true });
    sendJSON(res, 200, result);
    return;
  }

  // [POST] /api/rooms/:pin/join
  if (method === 'POST' && pathname.includes('/join')) {
    const match = pathname.match(/^\/api\/rooms\/([^/]+)\/join$/);
    if (!match) { sendJSON(res, 400, { success: false, message: 'Đường dẫn không hợp lệ' }); return; }
    const pin = decodeURIComponent(match[1]);
    const body = await readJsonBody(req);
    const sessionUser = getSessionUser(req);
    const rawRoom = roomsManager.getRawRoom(pin);

    const result = roomsManager.addPlayer(pin, {
      id: body.id,
      nick: body.nick || 'Thí sinh',
      av: body.av || '01',
      playerToken: body.playerToken || req.headers['x-player-token'],
      isHost: false, // Người chơi gia nhập qua /join luôn là thí sinh để hiển thị và tính điểm
      accountUserId: sessionUser?.userId || null,
      accountUsername: sessionUser?.username || null
    });

    if (!result.success) {
      sendJSON(res, 200, result);
      return;
    }

    sendJSON(res, 200, {
      success: true,
      player: result.player,
      players: (rawRoom && rawRoom.players ? rawRoom.players.map(p => roomsManager.sanitizePlayer(p, rawRoom, false)).filter(Boolean) : []),
      room: result.room || roomsManager.getRoomForClient(pin, false),
      title: (result.room && result.room.title) || (rawRoom && rawRoom.title) || '',
      status: (result.room && result.room.status) || (rawRoom && rawRoom.status) || 'waiting'
    });
    return;
  }

  // [POST] /api/rooms/:pin/advance - Chỉ Host authenticated
  if (method === 'POST' && pathname.includes('/advance')) {
    const match = pathname.match(/^\/api\/rooms\/([^/]+)\/advance$/);
    if (!match) { sendJSON(res, 400, { success: false, message: 'Đường dẫn không hợp lệ' }); return; }
    const pin = decodeURIComponent(match[1]);
    const hostCheck = requireRoomHost(req, pin);
    if (!hostCheck.ok) {
      sendJSON(res, hostCheck.status, { success: false, message: hostCheck.message });
      return;
    }
    const body = await readJsonBody(req);
    const resAdv = roomsManager.advanceQuestion(pin, body.nextQ, body.phase);
    if (!resAdv.success) {
      sendJSON(res, 400, resAdv);
      return;
    }
    sendJSON(res, 200, { success: true });
    return;
  }

  // [POST] /api/rooms/:pin/answer - Server-authoritative answer checking & scoring
  if (method === 'POST' && pathname.includes('/answer')) {
    const match = pathname.match(/^\/api\/rooms\/([^/]+)\/answer$/);
    if (!match) { sendJSON(res, 400, { success: false, message: 'Đường dẫn không hợp lệ' }); return; }
    const pin = decodeURIComponent(match[1]);
    const body = await readJsonBody(req);
    const rawRoom = roomsManager.getRawRoom(pin);
    if (rawRoom && rawRoom.status === 'waiting') {
      sendJSON(res, 200, { success: false, rejected: true, message: 'Phòng thi chưa bắt đầu hoặc đã kết thúc!' });
      return;
    }
    const isBlankScalar = v => v === null || v === undefined || typeof v === 'boolean' || Array.isArray(v) || (typeof v === 'string' && !v.trim());
    const parsedQIdx = body.qIdx === undefined ? 0 : (isBlankScalar(body.qIdx) ? NaN : Number(body.qIdx));
    const parsedChoice = isBlankScalar(body.choice) ? NaN : Number(body.choice);
    const result = roomsManager.submitAnswer(pin, {
      playerId: body.id || body.playerId,
      playerToken: body.playerToken || req.headers['x-player-token'],
      nick: body.nick,
      qIdx: parsedQIdx,
      choice: parsedChoice,
      choices: Array.isArray(body.choices) ? body.choices : undefined,
      responseTimeMs: Number(body.responseTimeMs) || 0
    });
    sendJSON(res, 200, result);
    return;
  }

  // [POST] /api/rooms/:pin/score - Cập nhật avatar/metadata và lấy leaderboard (không nhận score)
  if (method === 'POST' && pathname.includes('/score')) {
    const match = pathname.match(/^\/api\/rooms\/([^/]+)\/score$/);
    if (!match) { sendJSON(res, 400, { success: false, message: 'Đường dẫn không hợp lệ' }); return; }
    const pin = decodeURIComponent(match[1]);
    const body = await readJsonBody(req);
    const result = roomsManager.updatePlayerMetadata(pin, {
      playerId: body.id || body.playerId,
      playerToken: body.playerToken || req.headers['x-player-token'],
      av: body.av
    });
    sendJSON(res, 200, result);
    return;
  }

  // [POST] /api/rooms/:pin/lock - Chỉ Host authenticated
  if (method === 'POST' && pathname.includes('/lock')) {
    const match = pathname.match(/^\/api\/rooms\/([^/]+)\/lock$/);
    if (!match) { sendJSON(res, 400, { success: false, message: 'Đường dẫn không hợp lệ' }); return; }
    const pin = decodeURIComponent(match[1]);
    const hostCheck = requireRoomHost(req, pin);
    if (!hostCheck.ok) {
      sendJSON(res, hostCheck.status, { success: false, message: hostCheck.message });
      return;
    }
    const body = await readJsonBody(req);
    const isLocked = Boolean(body.isLocked);
    const resLock = roomsManager.setRoomLock(pin, isLocked);
    sendJSON(res, 200, { success: resLock.success, isLocked });
    return;
  }

  // [POST] /api/rooms/:pin/start - Chỉ Host authenticated
  if (method === 'POST' && pathname.includes('/start')) {
    const match = pathname.match(/^\/api\/rooms\/([^/]+)\/start$/);
    if (!match) { sendJSON(res, 400, { success: false, message: 'Đường dẫn không hợp lệ' }); return; }
    const pin = decodeURIComponent(match[1]);
    const hostCheck = requireRoomHost(req, pin);
    if (!hostCheck.ok) {
      sendJSON(res, hostCheck.status, { success: false, message: hostCheck.message });
      return;
    }
    const body = await readJsonBody(req);
    const resStart = roomsManager.startRoom(pin, Number(body.countdownSec || body.countdown) || 5);
    if (!resStart.success) {
      sendJSON(res, 400, resStart);
      return;
    }
    sendJSON(res, 200, { success: true });
    return;
  }

  // [DELETE] /api/rooms/:pin - Kết thúc và lưu trữ phòng thi vào PostgreSQL (Chỉ Host authenticated)
  if (method === 'DELETE' && pathname.startsWith('/api/rooms/')) {
    const pin = decodeURIComponent(pathname.replace('/api/rooms/', ''));
    const hostCheck = requireRoomHost(req, pin);
    if (!hostCheck.ok) {
      sendJSON(res, hostCheck.status, { success: false, message: hostCheck.message });
      return;
    }
    try {
      await roomsManager.finishAndArchiveRoom(pin);
    } catch (err) {
      sendJSON(res, 500, { success: false, message: 'Unable to archive room. Please retry.' });
      return;
    }
    roomsManager.deleteRoom(pin);
    sendJSON(res, 200, { success: true, deleted: true });
    return;
  }

  // [GET] /api/server-info
  if (method === 'GET' && pathname === '/api/server-info') {
    const lanIp = getServerLanIp();
    const publicUrl = process.env.APP_URL || (host ? `${proto}://${host}` : DEFAULT_APP_URL);
    sendJSON(res, 200, {
      success: true,
      lanIp,
      port: PORT,
      lanUrl: `http://${lanIp}:${PORT}`,
      publicUrl
    });
    return;
  }

  // ══════════════════════════════════════════════════════════
  // AI ASSISTANT ENDPOINTS (Google Gemini Backend Proxy)
  // ══════════════════════════════════════════════════════════

  // [POST] /api/ai/generate-questions - Chỉ người tạo đề / giáo viên đã đăng nhập
  if (method === 'POST' && pathname === '/api/ai/generate-questions') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Vui lòng đăng nhập để sử dụng tính năng tạo câu hỏi AI.' });
      return;
    }
    if (sessionUser.role === 'student') {
      sendJSON(res, 403, { success: false, message: 'Chỉ tài khoản giáo viên hoặc người tạo đề mới được sử dụng tính năng AI.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const topic = String(body?.topic || '').trim();
      const gradeOrLevel = String(body?.gradeOrLevel || '').trim();
      const count = Math.max(1, Math.min(15, Number(body?.count) || 5));
      const questionType = ['single', 'multiple', 'mixed'].includes(body?.questionType) ? body.questionType : 'mixed';

      if (topic.length < 2) {
        sendJSON(res, 400, { success: false, message: 'Vui lòng nhập chủ đề tối thiểu 2 ký tự.' });
        return;
      }

      const rate = aiService.checkAiRateLimit(sessionUser.username, getClientIp(req));
      if (!rate.allowed) {
        sendJSON(res, 429, { success: false, message: rate.message });
        return;
      }

      let docRecord = null;
      let jobRecord = null;
      try {
        if (typeof db.createAiDocument === 'function') {
          docRecord = await db.createAiDocument({
            ownerUsername: sessionUser.username,
            ownerUserId: sessionUser.userId,
            title: topic.slice(0, 255),
            filePath: `ai-topic://${questionType}/${gradeOrLevel || 'general'}`,
            contentText: gradeOrLevel ? `${topic}\nMức độ: ${gradeOrLevel}` : topic,
          });
        }
        if (typeof db.createAiGenerationJob === 'function') {
          jobRecord = await db.createAiGenerationJob({
            username: sessionUser.username,
            accountUserId: sessionUser.userId,
            status: 'pending',
            prompt: `[generate-questions] topic=${topic.slice(0, 200)} | count=${count} | type=${questionType}`,
            resultData: {
              jobType: 'generate-questions',
              documentId: docRecord?.id || null,
              topic: topic.slice(0, 300),
              gradeOrLevel: gradeOrLevel.slice(0, 80),
              count,
              questionType,
            },
          });
        }
      } catch (dbErr) {
        console.warn('[AI] Không thể ghi log pending vào DB:', dbErr.message);
      }

      try {
        const result = await aiService.generateQuestions({ topic, gradeOrLevel, count, questionType });
        if (jobRecord?.id && typeof db.updateAiGenerationJob === 'function') {
          await db.updateAiGenerationJob(jobRecord.id, {
            status: 'completed',
            resultData: {
              jobType: 'generate-questions',
              documentId: docRecord?.id || null,
              model: result.model,
              suggestedTitle: result.suggestedTitle,
              suggestedSubject: result.suggestedSubject,
              questions: result.questions,
            },
          }).catch(() => {});
        }
        sendJSON(res, 200, {
          success: true,
          model: result.model,
          suggestedTitle: result.suggestedTitle,
          suggestedSubject: result.suggestedSubject,
          questions: result.questions,
        });
        return;
      } catch (aiErr) {
        if (jobRecord?.id && typeof db.updateAiGenerationJob === 'function') {
          await db.updateAiGenerationJob(jobRecord.id, {
            status: 'failed',
            resultData: {
              jobType: 'generate-questions',
              documentId: docRecord?.id || null,
              error: aiErr.message,
            },
          }).catch(() => {});
        }
        sendJSON(res, aiErr.status || 500, { success: false, message: aiErr.message });
        return;
      }
    } catch (err) {
      sendJSON(res, (err && err.status === 413) ? 413 : 400, { success: false, message: err.message || 'Yêu cầu không hợp lệ.' });
      return;
    }
  }

  // [POST] /api/ai/analyze-weakness - Chỉ chủ phòng / giáo viên đã đăng nhập
  if (method === 'POST' && pathname === '/api/ai/analyze-weakness') {
    const sessionUser = getSessionUser(req);
    if (!sessionUser) {
      sendJSON(res, 401, { success: false, message: 'Vui lòng đăng nhập tài khoản Chủ phòng để xem phân tích AI.' });
      return;
    }
    if (sessionUser.role === 'student') {
      sendJSON(res, 403, { success: false, message: 'Chỉ chủ phòng thi hoặc giáo viên mới được phân tích điểm yếu lớp học.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const pin = String(body?.pin || '').trim();
      const sessionId = String(body?.sessionId || '').trim();
      let resolvedTitle = String(body?.roomTitle || '').trim();
      let resolvedStats = body?.stats && typeof body.stats === 'object' ? body.stats : null;
      let sessionKey = sessionId || pin || resolvedTitle || 'session';

      if (pin) {
        const rawRoom = roomsManager.getRawRoom(pin);
        if (rawRoom) {
          if (!isRoomHost(sessionUser, rawRoom)) {
            sendJSON(res, 403, { success: false, message: 'Bạn không phải chủ phòng thi này.' });
            return;
          }
          resolvedStats = roomsManager.calculateExamStats(rawRoom);
          resolvedTitle = rawRoom.title || resolvedTitle || `Phòng ${pin}`;
          sessionKey = rawRoom.sessionId || pin;
        }
      }

      if (!resolvedStats && sessionId && typeof db.getHostedGameSessionById === 'function') {
        const sess = await db.getHostedGameSessionById(sessionId);
        if (!sess) {
          sendJSON(res, 404, { success: false, message: 'Không tìm thấy dữ liệu phòng thi đã tổ chức.' });
          return;
        }
        const isOwner = (sess.hostId && sess.hostId.toLowerCase() === sessionUser.username.toLowerCase())
          || (sess.hostUserId && sessionUser.userId && sess.hostUserId === sessionUser.userId)
          || isAdmin(sessionUser);
        if (!isOwner) {
          sendJSON(res, 403, { success: false, message: 'Bạn không có quyền phân tích phòng thi của người khác.' });
          return;
        }
        resolvedStats = sess.stats;
        resolvedTitle = sess.roomTitle || resolvedTitle;
        sessionKey = sess.id;
      } else if (sessionId && typeof db.getHostedGameSessionById === 'function') {
        // Verify ownership even when client supplied stats snapshot from hosted modal
        const sess = await db.getHostedGameSessionById(sessionId).catch(() => null);
        if (sess) {
          const isOwner = (sess.hostId && sess.hostId.toLowerCase() === sessionUser.username.toLowerCase())
            || (sess.hostUserId && sessionUser.userId && sess.hostUserId === sessionUser.userId)
            || isAdmin(sessionUser);
          if (!isOwner) {
            sendJSON(res, 403, { success: false, message: 'Bạn không có quyền phân tích phòng thi của người khác.' });
            return;
          }
          if (sess.stats && Array.isArray(sess.stats.questionsStats) && sess.stats.questionsStats.length > 0) {
            resolvedStats = sess.stats;
          }
          resolvedTitle = sess.roomTitle || resolvedTitle;
          sessionKey = sess.id;
        }
      }

      const compressed = aiService.buildWeaknessStatsInput({ roomTitle: resolvedTitle, stats: resolvedStats });
      if (compressed.questions.length === 0) {
        sendJSON(res, 400, { success: false, message: 'Chưa có dữ liệu thống kê câu hỏi để phân tích.' });
        return;
      }

      const cacheKey = aiService.buildWeaknessCacheKey(sessionKey, compressed);
      const memCached = aiService.getWeaknessFromMemoryCache(cacheKey);
      if (memCached) {
        sendJSON(res, 200, { success: true, model: aiService.DEFAULT_MODEL, cached: true, analysis: memCached });
        return;
      }

      if (typeof db.findCachedWeaknessAnalysis === 'function') {
        try {
          const dbCached = await db.findCachedWeaknessAnalysis(sessionUser.username, cacheKey);
          if (dbCached && dbCached.analysis) {
            aiService.setWeaknessInMemoryCache(cacheKey, dbCached.analysis);
            sendJSON(res, 200, {
              success: true,
              model: dbCached.model || aiService.DEFAULT_MODEL,
              cached: true,
              analysis: dbCached.analysis,
            });
            return;
          }
        } catch (cacheErr) {}
      }

      const rate = aiService.checkAiRateLimit(sessionUser.username, getClientIp(req));
      if (!rate.allowed) {
        sendJSON(res, 429, { success: false, message: rate.message });
        return;
      }

      let docRecord = null;
      let jobRecord = null;
      try {
        if (typeof db.createAiDocument === 'function') {
          docRecord = await db.createAiDocument({
            ownerUsername: sessionUser.username,
            ownerUserId: sessionUser.userId,
            title: `Thống kê: ${compressed.roomTitle}`.slice(0, 255),
            filePath: `ai-weakness://${sessionKey}`,
            contentText: JSON.stringify(compressed),
          });
        }
        if (typeof db.createAiGenerationJob === 'function') {
          jobRecord = await db.createAiGenerationJob({
            username: sessionUser.username,
            accountUserId: sessionUser.userId,
            status: 'pending',
            prompt: `[weakness-analysis:${sessionKey}] ${compressed.roomTitle}`,
            resultData: {
              jobType: 'weakness-analysis',
              documentId: docRecord?.id || null,
              cacheKey,
              sessionKey,
            },
          });
        }
      } catch (dbErr) {
        console.warn('[AI] Không thể ghi log weakness job vào DB:', dbErr.message);
      }

      try {
        const result = await aiService.analyzeClassWeakness({
          roomTitle: resolvedTitle,
          stats: resolvedStats,
          sessionKey,
        });
        if (jobRecord?.id && typeof db.updateAiGenerationJob === 'function') {
          await db.updateAiGenerationJob(jobRecord.id, {
            status: 'completed',
            resultData: {
              jobType: 'weakness-analysis',
              documentId: docRecord?.id || null,
              cacheKey: result.cacheKey,
              sessionKey,
              model: result.model,
              analysis: result.analysis,
            },
          }).catch(() => {});
        }
        sendJSON(res, 200, {
          success: true,
          model: result.model,
          cached: !!result.cached,
          analysis: result.analysis,
        });
        return;
      } catch (aiErr) {
        if (jobRecord?.id && typeof db.updateAiGenerationJob === 'function') {
          await db.updateAiGenerationJob(jobRecord.id, {
            status: 'failed',
            resultData: {
              jobType: 'weakness-analysis',
              documentId: docRecord?.id || null,
              cacheKey,
              error: aiErr.message,
            },
          }).catch(() => {});
        }
        sendJSON(res, aiErr.status || 500, { success: false, message: aiErr.message });
        return;
      }
    } catch (err) {
      sendJSON(res, (err && err.status === 413) ? 413 : 400, { success: false, message: err.message || 'Yêu cầu không hợp lệ.' });
      return;
    }
  }

  // ══════════════════════════════════════════════════════════
  // STATIC FILE SERVING
  // ══════════════════════════════════════════════════════════

  if (pathname.startsWith('/pin=') || pathname.startsWith('/pin/')) {
    const rawPin = pathname.replace(/^\/pin[=/]/, '');
    res.writeHead(302, { Location: '/index.html?pin=' + encodeURIComponent(rawPin) });
    res.end();
    return;
  }

  const PROTECTED_PAGES = new Set(['/dashboard.html', '/create-exam.html', '/create-room.html']);
  if (PROTECTED_PAGES.has(pathname) && !getSessionUser(req)) {
    res.writeHead(302, { Location: '/index.html?needLogin=1&redirect=' + encodeURIComponent(pathname) });
    res.end();
    return;
  }

  let decodedPathname = pathname;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch (uriErr) {
    sendRequestError(res, uriErr);
    return;
  }
  const safePath = path.normalize(decodedPathname === '/' ? '/index.html' : decodedPathname).replace(/^(\.\.[\/\\])+/, '');
  const fp = path.join(STATIC_DIR, safePath);
  const relStatic = path.relative(STATIC_DIR, fp);

  if (!relStatic || relStatic.startsWith('..') || path.isAbsolute(relStatic) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain;charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(fp);
  if (ext === '.html') {
    try {
      let content = fs.readFileSync(fp, 'utf8');
      const lanIp = getServerLanIp();
      const publicUrl = process.env.APP_URL || (host ? `${proto}://${host}` : DEFAULT_APP_URL);
      const safeJsStr = v => JSON.stringify(String(v)).replace(/</g, '\\u003c');
      const injectScript = `<script>
(function() {
  try {
    var _origFetch = window.fetch;
    Object.defineProperty(window, 'fetch', {
      get: function() { return _origFetch; },
      set: function(fn) { _origFetch = fn; },
      configurable: true,
      enumerable: true
    });
  } catch (e) {}
  window.addEventListener('error', function(e) {
    if (e && e.message && e.message.indexOf('fetch') !== -1 && e.message.indexOf('getter') !== -1) {
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      if (e.preventDefault) e.preventDefault();
      return true;
    }
  }, true);
})();
window.__SERVER_LAN_URL__ = ${safeJsStr(`http://${lanIp}:${PORT}`)};
window.__SERVER_LAN_IP__ = ${safeJsStr(lanIp)};
window.__SERVER_PUBLIC_URL__ = ${safeJsStr(publicUrl)};
</script>`;
      if (content.includes('<head>')) {
        content = content.replace('<head>', `<head>\n  ${injectScript}`);
      } else {
        content = content.replace('</head>', `${injectScript}</head>`);
      }
      res.writeHead(200, {
        'Content-Type': MIME[ext],
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0'
      });
      res.end(content);
      return;
    } catch (e) {}
  }

  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  const stream = fs.createReadStream(fp);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(404, { 'Content-Type': 'text/plain;charset=utf-8' });
      res.end('Not found');
    } else if (!res.destroyed) {
      res.destroy();
    }
  });
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  handleHttpRequest(req, res).catch(err => sendRequestError(res, err));
});
server.requestTimeout = 45000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 10000;

// Khởi chạy server và nạp cấu trúc Database
async function startServer() {
  if (!process.env.DATABASE_URL && !process.env.PGHOST && !process.env.SQL_HOST) {
    if (process.env.ALLOW_OFFLINE_MODE !== 'true') {
      console.error('❌ [Database] Lỗi nghiêm trọng: Thiếu biến môi trường DATABASE_URL để kết nối PostgreSQL.');
      process.exit(1);
    }
  }

  try {
    await runMigration();
    await auth.initAuth();
    console.log('🚀 [Database] Khởi tạo hệ thống PostgreSQL thành công!');
  } catch (err) {
    console.error('❌ [Database] Lỗi khởi tạo Database:', err.message);
    if (process.env.ALLOW_OFFLINE_MODE !== 'true') {
      process.exit(1);
    }
  }

  server.listen(PORT, '0.0.0.0', 1024, () => {
    const lanIp = getServerLanIp();
    const publicUrl = process.env.APP_URL || DEFAULT_APP_URL;
    console.log(`Mini Quiz Classroom server running at:`);
    console.log(`- Local:    http://localhost:${PORT}`);
    console.log(`- LAN:      http://${lanIp}:${PORT}`);
    console.log(`- Cloud:    ${publicUrl}`);
    console.log(`- Database: PostgreSQL (Single Source of Truth)`);
  });
}

startServer();
