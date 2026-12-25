// The wait limit is the server's, not the browser's: it runs out while the browser is closed, for
// a session that never connected, and across a restart. The server's clock is moved forward
// instead of waiting.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ABSENT_GRACE_MS } from '../../src/rooms/queue/queue.js';
import { ApiClient } from '../helpers/sessions.js';
import { eventually, joinQueue, newParticipant, startRoomServer, stopRoomServer, type RoomServer } from './helpers.js';

let skew = 0;
const now = () => Date.now() + skew;
/** r-release waits 2 seconds; a closed browser gets the grace on top. */
const PAST_LIMIT_MS = 2000 + ABSENT_GRACE_MS + 500;

let server: RoomServer;
beforeAll(async () => {
  server = await startRoomServer({ now });
});
afterAll(async () => {
  await stopRoomServer(server);
});

const outcome = (s: RoomServer, sessionId: string) => s.deps.sessions.get(sessionId)?.outcome;

describe('the wait limit', () => {
  it('ends the session of a browser that closed, once the limit and the grace have passed', async () => {
    const a = await newParticipant(server, 'r-release');
    const qa = await joinQueue(server, a);
    await qa.inbox.first('status');
    await qa.room.leave();
    await eventually(() => server.deps.live.queues().find((q) => q.studyId === 'r-release')?.members[0]?.connected === false);
    expect(outcome(server, a.sessionId)).toBeNull();

    skew += PAST_LIMIT_MS;
    await eventually(() => outcome(server, a.sessionId) === 'no_group');
    const back = await new ApiClient(server.url).view(a.token, a.tab);
    expect(back.body).toMatchObject({ step: 'done', finish: { code: 'RNOGRP' } });
    await expect(joinQueue(server, a)).rejects.toThrow('This page was out of date');
  });

  it('ends the session of someone who reached the waiting step and never connected', async () => {
    const a = await newParticipant(server, 'r-release');
    await eventually(() => server.deps.live.queues().some((q) => q.members.some((m) => m.sessionId === a.sessionId)));
    skew += PAST_LIMIT_MS;
    await eventually(() => outcome(server, a.sessionId) === 'no_group');
  });

  it('runs on across a restart', async () => {
    const a = await newParticipant(server, 'r-release');
    await server.stop({ keep: true });
    server = await startRoomServer({ now, dirs: server.dirs });
    expect(server.deps.sessions.get(a.sessionId)).toMatchObject({ step: 'waiting' });
    skew += PAST_LIMIT_MS;
    await eventually(() => outcome(server, a.sessionId) === 'no_group');
  });
});
