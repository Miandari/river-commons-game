// How long play games keep their full record (docs/PLAY.md section 6): every hour, and at start,
// the events, positions and connections of each play game that ended more than data.keepDays
// ago, or that is older than the newest data.keepGames, are deleted with its sessions' steps and
// tokens, its bundle folder and its archives row; its games, players, sessions, play_games and
// play_seats rows stay, so ids never repeat and the counts stay right. Rows go in batches of at
// most 2,000, each in its own transaction, at most 10 batches a second, so the game loop waits
// only a few milliseconds at a time.
import { rm } from 'node:fs/promises';
import type { PlayFile } from '@river/shared';
import { bundleDir, safeGameId } from '../archive/paths.js';
import type { Db } from '../db/index.js';
import type { Logger } from '../log.js';
import type { PlayTables } from './tables.js';

export const PRUNE_BATCH_ROWS = 2000;
/** The pause after each batch: at most 10 batches a second. */
export const PRUNE_PAUSE_MS = 100;
const PRUNE_EVERY_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface PruneReport {
  games: number;
  rows: number;
  visitors: number;
  batches: number;
  /** The longest batch, in ms (the load test reports it). */
  longestBatchMs: number;
}

export interface PrunerOptions {
  db: Db;
  tables: PlayTables;
  dataDir: string;
  data: PlayFile['data'];
  log: Logger;
  now: () => number;
  batchRows?: number;
  /** Waits between batches; tests pass one that does not wait. */
  pause?: () => Promise<void>;
}

export class PlayPruner {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<PruneReport> | null = null;
  private stopped = false;
  private readonly stmts;

  constructor(private readonly options: PrunerOptions) {
    const { sqlite } = options.db;
    this.stmts = {
      // A game with no play_games row (a crash between its launch and that row: "mode unknown")
      // keeps its full record: the replay checker and the archive know a pruned game only by
      // play_games.pruned_at, and the row's mode cannot be known.
      old: sqlite.prepare<[number], string>(`
        SELECT g.id FROM games g JOIN play_games p ON p.game_id = g.id
        WHERE g.study_id = 'play' AND g.status != 'running' AND p.pruned_at IS NULL AND g.ended_at < ?
        ORDER BY g.created_at, g.id`).pluck(),
      beyond: sqlite.prepare<[number], string>(`
        SELECT g.id FROM games g JOIN play_games p ON p.game_id = g.id
        WHERE g.study_id = 'play' AND g.status != 'running' AND p.pruned_at IS NULL
          AND g.id NOT IN (SELECT id FROM games WHERE study_id = 'play' ORDER BY created_at DESC, id DESC LIMIT ?)
        ORDER BY g.created_at, g.id`).pluck(),
      batches: [
        sqlite.prepare<[string, number]>('DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE game_id = ? LIMIT ?)'),
        sqlite.prepare<[string, number]>('DELETE FROM positions WHERE rowid IN (SELECT rowid FROM positions WHERE game_id = ? LIMIT ?)'),
        sqlite.prepare<[string, number]>('DELETE FROM connections WHERE rowid IN (SELECT rowid FROM connections WHERE game_id = ? LIMIT ?)'),
        sqlite.prepare<[string, number]>(
          'DELETE FROM connections WHERE rowid IN (SELECT rowid FROM connections WHERE session_id IN (SELECT id FROM sessions WHERE game_id = ?) LIMIT ?)',
        ),
        sqlite.prepare<[string, number]>('DELETE FROM steps WHERE rowid IN (SELECT rowid FROM steps WHERE session_id IN (SELECT id FROM sessions WHERE game_id = ?) LIMIT ?)'),
        sqlite.prepare<[string, number]>(
          'DELETE FROM session_tokens WHERE rowid IN (SELECT rowid FROM session_tokens WHERE session_id IN (SELECT id FROM sessions WHERE game_id = ?) LIMIT ?)',
        ),
      ],
      archive: sqlite.prepare<[string]>('DELETE FROM archives WHERE game_id = ?'),
      uploads: sqlite.prepare<[string]>('DELETE FROM uploads WHERE game_id = ?'),
      pruned: sqlite.prepare<[number, string]>('UPDATE play_games SET pruned_at = ? WHERE game_id = ?'),
    };
  }

  /** Prunes now and then every hour. Errors are logged. */
  start(): void {
    if (this.timer || this.stopped) return;
    const run = () => void this.run().catch((error: unknown) => this.options.log.error('Play: pruning old games failed; it is tried again in an hour', error));
    run();
    this.timer = setInterval(run, PRUNE_EVERY_MS).unref();
  }

  /** Stops the timer and waits for a prune under way (it stops after its current batch). */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => {});
  }

  /** One prune. A second call while one runs waits for it. */
  run(): Promise<PruneReport> {
    this.running ??= this.prune().finally(() => (this.running = null));
    return this.running;
  }

  private async prune(): Promise<PruneReport> {
    const { db, tables, data, now, log } = this.options;
    const report: PruneReport = { games: 0, rows: 0, visitors: 0, batches: 0, longestBatchMs: 0 };
    const at = now();
    const ids = [...new Set([...this.stmts.old.all(at - data.keepDays * DAY_MS), ...this.stmts.beyond.all(data.keepGames)])];
    for (const gameId of ids) {
      if (this.stopped || !db.open) break;
      for (const statement of this.stmts.batches) {
        for (;;) {
          if (this.stopped || !db.open) return report;
          const started = performance.now();
          const changes = db.transaction(() => statement.run(gameId, this.options.batchRows ?? PRUNE_BATCH_ROWS).changes);
          report.longestBatchMs = Math.max(report.longestBatchMs, performance.now() - started);
          report.batches += 1;
          report.rows += changes;
          await (this.options.pause ?? pause)();
          if (changes < (this.options.batchRows ?? PRUNE_BATCH_ROWS)) break;
        }
      }
      if (safeGameId(gameId)) await rm(bundleDir(this.options.dataDir, gameId), { recursive: true, force: true });
      db.transaction(() => {
        this.stmts.uploads.run(gameId);
        this.stmts.archive.run(gameId);
        this.stmts.pruned.run(now(), gameId);
      });
      report.games += 1;
    }
    if (db.open && !this.stopped) report.visitors = tables.forgetVisitors(at - data.keepDays * DAY_MS);
    if (report.games || report.visitors) {
      log.info(`Play: pruned the full record of ${report.games} game(s) (${report.rows} rows in ${report.batches} batches, the longest ${Math.round(report.longestBatchMs)} ms) and ${report.visitors} old visitor(s)`);
    }
    return report;
  }
}

function pause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, PRUNE_PAUSE_MS));
}
