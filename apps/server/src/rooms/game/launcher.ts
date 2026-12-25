// Starts game rooms for the queue. A plan is handed to the room through a one-time key, so a game
// room can only be made by the server: a browser asking the matchmaker for one has no key.
import { randomUUID } from 'node:crypto';
import { matchMaker } from '@colyseus/core';
import { ROOMS, type GameTicket } from '@river/shared';
import type { GamePlan } from '../plan.js';
import type { GameRegistry } from './registry.js';

export class GameLauncher {
  private readonly plans = new Map<string, GamePlan>();
  private readonly creating = new Set<Promise<unknown>>();
  private accepting = true;

  constructor(private readonly games: GameRegistry) {}

  /** Makes the game room for a plan. Resolves with each person's ticket, by session id. */
  async launch(plan: GamePlan): Promise<Map<string, GameTicket>> {
    if (!this.accepting) throw new Error('The server is shutting down, so no new game starts.');
    const key = randomUUID();
    this.plans.set(key, plan);
    const creating = matchMaker.createRoom(ROOMS.game, { launch: key });
    this.creating.add(creating);
    let roomId: string;
    try {
      roomId = (await creating).roomId;
    } finally {
      this.plans.delete(key);
      this.creating.delete(creating);
    }
    const game = this.games.byRoomId(roomId);
    if (!game) throw new Error(`The game room ${roomId} was made but is not running.`);
    return new Map(plan.people.map((p) => [p.sessionId, { roomId, gameId: game.gameId, seat: p.seat }]));
  }

  /** The plan for a key passed to a new game room (once), or undefined. */
  claim(key: unknown): GamePlan | undefined {
    if (typeof key !== 'string') return undefined;
    const plan = this.plans.get(key);
    this.plans.delete(key);
    return plan;
  }

  /** At shutdown: no more games. Resolves once the rooms being made exist (or failed). */
  async stop(): Promise<void> {
    this.accepting = false;
    await Promise.allSettled([...this.creating]);
  }
}
