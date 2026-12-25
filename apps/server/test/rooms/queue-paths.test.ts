// Every way out of the waiting screen, with real browsers (SDK clients): a missed ready check and
// back, a missed ready check and leave, the wait limit with start_smaller, fill_bots and release,
// a refresh that keeps the place in line, and a newer tab that takes over. The tests run one after
// another: they share queues.
import type { GameTicket, QueueNotice, QueueStatus, ReadyCheck, SessionView } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/sessions.js';
import { eventually, joinQueue, newParticipant, openInNewTab, startRoomServer, stopRoomServer, within, type RoomServer } from './helpers.js';

let server: RoomServer;
beforeAll(async () => {
  server = await startRoomServer();
});
afterAll(async () => {
  await stopRoomServer(server);
});

const kinds = (sessionId: string) =>
  server.deps.db.connections
    .forSession(sessionId)
    .filter((c) => c.place === 'queue')
    .map((c) => c.kind);

describe('a ready check', () => {
  it('that one person misses sends them to "Are you still there?"; back puts them in the queue again', async () => {
    const [a, b] = [await newParticipant(server, 'r-miss'), await newParticipant(server, 'r-miss')];
    const [qa, qb] = [await joinQueue(server, a), await joinQueue(server, b)];
    await Promise.all([qa.inbox.first('ready_check'), qb.inbox.first('ready_check')]);
    qa.room.send('ready', {});

    await qb.inbox.first('missed');
    expect(await qb.inbox.first<QueueStatus>('status', (s) => s.state === 'away')).toMatchObject({ here: 1 });
    expect(await qa.inbox.first<QueueStatus>('status', (s) => s.state === 'waiting' && s.here === 1)).toBeTruthy();
    expect(qa.inbox.all('missed')).toEqual([]);

    qb.room.send('back', {});
    const second = await Promise.all([qa, qb].map((q) => q.inbox.next<ReadyCheck>('ready_check')));
    expect(second.map((c) => c.confirmed)).toEqual([0, 0]);
    qa.room.send('ready', {});
    qb.room.send('ready', {});
    const tickets = await Promise.all([qa, qb].map((q) => q.inbox.first<GameTicket>('seated')));
    expect(tickets[0]!.roomId).toBe(tickets[1]!.roomId);
    expect(kinds(b.sessionId)).toEqual(['connect', 'ready_check', 'missed', 'back', 'ready_check', 'ready', 'seated']);
    expect(kinds(a.sessionId)).toEqual(['connect', 'ready_check', 'ready', 'ready_check', 'ready', 'seated']);
    await Promise.all([qa.room.leave(), qb.room.leave()]);
  });

  it('that one person misses and then leaves ends their session with no_group; the other waits on', async () => {
    const [a, b] = [await newParticipant(server, 'r-miss'), await newParticipant(server, 'r-miss')];
    const [qa, qb] = [await joinQueue(server, a), await joinQueue(server, b)];
    await qb.inbox.first('ready_check');
    qa.room.send('ready', {});
    await qb.inbox.first('missed');

    qb.room.send('leave', {});
    expect(await qb.inbox.first('released')).toEqual({ outcome: 'no_group' });
    // Leaving from "Are you still there?" is the participant's own choice, and the done screen says so.
    expect(server.deps.sessions.get(b.sessionId)).toMatchObject({ step: 'done', outcome: 'no_group', outcomeReason: 'left' });
    const done = await new ApiClient(server.url).view(b.token, b.tab);
    expect(done.body).toMatchObject({
      step: 'done',
      finish: { code: 'RNOGRP', reason: 'left', lines: ['You chose to leave the waiting room, so the study ends here.', 'You are paid for the time you waited.', expect.any(String), expect.any(String)] },
    });
    expect(kinds(b.sessionId)).toContain('leave');
    expect(await qa.inbox.next<QueueStatus>('status')).toMatchObject({ state: 'waiting', here: 1 });

    qa.room.send('leave', {});
    expect(await qa.inbox.first('released')).toEqual({ outcome: 'no_group' });
    await Promise.all([qa.room.leave(), qb.room.leave()]);
  });
});

