// SPEC 9 (Waiting): every way out of the waiting room ends in a code. The wait limit with
// release, leaving, a missed ready check ("Are you still there?", then back or leave), and the
// shortfall policies start_smaller and fill_bots with the right seats.
import { connectionsOf, eventually, gameOf, playersOf, sessionOf, stepsOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { expectDone, intoGame, prolificDone } from '../support/journeys.js';
import type { Person } from '../support/person.js';
import { button, expectHeading, expectPlainWords, expectWaiting, joinedGame, playToTheEnd, pressStart } from '../support/screens.js';

const WAITED = 'You are paid for the time you waited.';

async function expectNoGroupDone(person: Person, code: string, title: string, why: string): Promise<void> {
  const went = await expectDone(person, { title, lines: [why, WAITED], code, button: { label: 'Back to Prolific', host: 'app.prolific.com' } });
  expect(went?.href).toBe(prolificDone(code));
}

test('the wait limit with release ends with the no-group code and says not enough players came', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  await a.open(server, 'e2e-wait');
  await expectWaiting(a.page);
  await expect(a.page.getByText('1 of 2 players are here')).toBeVisible();
  await expect(a.page.getByText('You wait at most 8 seconds. If no group forms by then, the study ends here for you.')).toBeVisible();
  await expectPlainWords(a.page);

  await expectNoGroupDone(a, 'WAITNOGROUP', 'No group this time', 'Not enough players joined in time, so the game could not start.');

  const session = sessionOf(server.dataDir, 'e2e-wait', a.participantId)!;
  expect(session).toMatchObject({ step: 'done', outcome: 'no_group', outcome_reason: 'timed_out' });
  const waited = stepsOf(server.dataDir, session.id).find((s) => s.step === 'waiting')!;
  expect(waited.result).toBe('no_group');
  expect(JSON.parse(waited.data_json!)).toMatchObject({ reason: 'timed_out' });
  expect(JSON.parse(waited.data_json!).waitedSeconds).toBeGreaterThanOrEqual(8);
  const released = connectionsOf(server.dataDir, session.id).find((c) => c.place === 'queue' && c.kind === 'released');
  expect(JSON.parse(released!.detail_json!)).toMatchObject({ why: 'wait_limit' });
  expectNoPageErrors([a]);
});

test('leaving the waiting room ends with the no-group code and says the person chose to leave', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  await a.open(server, 'e2e-ready');
  await expectWaiting(a.page);
  await button(a.page, 'Leave the study').click();
  await expect(a.page.getByText('Leaving ends the study for you, and you cannot come back to the waiting room. You are paid for the time you wait.')).toBeVisible();
  // "Keep waiting" takes it back.
  await button(a.page, 'Keep waiting').click();
  await expectWaiting(a.page);
  await button(a.page, 'Leave the study').click();
  await button(a.page, 'Leave now').click();

  await expectNoGroupDone(a, 'READYNOGROUP', 'You left the waiting room', 'You chose to leave the waiting room, so the study ends here.');
  const session = sessionOf(server.dataDir, 'e2e-ready', a.participantId)!;
  expect(session).toMatchObject({ outcome: 'no_group', outcome_reason: 'left' });
  expect(connectionsOf(server.dataDir, session.id).map((c) => `${c.place}:${c.kind}`)).toEqual(expect.arrayContaining(['queue:leave', 'queue:released']));
  // The same link, opened again later, shows the same done screen.
  await a.page.goto(a.link);
  await expectHeading(a.page, 'You left the waiting room');
  expectNoPageErrors([a]);
});

test('a missed ready check asks "Are you still there?", and coming back leads to a game', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  await a.open(server, 'e2e-ready');
  await b.open(server, 'e2e-ready');
  // A presses Start; B lets the 5 seconds run out.
  await pressStart(a.page);
  await expectHeading(a.page, 'You are ready');
  await expectHeading(b.page, 'Your group is ready');
  await expect(b.page).toHaveTitle('Your game is ready to start');
  await expectHeading(b.page, 'Are you still there?');
  await expect(b.page.getByText('You did not press Start in time, so you are not in the queue right now.')).toBeVisible();
  await expectPlainWords(b.page);
  // The ready check's title is gone: the tab names the screen again.
  await expect(b.page).toHaveTitle('Are you still there?: The orchard game');
  await expectWaiting(a.page);
  await expect(a.page.getByText('Not everyone pressed Start in time, so the game did not start. You are at the front of the queue.')).toBeVisible();

  // B is back: a new ready check, and both start.
  await button(b.page, 'I am still here').click();
  await Promise.all([pressStart(a.page), pressStart(b.page)]);
  await Promise.all([joinedGame(a.page), joinedGame(b.page)]);
  await Promise.all([playToTheEnd(a.page), playToTheEnd(b.page)]);
  for (const person of [a, b]) {
    const went = await expectDone(person, { title: 'Thank you', code: 'READYDONE', button: { label: 'Back to Prolific', host: 'app.prolific.com' } });
    expect(went?.href).toBe(prolificDone('READYDONE'));
  }

  const sessionB = sessionOf(server.dataDir, 'e2e-ready', b.participantId)!;
  expect(sessionB).toMatchObject({ outcome: 'completed' });
  const queueRows = connectionsOf(server.dataDir, sessionB.id).filter((c) => c.place === 'queue').map((c) => c.kind);
  expect(queueRows).toEqual(expect.arrayContaining(['ready_check', 'missed', 'back', 'ready', 'seated']));
  expect(queueRows.indexOf('missed')).toBeLessThan(queueRows.indexOf('back'));
  expectNoPageErrors([a, b]);
});

