import { rmSync } from 'node:fs';
import type { ApiError, SessionView } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SessionError } from '../../src/sessions/errors.js';
import { makeConfigDir } from '../helpers/config.js';
import { openSession, seatInGame, serviceHarness, walkTo, type Harness } from '../helpers/sessions.js';

let configDir: string;
beforeAll(() => {
  configDir = makeConfigDir();
});
afterAll(() => rmSync(configDir, { recursive: true, force: true }));

function errorOf(call: () => unknown): ApiError {
  try {
    call();
  } catch (error) {
    if (error instanceof SessionError) return error.body;
    throw error;
  }
  throw new Error('expected the call to fail');
}

function finish(view: SessionView) {
  if (view.step !== 'done') throw new Error(`expected done, got ${view.step}`);
  return view.finish;
}

function waiting(h: Harness, study = 't-prolific') {
  const p = openSession(h, study);
  walkTo(h, p, 'waiting');
  return p;
}

describe('the queue', () => {
  it('looks a waiting session up by token and tab, with its rules and arrival time', () => {
    const h = serviceHarness({ configDir });
    const p = waiting(h);
    const arrived = h.clock.t;
    h.clock.advance(5000);
    const entry = h.sessions.forQueue(p.token, p.tab);
    const session = h.sessions.get(p.sessionId)!;
    expect(entry).toMatchObject({ sessionId: p.sessionId, studyId: 't-prolific', conditionId: session.conditionId, arrivedAt: arrived });
    expect(entry.study.waiting).toMatchObject({ maxWaitSeconds: 30, readySeconds: 5, onShortfall: 'release' });
    expect(entry.settings.group.size).toBe(h.catalog.rules('t-prolific', session.conditionId).settings.group.size);
    // Arriving once more does not move the participant back.
    openSession(h, 't-prolific', { tab: p.tab, query: `?PROLIFIC_PID=${session.participantId}&STUDY_ID=${'s'.repeat(24)}&SESSION_ID=${'x'.repeat(24)}` });
    expect(h.sessions.forQueue(p.token, p.tab).arrivedAt).toBe(arrived);
    h.sessions.setQueueArrival(p.sessionId, arrived - 1000);
    expect(h.sessions.forQueue(p.token, p.tab).arrivedAt).toBe(arrived - 1000);
  });

  it('refuses sessions that are not waiting, or open in a newer tab', () => {
    const h = serviceHarness({ configDir });
    const early = openSession(h, 't-prolific');
    expect(errorOf(() => h.sessions.forQueue(early.token, early.tab))).toMatchObject({ error: 'wrong_step', step: 'consent' });
    const p = waiting(h);
    expect(errorOf(() => h.sessions.forQueue(p.token, 'another-tab')).error).toBe('taken_over');
    expect(errorOf(() => h.sessions.forQueue('nope', p.tab)).error).toBe('no_session');
  });

  it('ends a session with no_group when no group forms, with its code and the waiting note', () => {
    const h = serviceHarness({ configDir });
    const p = waiting(h);
    h.clock.advance(30_000);
    h.sessions.endInQueue(p.sessionId, 'timed_out');
    const done = finish(h.sessions.view(p.token, p.tab));
    expect(done).toMatchObject({ outcome: 'no_group', reason: 'timed_out', title: 'No group this time', code: 'TNOGRP' });
    expect(done.lines.slice(0, 2)).toEqual(['Not enough players joined in time, so the game could not start.', 'You are paid for the time you waited.']);
    expect(h.sessions.get(p.sessionId)).toMatchObject({ outcome: 'no_group', outcomeReason: 'timed_out' });
    expect(h.db.steps.forSession(p.sessionId).at(-2)).toMatchObject({ step: 'waiting', result: 'no_group', data: { waitedSeconds: 30, reason: 'timed_out' } });
    // A second call (the release and a leave at once) changes nothing.
    h.sessions.endInQueue(p.sessionId, 'left');
    expect(h.db.steps.forSession(p.sessionId).filter((s) => s.step === 'done')).toHaveLength(1);
    expect(h.sessions.get(p.sessionId)!.outcomeReason).toBe('timed_out');
  });

  it('says on the done screen that a participant chose to leave the waiting room', () => {
    const h = serviceHarness({ configDir });
    const p = waiting(h);
    h.sessions.endInQueue(p.sessionId, 'left');
    const done = finish(h.sessions.view(p.token, p.tab));
    expect(done).toMatchObject({ outcome: 'no_group', reason: 'left', title: 'You left the waiting room', code: 'TNOGRP' });
    expect(done.lines.slice(0, 2)).toEqual(['You chose to leave the waiting room, so the study ends here.', 'You are paid for the time you waited.']);
    // The same words on another device: the reason is the session's, not the browser's.
    const participant = h.sessions.get(p.sessionId)!.participantId;
    const elsewhere = openSession(h, 't-prolific', { query: `?PROLIFIC_PID=${participant}&STUDY_ID=${'s'.repeat(24)}&SESSION_ID=${'x'.repeat(24)}` });
    expect(elsewhere.opened.session).toMatchObject({ step: 'done', finish: { reason: 'left', lines: expect.arrayContaining(['You chose to leave the waiting room, so the study ends here.']) } });
  });
});

