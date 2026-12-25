// Start-up recovery (SPEC 9): no game can be running when the process starts, so games left
// running by a process that died are marked interrupted (interrupt_reason crash), and every
// session still seated in a game moves on: to the done screen with the study's onInterrupted
// outcome, or, if its game had ended before the crash, as if the game had ended for it.
//
// Such a game's results were never saved, but its stored inputs replay to its stored rows (the
// replay checker, src/replay.ts): the replay's summary is saved as its results, so the players
// table and the bonus file carry the points earned up to the last stored second. Its end time is
// that of its newest stored row, not the time of the restart.
import { summarize, type GameState } from '@river/engine';
import type { Db, GameRecord } from './db/index.js';
import type { Logger } from './log.js';
import { replayStored } from './replay.js';
import type { SessionService } from './sessions/service.js';

export interface Recovered {
  /** Games marked interrupted now. */
  games: string[];
  /** Sessions moved on from the game step. */
  sessions: number;
}

export function recoverInterrupted(db: Db, sessions: SessionService, now: number, log: Logger): Recovered {
  const running = db.games.withStatus('running');
  const endedAt = new Map<string, number>();
  for (const game of running) {
    const { summary, state } = replayedResults(db, game, log);
    const at = lastStoredAt(db, game, state, now);
    endedAt.set(game.id, at);
    db.games.interrupt(game.id, at, summary, 'crash');
  }
  const stranded = db.sessions.atStep('game');
  for (const session of stranded) {
    const game = session.gameId ? db.games.get(session.gameId) : undefined;
    if (game?.status === 'ended') sessions.gameEnded(session.id, 'completed');
    else sessions.interrupt(session.id, (session.gameId && endedAt.get(session.gameId)) || game?.endedAt || undefined);
  }
  if (running.length || stranded.length) {
    log.warn(`Recovered from an unfinished run: ${running.length} game(s) marked interrupted, ${stranded.length} session(s) moved on from the game`);
  }
  return { games: running.map((g) => g.id), sessions: stranded.length };
}

/** The results the stored rows add up to, when the replay gives exactly those rows; else null, with an error logged. */
function replayedResults(db: Db, game: GameRecord, log: Logger): { summary: ReturnType<typeof summarize> | null; state: GameState | null } {
  try {
    const { check, state } = replayStored(db.sqlite, game.id);
    if (check.ok && state) return { summary: summarize(state), state };
    // Nothing was stored before the process died: there is nothing to replay.
    if (check.rows.events === 0) return { summary: null, state: null };
    const why = [...check.missing.map((m) => `missing ${m}`), ...check.problems].slice(0, 3).join('; ');
    log.error(`Game ${game.id} was cut short, and replaying its stored inputs did not give its stored rows (${why}); its results stay empty`);
    return { summary: null, state };
  } catch (error) {
    log.error(`Game ${game.id} was cut short, and replaying its stored inputs failed; its results stay empty`, error);
    return { summary: null, state: null };
  }
}

/**
 * When the game was last known to be on: its newest connections row, or its start plus the game
 * time of its last stored tick (from the replay), whichever is later. Never after `now`.
 */
function lastStoredAt(db: Db, game: GameRecord, state: GameState | null, now: number): number {
  const connection = db.connections.lastAtForGame(game.id);
  let played = game.createdAt;
  if (state) {
    const { countdown, play, break: pause, second } = state.timing;
    const ticks = (state.round - 1) * (countdown + play + pause) + state.tick;
    played = game.createdAt + Math.round((ticks / second) * 1000);
  }
  return Math.min(now, Math.max(connection ?? game.createdAt, played));
}
