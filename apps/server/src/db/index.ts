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

  /**
   * Opens the file (':memory:' for a throwaway database) and applies every pending migration.
   * With the play site's migrations it refuses a database of the research server, and without
   * them one of the play site, before anything is written, so swapped data folders are caught
   * (siteCheck).
   */
  static open(file: string, migrations: MigrationLists = MIGRATIONS): Db {
    const sqlite = openSqlite(file);
    try {
      claimSite(sqlite, migrations.play ? 'play' : 'research');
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

/** The play site's database holds only study play; the research database never has play migrations. */
export const PLAY_DATABASE = 'This database belongs to the play site. Start it with SITE=play, or set DATA_DIR to the research data.';
export const RESEARCH_DATABASE = 'This database holds research sessions. Give the play site its own DATA_DIR.';

/**
 * The site a database was first opened by, in SQLite's application_id (a number in the file's
 * header, 0 until set): research 0x52435253 ("RCRS"), play 0x52435053 ("RCPS").
 */
export const SITE_MARKS = { research: 0x52435253, play: 0x52435053 } as const;

/**
 * Which site's database this is not, if it is another's: the mark the other site left, or what is
 * in it (a database from before the marks). A research database is one with studies, games or
 * sessions of any study but play; a play database one with migrations 300 to 399 or study play.
 */
export function siteCheck(sqlite: Sqlite, site: 'research' | 'play'): string | null {
  const mark = sqlite.pragma('application_id', { simple: true }) as number;
  const count = (sql: string) => sqlite.prepare<[], number>(sql).pluck().get()!;
  if (site === 'play') {
    if (mark === SITE_MARKS.research) return RESEARCH_DATABASE;
    if (hasTable(sqlite, 'sessions') && count("SELECT COUNT(*) FROM sessions WHERE study_id != 'play'") > 0) return RESEARCH_DATABASE;
    if (hasTable(sqlite, 'studies') && count("SELECT COUNT(*) FROM studies WHERE id != 'play'") > 0) return RESEARCH_DATABASE;
    if (hasTable(sqlite, 'games') && count("SELECT COUNT(*) FROM games WHERE study_id != 'play'") > 0) return RESEARCH_DATABASE;
    return null;
  }
  if (mark === SITE_MARKS.play) return PLAY_DATABASE;
  if (hasTable(sqlite, 'migrations') && count('SELECT COUNT(*) FROM migrations WHERE id BETWEEN 300 AND 399') > 0) return PLAY_DATABASE;
  if (hasTable(sqlite, 'studies') && count("SELECT COUNT(*) FROM studies WHERE id = 'play'") > 0) return PLAY_DATABASE;
  return null;
}

/**
 * Refuses another site's database, and marks an unmarked one as this site's, in one write
 * transaction: of two servers opening one fresh folder at once, the second sees the first's mark.
 * A refused database is left as it was.
 */
function claimSite(sqlite: Sqlite, site: 'research' | 'play'): void {
  sqlite
    .transaction(() => {
      const refused = siteCheck(sqlite, site);
      if (refused) throw new Error(refused);
      if (sqlite.pragma('application_id', { simple: true }) !== SITE_MARKS[site]) sqlite.pragma(`application_id = ${SITE_MARKS[site]}`);
    })
    .immediate();
}

/** Whether the database has a table (the play site's tables exist only in its own database). */
export function hasTable(sqlite: Sqlite, table: string): boolean {
  return sqlite.prepare<[string], number>("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?").pluck().get(table)! > 0;
}

export type { Sqlite } from './sqlite.js';
export type { Migration, MigrationLists, MigrationOwner } from './migrate.js';
export type { AnswerPart, AnswerRecord } from './repos/answers.js';
export type { ConnectionPlace, ConnectionRecord, NewConnection } from './repos/connections.js';
export type { GameEndReason, GameRecord, GameStatus, InterruptReason, NewGame, NewPlayer, PlayerRecord } from './repos/games.js';
export { playerIdFor } from './repos/games.js';
export type { NewSession, SeatRecord, SessionRecord, StepRecord } from './repos/sessions.js';
export type { ConditionRecord, StudyRecord } from './repos/studies.js';
