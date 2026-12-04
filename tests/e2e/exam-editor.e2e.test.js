const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, addQuestion, saveExam, confirmDelete } = require('../helpers/business-e2e.cjs');

test('BIZ-01 editor creates single and multiple-choice questions and persists both', { timeout: 25000 }, async t => {
  const f = await setup(t); const { page, ...c } = await f.editor();
  await addQuestion(page, 'Single question'); await addQuestion(page, 'Multiple question', true);
  await saveExam(page, 'Mixed exam');
  const [exam] = await f.exams(c);
  assert.equal(exam.questions.length, 2);
  assert.equal(exam.questions[0].correct, 0);
  assert.deepEqual(exam.questions[1].correctChoices, [0, 2]);
});
test('BIZ-02 editing a saved question survives reload and creates a new stored version', { timeout: 25000 }, async t => {
  const f = await setup(t); const c = await f.editor(); const p = c.page;
  await addQuestion(p, 'Original'); const exam = await saveExam(p, 'Editable');
  await p.reload(); await p.locator('#saved-exams-list .btn-exam-action.edit').first().click();
  await p.locator('#questions-list [title="Chỉnh sửa"]').first().click();
  await p.fill('#q-text', 'Updated question'); await p.click('#btn-save-q');
  await saveExam(p, 'Editable'); await p.reload();
  await p.locator('#saved-exams-list .btn-exam-action.edit').first().click();
  assert.match(await p.textContent('#questions-list'), /Updated question/);
  assert.equal((await f.exams(c)).find(e => e.id === exam.id).questions[0].text, 'Updated question');
  const versions = await f.sqlitePool.query('SELECT COUNT(*) AS n FROM question_versions');
  assert.ok(Number(versions.rows[0].n) >= 2);
});
test('BIZ-03 editor adds/deletes questions and provides a way to reorder the remaining questions', { timeout: 25000 }, async t => {
  const f = await setup(t); const { page: p } = await f.editor();
  for (const q of ['First', 'Second', 'Delete me']) await addQuestion(p, q);
  await p.locator('#questions-list [title="Xóa"]').last().click(); await confirmDelete(p);
  assert.equal(await p.locator('#questions-list .q-item-card').count(), 2);
  const move = p.locator('#questions-list button').filter({ hasText: /↑|↓|Lên|Xuống/ });
  const drag = p.locator('#questions-list [draggable="true"]');
  assert.ok(await move.count() || await drag.count(), 'FEATURE GAP: no UI control for reordering questions');
  await p.locator('#questions-list [title="Chỉnh sửa"]').first().click();
  await p.fill('#q-text', 'First edited');
  if (await drag.count()) await drag.last().dragTo(drag.first());
  else await move.filter({ hasText: '↓' }).first().click();
  assert.match(await p.locator('#questions-list .q-item-card').first().textContent(), /Second/);
  await p.waitForFunction(() => {
    const list = document.getElementById('questions-list');
    const moved = list.children[1];
    const rect = moved.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    return moved.contains(document.activeElement) && rect.top >= viewport.top - 1 && rect.top < viewport.bottom;
  });
  assert.equal(await p.inputValue('#q-text'), 'First edited');
  assert.match(await p.textContent('#q-form-heading'), /2/);
  assert.equal(await p.locator('#questions-list [title="Di chuyển lên"]').first().isDisabled(), true);
  assert.equal(await p.locator('#questions-list [title="Di chuyển xuống"]').last().isDisabled(), true);
  await p.click('#btn-save-q');
  const saved = await saveExam(p, 'Reordered'); assert.equal(saved.questions[0].text, 'Second');
  assert.equal(saved.questions[1].text, 'First edited');
  await p.reload(); await p.locator('#saved-exams-list .btn-exam-action.edit').first().click();
  assert.match(await p.locator('#questions-list .q-item-card').first().textContent(), /Second/);
});
test('BIZ-04 invalid empty exam and incomplete question are refused without DB writes', { timeout: 25000 }, async t => {
  const f = await setup(t); const c = await f.editor(); const p = c.page;
  await p.click('.btn-save-exam'); assert.match(await p.textContent('#toast'), /tên đề thi/);
  await p.fill('#exam-title', 'Empty'); await p.click('.btn-save-exam');
  assert.match(await p.textContent('#toast'), /ít nhất 1 câu/);
  await p.fill('#q-text', 'Incomplete'); await p.click('#btn-save-q');
  assert.match(await p.textContent('#toast'), /đáp án/);
  assert.equal((await f.exams(c)).length, 0);
});
