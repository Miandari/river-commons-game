// Shutdown: the queues form no new groups, a game that can finish within DRAIN_SECONDS does, and
// one that cannot is stopped, saved as interrupted, and its people are told and moved on.
import type { GameEnd, GameNotice, QueueStatus } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../../src/db/index.js';
import { joinGame, joinQueue, newParticipant, seatGroup, startRoomServer, stopRoomServer, type RoomServer } from './helpers.js';

const DRAIN_SECONDS = 7;

let server: RoomServer;
beforeAll(async () => {
  server = await startRoomServer({ env: { DRAIN_SECONDS: String(DRAIN_SECONDS) } });
});
afterAll(async () => {
  await stopRoomServer(server);
});

describe('draining the rooms at shutdown', () => {
  it('lets a short game finish, interrupts one that cannot, and forms no new group', async () => {
    const short = await seatGroup(server, 'r-tiny', 2);
    const long = await seatGroup(server, 'r-long', 2);
    const shortGames = await Promise.all(short.map((g) => joinGame(server, g.p, g.ticket)));
    const longGames = await Promise.all(long.map((g) => joinGame(server, g.p, g.ticket)));
    const waiting = [await newParticipant(server, 'r-tiny'), await newParticipant(server, 'r-tiny')];
    const { dbFile } = server.deps.env;

    const started = Date.now();
    const stopping = server.server.stop();
    // Two people who were waiting come back during the drain: they are in the queue, but no game starts.
    const queues = await Promise.all(waiting.map((p) => joinQueue(server, p)));
    expect(await queues[0]!.inbox.first<QueueStatus>('status', (s) => s.here === 2)).toMatchObject({ state: 'waiting' });

    const ends = await Promise.all(shortGames.map((g) => g.inbox.first<GameEnd>('end')));
    expect(ends).toEqual([
      { reason: 'time', next: 'done' },
      { reason: 'time', next: 'done' },
    ]);
    const notices = await Promise.all(longGames.map((g) => g.inbox.first<GameNotice>('notice')));
    expect(notices).toEqual([{ kind: 'interrupted' }, { kind: 'interrupted' }]);
    await stopping;
    // The drain waited the full DRAIN_SECONDS for the long game, then stopped it (closing up after
    // that can take a few seconds on a busy machine).
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(DRAIN_SECONDS * 1000 - 200);
    expect(took).toBeLessThan(DRAIN_SECONDS * 1000 + 20_000);
    // The server is gone, so nothing more can come.
    expect(queues.flatMap((q) => q.inbox.all('ready_check'))).toEqual([]);

    const db = Db.open(dbFile);
    try {
      const shortGame = db.games.get(short[0]!.ticket.gameId)!;
      expect(shortGame).toMatchObject({ status: 'ended', endReason: 'time' });
      const longGame = db.games.get(long[0]!.ticket.gameId)!;
      expect(longGame).toMatchObject({ status: 'interrupted', endReason: 'interrupted', interruptReason: 'drain' });
      expect(longGame.summary?.players).toHaveLength(2);
      // What was played is in the players table too, as for a game that ended.
      const results = db.games.players(longGame.id).map((p) => ({ seat: p.seat, score: p.score, total: p.total, eaten: p.eaten, cleaned: p.cleaned }));
      expect(results).toEqual(longGame.summary!.players.map((p) => ({ seat: p.seat, score: p.score, total: p.total, eaten: p.eaten, cleaned: p.cleaned })));
      for (const g of short) expect(db.sessions.byId(g.p.sessionId)).toMatchObject({ step: 'done', outcome: 'completed' });
      for (const g of long) expect(db.sessions.byId(g.p.sessionId)).toMatchObject({ step: 'done', outcome: 'interrupted' });
      for (const p of waiting) expect(db.sessions.byId(p.sessionId)).toMatchObject({ step: 'waiting', outcome: null });
      // The interrupted game's rows were all written: play went on until the drain ran out.
      const positions = db.rows.positions(long[0]!.ticket.gameId);
      expect(positions.at(-1)!.t).toBeGreaterThan(DRAIN_SECONDS - 2);
      expect(db.rows.events(short[0]!.ticket.gameId).at(-1)).toMatchObject({ event: 'game_end' });
    } finally {
      db.close();
    }
  }, 120_000);
});