describe('the wait limit', () => {
  it('with start_smaller starts a smaller group after a ready check', async () => {
    const [a, b] = [await newParticipant(server, 'r-smaller'), await newParticipant(server, 'r-smaller')];
    const [qa, qb] = [await joinQueue(server, a), await joinQueue(server, b)];
    expect(await qa.inbox.first<QueueStatus>('status')).toMatchObject({ needed: 3, smallest: 2, maxWaitSeconds: 2 });
    const check = await qa.inbox.first<ReadyCheck>('ready_check');
    expect(check.players).toBe(2);
    // Not before the longest-waiting person reached the wait limit (2 seconds).
    const arrived = server.deps.sessions.get(a.sessionId)!.queueArrivedAt!;
    const checked = server.deps.db.connections.forSession(a.sessionId).find((c) => c.kind === 'ready_check')!;
    expect(checked.at - arrived).toBeGreaterThanOrEqual(2000);
    qa.room.send('ready', {});
    qb.room.send('ready', {});
    const ticket = await qa.inbox.first<GameTicket>('seated');
    expect(server.deps.db.games.get(ticket.gameId)).toMatchObject({ humans: 2, bots: 0, conditionId: 'room-three' });
    await Promise.all([qa.room.leave(), qb.room.leave()]);
  });

  it('with fill_bots fills the empty seats with the study’s computer player', async () => {
    const a = await newParticipant(server, 'r-bots');
    const qa = await joinQueue(server, a);
    expect(await qa.inbox.first<ReadyCheck>('ready_check')).toMatchObject({ players: 1 });
    qa.room.send('ready', {});
    const ticket = await qa.inbox.first<GameTicket>('seated');
    expect(server.deps.db.games.get(ticket.gameId)).toMatchObject({ humans: 1, bots: 2 });
    const players = server.deps.db.games.players(ticket.gameId);
    expect(players.filter((p) => p.isBot).map((p) => p.policy)).toEqual(['cleaner', 'cleaner']);
    expect(players.find((p) => !p.isBot)).toMatchObject({ sessionId: a.sessionId, seat: ticket.seat });
    await qa.room.leave();
  });

  it('with release ends the session with outcome no_group', async () => {
    const a = await newParticipant(server, 'r-release');
    const qa = await joinQueue(server, a);
    expect(await qa.inbox.first('released')).toEqual({ outcome: 'no_group' });
    expect(server.deps.sessions.get(a.sessionId)).toMatchObject({ step: 'done', outcome: 'no_group', outcomeReason: 'timed_out' });
    const done = await new ApiClient(server.url).view(a.token, a.tab);
    expect(done.body).toMatchObject({ step: 'done', finish: { reason: 'timed_out', lines: expect.arrayContaining(['Not enough players joined in time, so the game could not start.']) } });
    expect(qa.inbox.last<QueueStatus>('status')!.waitedSeconds).toBeGreaterThanOrEqual(1);
    expect(kinds(a.sessionId)).toEqual(['connect', 'released']);
    await qa.room.leave();
  });
});

describe('the place in line', () => {
  it('is kept through a refresh and a new tab', async () => {
    const a = await newParticipant(server, 'r-tiny');
    const arrivedAt = server.deps.sessions.get(a.sessionId)!.queueArrivedAt;
    const first = await joinQueue(server, a);
    await first.inbox.first<QueueStatus>('status', (s) => s.waitedSeconds >= 1);
    await first.room.leave();

    // The link is opened again in a new tab: the session is still waiting, from the same arrival.
    const again = await openInNewTab(server, 'r-tiny', a);
    await expect(joinQueue(server, a)).rejects.toThrow('The study is now open in another tab or window.');
    const second = await joinQueue(server, again);
    expect((await second.inbox.first<QueueStatus>('status')).waitedSeconds).toBeGreaterThanOrEqual(1);
    expect(server.deps.sessions.get(a.sessionId)!.queueArrivedAt).toBe(arrivedAt);
    await eventually(() => server.deps.live.queues().find((q) => q.studyId === 'r-tiny')?.members[0]?.arrivedAt === arrivedAt);

    // Someone new comes: the group forms with the one who was there first.
    const b = await newParticipant(server, 'r-tiny');
    const qb = await joinQueue(server, b);
    await Promise.all([second.inbox.first('ready_check'), qb.inbox.first('ready_check')]);
    second.room.send('leave', {});
    qb.room.send('leave', {});
    await Promise.all([second.inbox.first('released'), qb.inbox.first('released')]);
    await Promise.all([second.room.leave(), qb.room.leave()]);
  });
});

describe('a newer tab', () => {
  it('closes the old tab’s queue connection with code 4000 and a notice, and the old tab does not get back in', async () => {
    const a = await newParticipant(server, 'r-tiny');
    const old = await joinQueue(server, a);
    await old.inbox.first('status');
    const closed = new Promise<number>((resolve) => old.room.onLeave(resolve));

    // The link is opened in another tab while the first one is in the waiting room.
    const fresh = await openInNewTab(server, 'r-tiny', a);
    expect(await old.inbox.first<QueueNotice>('notice')).toEqual({ kind: 'taken_over' });
    // A consented close, not the refused-join path (4002) of a browser that tried again.
    expect(await within(closed, 'The close of the old tab')).toBe(4000);
    await expect(joinQueue(server, a)).rejects.toThrow('The study is now open in another tab or window.');

    // The new tab waits on in the same place.
    const second = await joinQueue(server, fresh);
    expect(await second.inbox.first<QueueStatus>('status')).toMatchObject({ state: 'waiting', here: 1 });
    expect(kinds(a.sessionId)).toEqual(['connect', 'takeover', 'close', 'connect']);
    expect((await new ApiClient(server.url).view(fresh.token, fresh.tab)).body).toMatchObject({ step: 'waiting' } satisfies Partial<SessionView>);
    second.room.send('leave', {});
    await second.inbox.first('released');
    await second.room.leave();
  });
});

describe('joining the queue', () => {
  it('is refused in plain words for a session that is not waiting, or a page that sends nonsense', async () => {
    const a = await newParticipant(server, 'r-release');
    const qa = await joinQueue(server, a);
    await qa.inbox.first('released');
    await qa.room.leave();
    await expect(joinQueue(server, a)).rejects.toThrow('This page was out of date, so it has been brought up to date.');
    await expect(server.colyseus.sdk.joinOrCreate('queue', { token: a.token })).rejects.toThrow('The page sent something the server could not read.');
    await expect(server.colyseus.sdk.joinOrCreate('queue', { token: 'nobody', tab: 't' })).rejects.toThrow('Your place in the study could not be found.');
  });
});
