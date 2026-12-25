// What is happening right now, in memory, for the admin pages: the queues and the running games.
// The rooms write it; the admin API reads it. Nothing here is saved: the database is the record.
import type { Phase } from '@river/engine';
import type { GameSnapshot, QueueStatus, Study } from '@river/shared';

export interface LiveQueueMember {
  sessionId: string;
  arrivedAt: number;
  state: QueueStatus['state'];
  connected: boolean;
  /** Confirmed the ready check that is on now. */
  confirmed: boolean;
}

export interface LiveQueue {
  studyId: string;
  conditionId: string;
  members: LiveQueueMember[];
  /** The ready check that is on, if any. */
  readyCheck: { startedAt: number; endsAt: number } | null;
  /** The study's wait limit: a member's wait runs out at arrivedAt plus this. */
  maxWaitSeconds: number;
  onShortfall: Study['waiting']['onShortfall'];
  updatedAt: number;
}

export interface LiveSeat {
  seat: number;
  letter: string;
  playerId: string;
  /** null for a computer player. */
  sessionId: string | null;
  isBot: boolean;
  policy: string | null;
  connected: boolean;
}

/** Follows a game as a spectator sees it (everything public). Returns a function that stops. */
export type Spectate = (onSnapshot: (snapshot: GameSnapshot) => void) => () => void;

export interface LiveGame {
  gameId: string;
  roomId: string;
  studyId: string;
  conditionId: string;
  startedAt: number;
  phase: Phase;
  round: number;
  rounds: number;
  /** The engine's tick in the current round, as in the game's snapshots. */
  tick: number;
  /** Seconds left in the current phase. */
  secondsLeft: number | null;
  seats: LiveSeat[];
  spectate: Spectate | null;
  updatedAt: number;
}

export class LiveRegistry {
  private readonly queueMap = new Map<string, LiveQueue>();
  private readonly gameMap = new Map<string, LiveGame>();

  setQueue(queue: LiveQueue): void {
    this.queueMap.set(queueKey(queue.studyId, queue.conditionId), queue);
  }

  removeQueue(studyId: string, conditionId: string): void {
    this.queueMap.delete(queueKey(studyId, conditionId));
  }

  queues(): LiveQueue[] {
    return [...this.queueMap.values()];
  }

  setGame(game: LiveGame): void {
    this.gameMap.set(game.gameId, game);
  }

  /** Changes some fields of a game that is listed; does nothing for one that is not. */
  updateGame(gameId: string, changes: Partial<Omit<LiveGame, 'gameId'>>): void {
    const game = this.gameMap.get(gameId);
    if (game) this.gameMap.set(gameId, { ...game, ...changes });
  }

  removeGame(gameId: string): void {
    this.gameMap.delete(gameId);
  }

  games(): LiveGame[] {
    return [...this.gameMap.values()];
  }

  game(gameId: string): LiveGame | undefined {
    return this.gameMap.get(gameId);
  }
}

function queueKey(studyId: string, conditionId: string): string {
  return `${studyId}\u0000${conditionId}`;
}
