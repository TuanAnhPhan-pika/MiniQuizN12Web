// PostgreSQL INT columns accept positive integers up to 2^31 - 1.
function positiveDbInteger(value) {
  return Number.isInteger(value) && value > 0 && value <= 2147483647;
}
// Shared boundary validation: never silently discard malformed questions.
function validQuestions(questions) {
  return Array.isArray(questions) && questions.length > 0 && questions.every(q => {
    if (!q || typeof q !== 'object' || Array.isArray(q) || typeof q.text !== 'string' || !q.text.trim()) return false;
    if (!Array.isArray(q.choices) || q.choices.length < 2 || !q.choices.every(c => typeof c === 'string' && c.trim())) return false;
    if (['points', 'timeLimit'].some(key => q[key] !== undefined &&
      (!positiveDbInteger(q[key])))) return false;
    const correct = Array.isArray(q.correctChoices) && q.correctChoices.length ? q.correctChoices : [q.correct];
    return correct.length > 0 && correct.every(i => Number.isInteger(i) && i >= 0 && i < q.choices.length);
  });
}
function validExamSettings(exam) {
  if (!['timePerQ', 'time_per_q', 'pointsPerQ', 'points_per_q'].every(key =>
    exam[key] === undefined || positiveDbInteger(exam[key]))) return false;
  const limits = {
    code: 50, subject: 100, author: 100, parentCode: 50, parent_code: 50,
    sharedBy: 100, shared_by: 100, sharedAt: 100, shared_at: 100, createdAt: 100,
  };
  if (!Object.entries(limits).every(([key, length]) => exam[key] === undefined ||
    (typeof exam[key] === 'string' && Array.from(exam[key]).length <= length))) return false;
  // Every quiz can also be hosted: budget the maximum consecutive-answer bonus.
  const defaultPoints = exam.pointsPerQ ?? exam.points_per_q ?? 100;
  let maximumScore = 0;
  for (const [index, question] of (exam.questions || []).entries()) {
    maximumScore += (question.points ?? defaultPoints) + Math.min(50, index * 10);
    if (!positiveDbInteger(maximumScore)) return false;
  }
  return true;
}
module.exports = { validQuestions, validExamSettings };
