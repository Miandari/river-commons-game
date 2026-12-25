// A quiz try whose answer is lost on the way back (R12, R13): the server graded it, but the page
// heard nothing and sent the same answers again. The second request is for a try already graded,
// so the server must answer with that try's notes instead of grading it as the next try. Before
// the fix, a participant with one wrong answer was sent to the failed-quiz done screen, with the
// quiz code, after one try of two.
import { sessionOf, stepsOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { agreeToConsent, answerBefore, answerQuiz, expectHeading, readInstructions } from '../support/screens.js';
import { quizKey } from '../support/study.js';

const STUDY = 'e2e-prolific';
const STEP_API = '**/api/session/step';

test('the answer to a quiz try lost on the way back: the page shows that try and one more try, not the end', async ({ servers, people }) => {
  const server = await servers.start();
  const quiz = quizKey(STUDY, server.configDir);
  const a = await people.add('A');
  await a.open(server, STUDY);
  await agreeToConsent(a.page);
  await answerBefore(a.page);
  await readInstructions(a.page);

  // The first quiz request reaches the server, which grades it; then its connection is reset, so
  // the page never gets the answer and tries again.
  const quizRequests: Array<{ attempt?: number }> = [];
  let lost = 0;
  await a.page.route(STEP_API, async (route) => {
    const body = route.request().postDataJSON() as { step?: string; attempt?: number } | null;
    if (body?.step !== 'quiz') return route.continue();
    quizRequests.push(body);
    if (lost > 0) return route.continue();
    lost += 1;
    await route.fetch();
    await route.abort('connectionreset');
  });

  // One answer wrong, the rest right (the study allows two tries).
  const answers = quiz.right.map((answer, i) => (i === 0 ? quiz.wrong[0]! : answer));
  const total = answers.length;
  await answerQuiz(a.page, answers);
  await expect(a.page.getByText(`${total - 1} of ${total} answers were right. The notes below explain the others. You have one more try.`)).toBeVisible({ timeout: 30_000 });
  await expect(a.page.getByText('Not right on the last try.')).toHaveCount(1);
  await expectHeading(a.page, 'Questions about the rules');
  expect(lost).toBe(1);
  // The page sent the same try again, and said which try it was each time.
  expect(quizRequests.length).toBeGreaterThanOrEqual(2);
  expect(quizRequests.map((r) => r.attempt)).toEqual(quizRequests.map(() => 1));

  // The server counted one try, not two.
  const session = sessionOf(server.dataDir, STUDY, a.participantId)!;
  expect(session).toMatchObject({ step: 'quiz', outcome: null, quiz_attempts: 1 });
  expect(stepsOf(server.dataDir, session.id).map((s) => `${s.step}:${s.result}`)).toEqual(['consent:agreed', 'pre:answered', 'instructions:read', 'quiz:failed']);

  // The second try, all right, goes on to the practice round.
  await a.page.unroute(STEP_API);
  await answerQuiz(a.page, quiz.right);
  await expectHeading(a.page, 'Practice round');
  expect(sessionOf(server.dataDir, STUDY, a.participantId)).toMatchObject({ step: 'practice', outcome: null, quiz_attempts: 2 });
  expect(stepsOf(server.dataDir, session.id).map((s) => `${s.step}:${s.result}`).slice(3)).toEqual(['quiz:failed', 'quiz:passed']);
  expectNoPageErrors([a]);
});
