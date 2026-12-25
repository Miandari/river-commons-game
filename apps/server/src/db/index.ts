// The database: one SQLite file in DATA_DIR, migrated at open, with a typed repository per table.
// Other parts of the server add their own tables through migrations (see migrate.ts) and may use
// `sqlite` directly for them.
import { migrate, type MigrationLists } from './migrate.js';
import { MIGRATIONS } from './migrations/index.js';
import { AnswerRepo } from './repos/answers.js';
import { ConnectionRepo } from './repos/connections.js';
import { GameRepo } from './repos/games.js';
import { RowRepo } from './repos/rows.js';
import { SessionRepo, StepRepo, TokenRepo } from './repos/sessions.js';
import { ConditionRepo, StudyRepo } from './repos/studies.js';
import { openSqlite, type Sqlite } from './sqlite.js';

export class Db {
  readonly studies: StudyRepo;
  readonly conditions: ConditionRepo;
  readonly sessions: SessionRepo;
  readonly tokens: TokenRepo;
  readonly steps: StepRepo;
  readonly answers: AnswerRepo;
  readonly games: GameRepo;
  readonly rows: RowRepo;
  readonly connections: ConnectionRepo;

  private constructor(readonly sqlite: Sqlite) {
    this.studies = new StudyRepo(sqlite);
    this.conditions = new ConditionRepo(sqlite);
    this.sessions = new SessionRepo(sqlite);
    this.tokens = new TokenRepo(sqlite);
    this.steps = new StepRepo(sqlite);
    this.answers = new AnswerRepo(sqlite);
    this.games = new GameRepo(sqlite);
    this.rows = new RowRepo(sqlite);
    this.connections = new ConnectionRepo(sqlite);
  }

  /** Opens the file (':memory:' for a throwaway database) and applies every pending migration. */
  static open(file: string, migrations: MigrationLists = MIGRATIONS): Db {
    const sqlite = openSqlite(file);
    try {
      migrate(sqlite, migrations);
    } catch (error) {
      sqlite.close();
      throw error;
    }
    return new Db(sqlite);
  }

  /** Runs `fn` in one transaction (nested calls join the outer one). */
  transaction<T>(fn: () => T): T {
    return this.sqlite.transaction(fn)();
  }

  get open(): boolean {
    return this.sqlite.open;
  }

  close(): void {
    if (this.sqlite.open) this.sqlite.close();
  }
}

export type { Sqlite } from './sqlite.js';
export type { Migration, MigrationLists, MigrationOwner } from './migrate.js';
export type { AnswerPart, AnswerRecord } from './repos/answers.js';
export type { ConnectionPlace, ConnectionRecord, NewConnection } from './repos/connections.js';
export type { GameEndReason, GameRecord, GameStatus, InterruptReason, NewGame, NewPlayer, PlayerRecord } from './repos/games.js';
export { playerIdFor } from './repos/games.js';
export type { NewSession, SeatRecord, SessionRecord, StepRecord } from './repos/sessions.js';
export type { ConditionRecord, StudyRecord } from './repos/studies.js';
