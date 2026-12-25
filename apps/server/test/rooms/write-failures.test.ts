// Writes that fail (a full disk, a lock another process holds) never stop the server or strand
// anyone: the waiting room lets a dropped browser come back and seats a group even when its
// connections rows cannot be written.
import type { GameSnapshot, GameTicket } from '@river/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eventually, joinGame, joinQueue, newParticipant, seatGroup, startRoomServer, within, type RoomServer } from './helpers.js';

let server: RoomServer;
const rejections: unknown[] = [];
const onRejection = (reason: unknown) => rejections.push(reason);

beforeAll(async () => {
  process.on('unhandledRejection', onRejection);
  server = await startRoomServer();
});
afterAll(async () => {
  await server?.stop();
  process.off('unhandledRejection', onRejection);
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(rejections).toEqual([]);
});

const diskFull = () => Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });

/** From now on every connections row written on its own fails, as on a full disk. */
function failConnectionRows() {
  return vi.spyOn(server.deps.db.connections, 'add').mockImplementation(() => {
    throw diskFull();
  });
}

const errors = () => server.log.filter((l) => l.level === 'error').map((l) => l.message);

describe('with connections rows that cannot be written', () => {
  it('a dropped waiting browser comes back, with no unhandled rejection', async () => {
    const p = await newParticipant(server, 'r-tiny');
    const q = await joinQueue(server, p);
    await q.inbox.first('status');
    const reconnected = new Promise<void>((resolve) => q.room.onReconnect(() => resolve()));
    const failing = failConnectionRows();
    // A drop without a goodbye: onDrop and later onLeave both write a row.
    void q.room.leave(false);
    await within(reconnected, 'The reconnection');
    const statuses = q.inbox.all('status').length;
    await q.inbox.next('status');
    expect(q.inbox.all('status').length).toBeGreaterThan(statuses);
    expect(failing).toHaveBeenCalled();
    expect(errors().some((m) => m.startsWith('Could not write a connections row of the waiting room'))).toBe(true);
    expect(server.deps.sessions.get(p.sessionId)?.step).toBe('waiting');
    // Writes work again: the next row is written and the count of lost ones is logged.
    failing.mockRestore();
    await q.room.leave();
    await eventually(() => server.log.some((l) => l.level === 'warn' && /written again; \d+ could not be written/.test(l.message)));
    expect(rejections).toEqual([]);
  });

  it('a group is seated, and nobody is left launching', async () => {
    const [a, b] = await Promise.all([newParticipant(server, 'r-eight'), newParticipant(server, 'r-eight')]);
    const qa = await joinQueue(server, a);
    const qb = await joinQueue(server, b);
    await Promise.all([qa.inbox.first('ready_check'), qb.inbox.first('ready_check')]);
    failConnectionRows();
    qa.room.send('ready', {});
    qb.room.send('ready', {});
    const [ta, tb] = await Promise.all([qa.inbox.first<GameTicket>('seated'), qb.inbox.first<GameTicket>('seated')]);
    expect(ta.roomId).toBe(tb.roomId);
    expect(server.deps.sessions.get(a.sessionId)).toMatchObject({ step: 'game', gameId: ta.gameId });
    expect(server.deps.sessions.get(b.sessionId)).toMatchObject({ step: 'game', gameId: tb.gameId });
    const queue = server.deps.live.queues().find((l) => l.studyId === 'r-eight');
    expect(queue?.members ?? []).toEqual([]);
    vi.restoreAllMocks();
    await Promise.all([qa.room.leave(), qb.room.leave()]);
    expect(rejections).toEqual([]);
  });
});

