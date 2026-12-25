// What a browser may send to the game room and what it is sent: every message is checked and
// rate-limited, a seat controls only itself, a seat never gets what its hud hides, and a
// spectator sees everything but never takes a seat.
import { Client } from '@colyseus/sdk';
import type { PrivateView } from '@river/engine';
import type { FxEvent, GameSnapshot } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_ADMIN_TOKEN } from '../helpers/server.js';
import { eventually, joinGame, seatGroup, startRoomServer, stopRoomServer, watch, type Joined, type RoomServer } from './helpers.js';

let server: RoomServer;
beforeAll(async () => {
  server = await startRoomServer();
});
afterAll(async () => {
  await stopRoomServer(server);
});

/** The seat's moves in the database, after writing what is waiting. */
function moves(gameId: string, seat: number) {
  server.deps.writers.flushAll();
  return server.deps.db.rows.events(gameId).filter((e) => e.event === 'move' && e.seat === seat);
}

const GAME_MS = 60_000;
const TEST_MS = 120_000;

/**
 * The eats each seat made after a browser joined, from the database. A browser gets fx from the
 * tick after the snapshot it is sent on joining, and on a busy machine joining can take a while,
 * so eats before then are not counted.
 */
function eatsSinceJoin(gameId: string, joined: Joined): Map<number, number> {
  const first = joined.inbox.all<GameSnapshot>('state')[0]!;
  const counts = new Map<number, number>();
  for (const e of server.deps.db.rows.events(gameId)) {
    const later = e.round > first.round || (e.round === first.round && e.tick > first.tick);
    if (e.event === 'eat' && later) counts.set(e.seat!, (counts.get(e.seat!) ?? 0) + 1);
  }
  return counts;
}

/** Snapshots one after another, tick by tick, as a connection that missed nothing gets them. */
function consecutive(snapshots: readonly GameSnapshot[]): boolean {
  return snapshots.every((s, i) => i === 0 || (s.round === snapshots[i - 1]!.round && s.tick === snapshots[i - 1]!.tick + 1));
}

