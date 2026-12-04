const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startIsolatedServer } = require('./test-server.js');

const PASSWORD = 'Password123!';
const question = (text = 'Browser question') => ({ text, choices: ['A', 'B', 'C', 'D'], correct: 0, points: 100, timeLimit: 30 });
async function setup(t) {
  const ctx = await startIsolatedServer();
  let browser;
  t.after(async () => { if (browser) await browser.close(); await ctx.close(); });
  for (const channel of ['msedge', 'chrome', undefined]) {
    try { browser = await chromium.launch({ channel, headless: true }); break; } catch (_) {}
  }
  assert.ok(browser, 'Chromium browser required');
  async function client(username) {
    const context = await browser.newContext();
    await context.route('https://fonts.googleapis.com/**', r => r.abort());
    await context.route('https://fonts.gstatic.com/**', r => r.abort());
    let token;
    if (username) {
      if (!await ctx.auth.findUserByUsername(username)) await ctx.auth.createUser({ username, displayName: username, password: PASSWORD });
      const login = await context.request.post(ctx.baseUrl + '/api/auth/login', { data: { username, password: PASSWORD } });
      assert.equal(login.status(), 200); token = (await login.json()).token;
    }
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('dialog', dialog => dialog.accept());
    return { context, page, token, username };
  }
  async function editor(username = 'teacher_a') {
    const c = await client(username);
    await c.page.goto(ctx.baseUrl + '/create-exam.html');
    await c.page.waitForFunction(() => typeof CURRENT_USER !== 'undefined' && CURRENT_USER.length > 0 && document.getElementById('saved-exams-list').textContent.trim().length > 0);
    return c;
  }
  async function seed(c, exam = { title: 'Seed exam', questions: [question()] }, publish = false) {
    const r = await c.context.request.post(ctx.baseUrl + (publish ? '/api/storage/public/share' : '/api/storage/private'), { data: { exam } });
    assert.equal(r.status(), 200, await r.text()); return (await r.json()).exam;
  }
  async function exams(c) { return (await (await c.context.request.get(ctx.baseUrl + '/api/storage/private')).json()).exams; }
  async function room(c, options = {}) {
    const r = await c.context.request.post(ctx.baseUrl + '/api/rooms', {
      data: { title: 'Browser room', capacity: 10, questions: [question()], ...options },
    });
    assert.equal(r.status(), 200); return (await r.json()).pin;
  }
  async function join(c, pin, nick = 'Student') {
    await c.page.goto(ctx.baseUrl + '/index.html');
    await c.page.fill('#pin-input', pin);
    await c.page.click('#step-pin button.btn-join');
    await c.page.waitForSelector('#nickname-input:visible');
    await c.page.fill('#nickname-input', nick);
    await c.page.click('#step-nick button.btn-join');
    await c.page.waitForURL(/waiting-room-for-guests/);
    await c.page.waitForFunction(pin => !!sessionStorage.getItem('mqc_my_player_token_' + pin), pin);
  }
  return { ...ctx, client, editor, seed, exams, room, join, base: ctx.baseUrl };
}
async function addQuestion(page, text, multi = false) {
  await page.click(multi ? '#btn-qtype-multiple' : '#btn-qtype-single');
  await page.fill('#q-text', text);
  for (let i = 0; i < 4; i++) await page.fill('#choice-input-' + i, ['A', 'B', 'C', 'D'][i]);
  await page.check('input[name="correct-answer"][value="0"]');
  if (multi) await page.check('input[name="correct-answer"][value="2"]');
  await page.click('#btn-save-q');
  await page.locator('#questions-list .q-item-card').filter({ hasText: text }).waitFor();
}
async function saveExam(page, title) {
  await page.fill('#exam-title', title);
  const response = page.waitForResponse(r => r.url().endsWith('/api/storage/private') && r.request().method() === 'POST');
  await page.click('.btn-save-exam');
  const r = await response; assert.equal(r.status(), 200, await r.text());
  return (await r.json()).exam;
}
async function confirmDelete(page) {
  await page.locator('#simple-confirm-modal.show').waitFor();
  await page.click('#btn-simple-confirm-ok');
}
module.exports = { setup, addQuestion, saveExam, confirmDelete, question, PASSWORD };
