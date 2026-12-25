// SPEC 0.5 and 9 (Reconnection): anyone can refresh, close the tab or open a second one at any
// moment and come back with the same link to the same place, the same seat in the same game.
// Away for more than 15 seconds when the game ends is dropped; back by then is completed.
import { connectionsOf, eventKindsOf, eventsOf, eventually, gameOf, sessionOf, stepsOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { afterGameToProlific, expectDone, intoGame, prolificDone, stayAway } from '../support/journeys.js';
import {
  button,
  continueOnResult,
  expectHeading,
  expectWaiting,
  joinedGame,
  playFor,
  playStarted,
  playToTheEnd,
  playWhile,
  pressStart,
} from '../support/screens.js';

const STUDY = 'e2e-pair';
const TAKEN_OVER = 'This study is open in another tab';

test('a refresh mid-game and a tab closed for 10 s both come back to the same seat; a refresh on the result goes on', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  const [letterA, letterB] = await intoGame(server, STUDY, [a, b]);
  await Promise.all([playStarted(a.page), playStarted(b.page)]);
  const seatA = sessionOf(server.dataDir, STUDY, a.participantId)!;
  const seatB = sessionOf(server.dataDir, STUDY, b.participantId)!;

  // A refreshes; B closes the tab, stays away 10 seconds and opens the link again.
  await Promise.all([
    (async () => {
      await playFor(a.page, 2000);
      await a.page.reload();
      expect(await joinedGame(a.page)).toBe(letterA);
    })(),
    (async () => {
      await playFor(b.page, 1000);
      await b.closeTab();
      await eventually('the server to see B go', () => connectionsOf(server.dataDir, seatB.id).some((c) => c.place === 'game' && c.kind === 'disconnect'));
      await stayAway(10_000);
      await b.reopen();
      expect(await joinedGame(b.page)).toBe(letterB);
    })(),
  ]);

  await Promise.all([
    (async () => {
      // A refreshes on the result card instead of pressing Continue: the questions after come next.
      const result = continueOnResult(a.page);
      await playWhile(a.page, async () => !(await result.isVisible().catch(() => false)));
      await a.page.reload();
    })(),
    playToTheEnd(b.page),
  ]);
  await Promise.all([afterGameToProlific(a, 'PAIRDONE'), afterGameToProlific(b, 'PAIRDONE')]);

  for (const [before, person] of [
    [seatA, a],
    [seatB, b],
  ] as const) {
    const after = sessionOf(server.dataDir, STUDY, person.participantId)!;
    expect(after).toMatchObject({ outcome: 'completed', game_id: before.game_id, seat: before.seat, player_id: before.player_id });
  }
  // B was away about 10 seconds and came back as a reconnection of the same seat.
  const backB = connectionsOf(server.dataDir, seatB.id).filter((c) => c.place === 'game' && c.kind === 'reconnect');
  expect(backB).toHaveLength(1);
  expect(JSON.parse(backB[0]!.detail_json!).awaySeconds).toBeGreaterThanOrEqual(10);
  expect(eventKindsOf(server.dataDir, seatB.game_id!, seatB.player_id!)).toEqual(expect.arrayContaining(['join', 'disconnect', 'reconnect']));
  // A's reload either replaced the old connection at once or came back after it closed.
  const gameRowsA = connectionsOf(server.dataDir, seatA.id).filter((c) => c.place === 'game').map((c) => c.kind);
  expect(gameRowsA[0]).toBe('connect');
  expect(gameRowsA.some((k) => k === 'reconnect' || k === 'takeover')).toBe(true);
  expect(stepsOf(server.dataDir, seatA.id).map((s) => `${s.step}:${s.result}`)).toContain('game:completed');
  expectNoPageErrors([a, b]);
});

