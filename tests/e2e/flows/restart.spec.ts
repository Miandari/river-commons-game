// SPEC 9 (Crash and deploy safety): on SIGTERM the server stops taking new people, lets running
// games finish (up to DRAIN_SECONDS), flushes and exits; started again on the same data folder,
// everyone ends in the right place with the right code. A crash (SIGKILL) mid-game is recovered
// at the next start as interrupted, shown as the study's onInterrupted (completed here).
import { connectionsOf, gameOf, sessionOf, stepsOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { afterGameToProlific, expectDone, intoGame, prolificDone } from '../support/journeys.js';
import type { Person } from '../support/person.js';
import { button, expectHeading, expectWaiting, joinedGame, playFor, playStarted, playToTheEnd, pressStart, waitingPictureDrawn } from '../support/screens.js';

const STUDY = 'e2e-pair';
const QUEUE_LOST = 'The waiting room cannot be reached right now. Trying again.';
const STOPPED = 'The game stopped because of a problem on our side. It was not caused by anything you did.';

/** The done screen of a game the server stopped: shown as completed (onInterrupted). */
async function expectInterruptedDone(person: Person): Promise<void> {
  const went = await expectDone(person, {
    title: 'The game had to stop',
    lines: [STOPPED],
    code: 'PAIRDONE',
    button: { label: 'Back to Prolific', host: 'app.prolific.com' },
  });
  expect(went?.href).toBe(prolificDone('PAIRDONE'));
}

test('SIGTERM while someone waits: after the restart they are back in the queue and play', async ({ servers, people }) => {
  const first = await servers.start();
  const a = await people.add('A');
  await a.open(first, STUDY);
  await expectWaiting(a.page);
  await expect(a.page.getByText('1 of 2 players are here')).toBeVisible();
  // Stop only once the page has everything it loads by itself (see assets.spec.ts for why).
  await waitingPictureDrawn(a.page);
  const before = sessionOf(first.dataDir, STUDY, a.participantId)!;

  expect(await first.stop('SIGTERM')).toBe(0);
  await expect(a.page.getByText(QUEUE_LOST)).toBeVisible({ timeout: 30_000 });
  expect(sessionOf(first.dataDir, STUDY, a.participantId)).toMatchObject({ step: 'waiting', outcome: null });

  const second = await servers.start({ dataDir: first.dataDir, configDir: first.configDir });
  // The browser joins the queue again by itself.
  await expect(a.page.getByText('1 of 2 players are here')).toBeVisible({ timeout: 45_000 });
  await expect(a.page.getByText(QUEUE_LOST)).toHaveCount(0);

  const b = await people.add('B');
  await b.open(second, STUDY);
  await Promise.all([pressStart(a.page), pressStart(b.page)]);
  await Promise.all([joinedGame(a.page), joinedGame(b.page)]);
  await Promise.all([playToTheEnd(a.page), playToTheEnd(b.page)]);
  await Promise.all([afterGameToProlific(a, 'PAIRDONE'), afterGameToProlific(b, 'PAIRDONE')]);

  const after = sessionOf(second.dataDir, STUDY, a.participantId)!;
  expect(after).toMatchObject({ outcome: 'completed', queue_arrived_at: before.queue_arrived_at });
  expectNoPageErrors([a, b]);
});

test('SIGTERM during a game: the drain lets it finish, newcomers are turned away, and after the restart everyone goes on', async ({ servers, people }) => {
  const first = await servers.start({ env: { DRAIN_SECONDS: '90' } });
  const a = await people.add('A');
  const b = await people.add('B');
  await intoGame(first, STUDY, [a, b]);
  await Promise.all([playStarted(a.page), playStarted(b.page)]);
  const gameId = sessionOf(first.dataDir, STUDY, a.participantId)!.game_id!;

  first.signal('SIGTERM');
  await first.waitForLog(/SIGTERM: shutting down/);
  // Someone new while the server drains: turned away, nothing saved.
  const c = await people.add('C');
  await c.open(first, STUDY);
  await expectHeading(c.page, 'Not open right now');
  await expect(c.page.getByText('The study is paused for now.')).toBeVisible();
  expect(sessionOf(first.dataDir, STUDY, c.participantId)).toBeUndefined();

  // The game runs to its end; then the server exits.
  await Promise.all([playToTheEnd(a.page), playToTheEnd(b.page)]);
  expect(await first.waitForExit()).toBe(0);
  expect(gameOf(first.dataDir, gameId)).toMatchObject({ status: 'ended', end_reason: 'time' });
  for (const person of [a, b]) expect(sessionOf(first.dataDir, STUDY, person.participantId)).toMatchObject({ step: 'post', outcome: null });

  await servers.start({ dataDir: first.dataDir, configDir: first.configDir });
  await Promise.all([afterGameToProlific(a, 'PAIRDONE'), afterGameToProlific(b, 'PAIRDONE')]);
  for (const person of [a, b]) {
    const session = sessionOf(first.dataDir, STUDY, person.participantId)!;
    expect(session.outcome).toBe('completed');
    expect(stepsOf(first.dataDir, session.id).map((s) => `${s.step}:${s.result}`)).toEqual(['waiting:seated', 'game:completed', 'post:answered', 'done:completed']);
  }
  // The newcomer's screen checks again every 30 seconds (or now, with "Check now") and goes on
  // once the server takes people again.
  await button(c.page, 'Check now').click({ timeout: 2000 }).catch(() => undefined);
  await expectWaiting(c.page, 45_000);
  expect(sessionOf(first.dataDir, STUDY, c.participantId)).toMatchObject({ step: 'waiting' });
  expectNoPageErrors([a, b, c]);
});

test('SIGTERM during a game with a short drain: the game is stopped, and after the restart both get the onInterrupted code', async ({ servers, people }) => {
  const first = await servers.start({ env: { DRAIN_SECONDS: '1' } });
  const a = await people.add('A');
  const b = await people.add('B');
  await intoGame(first, STUDY, [a, b]);
  await Promise.all([playStarted(a.page), playStarted(b.page)]);
  await Promise.all([playFor(a.page, 2000), playFor(b.page, 2000)]);
  const gameId = sessionOf(first.dataDir, STUDY, a.participantId)!.game_id!;

  expect(await first.stop('SIGTERM')).toBe(0);
  expect(gameOf(first.dataDir, gameId)).toMatchObject({ status: 'interrupted', end_reason: 'interrupted' });
  for (const person of [a, b]) expect(sessionOf(first.dataDir, STUDY, person.participantId)).toMatchObject({ step: 'done', outcome: 'interrupted' });

  await servers.start({ dataDir: first.dataDir, configDir: first.configDir });
  await Promise.all([expectInterruptedDone(a), expectInterruptedDone(b)]);
  const session = sessionOf(first.dataDir, STUDY, a.participantId)!;
  expect(stepsOf(first.dataDir, session.id).map((s) => `${s.step}:${s.result}`)).toEqual(['waiting:seated', 'game:interrupted', 'done:interrupted']);
  expectNoPageErrors([a, b]);
});

test('a crash during a game: the next start marks it interrupted and both get the onInterrupted code', async ({ servers, people }) => {
  const first = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  await intoGame(first, STUDY, [a, b]);
  await Promise.all([playStarted(a.page), playStarted(b.page)]);
  await Promise.all([playFor(a.page, 2000), playFor(b.page, 2000)]);
  const gameId = sessionOf(first.dataDir, STUDY, a.participantId)!.game_id!;

  await first.stop('SIGKILL');
  expect(gameOf(first.dataDir, gameId)?.status).toBe('running');

  await servers.start({ dataDir: first.dataDir, configDir: first.configDir });
  expect(gameOf(first.dataDir, gameId)).toMatchObject({ status: 'interrupted', end_reason: 'interrupted' });
  await Promise.all(
    [a, b].map(async (person) => {
      // The old game room is gone: the field says so and Continue asks where the session is now.
      const unreachable = person.page.locator('.rc-card', { hasText: 'The game could not be reached' });
      await expect(unreachable.or(person.page.locator('h1', { hasText: 'The game had to stop' }))).toBeVisible({ timeout: 60_000 });
      if (await unreachable.isVisible()) await unreachable.getByRole('button', { name: 'Continue' }).click();
      await expectInterruptedDone(person);
    }),
  );
  for (const person of [a, b]) {
    const session = sessionOf(first.dataDir, STUDY, person.participantId)!;
    expect(session).toMatchObject({ outcome: 'interrupted' });
    expect(connectionsOf(first.dataDir, session.id).filter((c) => c.place === 'game' && c.kind === 'connect')).toHaveLength(1);
  }
  expectNoPageErrors([a, b]);
});
