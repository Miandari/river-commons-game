// Wrong spectator tokens are counted for the whole server, so guessing the ADMIN_TOKEN through
// game joins is as slow as through the admin pages. In a file of its own: the lock is server-wide.
import { Client } from '@colyseus/sdk';
import type { GameSnapshot } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryLogger } from '../../src/log.js';
import { SPECTATOR_WINDOW_MS, SpectatorGate } from '../../src/rooms/game/spectators.js';
import { TEST_ADMIN_TOKEN } from '../helpers/server.js';
import { joinGame, seatGroup, startRoomServer, stopRoomServer, watch, type RoomServer } from './helpers.js';

describe('the spectator gate', () => {
  it('refuses every spectator, the right token too, once a minute has had 5 wrong tokens, and logs it once', () => {
    let now = 0;
    const log = memoryLogger();
    const gate = new SpectatorGate('right-token-123456', log, () => now);
    expect(gate.check('right-token-123456')).toBe('ok');
    for (let i = 0; i < 5; i++) expect(gate.check(`guess-${i}`)).toBe('wrong');
    expect(gate.check('right-token-123456')).toBe('locked');
    expect(gate.check('guess-6')).toBe('locked');
    expect(log.lines.filter((l) => l.level === 'warn')).toHaveLength(1);
    now += SPECTATOR_WINDOW_MS - 1;
    expect(gate.check('right-token-123456')).toBe('locked');
    now += 1;
    expect(gate.check('right-token-123456')).toBe('ok');
    expect(gate.check('guess-7')).toBe('wrong');
  });
});

let server: RoomServer;
beforeAll(async () => {
  server = await startRoomServer();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await stopRoomServer(server);
});

describe('watching a game', () => {
  it('is refused for a while after too many wrong tokens, while the seated people play on', async () => {
    const [a, b] = await seatGroup(server, 'r-long', 2);
    const { roomId } = a!.ticket;
    const sdk = new Client(server.url);
    for (let i = 0; i < 5; i++) await expect(sdk.joinById(roomId, { adminToken: `guess-${i}-xxxxxxxx` })).rejects.toThrow('The admin token is missing or not right.');
    await expect(sdk.joinById(roomId, { adminToken: TEST_ADMIN_TOKEN })).rejects.toThrow('Too many wrong admin tokens came for watching games.');
    expect(server.log.filter((l) => l.level === 'warn' && l.message.includes('spectator joins'))).toHaveLength(1);

    // The people seated in the game join as always.
    const ga = await joinGame(server, a!.p, a!.ticket);
    const gb = await joinGame(server, b!.p, b!.ticket);
    await ga.inbox.first<GameSnapshot>('state');
    await gb.inbox.first<GameSnapshot>('state');
    // The admin pages still work.
    const overview = await fetch(`${server.url}/api/admin/overview`, { headers: { authorization: `Bearer ${TEST_ADMIN_TOKEN}` } });
    expect(overview.status).toBe(200);

    // Once the minute is over, the right token works again.
    vi.spyOn(server.deps, 'now').mockImplementation(() => Date.now() + SPECTATOR_WINDOW_MS);
    const watcher = watch(await sdk.joinById(roomId, { adminToken: TEST_ADMIN_TOKEN }));
    await watcher.inbox.first<GameSnapshot>('state');
    vi.restoreAllMocks();
    await Promise.all([ga.room.leave(), gb.room.leave(), watcher.room.leave()]);
  }, 120_000);
});
