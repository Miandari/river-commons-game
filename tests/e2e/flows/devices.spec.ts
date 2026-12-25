// SPEC 9 (Devices) and 11: the game needs a computer. A phone or a touch tablet gets the device
// screen, and the session is not ended: the same link goes on from a computer. A narrow window is
// asked to be wider and goes on by itself once it is.
import { devices } from '@playwright/test';
import { connectionsOf, sessionOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { prolificIds } from '../support/person.js';
import { intoGame } from '../support/journeys.js';
import { agreeToConsent, expectHeading, joinedGame, playFor, playStarted } from '../support/screens.js';

const STUDY = 'e2e-prolific';
const USE_A_COMPUTER = 'Please use a computer';

/** The device rows the server wrote for a session, with their problems. */
function deviceRows(dataDir: string, sessionId: string): Array<{ problems: string[]; canFix: boolean }> {
  return connectionsOf(dataDir, sessionId)
    .filter((c) => c.place === 'http' && c.kind === 'device')
    .map((c) => {
      const detail = JSON.parse(c.detail_json!) as { problems: Array<string | { kind: string }>; canFix: boolean };
      return { problems: detail.problems.map((p) => (typeof p === 'string' ? p : p.kind)).sort(), canFix: detail.canFix };
    });
}

test('a phone gets the device screen; the session stays open and goes on from a computer', async ({ servers, people }) => {
  const server = await servers.start();
  const ids = prolificIds();
  const phone = await people.add('phone', { ids, context: { ...devices['iPhone 13'] } });
  await phone.open(server, STUDY);
  await expectHeading(phone.page, USE_A_COMPUTER);
  await expect(phone.page.getByText('This study needs a computer with a keyboard.')).toBeVisible();
  await expect(phone.page.getByText('Please open the same link on a computer.', { exact: true })).toBeVisible();
  await expect(phone.page.getByText('If you cannot, please return the study on Prolific.')).toBeVisible();
  // Nothing to press that would end anything.
  await expect(phone.page.getByRole('button')).toHaveCount(0);

  const session = sessionOf(server.dataDir, STUDY, ids.PROLIFIC_PID!)!;
  expect(session).toMatchObject({ step: 'consent', outcome: null });
  expect(JSON.parse(session.device_problems_json!).map((p: { kind: string }) => p.kind ?? p).sort()).toEqual(['mobile', 'narrow']);
  expect(deviceRows(server.dataDir, session.id)).toEqual([{ problems: ['mobile', 'narrow'], canFix: false }]);

  // The same link on a computer goes on from the first step.
  const computer = await people.add('computer', { ids });
  await computer.open(server, STUDY);
  await agreeToConsent(computer.page);
  await expectHeading(computer.page, 'Before the game');
  expect(sessionOf(server.dataDir, STUDY, ids.PROLIFIC_PID!)).toMatchObject({ id: session.id, step: 'pre', outcome: null });

  // Back on the phone: the same screen, now saying the computer goes on from where it is.
  await phone.page.goto(phone.link);
  await expectHeading(phone.page, USE_A_COMPUTER);
  await expect(phone.page.getByText('Please open the same link on a computer. You will go on from where you are now.')).toBeVisible();
  expect(sessionOf(server.dataDir, STUDY, ids.PROLIFIC_PID!)).toMatchObject({ step: 'pre', outcome: null, opens: 3 });
  expect(deviceRows(server.dataDir, session.id)).toHaveLength(2);
  expectNoPageErrors([phone, computer]);
});

test('a touch tablet as wide as a computer gets the device screen too', async ({ servers, people }) => {
  const server = await servers.start();
  const tablet = await people.add('tablet', { context: { ...devices['iPad Pro 11 landscape'] } });
  await tablet.open(server, STUDY);
  await expectHeading(tablet.page, USE_A_COMPUTER);
  await expect(tablet.page.getByText('This study needs a computer with a keyboard.')).toBeVisible();
  const session = sessionOf(server.dataDir, STUDY, tablet.participantId)!;
  expect(session).toMatchObject({ step: 'consent', outcome: null });
  expect(deviceRows(server.dataDir, session.id)).toEqual([{ problems: ['mobile'], canFix: false }]);
  expectNoPageErrors([tablet]);
});

test('a narrow window is asked to be wider and goes on once it is', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A', { context: { viewport: { width: 800, height: 700 } } });
  await a.open(server, STUDY);
  await expectHeading(a.page, 'Please make the window wider');
  await expect(
    a.page.getByText(
      'Your browser window is 800 pixels wide. The game needs at least 900. If the page is zoomed in, zooming out also makes room. Press Ctrl and the minus key, or Cmd and the minus key on a Mac.',
    ),
  ).toBeVisible();
  await expect(a.page.getByText('The study goes on by itself once the window is wide enough.')).toBeVisible();
  const session = sessionOf(server.dataDir, STUDY, a.participantId)!;
  expect(session).toMatchObject({ step: 'consent', outcome: null });
  expect(deviceRows(server.dataDir, session.id)).toEqual([{ problems: ['narrow'], canFix: true }]);

  // Still too narrow: the screen stays, with the new width.
  await a.page.setViewportSize({ width: 880, height: 700 });
  await expect(a.page.getByText('Your browser window is 880 pixels wide.', { exact: false })).toBeVisible();
  await a.page.setViewportSize({ width: 1280, height: 800 });
  await agreeToConsent(a.page);
  await expectHeading(a.page, 'Before the game');
  expect(sessionOf(server.dataDir, STUDY, a.participantId)).toMatchObject({ step: 'pre', outcome: null });
  expectNoPageErrors([a]);
});

