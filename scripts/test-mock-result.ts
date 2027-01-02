import assert from 'node:assert/strict';
import type { Chapter, QuizQuestion } from '../src/types/course';
import { outcomeOf, tally } from '../src/utils/mockResult';
import { sectionForQuestion } from '../src/utils/sectionQuestions';

const base = { id: 'q', q: 'q', explain: '' };
const one: QuizQuestion = { ...base, type: 'mcq', options: ['a', 'b', 'c'], answer: 1 };
const many: QuizQuestion = { ...base, type: 'mcq', options: ['a', 'b', 'c'], answer: [0, 2] };
const no: QuizQuestion = { ...base, type: 'tf', answer: true };
const short: QuizQuestion = { ...base, type: 'short', answer: 'model' };

assert.equal(outcomeOf(one, {}), 'blank');
assert.equal(outcomeOf(one, { mcq: [] }), 'blank', 'every choice taken back');
assert.equal(outcomeOf(one, { mcq: [1] }), 'right');
assert.equal(outcomeOf(many, { mcq: [2, 0] }), 'right');
assert.equal(outcomeOf(many, { mcq: [0] }), 'wrong', 'only part of the answer');
assert.equal(outcomeOf(no, {}), 'blank');
assert.equal(outcomeOf(no, { tf: false }), 'wrong', 'false is an answer');
assert.equal(outcomeOf(no, { tf: true }), 'right');
assert.equal(outcomeOf(short, { draft: '   ' }), 'blank');
assert.equal(outcomeOf(short, { draft: 'mine' }), 'pending', 'not wrong before the student judged it');
assert.equal(outcomeOf(short, { draft: 'mine', selfGrade: true }), 'right');
assert.equal(outcomeOf(short, { draft: 'mine', selfGrade: false }), 'wrong');
assert.deepEqual(tally(Array.from({ length: 7 }, () => outcomeOf(one, {}))), { right: 0, wrong: 0, blank: 7, pending: 0 });
console.log('  ✓ one category per mock exam question');

// A handed-in copy read back from storage holds copies of the questions
const asked: QuizQuestion = { id: 'asked', type: 'tf', q: 'q', answer: true, explain: '' };
const chapter = { sections: [{ id: 's1', questionIds: ['asked'] }], quiz: [asked] } as unknown as Chapter;
assert.equal(sectionForQuestion(chapter, structuredClone(asked)), 's1', '« Relire » keeps its section after a reload');
console.log('  ✓ section of a question read back');
