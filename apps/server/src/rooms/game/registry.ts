// The games running in this process, for shutdown (drain) and for closing the connection of a tab
// that another tab took over.
import type { InterruptReason } from '../../db/index.js';

/** What a person on a seat is doing, for the play site's check for games nobody plays. */
export interface SeatActivity {
  sessionId: string;
  /** A connection holds the seat now. */
  connected: boolean;
  /** Server clock (ms) of the last key press the game took from this seat; null before the first. */
  lastPressAt: number | null;
  /** Out of health: watching, with nothing to press for. */
  out: boolean;
}

/** What the registry needs from a running game room. */
export interface RunningGame {
  readonly roomId: string;
  readonly gameId: string;
  /** Resolves once the game has ended or been interrupted. */
  readonly settled: Promise<void>;
  seats(sessionId: string): boolean;
  /** Another tab of this session opened the study: close the connection of `previousTab`. */
  takeOver(sessionId: string, previousTab: string): void;
  /** Stops the game now: the server cannot let it finish. */
  interrupt(reason: InterruptReason, why: string): void;
  /** Each person's seat: connected, their last key press, out of health. */
  activity(): SeatActivity[];
}

export class GameRegistry {
  private readonly games = new Map<string, RunningGame>();

  add(game: RunningGame): void {
    this.games.set(game.roomId, game);
  }

  remove(game: RunningGame): void {
    if (this.games.get(game.roomId) === game) this.games.delete(game.roomId);
  }

  byRoomId(roomId: string): RunningGame | undefined {
    return this.games.get(roomId);
  }

  bySession(sessionId: string): RunningGame | undefined {
    for (const game of this.games.values()) if (game.seats(sessionId)) return game;
    return undefined;
  }

  running(): RunningGame[] {
    return [...this.games.values()];
  }
}
