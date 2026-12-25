// SPEC 9 (Admin API): a paused study turns new people away and lets people already in go on;
// resuming takes new people again. Paused and resumed with the switch on the admin overview.
import { readDb, sessionOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { signIn, studyCard } from '../support/admin-pages.js';
import { agreeToConsent, answerBefore, button, expectHeading } from '../support/screens.js';

const STUDY = 'e2e-prolific';

function paused(dataDir: string): boolean {
  return readDb(dataDir, (db) => (db.prepare('SELECT paused FROM studies WHERE id = ?').get(STUDY) as { paused: number }).paused === 1);
}

test('a paused study turns new people away, lets people already in go on, and takes people again when resumed', async ({ servers, people }) => {
  const server = await servers.start();
  const inside = await people.add('inside');
  await inside.open(server, STUDY);
  await expectHeading(inside.page, 'Consent to take part');

  const researcher = await people.add('researcher', { ids: {} });
  await signIn(researcher.page, server);
  const card = studyCard(researcher.page, STUDY);
  await expect(card.getByText('Taking participants.')).toBeVisible();
  await button(card, 'Pause').click();
  await expect(card.getByText('Paused: new participants are turned away.')).toBeVisible();
  expect(paused(server.dataDir)).toBe(true);

  // Someone new is turned away, and no session is made.
  const newcomer = await people.add('newcomer');
  await newcomer.open(server, STUDY);
  await expectHeading(newcomer.page, 'Not open right now');
  await expect(newcomer.page.getByText('The study is paused for now.')).toBeVisible();
  await expect(newcomer.page.getByText('You can leave this page open. It goes on by itself when the study opens again, which may not be soon.')).toBeVisible();
  // A pause can last, so the page says how to stop waiting on Prolific.
  await expect(newcomer.page.getByText('If you cannot wait, please return the study on Prolific. Nothing has been recorded.')).toBeVisible();
  expect(sessionOf(server.dataDir, STUDY, newcomer.participantId)).toBeUndefined();

  // Someone already in goes on, also after a refresh.
  await agreeToConsent(inside.page);
  await expectHeading(inside.page, 'Before the game');
  await inside.page.reload();
  await answerBefore(inside.page);
  await expect(inside.page.locator('.page-count')).toHaveText(/^Page 1 of \d+$/);
  expect(sessionOf(server.dataDir, STUDY, inside.participantId)).toMatchObject({ step: 'instructions', outcome: null });

  // Resumed: the newcomer's "Check now" lets them in.
  await button(card, 'Resume').click();
  await expect(card.getByText('Taking participants.')).toBeVisible();
  expect(paused(server.dataDir)).toBe(false);
  await button(newcomer.page, 'Check now').click();
  await expectHeading(newcomer.page, 'Consent to take part');
  expect(sessionOf(server.dataDir, STUDY, newcomer.participantId)).toMatchObject({ step: 'consent', outcome: null });
  expectNoPageErrors([inside, researcher, newcomer]);
});