describe('messages from a browser', () => {
  it.concurrent(
    'are dropped when malformed, repeated or too fast, without closing the connection',
    async () => {
      // An 8-second game, so that everything below happens while it is on, even on a busy machine.
      const [a, b] = await seatGroup(server, 'r-eight', 2);
      const ga = await joinGame(server, a!.p, a!.ticket);
      await joinGame(server, b!.p, b!.ticket);
      await ga.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
      const { gameId, seat } = a!.ticket;
      const other = b!.ticket.seat;

      // Malformed: none of these reach the game.
      ga.room.send('dir', { seq: 1, dir: 'north' });
      ga.room.send('dir', { seq: 0, dir: 'up' });
      ga.room.send('dir', { seq: 1.5, dir: 'up' });
      ga.room.send('dir', { seq: 1, dir: 'up', seat: other });
      ga.room.send('dir', 'up');
      ga.room.send('punish', { seq: 'one' });
      ga.room.send('visibility', { hidden: 'yes' });
      ga.room.send('teleport', { x: 0, y: 0 });
      ga.room.send('ping', { t: 'now' });
      // Well formed, then the same seq again.
      ga.room.send('dir', { seq: 5, dir: 'left' });
      ga.room.send('dir', { seq: 5, dir: 'right' });
      ga.room.send('dir', { seq: 4, dir: 'right' });
      await eventually(() => moves(gameId, seat).length === 1);

      // Too fast: 60 presses at once. The bucket holds 20 (MAX_PRESSES_PER_SECOND) and refills at
      // 20 a second; "left" took one, so 19 or 20 of them are taken, and a few more if it refills
      // while they arrive.
      for (let i = 0; i < 60; i++) ga.room.send('dir', { seq: 10 + i, dir: i % 2 ? 'up' : 'down' });
      ga.room.send('ping', { t: 42.5, rtt: 80 });
      const pong = await ga.inbox.first<{ t: number; serverTime: number; tick: number }>('pong');
      expect(pong).toMatchObject({ t: 42.5, tick: expect.any(Number) });
      expect(Math.abs(pong.serverTime - Date.now())).toBeLessThan(5000);

      // The room took every press before the ping; they reach the game at its next tick.
      await ga.inbox.first<GameSnapshot>('state', (s) => s.tick > pong.tick);
      const taken = moves(gameId, seat);
      expect(taken.length).toBeGreaterThanOrEqual(1 + 19);
      expect(taken.length).toBeLessThanOrEqual(1 + 30);
      expect(taken[0]!.value).toBe('left');
      // Only its own seat moved.
      expect(moves(gameId, other)).toHaveLength(0);
      // Still connected and still told about the game.
      const ticks = ga.inbox.last<GameSnapshot>('state')!.tick;
      await ga.inbox.next<GameSnapshot>('state', (s) => s.tick > ticks);

      // The tab is hidden and shown again: both reach the game's events and the connection log.
      ga.room.send('visibility', { hidden: true });
      ga.room.send('visibility', { hidden: true });
      ga.room.send('visibility', { hidden: false });
      await eventually(() => {
        server.deps.writers.flushAll();
        const shown = server.deps.db.rows.events(gameId).filter((e) => e.seat === seat && e.event.startsWith('tab_'));
        return shown.length === 2 && shown;
      });
      expect(server.deps.db.connections.forSession(a!.p.sessionId).filter((c) => c.kind.startsWith('tab_')).map((c) => c.kind)).toEqual(['tab_hidden', 'tab_visible']);

      await ga.inbox.first('end', () => true, GAME_MS);
      const dropped = server.deps.db.connections.forSession(a!.p.sessionId).find((c) => c.kind === 'dropped_messages');
      expect(dropped?.detail).toEqual({ malformed: 9, stale: 2, tooFast: 60 - (taken.length - 1) });
      const ping = server.deps.db.connections.forSession(a!.p.sessionId).find((c) => c.kind === 'ping' && c.detail?.t === 42.5);
      expect(ping?.detail).toEqual({ t: 42.5, rtt: 80 });
    },
    TEST_MS,
  );
});

describe('a hidden game', () => {
  it.concurrent(
    'is logged with why it was hidden when the browser says so',
    async () => {
      const [a] = await seatGroup(server, 'r-eight', 2);
      const ga = await joinGame(server, a!.p, a!.ticket);
      await ga.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
      const { gameId, seat } = a!.ticket;
      ga.room.send('visibility', { hidden: true, reason: 'blur' });
      ga.room.send('visibility', { hidden: false });
      ga.room.send('visibility', { hidden: true });
      ga.room.send('visibility', { hidden: false, reason: 'nonsense' });
      ga.room.send('visibility', { hidden: false });
      const shown = await eventually(() => {
        server.deps.writers.flushAll();
        const rows = server.deps.db.rows.events(gameId).filter((e) => e.seat === seat && e.event.startsWith('tab_'));
        return rows.length === 4 && rows;
      });
      expect(shown.map((e) => [e.event, e.extra])).toEqual([
        ['tab_hidden', { reason: 'blur' }],
        ['tab_visible', null],
        ['tab_hidden', null],
        ['tab_visible', null],
      ]);
      const rows = server.deps.db.connections.forSession(a!.p.sessionId).filter((c) => c.kind.startsWith('tab_'));
      expect(rows.map((c) => [c.kind, c.detail])).toEqual([
        ['tab_hidden', { reason: 'blur' }],
        ['tab_visible', null],
        ['tab_hidden', null],
        ['tab_visible', null],
      ]);
    },
    TEST_MS,
  );
});

