import { rmSync } from 'node:fs';
import { botInputs, createGame, playToEnd, settingsHash, step, summarize } from '@river/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LiveRegistry } from '../../src/live.js';
import { codeVersion } from '../../src/version.js';
import { makeConfigDir } from '../helpers/config.js';
import { serviceHarness, type Harness } from '../helpers/sessions.js';

let configDir: string;
let h: Harness;
beforeAll(() => {
  configDir = makeConfigDir();
  h = serviceHarness({ configDir });
});
afterAll(() => rmSync(configDir, { recursive: true, force: true }));

const rules = () => h.catalog.rules('t-quick', 'test-short');

function newGame(players = 2) {
  const { settings, map } = rules();
  return h.db.games.create(
    { studyId: 't-quick', conditionId: 'test-short', roomId: 'room-x', settings, map, seed: 42, at: 1000 },
    Array.from({ length: players }, (_, i) => ({ seat: i + 1, sessionId: null, isBot: true, policy: 'greedy', letter: String.fromCharCode(65 + i) })),
  );
}

describe('the games table', () => {
  it('numbers games per study and saves the frozen settings, their hash, the map, the seed and the code version', () => {
    const first = newGame();
    const second = newGame();
    expect(second).toBe(`${first.slice(0, -4)}${String(Number(first.slice(-4)) + 1).padStart(4, '0')}`);
    const game = h.db.games.get(first)!;
    expect(game).toMatchObject({ studyId: 't-quick', conditionId: 'test-short', roomId: 'room-x', seed: 42, status: 'running', humans: 0, bots: 2, codeVersion: codeVersion() });
    expect(game.settingsHash).toBe(settingsHash(rules().settings));
    expect(game.settings).toEqual(JSON.parse(JSON.stringify(rules().settings)));
    expect(game.map.id).toBe('open-field');
  });

  it("saves each player's results from the engine's summary when the game ends", () => {
    const gameId = newGame();
    const { settings, map } = rules();
    const state = createGame(settings, map, [1, 2].map((seat) => ({ seat, bot: { policy: 'greedy' } })), 42, { gameId });
    const summary = playToEnd(state);
    expect(h.db.games.finish(gameId, summary, 5000)).toBe(true);
    expect(h.db.games.finish(gameId, summary, 6000)).toBe(false);
    expect(h.db.games.get(gameId)).toMatchObject({ status: 'ended', endedAt: 5000, endReason: summary.endReason, summary });
    const players = h.db.games.players(gameId);
    expect(players.map((p) => ({ seat: p.seat, score: p.score, total: p.total, eaten: p.eaten, cleaned: p.cleaned }))).toEqual(
      summary.players.map((p) => ({ seat: p.seat, score: p.score, total: p.total, eaten: p.eaten, cleaned: p.cleaned })),
    );
    expect(players[0]!.rounds).toEqual(summary.players[0]!.rounds);
  });

  it('records when a player first went out', () => {
    const { settings, map } = h.catalog.condition('starvation-2024')!;
    const gameId = h.db.games.create({ studyId: 't-quick', conditionId: 'starvation-2024', roomId: null, settings, map, seed: 1, at: 0 }, [
      { seat: 1, sessionId: null, isBot: true, policy: 'idle', letter: 'A' },
    ]);
    // An idle player starves: out at t = 30, which ends the game.
    const summary = playToEnd(createGame(settings, map, [{ seat: 1, bot: { policy: 'idle' } }], 1, { gameId }));
    h.db.games.finish(gameId, summary, 1);
    expect(summary.endReason).toBe('all_out');
    expect(h.db.games.players(gameId)[0]).toMatchObject({ outRound: 1, outT: 30, aliveAtEnd: false });
  });

  it('marks a running game interrupted once', () => {
    const gameId = newGame();
    expect(h.db.games.interrupt(gameId, 9, null, 'crash')).toBe(true);
    expect(h.db.games.interrupt(gameId, 10, null, 'crash')).toBe(false);
    expect(h.db.games.get(gameId)).toMatchObject({ status: 'interrupted', endReason: 'interrupted', interruptReason: 'crash', endedAt: 9, summary: null });
    expect(h.db.games.withStatus('interrupted').map((g) => g.id)).toContain(gameId);
    // Without a summary there is nothing to save: the players keep no results.
    expect(h.db.games.players(gameId).map((p) => p.total)).toEqual([null, null]);
  });

  it("saves each player's results so far when the server stops a game with a summary (a drain that ran out)", () => {
    const gameId = newGame();
    const { settings, map } = rules();
    const state = createGame(settings, map, [1, 2].map((seat) => ({ seat, bot: { policy: 'greedy' } })), 42, { gameId });
    for (let i = 0; i < 400; i++) step(state, botInputs(state));
    const summary = summarize(state);
    expect(summary.players.some((p) => p.eaten > 0)).toBe(true);
    expect(h.db.games.interrupt(gameId, 9, summary, 'drain')).toBe(true);
    expect(h.db.games.get(gameId)).toMatchObject({ status: 'interrupted', interruptReason: 'drain', summary });
    expect(h.db.games.players(gameId).map((p) => ({ seat: p.seat, score: p.score, total: p.total, eaten: p.eaten, cleaned: p.cleaned, aliveAtEnd: p.aliveAtEnd }))).toEqual(
      summary.players.map((p) => ({ seat: p.seat, score: p.score, total: p.total, eaten: p.eaten, cleaned: p.cleaned, aliveAtEnd: p.alive })),
    );
    // A second stop changes nothing.
    expect(h.db.games.interrupt(gameId, 10, { ...summary, players: [] }, 'drain')).toBe(false);
  });

  it("keeps a computer player's full settings with its seat", () => {
    const { settings, map } = rules();
    const gameId = h.db.games.create({ studyId: 't-quick', conditionId: 'test-short', roomId: null, settings, map, seed: 1, at: 0 }, [
      { seat: 1, sessionId: null, isBot: false, policy: null, letter: 'A' },
      { seat: 2, sessionId: null, isBot: true, policy: 'cleaner', bot: { policy: 'cleaner', hungerBelow: 25, params: { cleanAbove: 3 } }, letter: 'B' },
    ]);
    expect(h.db.games.players(gameId).map((p) => p.bot)).toEqual([null, { policy: 'cleaner', hungerBelow: 25, params: { cleanAbove: 3 } }]);
  });
});

