import { rmSync } from 'node:fs';
import type { ApiError, SessionView, StudyInput } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SessionError } from '../../src/sessions/errors.js';
import { makeConfigDir, TEST_STUDIES } from '../helpers/config.js';
import { rightQuizAnswers, submission, TIMING, validAnswers, wrongQuizAnswers } from '../helpers/participants.js';
import { openSession, seatInGame, serviceHarness, walkTo, type Harness, type Participant } from '../helpers/sessions.js';

let configDir: string;
/** Questions after the game on two pages: the main measures first. */
const PAGED_POST: NonNullable<NonNullable<StudyInput['questions']>['post']> = [
  { id: 'decided', type: 'single', text: 'Who decided?', choices: ['Me', 'Others'], page: 1 },
  { id: 'check', type: 'single', text: 'Please choose Rarely.', choices: ['Never', 'Rarely'], expected: 'rarely', page: 1 },
  { id: 'comments', type: 'text', text: 'Anything else?', required: false, page: 2 },
  { id: 'age_now', type: 'number', text: 'How old are you?', min: 18, max: 100, page: 2 },
];

beforeAll(() => {
  configDir = makeConfigDir({ 't-pages': { ...TEST_STUDIES['t-prolific'], questions: { pre: TEST_STUDIES['t-prolific'].questions.pre, post: PAGED_POST } } });
});
afterAll(() => rmSync(configDir, { recursive: true, force: true }));

function setup(study = 't-prolific'): { h: Harness; p: Participant } {
  const h = serviceHarness({ configDir });
  return { h, p: openSession(h, study) };
}

function errorOf(call: () => unknown): ApiError {
  try {
    call();
  } catch (error) {
    if (error instanceof SessionError) return error.body;
    throw error;
  }
  throw new Error('expected the call to fail');
}

function done(view: SessionView) {
  if (view.step !== 'done') throw new Error(`expected done, got ${view.step}`);
  return view.finish;
}

const studyOf = (h: Harness, p: Participant) => h.catalog.requireStudy(h.sessions.get(p.sessionId)!.studyId).study;
const rulesOf = (h: Harness, p: Participant) => {
  const s = h.sessions.get(p.sessionId)!;
  return h.catalog.rules(s.studyId, s.conditionId);
};

describe('the steps', () => {
  it('go in the study order, each recorded with its times', () => {
    const { h, p } = setup();
    const seen: string[] = [];
    let view = h.sessions.view(p.token, p.tab);
    while (view.step !== 'waiting') {
      seen.push(view.step);
      h.clock.advance(1000);
      view = h.sessions.submitStep(p.token, p.tab, submission(view.step, studyOf(h, p), rulesOf(h, p)));
    }
    expect(seen).toEqual(['consent', 'pre', 'instructions', 'quiz', 'practice']);
    const steps = h.db.steps.forSession(p.sessionId);
    expect(steps.map((s) => [s.step, s.result])).toEqual([
      ['consent', 'agreed'],
      ['pre', 'answered'],
      ['instructions', 'read'],
      ['quiz', 'passed'],
      ['practice', 'played'],
    ]);
    expect(steps[0]).toMatchObject({ shownAt: TIMING.shownAt, doneAt: TIMING.doneAt, serverAt: h.clock.t - 4000 });
    expect(steps[2]!.data).toEqual({ pages: [{ id: 'field', seconds: 4.5 }] });
    expect(steps[4]!.data).toMatchObject({ secondsPlayed: 10, presses: 14 });
    const session = h.sessions.get(p.sessionId)!;
    expect(session).toMatchObject({ step: 'waiting', queueArrivedAt: h.clock.t, outcome: null });
  });

  it('turn away a submission for a step the session is not on', () => {
    const { h, p } = setup();
    const error = errorOf(() => h.sessions.submitStep(p.token, p.tab, submission('pre', studyOf(h, p), rulesOf(h, p))));
    expect(error).toMatchObject({ error: 'wrong_step', step: 'consent', message: 'This page was out of date, so it has been brought up to date.' });
  });

  it('send a repeated submission back with the step the session is on now', () => {
    const { h, p } = setup();
    const consent = submission('consent', studyOf(h, p), rulesOf(h, p));
    h.sessions.submitStep(p.token, p.tab, consent);
    expect(errorOf(() => h.sessions.submitStep(p.token, p.tab, consent))).toMatchObject({ error: 'wrong_step', step: 'pre' });
    expect(h.db.steps.forSession(p.sessionId)).toHaveLength(1);
  });
});

