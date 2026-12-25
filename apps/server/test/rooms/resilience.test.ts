// A seat belongs to its session for the whole game, nothing one person does changes the game for
// the others, and a researcher's live view survives a short drop too. Each scenario is its own 20-second game (room-mid), run side by side. Every step
// waits for what it expects, with limits generous enough for a busy machine.
import { matchMaker } from '@colyseus/core';
import { Client } from '@colyseus/sdk';
import type { GameEnd, GameNotice, GameSnapshot, GameWelcome } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkGame } from '../../src/cli/replay.js';
import { TEST_ADMIN_TOKEN } from '../helpers/server.js';
import { eventually, joinGame, openInNewTab, seatGroup, startRoomServer, stopRoomServer, watch, within, type Joined, type RoomServer } from './helpers.js';

let server: RoomServer;
beforeAll(async () => {
  server = await startRoomServer();
});
afterAll(async () => {
  await stopRoomServer(server);
});

/** A 21-second game, with room for a busy machine. */
const GAME_MS = 60_000;
const TEST_MS = 120_000;
const trash = (s: GameSnapshot) => s.items.filter((i) => i.kind === 'trash').length;
const playerAt = (s: GameSnapshot, seat: number) => s.players.find((p) => p.seat === seat)!;

/** Two people seated in an r-mid game, both joined. */
async function playing() {
  const [a, b] = await seatGroup(server, 'r-mid', 2);
  const ga = await joinGame(server, a!.p, a!.ticket);
  const gb = await joinGame(server, b!.p, b!.ticket);
  await gb.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
  return { a: a!, b: b!, ga, gb, gameId: a!.ticket.gameId };
}

const seatEvents = (gameId: string, seat: number, names: string[]) =>
  server.deps.db.rows
    .events(gameId)
    .filter((e) => e.seat === seat && names.includes(e.event))
    .map((e) => e.event);

/** A seat's connection events, with why for a disconnect the server made (`disconnect:taken_over`). */
const seatChanges = (gameId: string, seat: number) =>
  server.deps.db.rows
    .events(gameId)
    .filter((e) => e.seat === seat && ['join', 'disconnect', 'reconnect', 'leave'].includes(e.event))
    .map((e) => (e.event === 'disconnect' && e.extra?.reason ? `disconnect:${String(e.extra.reason)}` : e.event));

/** The game goes on: the clock runs on by `ticks` and trash keeps appearing, as `watcher` sees it. */
async function goesOn(watcher: Joined, ticks = 60): Promise<void> {
  const before = watcher.inbox.last<GameSnapshot>('state')!;
  const after = await watcher.inbox.next<GameSnapshot>('state', (s) => s.round === before.round && s.tick >= before.tick + ticks && trash(s) > trash(before));
  expect(after.phase).toBe('playing');
}

