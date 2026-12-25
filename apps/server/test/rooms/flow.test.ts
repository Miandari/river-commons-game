// A full group of the local-test study, from the queue through the ready check to the end of a
// short game (test-short), with everything the game leaves in the database.
import { CONTROL_KINDS, createGame, settingsHash, step, type ControlKind, type GameEvent, type Input, type PositionRow } from '@river/engine';
import type { GameEnd, GameSnapshot, GameTicket, GameWelcome, QueueStatus, ReadyCheck, SessionView } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GameWriter } from '../../src/db/writer.js';
import { seatSpecs } from '../../src/rooms/plan.js';
import { ApiClient } from '../helpers/sessions.js';
import { eventually, joinGame, joinQueue, newParticipant, startRoomServer, stopRoomServer, type RoomServer } from './helpers.js';

let server: RoomServer;
beforeAll(async () => {
  server = await startRoomServer();
});
afterAll(async () => {
  await stopRoomServer(server);
});

describe('a full group of local-test', () => {
  it('goes from the queue through a ready check to the end of the game, and every session lands on the right step', async () => {
    const written: { events: GameEvent[]; positions: PositionRow[] } = { events: [], positions: [] };
    const add = GameWriter.prototype.add;
    const spy = vi.spyOn(GameWriter.prototype, 'add').mockImplementation(function (this: GameWriter, rows) {
      written.events.push(...rows.events);
      written.positions.push(...rows.positions);
      add.call(this, rows);
    });
    const { deps } = server;
    const api = new ApiClient(server.url);

    // Both walk the study's steps over HTTP, then wait.
    const people = [await newParticipant(server, 'local-test'), await newParticipant(server, 'local-test')];
    const queues = await Promise.all(people.map((p) => joinQueue(server, p)));
    const status = await queues[1]!.inbox.first<QueueStatus>('status');
    expect(status).toMatchObject({ needed: 2, smallest: 2, maxWaitSeconds: 30, state: expect.stringMatching(/waiting|checking/) });
    const listed = await eventually(() => deps.live.queues().find((q) => q.studyId === 'local-test' && q.members.length === 2));
    expect(listed.members.every((m) => m.connected)).toBe(true);

    // The ready check, confirmed by both.
    const checks = await Promise.all(queues.map((q) => q.inbox.first<ReadyCheck>('ready_check')));
    expect(checks[0]).toEqual({ secondsLeft: 10, players: 2, confirmed: 0, youConfirmed: false });
    queues[0]!.room.send('ready', {});
    expect(await queues[1]!.inbox.first<ReadyCheck>('ready_check', (c) => c.confirmed === 1)).toMatchObject({ youConfirmed: false });
    queues[1]!.room.send('ready', {});
    const tickets = await Promise.all(queues.map((q) => q.inbox.first<GameTicket>('seated')));
    expect(tickets[0]!.roomId).toBe(tickets[1]!.roomId);
    expect(tickets.map((t) => t.seat).sort()).toEqual([1, 2]);
    await Promise.all(queues.map((q) => q.room.leave()));

    // The session says where the game is, so a refresh lands there.
    const view = await api.view(people[0]!.token, people[0]!.tab);
    expect(view.body).toMatchObject({ step: 'game', game: tickets[0] } satisfies Partial<SessionView>);
    const { gameId } = tickets[0]!;

    const games = await Promise.all(people.map((p, i) => joinGame(server, p, tickets[i]!)));
    const welcomes = await Promise.all(games.map((g) => g.inbox.first<GameWelcome>('welcome')));
    expect(welcomes.map((w) => w.seat)).toEqual(tickets.map((t) => t.seat));
    expect(welcomes[0]).toMatchObject({ gameId, tickRate: 30 });
    const live = await eventually(() => deps.live.game(gameId)?.seats.every((s) => s.connected) && deps.live.game(gameId));
    expect(live).toMatchObject({ studyId: 'local-test', conditionId: 'test-short', rounds: 1, tick: expect.any(Number) });

    // A few presses once the game is on, each taken before the next.
    await games[0]!.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
    for (const [seq, dir] of (['up', 'left', 'down', 'right'] as const).entries()) {
      games[0]!.room.send('dir', { seq: seq + 1, dir });
      await games[0]!.inbox.first('self', (s) => s.lastSeq === seq + 1);
    }
    // The live registry follows the game's clock, once a second.
    const tickNow = games[0]!.inbox.last<GameSnapshot>('state')!.tick;
    await eventually(() => (deps.live.game(gameId)?.tick ?? 0) >= tickNow);

    // The end, by time, and on to the questions after the game.
    const ends = await Promise.all(games.map((g) => g.inbox.first<GameEnd>('end', () => true, 90_000)));
    expect(ends).toEqual([
      { reason: 'time', next: 'post' },
      { reason: 'time', next: 'post' },
    ]);
    for (const p of people) {
      expect(deps.sessions.get(p.sessionId)).toMatchObject({ step: 'post', gameId, seat: expect.any(Number) });
      expect((await api.view(p.token, p.tab)).body.step).toBe('post');
    }
    await eventually(() => deps.live.game(gameId) === undefined);
    spy.mockRestore();

    // The game row: frozen settings, their hash, the map, the seed, the code version, the results.
    const game = deps.db.games.get(gameId)!;
    const { settings, map } = deps.catalog.rules('local-test', 'test-short');
    expect(game).toMatchObject({ status: 'ended', endReason: 'time', humans: 2, bots: 0, roomId: tickets[0]!.roomId });
    expect(game.settings).toEqual(JSON.parse(JSON.stringify(settings)));
    expect(game.settingsHash).toBe(settingsHash(settings));
    expect(welcomes[0]!.settingsHash).toBe(game.settingsHash);
    expect(game.map).toEqual(JSON.parse(JSON.stringify(map)));
    expect(game.codeVersion).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]+$/);
    const players = deps.db.games.players(gameId);
    expect(players.map((p) => p.sessionId).sort()).toEqual(people.map((p) => p.sessionId).sort());
    expect(players.every((p) => p.total !== null && p.aliveAtEnd !== null)).toBe(true);

    // Every engine event is in the database, in order.
    const events = deps.db.rows.events(gameId);
    expect(events).toEqual(written.events);
    expect(events.filter((e) => e.event === 'join').map((e) => e.seat).sort()).toEqual([1, 2]);
    expect(events.filter((e) => e.event === 'move' && e.seat === tickets[0]!.seat).map((e) => e.value)).toEqual(['up', 'left', 'down', 'right']);
    expect(events.at(-1)).toMatchObject({ event: 'game_end', value: 'time' });

    // ...and enough to play the game again: the same seed and inputs give the same events.
    expect(replay(gameId, settings, map, game.seed, events)).toEqual(events);

    // Positions come 10 a second for each player, through the countdown and the play.
    const positions = deps.db.rows.positions(gameId);
    expect(positions).toHaveLength(written.positions.length);
    for (const seat of [1, 2]) {
      const times = positions.filter((p) => p.seat === seat).map((p) => p.t);
      expect(times[0]).toBeCloseTo(-settings.rounds.countdownSeconds + 0.1, 5);
      expect(times.at(-1)).toBeCloseTo(settings.rounds.durationSeconds, 5);
      expect(times.slice(1).every((t, i) => Math.abs(t - times[i]! - 0.1) < 1e-6)).toBe(true);
    }

    // The queue and the game are in the connections table.
    const kinds = deps.db.connections.forSession(people[0]!.sessionId).map((c) => `${c.place}:${c.kind}`);
    expect(kinds).toEqual(expect.arrayContaining(['queue:connect', 'queue:ready_check', 'queue:ready', 'queue:seated', 'queue:close', 'game:connect']));
  }, 180_000);
});

/** Plays the game again from the database's events: the people's presses and connection changes at their ticks. */
function replay(gameId: string, settings: Parameters<typeof createGame>[0], map: Parameters<typeof createGame>[1], seed: number, events: GameEvent[]): GameEvent[] {
  const seats = [...new Set(events.filter((e) => e.event === 'join').map((e) => e.seat!))];
  const plan = { studyId: '', conditionId: '', people: seats.map((seat) => ({ sessionId: '', seat })), bots: [] };
  const state = createGame(settings, map, seatSpecs(plan), seed, { gameId });
  const out: GameEvent[] = [];
  let seq = 0;
  while (state.phase !== 'ended') {
    const round = state.round;
    const tick = state.tick + 1;
    const inputs: Input[] = events
      .filter((e) => e.round === round && e.tick === tick && e.seat !== null && (e.event === 'move' || CONTROL_KINDS.includes(e.event as ControlKind)))
      .map((e) =>
        e.event === 'move'
          ? { seat: e.seat!, kind: 'dir', dir: e.value as 'up', seq: ++seq }
          : { seat: e.seat!, kind: 'control', control: e.event as ControlKind, ...(e.extra ? { extra: e.extra } : {}) },
      );
    out.push(...step(state, inputs).events);
  }
  return out;
}