describe('the live registry', () => {
  it('holds the queues and games the rooms report', () => {
    const live = new LiveRegistry();
    live.setQueue({ studyId: 's', conditionId: 'c', members: [], readyCheck: null, maxWaitSeconds: 60, onShortfall: 'release', updatedAt: 1 });
    live.setQueue({ studyId: 's', conditionId: 'c', members: [{ sessionId: 'x', arrivedAt: 1, state: 'waiting', connected: true, confirmed: false }], readyCheck: null, maxWaitSeconds: 60, onShortfall: 'release', updatedAt: 2 });
    expect(live.queues()).toHaveLength(1);
    expect(live.queues()[0]!.members).toHaveLength(1);
    live.removeQueue('s', 'c');
    expect(live.queues()).toEqual([]);

    live.setGame({ gameId: 'g', roomId: 'r', studyId: 's', conditionId: 'c', startedAt: 1, phase: 'countdown', round: 1, rounds: 1, tick: 0, secondsLeft: 5, seats: [], spectate: null, updatedAt: 1 });
    live.updateGame('g', { phase: 'playing', secondsLeft: 300 });
    live.updateGame('missing', { phase: 'ended' });
    expect(live.game('g')).toMatchObject({ phase: 'playing', secondsLeft: 300 });
    expect(live.games()).toHaveLength(1);
    live.removeGame('g');
    expect(live.game('g')).toBeUndefined();
  });
});