describe('a game', () => {
  it.concurrent(
    'goes on for the others while one connection is dropped, and that browser gets its seat back by itself',
    async () => {
      const { a, b, ga, gb, gameId } = await playing();
      const seat = a.ticket.seat;
      const dropped = new Promise<void>((resolve) => ga.room.onDrop(() => resolve()));
      const reconnected = new Promise<void>((resolve) => ga.room.onReconnect(() => resolve()));

      // The connection drops without a goodbye (leave(false) settles only when the room is left for good).
      // The SDK may be back within a few ticks, so look for the away mark in every snapshot, not the last one.
      const seenAway = gb.inbox.next<GameSnapshot>('state', (s) => playerAt(s, seat).away);
      const atDrop = ga.inbox.last<GameSnapshot>('state')!.tick;
      void ga.room.leave(false);
      await within(dropped, 'The drop');
      await seenAway;
      await goesOn(gb);

      await within(reconnected, 'The reconnection');
      const welcome = await eventually(() => ga.inbox.all<GameWelcome>('welcome')[1]);
      expect(welcome.seat).toBe(seat);
      await eventually(() => !playerAt(gb.inbox.last<GameSnapshot>('state')!, seat).away);
      // The browser that came back is sent the game again, as it goes on.
      await ga.inbox.first<GameSnapshot>('state', (s) => s.tick > atDrop + 60);
      expect(seatEvents(gameId, seat, ['join', 'disconnect', 'reconnect', 'leave'])).toEqual(['join', 'disconnect', 'reconnect']);

      // Back well before the end: the game ends normally for both.
      const ends = await Promise.all([ga, gb].map((g) => g.inbox.first<GameEnd>('end', () => true, GAME_MS)));
      expect(ends.map((e) => e.next)).toEqual(['done', 'done']);
      expect(server.deps.sessions.get(a.p.sessionId)).toMatchObject({ step: 'done', outcome: 'completed' });
      expect(server.deps.sessions.get(b.p.sessionId)).toMatchObject({ step: 'done', outcome: 'completed' });
    },
    TEST_MS,
  );

  it.concurrent(
    'gives the same seat to a fresh browser with the same link, and a newer tab takes it over',
    async () => {
      const { a, ga, gb, gameId } = await playing();
      const seat = a.ticket.seat;

      // The page is reloaded before its old connection has closed: the new one gets the seat, the old one is told.
      const ga1 = await joinGame(server, a.p, a.ticket);
      expect((await ga1.inbox.first<GameWelcome>('welcome')).seat).toBe(seat);
      expect(await ga.inbox.first<GameNotice>('notice')).toEqual({ kind: 'taken_over' });

      // A fresh browser with the same token and tab, after the old one closed: same seat.
      const seenAway = gb.inbox.next<GameSnapshot>('state', (s) => playerAt(s, seat).away);
      await ga1.room.leave();
      await seenAway;
      const ga2 = watch(await new Client(server.url).joinById(a.ticket.roomId, { token: a.p.token, tab: a.p.tab }));
      expect((await ga2.inbox.first<GameWelcome>('welcome')).seat).toBe(seat);

      // A second connection for the same tab replaces the first, which is told and closed.
      const closed2 = new Promise<number>((resolve) => ga2.room.onLeave(resolve));
      const ga3 = await joinGame(server, a.p, a.ticket);
      expect(await ga2.inbox.first<GameNotice>('notice')).toEqual({ kind: 'taken_over' });
      expect(await within(closed2, 'The close of the replaced connection')).toBe(4000);
      expect((await ga3.inbox.first<GameWelcome>('welcome')).seat).toBe(seat);

      // The link opened in a new tab: the old tab is told and closed, the new one gets the seat.
      const closed3 = new Promise<number>((resolve) => ga3.room.onLeave(resolve));
      const inNewTab = await openInNewTab(server, 'r-mid', a.p);
      expect(await ga3.inbox.first<GameNotice>('notice')).toEqual({ kind: 'taken_over' });
      expect(await within(closed3, 'The close of the old tab')).toBe(4000);
      const ga4 = await joinGame(server, inNewTab, a.ticket);
      expect((await ga4.inbox.first<GameWelcome>('welcome')).seat).toBe(seat);
      await expect(joinGame(server, a.p, a.ticket)).rejects.toThrow('The study is now open in another tab or window.');

      await goesOn(gb, 30);
      // Each takeover is a disconnect (taken over) and a reconnect, whichever closed first; only
      // the page that left on its own is a leave.
      const changes = ['join', 'disconnect:taken_over', 'reconnect', 'leave', 'reconnect', 'disconnect:taken_over', 'reconnect', 'disconnect:taken_over', 'reconnect'];
      await eventually(() => seatChanges(gameId, seat).length === changes.length);
      expect(seatChanges(gameId, seat)).toEqual(changes);
      const kinds = server.deps.db.connections.forSession(a.p.sessionId).filter((c) => c.place === 'game').map((c) => c.kind);
      expect(kinds.filter((k) => k === 'takeover')).toHaveLength(3);
      await ga4.inbox.first('end', () => true, GAME_MS);
      // Takeovers in either order replay exactly from the stored events.
      const check = checkGame(server.deps.db.sqlite, gameId);
      expect({ missing: check.missing, problems: check.problems }).toEqual({ missing: [], problems: [] });
    },
    TEST_MS,
  );

  it.concurrent(
    'goes on unchanged for the others when the first person to join leaves',
    async () => {
      const [a, b] = await seatGroup(server, 'r-mid', 2);
      const ga = await joinGame(server, a!.p, a!.ticket);
      await ga.inbox.first('welcome');
      const gb = await joinGame(server, b!.p, b!.ticket);
      await ga.room.leave();
      await gb.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
      await goesOn(gb);

      // The one still here can move.
      const start = gb.inbox.last<{ me: { x: number; y: number } }>('self')!.me;
      gb.room.send('dir', { seq: 1, dir: start.y > 0 ? 'down' : 'up' });
      await eventually(() => gb.inbox.last<{ me: { y: number } }>('self')!.me.y !== start.y);

      const end = await gb.inbox.first<GameEnd>('end', () => true, GAME_MS);
      expect(end).toEqual({ reason: 'time', next: 'done' });
      const last = gb.inbox.last<GameSnapshot>('state')!;
      expect(last.phase).toBe('ended');
      expect(last.t).toBeCloseTo(20, 5);
      // Away for more than 15 seconds at the end: dropped. The other completed.
      expect(server.deps.sessions.get(a!.p.sessionId)).toMatchObject({ step: 'done', outcome: 'dropped' });
      expect(server.deps.sessions.get(b!.p.sessionId)).toMatchObject({ step: 'done', outcome: 'completed' });
    },
    TEST_MS,
  );

  it.concurrent(
    'stays open after the end for a connection that dropped just before it, which comes back and gets the end',
    async () => {
      const [a, b] = await seatGroup(server, 'r-eight', 2);
      const ga = await joinGame(server, a!.p, a!.ticket);
      const gb = await joinGame(server, b!.p, b!.ticket);
      const { roomId } = a!.ticket;
      // A's connection drops half a second before the end and its SDK tries again only after 4
      // seconds: by then the game is over and B has gone on and left.
      ga.room.reconnection.minDelay = 4000;
      ga.room.reconnection.maxDelay = 4000;
      const reconnected = new Promise<void>((resolve) => ga.room.onReconnect(() => resolve()));
      await ga.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing' && s.ticksLeft !== null && s.ticksLeft <= 15, GAME_MS);
      void ga.room.leave(false);
      expect(await gb.inbox.first<GameEnd>('end', () => true, GAME_MS)).toEqual({ reason: 'time', next: 'done' });
      await gb.room.leave();
      expect(matchMaker.getLocalRoomById(roomId)).toBeDefined();

      await within(reconnected, 'The reconnection after the end');
      expect(await ga.inbox.first<GameEnd>('end')).toEqual({ reason: 'time', next: 'done' });
      // Away for half a second: completed. The room closes once A has gone too.
      expect(server.deps.sessions.get(a!.p.sessionId)).toMatchObject({ step: 'done', outcome: 'completed' });
      await ga.room.leave();
      await eventually(() => matchMaker.getLocalRoomById(roomId) === undefined);
    },
    TEST_MS,
  );

  it.concurrent(
    'lets a connection that drops just after the end come back while the room is open, and sends it the end again',
    async () => {
      const [a, b] = await seatGroup(server, 'r-tiny', 2);
      const ga = await joinGame(server, a!.p, a!.ticket);
      const gb = await joinGame(server, b!.p, b!.ticket);
      ga.room.reconnection.minDelay = 1000;
      ga.room.reconnection.maxDelay = 1000;
      const reconnected = new Promise<void>((resolve) => ga.room.onReconnect(() => resolve()));
      await ga.inbox.first<GameEnd>('end', () => true, GAME_MS);
      // B is still there, so the room stays open; A drops before it could go on.
      void ga.room.leave(false);
      await within(reconnected, 'The reconnection after the end');
      expect(await eventually(() => ga.inbox.all<GameEnd>('end')[1])).toEqual({ reason: 'time', next: 'done' });
      await Promise.all([ga.room.leave(), gb.room.leave()]);
      await eventually(() => matchMaker.getLocalRoomById(a!.ticket.roomId) === undefined);
    },
    TEST_MS,
  );

  it.concurrent(
    'still ends and is saved when everyone leaves',
    async () => {
      const { a, b, ga, gb, gameId } = await playing();
      await Promise.all([ga.room.leave(), gb.room.leave()]);
      const roomId = a.ticket.roomId;
      await eventually(() => server.deps.db.games.get(gameId)?.status === 'ended', GAME_MS);
      const game = server.deps.db.games.get(gameId)!;
      expect(game).toMatchObject({ endReason: 'time', humans: 2 });
      expect(game.summary?.players).toHaveLength(2);
      expect(server.deps.db.games.players(gameId).every((p) => p.total !== null)).toBe(true);
      const events = server.deps.db.rows.events(gameId);
      expect(events.at(-1)).toMatchObject({ event: 'game_end', value: 'time' });
      expect(events.filter((e) => e.event === 'trash_appears').length).toBeGreaterThan(30);
      for (const p of [a, b]) expect(server.deps.sessions.get(p.p.sessionId)).toMatchObject({ step: 'done', outcome: 'dropped' });
      await eventually(() => matchMaker.getLocalRoomById(roomId) === undefined);
      expect(server.deps.live.game(gameId)).toBeUndefined();
    },
    TEST_MS,
  );

  it.concurrent(
    'gives a researcher watching it the live view back by itself after a short network drop',
    async () => {
      const [a] = await seatGroup(server, 'r-mid', 2);
      const { roomId, gameId } = a!.ticket;
      const watcher = watch(await new Client(server.url).joinById(roomId, { adminToken: TEST_ADMIN_TOKEN }));
      await watcher.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
      const dropped = new Promise<void>((resolve) => watcher.room.onDrop(() => resolve()));
      const reconnected = new Promise<void>((resolve) => watcher.room.onReconnect(() => resolve()));

      // The connection drops without a goodbye; the SDK reconnects by itself, within 30 seconds.
      const atDrop = watcher.inbox.last<GameSnapshot>('state')!.tick;
      void watcher.room.leave(false);
      await within(dropped, 'The drop');
      await within(reconnected, 'The reconnection');
      // A snapshot at once on coming back, then the game as it goes on, still with no seat.
      await watcher.inbox.first<GameSnapshot>('state', (s) => s.tick > atDrop + 30);
      expect(watcher.inbox.all('self')).toEqual([]);
      expect(watcher.inbox.all('welcome')).toEqual([]);
      expect(server.deps.db.games.get(gameId)).toMatchObject({ humans: 2 });

      // Watching to the end, as before the drop.
      await watcher.inbox.first<GameSnapshot>('state', (s) => s.phase === 'ended', GAME_MS);
    },
    TEST_MS,
  );
});