describe('a game', () => {
  it('seats waiting sessions; the game room finds them by token and tab', () => {
    const h = serviceHarness({ configDir });
    const a = waiting(h, 't-quick');
    const b = waiting(h, 't-quick');
    const gameId = seatInGame(h, [a, b], 'room-7');
    expect(gameId).toBe('t-quick-0001');
    expect(h.sessions.view(b.token, b.tab)).toMatchObject({ step: 'game', game: { roomId: 'room-7', gameId, seat: 2 } });
    expect(h.sessions.forGame(b.token, b.tab)).toEqual({
      sessionId: b.sessionId,
      studyId: 't-quick',
      conditionId: 'test-short',
      gameId,
      roomId: 'room-7',
      seat: 2,
      playerId: `${gameId}-p2`,
    });
    expect(errorOf(() => h.sessions.forQueue(a.token, a.tab))).toMatchObject({ error: 'wrong_step', step: 'game' });
    expect(h.db.games.players(gameId).map((p) => [p.seat, p.playerId, p.sessionId])).toEqual([
      [1, `${gameId}-p1`, a.sessionId],
      [2, `${gameId}-p2`, b.sessionId],
    ]);
    expect(() => h.sessions.seat(a.sessionId, { gameId, roomId: 'room-7', seat: 1 })).toThrow('is at game, not waiting');
  });

  it('ends with the questions after the game for those who were there, and dropped for those away', () => {
    const h = serviceHarness({ configDir });
    const here = waiting(h);
    const away = waiting(h);
    // Each in a game of its own, as their conditions may differ.
    seatInGame(h, [here], 'room-a');
    seatInGame(h, [away], 'room-b');

    expect(h.sessions.gameEnded(here.sessionId, 'completed')).toBe('post');
    expect(h.sessions.gameEnded(here.sessionId, 'completed')).toBe('post');
    expect(h.sessions.gameEnded(away.sessionId, 'dropped')).toBe('done');
    const done = finish(h.sessions.view(away.token, away.tab));
    expect(done).toMatchObject({ outcome: 'dropped', title: 'The game has ended', code: 'TDROP' });
    expect(done.lines[0]).toBe('The game ended while you were away.');
  });

  it('without questions after it, goes straight to done with completed', () => {
    const h = serviceHarness({ configDir });
    const p = waiting(h, 't-quick');
    seatInGame(h, [p]);
    expect(h.sessions.gameEnded(p.sessionId, 'completed')).toBe('done');
    expect(h.sessions.finishFor(p.sessionId)).toMatchObject({ outcome: 'completed', code: 'TDONE' });
  });

  it('stopped by the server ends with interrupted, shown as the study says', () => {
    const h = serviceHarness({ configDir });
    const p = waiting(h);
    seatInGame(h, [p]);
    h.sessions.interrupt(p.sessionId);
    h.sessions.interrupt(p.sessionId);
    expect(h.sessions.finishFor(p.sessionId)).toMatchObject({
      outcome: 'interrupted',
      shownAs: 'completed',
      title: 'The game had to stop',
      code: 'TDONE',
      lines: expect.arrayContaining(['The game stopped because of a problem on our side. It was not caused by anything you did.']),
    });
  });

  it('gives the done screen only once a session is done', () => {
    const h = serviceHarness({ configDir });
    const p = waiting(h);
    expect(() => h.sessions.finishFor(p.sessionId)).toThrow('is not done; it is at waiting');
    expect(() => h.sessions.gameEnded(p.sessionId, 'completed')).toThrow('is at waiting, not game');
  });
});