describe('a game that ends while nothing can be written', () => {
  it('keeps its rows and its end, saves them once writes work again, and sends everyone on to the right step', async () => {
    const [a, b] = await seatGroup(server, 'r-post', 2);
    const { gameId } = a!.ticket;
    const ga = await joinGame(server, a!.p, a!.ticket);
    const gb = await joinGame(server, b!.p, b!.ticket);
    // From about 3 s before the end, every write fails, as on a full disk.
    const second = (await ga.inbox.first<GameSnapshot>('state')).tickRate;
    await ga.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing' && s.ticksLeft !== null && s.ticksLeft <= 3 * second);
    const { db, sessions } = server.deps;
    const spies = [
      vi.spyOn(db.rows, 'write').mockImplementation(() => {
        throw diskFull();
      }),
      vi.spyOn(db.games, 'finish').mockImplementation(() => {
        throw diskFull();
      }),
      vi.spyOn(sessions, 'gameEnded').mockImplementation(() => {
        throw diskFull();
      }),
      failConnectionRows(),
    ];
    await ga.inbox.first<GameSnapshot>('state', (s) => s.phase === 'ended', 30_000);
    // While it lasts, nobody is sent on to a step their session is not at.
    await new Promise((resolve) => setTimeout(resolve, 5000));
    expect([...ga.inbox.all('end'), ...gb.inbox.all('end')]).toEqual([]);
    expect(db.games.get(gameId)!.status).toBe('running');
    for (const spy of spies) spy.mockRestore();

    // Writes work again: every row lands, the game ends with its results, and both go on to the questions.
    expect(await ga.inbox.first('end', () => true, 20_000)).toEqual({ reason: 'time', next: 'post' });
    expect(await gb.inbox.first('end', () => true, 20_000)).toEqual({ reason: 'time', next: 'post' });
    await vi.waitFor(() => expect(db.games.get(gameId)).toMatchObject({ status: 'ended', endReason: 'time' }), { timeout: 20_000 });
    expect(db.games.get(gameId)!.summary).not.toBeNull();
    for (const p of [a!.p, b!.p]) expect(sessions.get(p.sessionId)!.step).toBe('post');
    await vi.waitFor(() => {
      const events = db.rows.events(gameId);
      expect(events.filter((e) => e.event === 'game_end')).toHaveLength(1);
      expect(events.filter((e) => e.event === 'round_end')).toHaveLength(1);
    }, { timeout: 20_000 });
    // The bundle is written once the rows are in, with all of them.
    await vi.waitFor(() => expect(server.log.some((l) => l.message.startsWith(`Archived game ${gameId}:`))).toBe(true), { timeout: 20_000 });
    expect(errors().some((m) => m.startsWith(`Saving the end of game ${gameId} failed`))).toBe(true);
    await Promise.all([ga.room.leave(), gb.room.leave()]);
  }, 120_000);
});

describe('a game whose end cannot be saved before its room closes', () => {
  it('is saved in the background once writes work again, and its sessions move on without a restart', async () => {
    const [a, b] = await seatGroup(server, 'r-post', 2);
    const { gameId } = a!.ticket;
    const ga = await joinGame(server, a!.p, a!.ticket);
    const gb = await joinGame(server, b!.p, b!.ticket);
    const { db, sessions } = server.deps;
    await ga.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
    const spies = [
      vi.spyOn(db.games, 'finish').mockImplementation(() => {
        throw diskFull();
      }),
      vi.spyOn(sessions, 'gameEnded').mockImplementation(() => {
        throw diskFull();
      }),
      failConnectionRows(),
    ];
    await ga.inbox.first<GameSnapshot>('state', (s) => s.phase === 'ended', 30_000);
    // Both browsers close, so the room closes with the end still unsaved.
    await Promise.all([ga.room.leave(), gb.room.leave()]);
    await eventually(() => server.log.some((l) => l.level === 'warn' && l.message === `The end of game ${gameId} is not saved yet; it is tried again every second`));
    for (const spy of spies) spy.mockRestore();
    await vi.waitFor(() => expect(db.games.get(gameId)).toMatchObject({ status: 'ended', endReason: 'time' }), { timeout: 20_000 });
    for (const p of [a!.p, b!.p]) await vi.waitFor(() => expect(sessions.get(p.sessionId)!.step).toBe('post'), { timeout: 20_000 });
    await vi.waitFor(() => expect(server.log.some((l) => l.message.startsWith(`Archived game ${gameId}:`))).toBe(true), { timeout: 20_000 });
  }, 120_000);
});
