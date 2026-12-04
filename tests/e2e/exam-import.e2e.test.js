const test = require('node:test'); const assert = require('node:assert/strict');
const path = require('node:path');
const { setup, addQuestion } = require('../helpers/business-e2e.cjs');
for (const [id, extension, file] of [
  ['05', 'Word', 'Mau_De_Thi_Word.docx'], ['06', 'Excel', 'Mau_De_Thi_Mini_Quiz.xlsx'], ['07', 'CSV', null],
]) test(`BIZ-${id} upload ${extension} via browser, preview and save imported questions`, { timeout: 25000 }, async t => {
  const f = await setup(t); const c = await f.editor(); const p = c.page;
  await p.click('#tab-btn-import');
  const input = file ? path.resolve('public/samples', file) : {
    name: 'quiz.csv', mimeType: 'text/csv', buffer: Buffer.from('Question,A,B,C,D,Answer\nCapital of France?,Paris,Rome,Tokyo,Hanoi,A\n'),
  };
  await p.setInputFiles('#import-file-input', input);
  await p.locator('#import-preview-section').waitFor({ state: 'visible' });
  const count = await p.locator('#import-questions-list .import-q-card').count();
  assert.ok(count > 0, 'Imported preview must contain questions');
  await p.fill('#import-exam-title', extension + ' imported');
  const saved = p.waitForResponse(r => r.url().endsWith('/api/storage/private') && r.request().method() === 'POST');
  await p.click('.btn-import-save'); assert.equal((await saved).status(), 200);
  const exam = (await f.exams(c)).find(e => e.title === extension + ' imported');
  assert.equal(exam.questions.length, count);
});
test('BIZ-08 malformed upload shows an error and preserves the question being edited', { timeout: 25000 }, async t => {
  const f = await setup(t); const { page: p } = await f.editor();
  await addQuestion(p, 'Keep this draft'); await p.click('#tab-btn-import');
  await p.setInputFiles('#import-file-input', { name: 'broken.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('not a zip file') });
  await p.waitForFunction(() => /Lỗi|lỗi|❌/.test(document.getElementById('toast').textContent));
  await p.click('#tab-btn-create');
  assert.match(await p.textContent('#questions-list'), /Keep this draft/);
});
