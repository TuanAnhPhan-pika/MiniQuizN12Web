const test = require('node:test'); const assert = require('node:assert/strict');
const { setup, question, saveExam, confirmDelete } = require('../helpers/business-e2e.cjs');

test('BIZ-09 delete a private exam through UI and confirm archived DB state', { timeout: 25000 }, async t => {
  const f = await setup(t); const c = await f.editor(); const exam = await f.seed(c);
  await c.page.reload(); await c.page.locator('#saved-exams-list .btn-exam-action.delete').first().click();
  const deleted = c.page.waitForResponse(r => r.request().method() === 'DELETE');
  await confirmDelete(c.page); assert.equal((await deleted).status(), 200);
  await c.page.reload(); assert.equal(await c.page.locator('#saved-exams-list .btn-exam-action.edit').count(), 0);
  assert.equal((await f.sqlitePool.query('SELECT status FROM quizzes WHERE id=$1', [exam.id])).rows[0].status, 'archived');
});
test('BIZ-10 publish private exam through share modal and show it in public library', { timeout: 25000 }, async t => {
  const f = await setup(t); const c = await f.editor(); await f.seed(c, { title: 'Publish from UI', questions: [question()] });
  const p = c.page; await p.reload(); await p.click('#tab-btn-share');
  await p.locator('.btn-share-publish').first().click(); await p.locator('#share-modal.show').waitFor();
  await p.fill('#share-desc-input', 'Description from browser');
  const shared = p.waitForResponse(r => r.url().endsWith('/public/share'));
  await p.click('.btn-confirm-share'); assert.equal((await shared).status(), 200);
  await p.click('#tab-btn-library');
  await p.locator('.library-card').filter({ hasText: 'Publish from UI' }).waitFor();
  const rows = await f.sqlitePool.query('SELECT is_public FROM quizzes WHERE title=$1', ['Publish from UI']);
  assert.ok(rows.rows.some(r => r.is_public));
});
test('BIZ-11 another teacher copies through public library, edits own copy, leaves original intact', { timeout: 25000 }, async t => {
  const f = await setup(t); const author = await f.client('author');
  const original = await f.seed(author, { title: 'Original public', questions: [question('Original content')] }, true);
  const c = await f.editor('copier'); const p = c.page; await p.click('#tab-btn-library');
  await p.locator('.library-card').filter({ hasText: 'Original public' }).locator('.btn-lib-edit').click();
  await p.waitForFunction(() => document.getElementById('exam-title').value === 'Original public');
  await p.locator('#questions-list [title="Chỉnh sửa"]').first().click();
  await p.fill('#q-text', 'Edited copy content'); await p.click('#btn-save-q');
  await saveExam(p, 'My edited copy');
  const [copy] = await f.exams(c); assert.notEqual(copy.id, original.id);
  assert.equal(copy.questions[0].text, 'Edited copy content');
  const source = (await f.exams(author)).find(e => e.id === original.id);
  assert.equal(source.questions[0].text, 'Original content');
});
test('BIZ-12 other account has no edit/delete UI for the original and forged browser requests are denied', { timeout: 25000 }, async t => {
  const f = await setup(t); const author = await f.client('author');
  const original = await f.seed(author, { title: 'Owned original', questions: [question()] }, true);
  const c = await f.editor('outsider'); const p = c.page; await p.click('#tab-btn-library');
  await p.locator('.library-card').filter({ hasText: 'Owned original' }).click();
  await p.locator('#quickview-modal.show').waitFor();
  assert.equal(await p.locator('#qv-modal-actions [onclick^="loadExamForEditing"]').count(), 0);
  await p.click('#quickview-modal .btn-close-modal'); await p.click('#tab-btn-share');
  assert.equal(await p.locator('.btn-share-unshare').count(), 0);
  // Security assertions supplement the UI with forged requests from the second browser identity.
  assert.equal((await c.context.request.delete(f.base + '/api/storage/public/' + original.id)).status(), 403);
  const edit = await c.context.request.post(f.base + '/api/storage/private', { data: { exam: { ...original, title: 'Stolen' } } });
  assert.equal(edit.status(), 403);
  assert.equal((await f.exams(author)).find(e => e.id === original.id).title, 'Owned original');
});
