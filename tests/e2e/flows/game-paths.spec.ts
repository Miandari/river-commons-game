// Ways through the game step other than playing to the end: running out of health in a condition
// where that means going on at once (starvation.whenOut: leave), and finishing the questions after
// the game on a phone (only the steps up to the game need a computer).
import { devices } from '@playwright/test';
import { gameOf, playersOf, sessionOf, stepsOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { afterGameToProlific, expectDone, intoGame } from '../support/journeys.js';
import { randomId } from '../support/person.js';
import { agreeToConsent, answerAfter, continueOnResult, expectHeading, joinedGame, playToTheEnd, pressStart, resultCard } from '../support/screens.js';

test('running out of health (whenOut: leave) goes on to the questions after the game', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  await intoGame(server, 'e2e-starve', [a]);
  // Health 3 and no oranges: out three seconds into play. The card says so (or that everyone is out).
  await expect(resultCard(a.page)).toContainText(/You ran out of health|Everyone ran out of health/, { timeout: 30_000 });
  await continueOnResult(a.page).click();
  await afterGameToProlific(a, 'STARVEDONE');

  const session = sessionOf(server.dataDir, 'e2e-starve', a.participantId)!;
  expect(session).toMatchObject({ outcome: 'completed' });
  expect(stepsOf(server.dataDir, session.id).map((s) => `${s.step}:${s.result}`)).toEqual(['waiting:seated', 'game:completed', 'post:answered', 'done:completed']);
  await expect.poll(() => gameOf(server.dataDir, session.game_id!)?.end_reason, { timeout: 30_000 }).toBe('all_out');
  expect(playersOf(server.dataDir, session.game_id!)[0]).toMatchObject({ session_id: session.id });
  expectNoPageErrors([a]);
});

test('after the game, the questions and the done screen work on a phone', async ({ servers, people }) => {
  const server = await servers.start();
  const ids = { id: randomId(10) };
  const computer = await people.add('computer', { ids });
  await computer.open(server, 'e2e-sona');
  await agreeToConsent(computer.page);
  await pressStart(computer.page);
  await joinedGame(computer.page);
  await playToTheEnd(computer.page);
  await expectHeading(computer.page, 'After the game');

  const phone = await people.add('phone', { ids, context: { ...devices['iPhone 13'] } });
  await phone.open(server, 'e2e-sona');
  await answerAfter(phone.page, 'From my phone.');
  const went = await expectDone(phone, { title: 'Thank you', code: null, button: { label: 'Back to SONA', host: 'sona.e2e.test' } });
  expect(went?.searchParams.get('survey_code')).toBe(ids.id);
  expect(sessionOf(server.dataDir, 'e2e-sona', ids.id)).toMatchObject({ outcome: 'completed' });
  expectNoPageErrors([computer, phone]);
});