describe('consent', () => {
  it('declined ends the session with outcome declined and its code', () => {
    const { h, p } = setup();
    const ended: unknown[] = [];
    h.sessions.events.on('ended', (e) => ended.push(e));
    const view = h.sessions.submitStep(p.token, p.tab, { step: 'consent', agreed: false, timing: TIMING });
    expect(done(view)).toMatchObject({ outcome: 'declined', code: 'TDECL', redirect: 'https://app.prolific.com/submissions/complete?cc=TDECL', button: 'Back to Prolific' });
    expect(h.sessions.get(p.sessionId)).toMatchObject({ step: 'done', outcome: 'declined', endedAt: h.clock.t });
    expect(ended).toEqual([{ sessionId: p.sessionId, studyId: 't-prolific', outcome: 'declined' }]);
    // Nothing more is recorded, and the same done screen comes back.
    expect(errorOf(() => h.sessions.submitStep(p.token, p.tab, { step: 'consent', agreed: true, timing: TIMING })).step).toBe('done');
    expect(done(h.sessions.view(p.token, p.tab))).toEqual(done(view));
  });
});

describe('questions before and after the game', () => {
  it('are checked: problems come back by question and nothing is stored', () => {
    const { h, p } = setup();
    walkTo(h, p, 'pre');
    const error = errorOf(() => h.sessions.submitStep(p.token, p.tab, { step: 'pre', answers: { age: 7, colour: 'green', extra: 'x' }, timing: TIMING }));
    expect(error.error).toBe('invalid');
    expect(error.problems).toEqual([
      { id: 'extra', message: 'There is no such question here.' },
      { id: 'age', message: 'Please enter a number from 18 to 100.' },
      { id: 'colour', message: 'Please choose one of the options.' },
    ]);
    expect(h.db.answers.forSession(p.sessionId, 'pre')).toEqual([]);
    expect(h.sessions.get(p.sessionId)!.step).toBe('pre');
  });

  it('are stored one row per question, cleaned, with the attention check result', () => {
    const { h, p } = setup();
    walkTo(h, p, 'pre');
    h.sessions.submitStep(p.token, p.tab, { step: 'pre', answers: { age: 30, colour: 'blue' }, timing: TIMING });
    expect(h.db.answers.forSession(p.sessionId, 'pre').map((a) => [a.questionId, a.value, a.attentionPassed])).toEqual([
      ['age', 30, null],
      ['colour', 'blue', null],
    ]);
  });

  it('after the game end the session as completed, recording a failed attention check without blocking', () => {
    const { h, p } = setup();
    walkTo(h, p, 'waiting');
    seatInGame(h, [p]);
    expect(h.sessions.gameEnded(p.sessionId, 'completed')).toBe('post');
    const view = h.sessions.view(p.token, p.tab);
    expect(view).toMatchObject({ step: 'post', saved: null });

    const answers = { ...validAnswers(studyOf(h, p).questions.post), attention: 'often', notes: '  trimmed  ' };
    const finish = done(h.sessions.submitStep(p.token, p.tab, { step: 'post', answers, timing: TIMING }));
    expect(finish).toMatchObject({ outcome: 'completed', shownAs: 'completed', code: 'TDONE' });
    const stored = h.db.answers.forSession(p.sessionId, 'post');
    expect(stored.map((a) => [a.questionId, a.value, a.attentionPassed])).toEqual([
      ['easy', 1, null],
      ['attention', 'often', false],
      ['notes', 'trimmed', null],
    ]);
    expect(h.db.steps.forSession(p.sessionId).at(-2)).toMatchObject({ step: 'post', result: 'answered', data: { attention: [{ id: 'attention', passed: false }] } });
  });

  it('may leave optional questions empty', () => {
    const { h, p } = setup();
    walkTo(h, p, 'waiting');
    seatInGame(h, [p]);
    h.sessions.gameEnded(p.sessionId, 'completed');
    done(h.sessions.submitStep(p.token, p.tab, { step: 'post', answers: { easy: 3, attention: 'rarely' }, timing: TIMING }));
    expect(h.db.answers.forSession(p.sessionId, 'post').find((a) => a.questionId === 'notes')!.value).toBeNull();
  });
});