describe('the matchmaker', () => {
  it('makes no game room for a browser, which can only join one by id', async () => {
    // `create` is not offered at all; joinOrCreate cannot make a game room without the server's key.
    await expect(server.colyseus.sdk.create('game', { launch: 'a-guess' })).rejects.toThrow('invalid method "create"');
    await expect(server.colyseus.sdk.joinOrCreate('game', { token: 'x', tab: 'y' })).rejects.toThrow('Game rooms are made by the server when a group is ready.');
  });
});

describe('what a seat is sent', () => {
  it.concurrent(
    'never holds what its hud hides: others’ scores, health and cleaning, and who ate',
    async () => {
      // r-hidden: seat 1 is a person, seat 2 a computer player that eats; scores own, no others' health.
      const [a] = await seatGroup(server, 'r-hidden', 1);
      expect(a!.ticket.seat).toBe(1);
      const ga = await joinGame(server, a!.p, a!.ticket);
      const end = await ga.inbox.first('end', () => true, GAME_MS);
      expect(end).toMatchObject({ reason: 'time' });
      const { gameId } = a!.ticket;
      const [person, bot] = server.deps.db.games.players(gameId);
      expect(bot!.isBot).toBe(true);
      expect(bot!.eaten).toBeGreaterThan(0);

      const selves = ga.inbox.all<PrivateView>('self');
      expect(selves.length).toBeGreaterThan(30);
      for (const self of selves) {
        expect(self.others).toEqual([{ seat: 2, letter: 'B' }]);
        expect(self.cleaned).toBeUndefined();
        expect(self.score).toEqual(expect.any(Number));
        expect(self.health).toEqual(expect.any(Number));
      }
      for (const state of ga.inbox.all<GameSnapshot>('state')) {
        for (const p of state.players) {
          expect(Object.keys(p).sort()).toEqual(['alive', 'away', 'dir', 'frozen', 'isBot', 'letter', 'onField', 'seat', 'x', 'y']);
          expect(p.isBot).toBe(false);
        }
      }
      // Its own eats name it; the computer player's come without who ate or where they stood.
      const eats = ga.inbox.all<{ events: FxEvent[] }>('fx').flatMap((m) => m.events).filter((e) => e.event === 'eat');
      const since = eatsSinceJoin(gameId, ga);
      expect(eats.filter((e) => e.seat === 1)).toHaveLength(since.get(1) ?? 0);
      const others = eats.filter((e) => e.seat !== 1);
      expect(others).toHaveLength(since.get(2) ?? 0);
      expect(person!.eaten! + bot!.eaten!).toBeGreaterThanOrEqual(eats.length);
      for (const eat of others) expect(eat).toMatchObject({ seat: null, x: null, y: null, extra: expect.objectContaining({ item: expect.any(Number) }) });
      // Nothing anywhere names the computer player's policy or the seed.
      const everything = JSON.stringify(ga.inbox.messages);
      expect(everything).not.toContain('greedy');
      expect(everything).not.toContain(String(server.deps.db.games.get(gameId)!.seed));
    },
    TEST_MS,
  );
});

