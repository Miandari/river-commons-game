// The study ends early, with its own code: consent declined, or the quiz failed on every try.
import { answersOf, readDb, sessionOf, stepsOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { expectDone, prolificDone } from '../support/journeys.js';
import { agreeToConsent, answerBefore, answerQuiz, declineConsent, expectHeading, readInstructions } from '../support/screens.js';
import { quizKey } from '../support/study.js';

const STUDY = 'e2e-prolific';

test('declining consent ends the study with the declined code', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  await a.open(server, STUDY);
  await declineConsent(a.page);
  const went = await expectDone(a, {
    title: 'You chose not to take part',
    lines: ['Nothing more will be recorded.'],
    code: 'E2EDECLINED',
    button: { label: 'Back to Prolific', host: 'app.prolific.com' },
  });
  expect(went?.href).toBe(prolificDone('E2EDECLINED'));

  const session = sessionOf(server.dataDir, STUDY, a.participantId)!;
  expect(session).toMatchObject({ step: 'done', outcome: 'declined', outcome_reason: null });
  expect(stepsOf(server.dataDir, session.id).map((s) => `${s.step}:${s.result}`)).toEqual(['consent:declined', 'done:declined']);
  expect(answersOf(server.dataDir, session.id)).toEqual([]);
  expectNoPageErrors([a]);
});

test('a quiz failed on every try ends the study with the quiz code', async ({ servers, people }) => {
  const server = await servers.start();
  const quiz = quizKey(STUDY, server.configDir);
  const a = await people.add('A');
  await a.open(server, STUDY);
  await agreeToConsent(a.page);
  await answerBefore(a.page);
  await readInstructions(a.page);

  // First try: every answer wrong. The screen says how many were right and that one try is left.
  await answerQuiz(a.page, quiz.wrong);
  const total = quiz.wrong.length;
  await expect(a.page.getByText(`0 of ${total} answers were right. The notes below explain the others. You have one more try.`)).toBeVisible();
  await expect(a.page.getByText('Not right on the last try.')).toHaveCount(total);
  // Second try: still wrong.
  await answerQuiz(a.page, quiz.wrong);

  const went = await expectDone(a, {
    title: 'Thank you for your time',
    lines: ['Some quiz answers were still not right on the last try, so the study ends here.'],
    code: 'E2EQUIZ',
    button: { label: 'Back to Prolific', host: 'app.prolific.com' },
  });
  expect(went?.href).toBe(prolificDone('E2EQUIZ'));

  const session = sessionOf(server.dataDir, STUDY, a.participantId)!;
  expect(session).toMatchObject({ step: 'done', outcome: 'failed_quiz', quiz_attempts: 2 });
  expect(stepsOf(server.dataDir, session.id).map((s) => `${s.step}:${s.result}`)).toEqual([
    'consent:agreed',
    'pre:answered',
    'instructions:read',
    'quiz:failed',
    'quiz:failed',
    'done:failed_quiz',
  ]);
  expectNoPageErrors([a]);
});

test('a link without the ids, or with placeholders, says it is not complete; an unknown study says so', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A', { ids: {} });
  await a.page.goto(`${server.url}/s/${STUDY}`);
  await expectHeading(a.page, 'This study link is not complete');
  await expect(a.page.getByText('The Prolific ID is missing.')).toBeVisible();
  await expect(a.page.getByText('Please open the study again from Prolific.')).toBeVisible();

  await a.page.goto(`${server.url}/s/${STUDY}?PROLIFIC_PID={{%PROLIFIC_PID%}}&STUDY_ID={{%STUDY_ID%}}&SESSION_ID={{%SESSION_ID%}}`);
  await expectHeading(a.page, 'This study link is not complete');
  await expect(a.page.getByText('The link holds a placeholder instead of your Prolific ID.')).toBeVisible();

  await a.page.goto(`${server.url}/s/no-such-study?PROLIFIC_PID=${'a'.repeat(24)}`);
  await expectHeading(a.page, 'There is no study here');
  expect(readDb(server.dataDir, (db) => (db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n)).toBe(0);
  expectNoPageErrors([a]);
});
