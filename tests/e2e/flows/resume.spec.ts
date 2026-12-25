// SPEC 0.5 before the game: a refresh, or the tab closed and the link opened again, lands on the
// same screen (the same instruction page, the quiz answers already chosen). Coming back in a new
// tab says "You are back where you left off."; a quick refresh does not.
import { sessionOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { agreeToConsent, answerBefore, button, expectHeading } from '../support/screens.js';
import { quizKey } from '../support/study.js';

const STUDY = 'e2e-prolific';
const BACK = 'You are back where you left off.';

test('a refresh and a reopened tab land on the same instruction page and keep quiz answers', async ({ servers, people }) => {
  const server = await servers.start();
  const quiz = quizKey(STUDY, server.configDir);
  const a = await people.add('A');
  await a.open(server, STUDY);
  await agreeToConsent(a.page);
  await answerBefore(a.page);
  const counter = a.page.locator('.page-count');
  await expect(counter).toHaveText(/^Page 1 of \d+$/);
  await button(a.page, 'Next').click();
  await expect(counter).toHaveText(/^Page 2 of \d+$/);
  const pageTwo = await a.page.locator('h1').textContent();

  // A quick refresh: the same page, and no note about coming back.
  await a.page.reload();
  await expect(counter).toHaveText(/^Page 2 of \d+$/);
  await expectHeading(a.page, pageTwo!);
  await expect(a.page.getByText(BACK)).toHaveCount(0);

  // The tab closed and the link opened in a new one: the same page, with the note.
  await a.closeTab();
  await a.reopen();
  await expect(a.page.locator('.page-count')).toHaveText(/^Page 2 of \d+$/);
  await expect(a.page.getByText(BACK)).toBeVisible();

  // On to the quiz: the note goes with the screen it was about.
  const total = Number(/of (\d+)/.exec((await a.page.locator('.page-count').textContent())!)![1]);
  for (let at = 2; at < total; at++) await button(a.page, 'Next').click();
  await button(a.page, 'Go to the quiz').click();
  await expectHeading(a.page, 'Questions about the rules');
  await expect(a.page.getByText(BACK)).toHaveCount(0);

  // A chosen quiz answer survives a refresh.
  const first = quiz.right[0]!;
  const choice = a.page.locator('fieldset', { hasText: first.text }).locator(`input[type=radio][value="${first.value}"]`);
  await choice.check();
  await a.page.reload();
  await expectHeading(a.page, 'Questions about the rules');
  await expect(a.page.locator('fieldset', { hasText: first.text }).locator(`input[type=radio][value="${first.value}"]`)).toBeChecked();

  expect(sessionOf(server.dataDir, STUDY, a.participantId)).toMatchObject({ step: 'quiz', opens: 4 });
  expectNoPageErrors([a]);
});