describe('a person who runs out of health with whenOut: leave', () => {
  it.concurrent(
    'goes on at once, while the game goes on for the others',
    async () => {
      const [a] = await seatGroup(server, 'r-out', 1);
      const ga = await joinGame(server, a!.p, a!.ticket);
      expect(await ga.inbox.first('out', () => true, GAME_MS)).toEqual({ next: 'done' });
      expect(server.deps.sessions.get(a!.p.sessionId)).toMatchObject({ step: 'done', outcome: 'completed' });
      const after = await ga.inbox.next<GameSnapshot>('state');
      expect(after.phase).toBe('playing');
      expect(after.players.find((p) => p.seat === 1)).toMatchObject({ alive: false, onField: false });
      expect(await ga.inbox.first('end', () => true, GAME_MS)).toEqual({ reason: 'time', next: 'done' });
      expect(ga.inbox.all('out')).toHaveLength(1);
      expect(server.deps.db.games.get(a!.ticket.gameId)).toMatchObject({ status: 'ended', endReason: 'time' });
    },
    TEST_MS,
  );

  it.concurrent(
    'stays out in the next round: one death, never on the field again, and no points from round 2',
    async () => {
      const [a] = await seatGroup(server, 'r-out2', 1);
      const { gameId } = a!.ticket;
      const ga = await joinGame(server, a!.p, a!.ticket);
      expect(await ga.inbox.first('out', () => true, GAME_MS)).toEqual({ next: 'done' });
      await vi.waitFor(() => expect(server.deps.db.games.get(gameId)).toMatchObject({ status: 'ended', endReason: 'time' }), { timeout: GAME_MS });
      const events = server.deps.db.rows.events(gameId);
      expect(events.filter((e) => e.event === 'round_start').map((e) => e.round)).toEqual([1, 2]);
      expect(events.filter((e) => e.event === 'death' && e.seat === 1).map((e) => e.round)).toEqual([1]);
      expect(events.filter((e) => e.seat === 1 && e.round === 2 && ['eat', 'clean', 'health'].includes(e.event))).toEqual([]);
      const round2 = server.deps.db.rows.positions(gameId).filter((r) => r.seat === 1 && r.round === 2);
      expect(round2.length).toBeGreaterThan(0);
      expect(round2.every((r) => !r.alive)).toBe(true);
      const summary = server.deps.db.games.get(gameId)!.summary!;
      const person = summary.players.find((p) => p.seat === 1)!;
      expect(person.rounds.map((r) => r.out !== null)).toEqual([true, false]);
      expect(person.rounds[1]!.score).toBe(0);
    },
    TEST_MS,
  );
});

describe('a spectator', () => {
  it.concurrent(
    'joins with the admin token, sees everything, gets no seat and no private view',
    async () => {
      const [a] = await seatGroup(server, 'r-hidden', 1);
      const { roomId, gameId } = a!.ticket;
      const sdk = new Client(server.url);
      await expect(sdk.joinById(roomId, { adminToken: 'not-the-token' })).rejects.toThrow('The admin token is missing or not right.');
      const watcher = watch(await sdk.joinById(roomId, { adminToken: TEST_ADMIN_TOKEN }));
      const snapshots: GameSnapshot[] = [];
      const stop = server.deps.live.game(gameId)!.spectate!((s) => snapshots.push(s));

      const ga = await joinGame(server, a!.p, a!.ticket);
      await ga.inbox.first('end', () => true, GAME_MS);
      // The watcher's last tick (its fx come with that state) may land after the player's end.
      await watcher.inbox.first<GameSnapshot>('state', (s) => s.phase === 'ended');
      stop();

      expect(watcher.inbox.all('state').length).toBeGreaterThan(30);
      expect(watcher.inbox.all('self')).toEqual([]);
      expect(watcher.inbox.all('welcome')).toEqual([]);
      // Every eat since it joined, with who ate.
      const eats = watcher.inbox.all<{ events: FxEvent[] }>('fx').flatMap((m) => m.events).filter((e) => e.event === 'eat');
      const since = eatsSinceJoin(gameId, watcher);
      expect(eats.filter((e) => e.seat === 1)).toHaveLength(since.get(1) ?? 0);
      expect(eats.filter((e) => e.seat === 2)).toHaveLength(since.get(2) ?? 0);
      expect(since.get(2)).toBeGreaterThan(0);
      // The in-process follower got every tick from when it started to the end.
      expect(snapshots.length).toBeGreaterThan(30);
      expect(consecutive(snapshots)).toBe(true);
      expect(snapshots.at(-1)!.phase).toBe('ended');

      // Not a player: the game has one person, and the spectator's presses go nowhere.
      watcher.room.send('dir', { seq: 1, dir: 'up' });
      expect(server.deps.db.games.get(gameId)).toMatchObject({ humans: 1, bots: 1 });
      expect(server.deps.db.games.players(gameId).map((p) => p.seat)).toEqual([1, 2]);
    },
    TEST_MS,
  );
});
