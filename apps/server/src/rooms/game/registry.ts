// The games running in this process, for shutdown (drain) and for closing the connection of a tab
// that another tab took over.
import type { InterruptReason } from '../../db/index.js';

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
