// SPEC 8 platform adapters, end to end: SONA (the credit link with the survey code), another panel
// (its redirect with the id and the outcome) and a lab (the researcher types the id; no redirect).
// Each plays a one-seat 6-second game.
import { sessionOf, stepsOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { expectDone, intoGame } from '../support/journeys.js';
import { randomId } from '../support/person.js';
import { agreeToConsent, answerAfter, button, expectHeading, joinedGame, playToTheEnd, pressStart } from '../support/screens.js';

test('SONA: the done button grants the credit with the survey code', async ({ servers, people }) => {
  const server = await servers.start();
  const code = randomId(10);
  const a = await people.add('A', { ids: { id: code } });
  await a.open(server, 'e2e-sona');
  await agreeToConsent(a.page);
  await pressStart(a.page);
  await joinedGame(a.page);
  await playToTheEnd(a.page);
  await answerAfter(a.page);
  const went = await expectDone(a, {
    title: 'Thank you',
    lines: ['You have finished the study.', 'The button takes you back to SONA, where your credit is recorded.'],
    code: null,
    button: { label: 'Back to SONA', host: 'sona.e2e.test' },
  });
  expect(went?.href).toBe(`https://sona.e2e.test/webstudy_credit.aspx?experiment_id=7&credit_token=e2etoken&survey_code=${code}`);

  const session = sessionOf(server.dataDir, 'e2e-sona', code)!;
  expect(session).toMatchObject({ platform: 'sona', step: 'done', outcome: 'completed' });
  expect(stepsOf(server.dataDir, session.id).map((s) => `${s.step}:${s.result}`)).toEqual([
    'consent:agreed',
    'waiting:seated',
    'game:completed',
    'post:answered',
    'done:completed',
  ]);
  expectNoPageErrors([a]);
});

test('another panel: the done button goes back with the id and the outcome', async ({ servers, people }) => {
  const server = await servers.start();
  const pid = `p-${randomId(8)}`;
  const a = await people.add('A', { ids: { pid } });
  await intoGame(server, 'e2e-generic', [a]);
  await playToTheEnd(a.page);
  await answerAfter(a.page, 'Fine.');
  const went = await expectDone(a, {
    title: 'Thank you',
    lines: ['You have finished the study.', 'Use the button to continue.'],
    code: null,
    button: { label: 'Back to Test panel', host: 'panel.e2e.test' },
  });
  expect(went?.href).toBe(`https://panel.e2e.test/finish?pid=${pid}&outcome=completed`);
  expect(sessionOf(server.dataDir, 'e2e-generic', pid)).toMatchObject({ platform: 'generic', outcome: 'completed' });
  expectNoPageErrors([a]);
});

test('a lab: the researcher types the id, and the done screen sends nobody anywhere', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A', { ids: {} });
  await a.page.goto(`${server.url}/s/e2e-lab`);
  await expectHeading(a.page, 'Start a session');
  await expect(a.page.getByText('This page is for the researcher. Type the participant’s ID to begin.')).toBeVisible();
  const field = a.page.getByLabel('Participant ID');

  // Nothing typed, then an id with characters the lab does not allow.
  await button(a.page, 'Start').click();
  await expect(a.page.getByText('Please type the participant ID.')).toBeVisible();
  await field.fill('lab 07!');
  await button(a.page, 'Start').click();
  await expect(a.page.getByText('This ID does not look right. It may use letters, digits, hyphens and underscores. Please check it and type it again.')).toBeVisible();

  const id = `lab-${randomId(6)}`;
  await field.fill(id);
  await button(a.page, 'Start').click();
  await agreeToConsent(a.page);
  // The typed id is now in the address, so a refresh keeps the session.
  expect(new URL(a.page.url()).searchParams.get('participant')).toBe(id);
  a.link = a.page.url();
  await pressStart(a.page);
  await joinedGame(a.page);
  await playToTheEnd(a.page);
  await answerAfter(a.page);
  await expectDone(a, {
    title: 'Thank you',
    lines: ['You have finished the study.', 'Please let the researcher know that you have finished.'],
    code: null,
    button: null,
  });
  expect(a.external).toEqual([]);
  expect(sessionOf(server.dataDir, 'e2e-lab', id)).toMatchObject({ platform: 'lab', participant_id: id, outcome: 'completed' });

  // The same id again shows the same done screen.
  await a.page.goto(a.link);
  await expectHeading(a.page, 'Thank you');

  // The next participant on the same computer: the bare link asks for a new id and starts a new session.
  await a.page.goto(`${server.url}/s/e2e-lab`);
  await expectHeading(a.page, 'Start a session');
  const next = `lab-${randomId(6)}`;
  await a.page.getByLabel('Participant ID').fill(next);
  await button(a.page, 'Start').click();
  await expectHeading(a.page, 'Consent to take part');
  const second = sessionOf(server.dataDir, 'e2e-lab', next)!;
  expect(second).toMatchObject({ step: 'consent', outcome: null });
  expect(second.id).not.toBe(sessionOf(server.dataDir, 'e2e-lab', id)!.id);
  expectNoPageErrors([a]);
});
