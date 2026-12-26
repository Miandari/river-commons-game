// The queue and game rooms (SPEC 9 and 10) on the Colyseus server. The queue rooms carry the
// waiting browsers' connections to the QueueService; when a group is ready the launcher makes a
// game room for it. docs/ROOMS.md describes both life cycles, every message and the timing.
import type { Server } from '@colyseus/core';
import { ROOMS } from '@river/shared';
import type { ServerDeps } from '../deps.js';
import { metrics } from '../metrics.js';
import { GameLauncher } from './game/launcher.js';
import { GameRegistry } from './game/registry.js';
import { PendingEndings } from './game/endings.js';
import { GameRoom, type GameRoomOptions } from './game/room.js';
import { SpectatorGate } from './game/spectators.js';
import { configureMatchmaker } from './matchmaker.js';
import { QueueRoom, type QueueRoomOptions } from './queue/room.js';
import { QueueService } from './queue/service.js';

export interface Rooms {
  /**
   * At shutdown: form no new games, let running games finish for up to `seconds`, then stop
   * the rest. When it resolves, every game has ended or been interrupted in the database, its
   * sessions have moved on, and its writer is closed.
   */
  drain(seconds: number): Promise<void>;
}

/** The game room and what runs it: the launcher that makes rooms for plans and the registry of running games. */
export interface GameRooms {
  launcher: GameLauncher;
  games: GameRegistry;
  /**
   * At shutdown, after whatever forms games has stopped: no new game rooms, running games may
   * finish for up to `seconds`, then the rest are interrupted.
   */
  drainGames(seconds: number): Promise<void>;
  /** Stops the background work (endings still to save, takeovers). */
  stop(): void;
}

/**
 * Defines ROOMS.game on the Colyseus server: the room the launcher makes for a plan, with its
 * registry, endings and spectator gate. The research server forms its plans in the queue
 * (registerRooms); the play site in its PlayService.
 */
export function defineGameRoom(gameServer: Server, deps: ServerDeps): GameRooms {
  metrics?.watch(deps);
  configureMatchmaker(deps.env);
  const games = new GameRegistry();
  const launcher = new GameLauncher(games);
  const stopTakeovers = deps.sessions.events.on('takeover', ({ sessionId, previousTab }) => games.bySession(sessionId)?.takeOver(sessionId, previousTab));
  const spectators = new SpectatorGate(deps.env.adminToken, deps.log, () => deps.now());
  const endings = new PendingEndings(deps.log);
  const gameOptions: GameRoomOptions = { context: { deps, launcher, games, spectators, endings } };
  gameServer.define(ROOMS.game, GameRoom, gameOptions);
  return {
    launcher,
    games,
    async drainGames(seconds) {
      await launcher.stop();
      await settledWithin(
        games.running().map((game) => game.settled),
        seconds * 1000,
      );
      for (const game of games.running()) game.interrupt('drain', `the server is shutting down and the game could not finish within ${seconds} seconds`);
    },
    stop() {
      endings.stop();
      stopTakeovers();
    },
  };
}

export function registerRooms(gameServer: Server, deps: ServerDeps): Rooms {
  const rooms = defineGameRoom(gameServer, deps);
  const queues = new QueueService(deps, rooms.launcher);
  const queueOptions: QueueRoomOptions = { queues, sessions: deps.sessions, log: deps.log };
  gameServer.define(ROOMS.queue, QueueRoom, queueOptions);
  queues.start();

  const stop = () => {
    queues.stop();
    rooms.stop();
  };
  // Also when the server closes without a drain (it could not start listening).
  gameServer.onShutdown(stop);

  return {
    async drain(seconds) {
      queues.stopForming();
      await rooms.drainGames(seconds);
      stop();
    },
  };
}

/** Waits for every promise, or for `ms`, whichever comes first. */
export async function settledWithin(promises: readonly Promise<unknown>[], ms: number): Promise<void> {
  if (promises.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
  await Promise.race([Promise.allSettled(promises), late]);
  clearTimeout(timer);
}