test('opening the link on a phone while the computer waits leaves the computer its place in the waiting room', async ({ servers, people }) => {
  const server = await servers.start();
  const ids = prolificIds();
  const computer = await people.add('computer', { ids });
  await computer.open(server, 'e2e-pair');
  await expectHeading(computer.page, 'Waiting for other players');

  const phone = await people.add('phone', { ids, context: { ...devices['iPhone 13'] } });
  await phone.open(server, 'e2e-pair');
  await expectHeading(phone.page, USE_A_COMPUTER);

  // The phone cannot take part, so the computer should keep the session and its place in line.
  await expect(computer.page.locator('h1')).toHaveText('Waiting for other players', { timeout: 5000 });
  const other = await people.add('other');
  await other.open(server, 'e2e-pair');
  await expectHeading(computer.page, 'Your group is ready', 30_000);
  expectNoPageErrors([computer, phone, other]);
});

test('opening the link on a phone mid-game leaves the computer in the game', async ({ servers, people }) => {
  const server = await servers.start();
  const ids = prolificIds();
  const computer = await people.add('computer', { ids });
  const other = await people.add('other');
  const [letter] = await intoGame(server, 'e2e-pair', [computer, other]);
  await playStarted(computer.page);

  const phone = await people.add('phone', { ids, context: { ...devices['iPhone 13'] } });
  await phone.open(server, 'e2e-pair');
  await expectHeading(phone.page, USE_A_COMPUTER);
  await expect(phone.page.getByText('Please open the same link on a computer. You will go on from where you are now.')).toBeVisible();

  // The phone cannot play, so the computer should keep its seat and go on playing. The game screen's
  // heading is for screen readers only; the takeover screen would have a heading of its own.
  await playFor(computer.page, 3000);
  await expectHeading(computer.page, 'The game');
  expect(await joinedGame(computer.page, 5000)).toBe(letter);
  const session = sessionOf(server.dataDir, 'e2e-pair', ids.PROLIFIC_PID!)!;
  expect(connectionsOf(server.dataDir, session.id).filter((c) => c.place === 'game' && c.kind === 'takeover')).toEqual([]);
  expectNoPageErrors([computer, phone, other]);
});