describe('the after redirect', () => {
  it('passes the ids of the game to another survey for completed sessions', () => {
    const dir = makeConfigDir({
      't-after': {
        title: 'After',
        platform: { kind: 'prolific', completion: { completed: { code: 'AD' }, no_group: { code: 'AN' }, dropped: { code: 'AX' }, failed_quiz: { code: 'AQ' }, declined: { code: 'AC' } } },
        conditions: { list: ['test-short'] },
        steps: { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: false },
        after: { redirect: 'https://survey.example.org/s?pid={participant_id}&player={player_id}&game={game_id}&c={condition}&code={code}' },
      },
    });
    try {
      const h = serviceHarness({ configDir: dir });
      const p = openSession(h, 't-after');
      const gameId = seatInGame(h, [p]);
      h.sessions.gameEnded(p.sessionId, 'completed');
      const participant = h.sessions.get(p.sessionId)!.participantId;
      expect(h.sessions.finishFor(p.sessionId)).toMatchObject({
        code: null,
        button: 'Continue',
        redirect: `https://survey.example.org/s?pid=${participant}&player=${gameId}-p1&game=${gameId}&c=test-short&code=AD`,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('balanced assignment', () => {
  it('gives each new session the condition with the fewest counted sessions', () => {
    const h = serviceHarness({ configDir, random: () => 0 });
    const conditions = Array.from({ length: 6 }, () => h.sessions.get(openSession(h, 't-prolific').sessionId)!.conditionId);
    expect(conditions).toEqual(['test-short', 'points-2023', 'test-short', 'points-2023', 'test-short', 'points-2023']);
  });

  it('leaves out sessions that declined, failed the quiz or had an unusable device', () => {
    const h = serviceHarness({ configDir, random: () => 0 });
    const declined = openSession(h, 't-prolific');
    expect(h.sessions.get(declined.sessionId)!.conditionId).toBe('test-short');
    h.sessions.submitStep(declined.token, declined.tab, { step: 'consent', agreed: false, timing: { shownAt: 0, doneAt: 1 } });
    // test-short has no counted session, so it is chosen again.
    const next = openSession(h, 't-prolific');
    expect(h.sessions.get(next.sessionId)!.conditionId).toBe('test-short');
    expect(h.db.sessions.balanceCounts('t-prolific')).toEqual({ 'test-short': 1 });
    // A session that ends with no group still counts.
    walkTo(h, next, 'waiting');
    h.sessions.endInQueue(next.sessionId, 'timed_out');
    expect(h.db.sessions.balanceCounts('t-prolific')).toEqual({ 'test-short': 1 });
    expect(h.sessions.get(openSession(h, 't-prolific').sessionId)!.conditionId).toBe('points-2023');
  });

  it('never changes a condition once given', () => {
    const h = serviceHarness({ configDir, random: () => 0 });
    const p = openSession(h, 't-prolific');
    const condition = h.sessions.get(p.sessionId)!.conditionId;
    for (let i = 0; i < 3; i++) openSession(h, 't-prolific');
    const query = `?PROLIFIC_PID=${h.sessions.get(p.sessionId)!.participantId}&STUDY_ID=${'a'.repeat(24)}&SESSION_ID=${'b'.repeat(24)}`;
    openSession(h, 't-prolific', { query });
    expect(h.sessions.get(p.sessionId)!.conditionId).toBe(condition);
  });
});