describe('questions on several pages', () => {
  function atPost() {
    const { h, p } = setup('t-pages');
    walkTo(h, p, 'waiting');
    seatInGame(h, [p]);
    h.sessions.gameEnded(p.sessionId, 'completed');
    return { h, p };
  }
  const post = (page: number | undefined, answers: Record<string, unknown>) =>
    ({ step: 'post' as const, answers: answers as Record<string, string>, timing: TIMING, ...(page === undefined ? {} : { page }) });
  const stored = (h: Harness, p: Participant) => h.db.answers.forSession(p.sessionId, 'post').map((a) => [a.questionId, a.value, a.attentionPassed]);

  it('keep the answers of a page that was sent, even if the participant then leaves', () => {
    const { h, p } = atPost();
    const view = h.sessions.submitStep(p.token, p.tab, post(1, { decided: 'others', check: 'never' }));
    expect(view).toMatchObject({ step: 'post', saved: { decided: 'others', check: 'never' } });
    expect(stored(h, p)).toEqual([
      ['decided', 'others', null],
      ['check', 'never', false],
    ]);
    // No step ended: the session waits at the questions.
    expect(h.sessions.get(p.sessionId)!.step).toBe('post');
    expect(h.db.steps.forSession(p.sessionId).filter((s) => s.step === 'post')).toEqual([]);
  });

  it('check only the page sent, and replace the answers of a page sent again', () => {
    const { h, p } = atPost();
    expect(errorOf(() => h.sessions.submitStep(p.token, p.tab, post(1, { decided: 'others', age_now: 30 }))).problems).toEqual([
      { id: 'age_now', message: 'There is no such question here.' },
      { id: 'check', message: 'Please answer this question.' },
    ]);
    h.sessions.submitStep(p.token, p.tab, post(1, { decided: 'others', check: 'never' }));
    h.sessions.submitStep(p.token, p.tab, post(1, { decided: 'me', check: 'rarely' }));
    expect(stored(h, p)).toEqual([
      ['decided', 'me', null],
      ['check', 'rarely', true],
    ]);
  });

  it('finish the step with the last page once every page is answered', () => {
    const { h, p } = atPost();
    // The last page before the first: the first page's required answers are missing.
    expect(errorOf(() => h.sessions.submitStep(p.token, p.tab, post(2, { age_now: 30 }))).problems).toEqual([
      { id: 'decided', message: 'Please answer this question.' },
      { id: 'check', message: 'Please answer this question.' },
    ]);
    expect(h.sessions.get(p.sessionId)!.step).toBe('post');
    h.sessions.submitStep(p.token, p.tab, post(1, { decided: 'me', check: 'rarely' }));
    const finish = done(h.sessions.submitStep(p.token, p.tab, post(2, { age_now: 30, comments: '  fine ' })));
    expect(finish.outcome).toBe('completed');
    expect(stored(h, p)).toEqual([
      ['decided', 'me', null],
      ['check', 'rarely', true],
      ['comments', 'fine', null],
      ['age_now', 30, null],
    ]);
    expect(h.db.steps.forSession(p.sessionId).find((s) => s.step === 'post')).toMatchObject({ result: 'answered', data: { attention: [{ id: 'check', passed: true }] } });
  });

  it('may still be sent all at once, without a page', () => {
    const { h, p } = atPost();
    expect(done(h.sessions.submitStep(p.token, p.tab, post(undefined, { decided: 'me', check: 'rarely', age_now: 40 }))).outcome).toBe('completed');
  });
});