test('after a missed ready check, leaving ends with the no-group code', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  await a.open(server, 'e2e-ready');
  await b.open(server, 'e2e-ready');
  await pressStart(a.page);
  await expectHeading(b.page, 'Are you still there?', 30_000);
  await button(b.page, 'Leave the study').click();

  await expectNoGroupDone(b, 'READYNOGROUP', 'You left the waiting room', 'You chose to leave the waiting room, so the study ends here.');
  expect(sessionOf(server.dataDir, 'e2e-ready', b.participantId)).toMatchObject({ outcome: 'no_group', outcome_reason: 'left' });
  // A waits on, alone.
  await expectWaiting(a.page);
  await expect(a.page.getByText('1 of 2 players are here')).toBeVisible();
  expect(sessionOf(server.dataDir, 'e2e-ready', a.participantId)).toMatchObject({ step: 'waiting', outcome: null });
  expectNoPageErrors([a, b]);
});

test('start_smaller starts a game for the two people there when the wait runs out', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  await a.open(server, 'e2e-smaller');
  await b.open(server, 'e2e-smaller');
  await expect(a.page.getByText('2 of 4 players are here')).toBeVisible({ timeout: 20_000 });
  const letters = await Promise.all(
    [a, b].map(async (person) => {
      await pressStart(person.page, 30_000);
      return joinedGame(person.page);
    }),
  );
  expect(letters.sort()).toEqual(['A', 'B']);
  await Promise.all([playToTheEnd(a.page), playToTheEnd(b.page)]);
  for (const person of [a, b]) await expectDone(person, { title: 'Thank you', code: 'SMALLDONE', button: { label: 'Back to Prolific', host: 'app.prolific.com' } });

  const session = sessionOf(server.dataDir, 'e2e-smaller', a.participantId)!;
  expect(gameOf(server.dataDir, session.game_id!)).toMatchObject({ status: 'ended', humans: 2, bots: 0 });
  const players = playersOf(server.dataDir, session.game_id!);
  expect(players.map((p) => [p.seat, p.letter, p.is_bot])).toEqual([
    [1, 'A', 0],
    [2, 'B', 0],
  ]);
  expect(players.map((p) => p.session_id).sort()).toEqual(
    [session.id, sessionOf(server.dataDir, 'e2e-smaller', b.participantId)!.id].sort(),
  );
  expectNoPageErrors([a, b]);
});

test('fill_bots seats the one person on the leader seat and computer players on the others', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const [letter] = await intoGame(server, 'e2e-bots', [a]);
  // Seat 3 is the leader's (punishment.who: leader), so a person sits there: letter C.
  expect(letter).toBe('C');
  await expect(a.page.locator('.rc-hud kbd')).toHaveText('Space');
  await playToTheEnd(a.page);
  await expectDone(a, { title: 'Thank you', code: 'BOTSDONE', button: { label: 'Back to Prolific', host: 'app.prolific.com' } });

  const session = sessionOf(server.dataDir, 'e2e-bots', a.participantId)!;
  expect(session).toMatchObject({ outcome: 'completed', seat: 3 });
  expect(gameOf(server.dataDir, session.game_id!)).toMatchObject({ humans: 1, bots: 3 });
  expect(playersOf(server.dataDir, session.game_id!).map((p) => [p.seat, p.is_bot, p.policy, p.session_id])).toEqual([
    [1, 1, 'human_like', null],
    [2, 1, 'human_like', null],
    [3, 0, null, session.id],
    [4, 1, 'human_like', null],
  ]);
  expectNoPageErrors([a]);
});

test('a refresh during the ready check comes back to it, and the game starts', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  await a.open(server, 'e2e-ready');
  await b.open(server, 'e2e-ready');
  await expectHeading(a.page, 'Your group is ready');
  await expectHeading(b.page, 'Your group is ready');
  await b.page.reload();
  // B lands on a ready check again (the same one, or a new one if the first ended), and both start.
  await Promise.all([pressStart(a.page, 30_000), pressStart(b.page, 30_000)]);
  await Promise.all([joinedGame(a.page), joinedGame(b.page)]);
  await Promise.all([playToTheEnd(a.page), playToTheEnd(b.page)]);
  for (const person of [a, b]) await expectDone(person, { title: 'Thank you', code: 'READYDONE', button: { label: 'Back to Prolific', host: 'app.prolific.com' } });
  expectNoPageErrors([a, b]);
});

test('a browser closed in the waiting room past the wait limit ends with the no-group code', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  await a.open(server, 'e2e-wait');
  await expectWaiting(a.page);
  await a.closeTab();
  // 8 seconds of waiting, then 15 seconds of grace for a closed browser.
  await eventually('the session to end', () => sessionOf(server.dataDir, 'e2e-wait', a.participantId)?.step === 'done', 60_000);
  await a.reopen();
  await expectNoGroupDone(a, 'WAITNOGROUP', 'No group this time', 'Not enough players joined in time, so the game could not start.');
  const session = sessionOf(server.dataDir, 'e2e-wait', a.participantId)!;
  expect(session).toMatchObject({ outcome: 'no_group', outcome_reason: 'timed_out' });
  const released = connectionsOf(server.dataDir, session.id).find((c) => c.place === 'queue' && c.kind === 'released');
  expect(JSON.parse(released!.detail_json!)).toMatchObject({ why: 'wait_limit_closed' });
  expectNoPageErrors([a]);
});
