// The rows of the events and positions files, the same in every archive bundle and every export.
// The full files hold every column of the tables; the 2023-format file holds the seven columns
// and the event kinds of river-commons/data/clean/events_2023.csv.gz (docs/DATA.md).
import type { GameEvent, PositionRow } from '@river/engine';
import { decimal, position, seconds, type Cell } from './csv.js';

export const EVENT_COLUMNS = ['game_id', 'round', 'tick', 't', 'player_id', 'seat', 'event', 'x', 'y', 'value', 'extra'] as const;
export const POSITION_COLUMNS = ['game_id', 'round', 'tick', 't', 'player_id', 'seat', 'x', 'y', 'dir', 'alive', 'connected', 'health'] as const;
export const EVENT_2023_COLUMNS = ['game_id', 't', 'player_id', 'event', 'x', 'y', 'value'] as const;

/** The event kinds of the 2023 and 2024 files, with the same meanings. */
export const EVENTS_2023: ReadonlySet<string> = new Set(['move', 'eat', 'clean', 'orange_appears', 'trash_appears', 'health', 'death']);

export function eventCells(e: GameEvent): Cell[] {
  return [
    e.game_id,
    e.round,
    e.tick,
    seconds(e.t),
    e.player_id,
    e.seat,
    e.event,
    position(e.x),
    position(e.y),
    valueCell(e.value),
    e.extra === null ? null : JSON.stringify(e.extra),
  ];
}

export function positionCells(p: PositionRow): Cell[] {
  return [p.game_id, p.round, p.tick, seconds(p.t), p.player_id, p.seat, position(p.x), position(p.y), p.dir, p.alive, p.connected, position(p.health)];
}

/**
 * Whether an event belongs in the 2023-format file. A key press that did nothing (from a player
 * who is out, hidden while away, or between rounds) is left out: in 2023 every press moved the
 * player, and the 2024 files have no presses after a death.
 */
export function in2023File(e: GameEvent): boolean {
  if (!EVENTS_2023.has(e.event)) return false;
  return e.event !== 'move' || e.extra?.ignored === undefined;
}

/**
 * The game id an event has in the 2023-format file. Each round is one game there, as each 2023
 * game was one round: a game of one round keeps its id, and each round of a longer game becomes
 * `<game_id>-r<round>`. Player ids stay `<game_id>-p<seat>`, so they match players.csv.
 */
export function roundGameId(gameId: string, round: number, rounds: number): string {
  return rounds > 1 ? `${gameId}-r${round}` : gameId;
}

/** In the 2023 files only move (the key) and health (the new health) have a value. */
export function event2023Cells(e: GameEvent, rounds: number): Cell[] {
  const value = e.event === 'move' || e.event === 'health' ? e.value : null;
  return [roundGameId(e.game_id, e.round, rounds), seconds(e.t), e.player_id, e.event, position(e.x), position(e.y), valueCell(value)];
}

/** A value keeps its type: a word as it is, a number (health, a round) to 4 decimals. */
function valueCell(value: GameEvent['value']): Cell {
  return typeof value === 'number' ? decimal(value, 4) : value;
}
