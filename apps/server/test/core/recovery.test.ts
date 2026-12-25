import { rmSync } from 'node:fs';
import { createGame, seatsFor, step, summarize } from '@river/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryLogger } from '../../src/log.js';
import { recoverInterrupted } from '../../src/recovery.js';
import { makeConfigDir } from '../helpers/config.js';
import { startTestServer } from '../helpers/server.js';
import { ApiClient, httpParticipant, openSession, seatInGame, serviceHarness, walkTo } from '../helpers/sessions.js';

let configDir: string;
beforeAll(() => {
  configDir = makeConfigDir();
});
afterAll(() => rmSync(configDir, { recursive: true, force: true }));

describe('start-up recovery', () => {
  it('marks games left running as interrupted and sends their players to the done screen', () => {
    const h = serviceHarness({ configDir });
    const a = openSession(h, 't-quick');
    const b = openSession(h, 't-quick');
    const gameId = seatInGame(h, [a, b]);
    const waiting = openSession(h, 't-quick');

    const recovered = recoverInterrupted(h.db, h.sessions, h.clock.t, memoryLogger());
    expect(recovered).toEqual({ games: [gameId], sessions: 2 });
    expect(h.db.games.get(gameId)).toMatchObject({ status: 'interrupted', endReason: 'interrupted', endedAt: h.clock.t });
    for (const p of [a, b]) {
      expect(h.sessions.view(p.token, p.tab)).toMatchObject({ step: 'done', finish: { outcome: 'interrupted', shownAs: 'completed', code: 'TDONE' } });
    }
    // Someone still waiting stays in the queue: they rejoin it when they reconnect.
    expect(h.sessions.get(waiting.sessionId)!.step).toBe('waiting');
    // A second start finds nothing more to do.
    expect(recoverInterrupted(h.db, h.sessions, h.clock.t, memoryLogger())).toEqual({ games: [], sessions: 0 });
  });

  it("saves the results a cut-short game's stored rows replay to, and dates its end and its sessions' by its last row", () => {
    const h = serviceHarness({ configDir });
    const a = openSession(h, 't-quick');
    const b = openSession(h, 't-quick');
    const gameId = seatInGame(h, [a, b]);
    const game = h.db.games.get(gameId)!;
    const seats = h.db.games.players(gameId).map((p) => ({ seat: p.seat }));
    // The game room's play up to the crash: both join, and play goes on for 12 seconds of rows.
    const state = createGame(game.settings, game.map, seats, game.seed, { gameId });
    const second = state.timing.second;
    for (let tick = 0; tick < 14 * second; tick++) {
      const joins = state.tick === 0 && state.round === 1 ? seats.map((s) => ({ seat: s.seat, kind: 'control' as const, control: 'join' as const })) : [];
      const presses = tick % 20 === 1 ? seats.map((s) => ({ seat: s.seat, kind: 'dir' as const, dir: (['up', 'left', 'down', 'right'] as const)[(tick / 20) % 4 | 0]!, seq: tick })) : [];
      const result = step(state, [...joins, ...presses]);
      h.db.rows.write(result.events, result.positions);
    }
    const lastRow = game.createdAt + 20_000;
    h.db.connections.add({ sessionId: a.sessionId, gameId, place: 'game', kind: 'ping', at: lastRow, detail: { t: 1 } });
    h.clock.advance(10 * 60_000);

    const log = memoryLogger();
    expect(recoverInterrupted(h.db, h.sessions, h.clock.t, log).games).toEqual([gameId]);
    const recovered = h.db.games.get(gameId)!;
    expect(recovered).toMatchObject({ status: 'interrupted', endReason: 'interrupted', interruptReason: 'crash', endedAt: lastRow });
    expect(recovered.summary).toEqual(summarize(state));
    expect(h.db.games.players(gameId).map((p) => p.total)).toEqual(summarize(state).players.map((p) => p.total));
    for (const p of [a, b]) expect(h.sessions.get(p.sessionId)).toMatchObject({ step: 'done', outcome: 'interrupted', endedAt: lastRow });
    expect(log.lines.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('keeps the results empty, and says so, when the stored rows do not replay', () => {
    const h = serviceHarness({ configDir });
    const a = openSession(h, 't-quick');
    const gameId = seatInGame(h, [a]);
    const game = h.db.games.get(gameId)!;
    const state = createGame(game.settings, game.map, [{ seat: 1 }, { seat: 2 }], game.seed, { gameId });
    for (let tick = 0; tick < 3 * state.timing.second; tick++) {
      const result = step(state, []);
      // A row the engine would not give: the replay cannot match it.
      h.db.rows.write(result.events.map((e) => (e.event === 'game_start' ? { ...e, value: 'tampered' } : e)), result.positions);
    }
    const log = memoryLogger();
    recoverInterrupted(h.db, h.sessions, h.clock.t, log);
    expect(h.db.games.get(gameId)).toMatchObject({ status: 'interrupted', interruptReason: 'crash', summary: null });
    expect(log.lines.filter((l) => l.level === 'error').map((l) => l.message)).toEqual([
      expect.stringMatching(new RegExp(`^Game ${gameId} was cut short, and replaying its stored inputs did not give its stored rows .*; its results stay empty$`)),
    ]);
  });

  it('moves on a session whose game had ended before the crash, as if the game had ended for it', () => {
    const h = serviceHarness({ configDir });
    const p = openSession(h, 't-prolific');
    walkTo(h, p, 'waiting');
    const gameId = seatInGame(h, [p]);
    const session = h.sessions.get(p.sessionId)!;
    const { settings, map } = h.catalog.rules(session.studyId, session.conditionId);
    const state = createGame(settings, map, seatsFor(settings, 1), 3, { gameId });
    while (state.phase !== 'ended') step(state, []);
    h.db.games.finish(gameId, summarize(state), h.clock.t);

    expect(recoverInterrupted(h.db, h.sessions, h.clock.t, memoryLogger())).toEqual({ games: [], sessions: 1 });
    expect(h.sessions.get(p.sessionId)!.step).toBe('post');
    expect(h.db.games.get(gameId)!.status).toBe('ended');
  });

  it('runs when the server starts again on the same data', async () => {
    const first = await startTestServer();
    const p = await httpParticipant(first, 't-quick');
    const gameId = seatInGame(first.deps, [p]);
    // The rooms placeholder leaves the game running, as a process that died would.
    await first.stop({ keep: true });

    const second = await startTestServer({ dirs: first.dirs });
    try {
      expect(second.deps.db.games.get(gameId)!.status).toBe('interrupted');
      expect(second.log.some((l) => l.level === 'warn' && l.message.includes('1 game(s) marked interrupted'))).toBe(true);
      const view = await new ApiClient(second.url).view(p.token, p.tab);
      expect(view.status).toBe(200);
      expect(view.body).toMatchObject({ step: 'done', finish: { outcome: 'interrupted', code: 'TDONE' } });
    } finally {
      await second.stop();
    }
  });
});
