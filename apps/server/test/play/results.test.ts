// A play game's result (docs/PLAY.md section 1, "Result"): how long the oranges could not grow,
// from the game's own events, next to what the engine says.
import { botInputs, createGame, step, type GameEvent } from '@river/engine';
import { describe, expect, it } from 'vitest';
import { playResult } from '../../src/play/results.js';
import { flush, playHarness, Tab, type PlayHarness } from './harness.js';

/** Plays the rules of `conditionId` headless with four eaters: its events, and the seconds of play with more trash than the oranges allow. */
function recorded(h: PlayHarness, conditionId: string) {
  const { settings, map } = h.catalog.rules('play', conditionId);
  const g = createGame(settings, map, [1, 2, 3, 4].map((seat) => ({ seat, bot: { policy: 'greedy' } })), 5);
  const events: GameEvent[] = [];
  let stoppedTicks = 0;
  const maxTrash = settings.oranges.growth.mode === 'limit' ? settings.oranges.growth.maxTrash : Infinity;
  while (g.phase !== 'ended') {
    const out = step(g, botInputs(g));
    events.push(...out.events);
    if (g.phase === 'playing' && g.items.filter((i) => i.kind === 'trash').length > maxTrash) stoppedTicks += 1;
  }
  return { events, stoppedSeconds: stoppedTicks / settings.tickRate };
}

function saveEvents(h: PlayHarness, gameId: string, events: readonly GameEvent[]): void {
  const insert = h.db.sqlite.prepare('INSERT INTO events (game_id, round, tick, t, player_id, seat, event, x, y, value, extra) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, NULL)');
  for (const e of events) insert.run(gameId, e.round, e.tick, e.t, '', e.event, typeof e.value === 'string' || typeof e.value === 'number' ? e.value : null);
}

describe('how long the oranges could not grow', () => {
  it('is in the result, close to what the engine counted', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    const place = await tab.solo('eaters', 'long');
    const { events, stoppedSeconds } = recorded(h, 'play-long');
    expect(events.some((e) => e.event === 'spawn_skipped' && e.value === 'growth_rule')).toBe(true);
    saveEvents(h, place.game.gameId, events);
    h.rooms.last().end();
    await flush();
    const { result } = await tab.place();
    expect(stoppedSeconds).toBeGreaterThan(10);
    expect(Math.abs(result.growthStoppedSeconds - stoppedSeconds)).toBeLessThanOrEqual(Math.max(3, stoppedSeconds * 0.1));
    expect(result.growthStoppedSeconds).toBeLessThanOrEqual(result.secondsPlayed);
  });

  it('is 0 when the oranges grew all along, and null once the full record is pruned', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    const place = await tab.solo('helpers', 'points');
    h.rooms.last().end();
    await flush();
    expect((await tab.place()).result.growthStoppedSeconds).toBe(0);

    h.db.sqlite.prepare('UPDATE play_games SET pruned_at = 1 WHERE game_id = ?').run(place.game.gameId);
    expect(playResult({ db: h.db, tables: h.tables, play: h.service.file, gameId: place.game.gameId })!.growthStoppedSeconds).toBeNull();
  });
});