test('away for more than 15 s at the end is dropped; away as long but back in time is completed', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');
  const [letterA] = await intoGame(server, STUDY, [a, b]);
  await Promise.all([playStarted(a.page), playStarted(b.page)]);
  const sessionA = sessionOf(server.dataDir, STUDY, a.participantId)!;
  const sessionB = sessionOf(server.dataDir, STUDY, b.participantId)!;

  // Both close their tabs as play starts. A comes back after 17 seconds (13 are left); B stays away.
  await Promise.all([a.closeTab(), b.closeTab()]);
  await eventually('both disconnects', () =>
    [sessionA, sessionB].every((s) => connectionsOf(server.dataDir, s.id).some((c) => c.place === 'game' && c.kind === 'disconnect')),
  );
  await stayAway(17_000);
  await a.reopen();
  expect(await joinedGame(a.page)).toBe(letterA);
  await playToTheEnd(a.page);
  await afterGameToProlific(a, 'PAIRDONE');

  await eventually('the game to end', () => gameOf(server.dataDir, sessionA.game_id!)?.status === 'ended', 60_000);
  expect(sessionOf(server.dataDir, STUDY, b.participantId)).toMatchObject({ step: 'done', outcome: 'dropped' });

  // B opens the link after the end: the done screen with the dropped code.
  await b.reopen();
  const went = await expectDone(b, {
    title: 'The game has ended',
    lines: ['The game ended while you were away.'],
    code: 'PAIRDROPPED',
    button: { label: 'Back to Prolific', host: 'app.prolific.com' },
  });
  expect(went?.href).toBe(prolificDone('PAIRDROPPED'));

  expect(sessionOf(server.dataDir, STUDY, a.participantId)).toMatchObject({ outcome: 'completed' });
  const awayA = connectionsOf(server.dataDir, sessionA.id).find((c) => c.place === 'game' && c.kind === 'reconnect');
  expect(JSON.parse(awayA!.detail_json!).awaySeconds).toBeGreaterThan(15);
  expect(stepsOf(server.dataDir, sessionB.id).map((s) => `${s.step}:${s.result}`)).toEqual(['waiting:seated', 'game:dropped', 'done:dropped']);
  // While nobody was connected the game went on: trash kept appearing, and it ran to its time.
  const events = eventsOf(server.dataDir, sessionA.game_id!);
  const lastGone = Math.max(...events.filter((e) => e.event === 'disconnect').map((e) => e.tick));
  const back = events.find((e) => e.event === 'reconnect' && e.player_id === sessionA.player_id)!.tick;
  expect(events.filter((e) => e.event === 'trash_appears' && e.tick > lastGone && e.tick < back).length).toBeGreaterThan(5);
  expect(gameOf(server.dataDir, sessionA.game_id!)).toMatchObject({ end_reason: 'time' });
  expectNoPageErrors([a, b]);
});

test('a second tab takes over in the waiting room and in the game, and the old tab says so', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  const b = await people.add('B');

  // In the waiting room: A opens the link again in another tab.
  await a.open(server, STUDY);
  await expectWaiting(a.page);
  const oldA = await a.openSecondTab();
  await expectHeading(oldA, TAKEN_OVER);
  await expect(oldA.getByText('The study was opened again in another tab or window. Please go on there.')).toBeVisible();
  await expectWaiting(a.page);

  // "Go on in this tab" in the old tab takes the session back, and the newer tab says so in turn.
  await button(oldA, 'Go on in this tab').click();
  await expectWaiting(oldA);
  await expectHeading(a.page, TAKEN_OVER);
  await a.page.close();
  a.page = oldA;

  // B arrives; both start.
  await b.open(server, STUDY);
  await Promise.all([pressStart(a.page), pressStart(b.page)]);
  const [letterA, letterB] = await Promise.all([joinedGame(a.page), joinedGame(b.page)]);
  await playStarted(b.page);
  await playFor(b.page, 2000);

  // In the game: B opens a second tab, which takes the seat; the old one says so.
  const oldB = await b.openSecondTab();
  await expectHeading(oldB, TAKEN_OVER);
  expect(await joinedGame(b.page)).toBe(letterB);

  await Promise.all([playToTheEnd(a.page), playToTheEnd(b.page)]);
  await Promise.all([afterGameToProlific(a, 'PAIRDONE'), afterGameToProlific(b, 'PAIRDONE')]);
  // The old tab never came back to life by itself.
  await expectHeading(oldB, TAKEN_OVER);
  await expect(continueOnResult(oldB)).toHaveCount(0);

  const sessionA = sessionOf(server.dataDir, STUDY, a.participantId)!;
  const sessionB = sessionOf(server.dataDir, STUDY, b.participantId)!;
  expect(letterA).not.toBe(letterB);
  for (const s of [sessionA, sessionB]) expect(s.outcome).toBe('completed');
  const rowsA = connectionsOf(server.dataDir, sessionA.id);
  expect(rowsA.filter((c) => c.place === 'http' && c.kind === 'takeover')).toHaveLength(2);
  expect(rowsA.some((c) => c.place === 'queue' && c.kind === 'takeover')).toBe(true);
  const rowsB = connectionsOf(server.dataDir, sessionB.id);
  expect(rowsB.filter((c) => c.place === 'http' && c.kind === 'takeover')).toHaveLength(1);
  expect(rowsB.some((c) => c.place === 'game' && c.kind === 'takeover')).toBe(true);
  expect(sessionB.opens).toBe(2);
  expectNoPageErrors([a, b]);
});