describe('the quiz', () => {
  it('gives feedback on wrong answers and counts the attempts', () => {
    const { h, p } = setup();
    walkTo(h, p, 'quiz');
    expect(h.sessions.view(p.token, p.tab)).toMatchObject({ step: 'quiz', quiz: { attemptsUsed: 0, attemptsLeft: 2, last: null } });
    const view = h.sessions.submitStep(p.token, p.tab, { step: 'quiz', answers: wrongQuizAnswers(studyOf(h, p), rulesOf(h, p)), timing: TIMING });
    if (view.step !== 'quiz') throw new Error('expected to stay on the quiz');
    expect(view.quiz.attemptsUsed).toBe(1);
    expect(view.quiz.attemptsLeft).toBe(1);
    expect(view.quiz.last!.passed).toBe(false);
    expect(view.quiz.last!.wrong.length).toBeGreaterThan(0);
    expect(view.quiz.last!.wrong[0]!.explanation.length).toBeGreaterThan(0);
    // The feedback is still there after a refresh.
    expect(h.sessions.view(p.token, p.tab)).toEqual(view);

    const passed = h.sessions.submitStep(p.token, p.tab, { step: 'quiz', answers: rightQuizAnswers(studyOf(h, p), rulesOf(h, p)), timing: TIMING });
    expect(passed.step).toBe('practice');
    expect(h.db.steps.forSession(p.sessionId).filter((s) => s.step === 'quiz').map((s) => s.result)).toEqual(['failed', 'passed']);
  });

  it('ends the session with failed_quiz after the last failed attempt', () => {
    const { h, p } = setup('t-sona');
    walkTo(h, p, 'quiz');
    const wrong = { step: 'quiz' as const, answers: wrongQuizAnswers(studyOf(h, p), rulesOf(h, p)), timing: TIMING };
    h.sessions.submitStep(p.token, p.tab, wrong);
    const finish = done(h.sessions.submitStep(p.token, p.tab, wrong));
    expect(finish).toMatchObject({ outcome: 'failed_quiz', title: 'Thank you for your time', code: null, button: 'Back to SONA' });
    expect(finish.redirect).toContain('survey_code=');
    expect(finish.lines[0]).toBe('Some quiz answers were still not right on the last try, so the study ends here.');
    expect(h.sessions.get(p.sessionId)).toMatchObject({ quizAttempts: 2, outcome: 'failed_quiz' });
  });

  it('grades a try once when its request is sent again, as after a lost response', () => {
    const { h, p } = setup('t-sona');
    walkTo(h, p, 'quiz');
    const wrong = { step: 'quiz' as const, answers: wrongQuizAnswers(studyOf(h, p), rulesOf(h, p)), attempt: 1, timing: TIMING };
    const first = h.sessions.submitStep(p.token, p.tab, wrong);
    const again = h.sessions.submitStep(p.token, p.tab, wrong);
    expect(again).toEqual(first);
    expect(again).toMatchObject({ step: 'quiz', quiz: { attemptsUsed: 1, attemptsLeft: 1, last: { passed: false } } });
    expect(h.db.steps.forSession(p.sessionId).filter((s) => s.step === 'quiz')).toHaveLength(1);
    // The next try is graded as the second, and with attempts: 2 it is the last.
    expect(done(h.sessions.submitStep(p.token, p.tab, { ...wrong, attempt: 2 })).outcome).toBe('failed_quiz');
  });

  it('answers a request for an older try with the session as it is, grading nothing', () => {
    const { h, p } = setup();
    walkTo(h, p, 'quiz');
    const right = rightQuizAnswers(studyOf(h, p), rulesOf(h, p));
    h.sessions.submitStep(p.token, p.tab, { step: 'quiz', answers: wrongQuizAnswers(studyOf(h, p), rulesOf(h, p)), attempt: 1, timing: TIMING });
    for (const attempt of [1, 3]) {
      expect(h.sessions.submitStep(p.token, p.tab, { step: 'quiz', answers: right, attempt, timing: TIMING })).toMatchObject({ step: 'quiz', quiz: { attemptsUsed: 1 } });
    }
    expect(h.sessions.submitStep(p.token, p.tab, { step: 'quiz', answers: right, attempt: 2, timing: TIMING }).step).toBe('practice');
  });

  it('keeps only the answers to its own questions', () => {
    const { h, p } = setup();
    walkTo(h, p, 'quiz');
    const right = rightQuizAnswers(studyOf(h, p), rulesOf(h, p));
    const padded = { ...right, ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`extra_${i}`, 'x'.repeat(200)])) };
    h.sessions.submitStep(p.token, p.tab, { step: 'quiz', answers: padded, timing: TIMING });
    const row = h.db.steps.forSession(p.sessionId).find((s) => s.step === 'quiz')!;
    expect(row).toMatchObject({ result: 'passed' });
    expect((row.data as { answers: object }).answers).toEqual(right);
  });

  it('counts an answer that is missing as wrong', () => {
    const { h, p } = setup();
    walkTo(h, p, 'quiz');
    const view = h.sessions.submitStep(p.token, p.tab, { step: 'quiz', answers: {}, timing: TIMING });
    expect(view).toMatchObject({ step: 'quiz', quiz: { attemptsUsed: 1, last: { passed: false } } });
  });
});

describe('the done screen', () => {
  const finishIn = (study: string, outcome: 'completed' | 'declined') => {
    const { h, p } = setup(study);
    if (outcome === 'declined') return done(h.sessions.submitStep(p.token, p.tab, { step: 'consent', agreed: false, timing: TIMING }));
    walkTo(h, p, 'waiting');
    seatInGame(h, [p]);
    h.sessions.gameEnded(p.sessionId, 'completed');
    return done(h.sessions.submitStep(p.token, p.tab, submission('post', studyOf(h, p), rulesOf(h, p))));
  };

  it('on Prolific shows the code and sends it back', () => {
    expect(finishIn('t-prolific', 'completed')).toMatchObject({ code: 'TDONE', redirect: 'https://app.prolific.com/submissions/complete?cc=TDONE' });
  });

  it('on SONA grants the credit', () => {
    const finish = finishIn('t-sona', 'completed');
    expect(finish).toMatchObject({ code: null, button: 'Back to SONA' });
    expect(finish.redirect).toMatch(/^https:\/\/uni\.sona-systems\.com\/webstudy_credit\.aspx\?.*survey_code=[a-z0-9]+$/);
  });

  it('on another site goes to its redirect with the outcome', () => {
    const finish = finishIn('t-generic', 'declined');
    expect(finish.redirect).toMatch(/^https:\/\/panel\.test\/done\?pid=[a-z0-9]+&outcome=declined$/);
    expect(finish.button).toBe('Back to Example panel');
  });

  it('in a lab asks the participant to tell the researcher', () => {
    const finish = finishIn('t-lab', 'completed');
    expect(finish).toMatchObject({ code: null, redirect: null, button: null });
    expect(finish.lines).toContain('Please let the researcher know that you have finished.');
  });
});
