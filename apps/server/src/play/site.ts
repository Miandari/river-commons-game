// The play site's rooms and services (docs/PLAY.md section 5): the game room as on the research
// server, the lobby room instead of the queue, the PlayService that starts every play game, and
// the pruning of old games. server.ts calls this when SITE is play.
import type { Server } from '@colyseus/core';
import { PLAY_STUDY_ID, ROOMS } from '@river/shared';
import type { LoadedPlay } from '@river/shared/node';
import type { Db } from '../db/index.js';
import type { ServerDeps } from '../deps.js';
import type { Logger } from '../log.js';
import { defineGameRoom, type Rooms } from '../rooms/index.js';
import type { SessionService } from '../sessions/service.js';
import { siteReadings, type GuardReadings } from './guards.js';
import { LobbyRoom, type LobbyRoomOptions } from './lobby-room.js';
import { PlayPruner } from './prune.js';
import { PlayService, type PlayTiming } from './service.js';
import { PlayTables } from './tables.js';

/** What tests may change about the play site. */
export interface PlaySiteOptions {
  readings?: GuardReadings;
  timing?: Partial<PlayTiming>;
  pick?: (max: number) => number;
  /** The pruner's wait between batches. */
  prunePause?: () => Promise<void>;
}

export interface PlaySite {
  rooms: Rooms;
  play: PlayService;
  pruner: PlayPruner;
  tables: PlayTables;
}

export function registerPlaySite(gameServer: Server, deps: ServerDeps, loaded: LoadedPlay, options: PlaySiteOptions = {}): PlaySite {
  const rooms = defineGameRoom(gameServer, deps);
  const tables = new PlayTables(deps.db.sqlite);
  const play = new PlayService({
    deps,
    play: loaded.play,
    conditions: loaded.conditions,
    launcher: rooms.launcher,
    games: rooms.games,
    tables,
    readings: options.readings ?? siteReadings(deps.env.dataDir, deps.log),
    ...(options.pick ? { pick: options.pick } : {}),
    ...(options.timing ? { timing: options.timing } : {}),
  });
  const lobbyOptions: LobbyRoomOptions = { play, log: deps.log };
  gameServer.define(ROOMS.lobby, LobbyRoom, lobbyOptions);
  const pruner = new PlayPruner({
    db: deps.db,
    tables,
    dataDir: deps.env.dataDir,
    data: loaded.play.data,
    log: deps.log,
    now: deps.now,
    ...(options.prunePause ? { pause: options.prunePause } : {}),
  });
  play.start();

  const stop = () => {
    play.stop();
    rooms.stop();
  };
  // Also when the server closes without a drain (it could not start listening).
  gameServer.onShutdown(stop);

  return {
    play,
    pruner,
    tables,
    rooms: {
      async drain(seconds) {
        play.stopAccepting();
        await pruner.stop();
        await rooms.drainGames(seconds);
        // Each game's result goes to its lobby before the lobbies close.
        await play.idle();
        stop();
      },
    },
  };
}

/**
 * After recovery: a play session still waiting was made for a game whose launch never finished
 * (a crash between the two). The play site has no queue to sweep it, so it ends here.
 */
export function releaseWaitingPlay(db: Db, sessions: SessionService, log: Logger): number {
  const waiting = db.sessions.atStep('waiting').filter((s) => s.studyId === PLAY_STUDY_ID);
  for (const session of waiting) sessions.endInQueue(session.id, 'released');
  if (waiting.length) log.warn(`Released ${waiting.length} play session(s) whose game never started`);
  return waiting.length;
}
