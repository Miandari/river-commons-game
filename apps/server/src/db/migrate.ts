// Versioned migrations. Each part of the server owns a range of ids, so parts can add tables
// without editing each other's files: core 1 to 99, rooms 100 to 199, data 200 to 299, and the
// play site's own tables 300 to 399, which only a play site applies (docs/PLAY.md section 6).
// Every migration runs once, in its own transaction, in id order; applied ids are kept in the
// `migrations` table.
import type { Sqlite } from './sqlite.js';

export interface Migration {
  id: number;
  /** A few words on what it does, kept in the migrations table. */
  name: string;
  /** SQL to run, or a function for changes that need code. */
  up: string | ((db: Sqlite) => void);
}

export type MigrationOwner = 'core' | 'rooms' | 'data' | 'play';

export const MIGRATION_RANGES: Record<MigrationOwner, readonly [number, number]> = {
  core: [1, 99],
  rooms: [100, 199],
  data: [200, 299],
  play: [300, 399],
};

/** Every part's migrations. `play` is left out on the research server, so its database never gets a play table. */
export type MigrationLists = Record<Exclude<MigrationOwner, 'play'>, readonly Migration[]> & { play?: readonly Migration[] };

/** Checks the lists and puts them in one list in id order. Throws on overlaps or ids out of range. */
export function orderMigrations(lists: MigrationLists): Migration[] {
  const all: Migration[] = [];
  const problems: string[] = [];
  for (const owner of Object.keys(MIGRATION_RANGES) as MigrationOwner[]) {
    const [min, max] = MIGRATION_RANGES[owner];
    for (const m of lists[owner] ?? []) {
      if (!Number.isInteger(m.id) || m.id < min || m.id > max) problems.push(`${owner} migration ${m.id} (${m.name}): ids for ${owner} must be whole numbers from ${min} to ${max}`);
      all.push(m);
    }
  }
  const seen = new Set<number>();
  for (const m of all) {
    if (seen.has(m.id)) problems.push(`migration id ${m.id} is used twice`);
    seen.add(m.id);
  }
  if (problems.length) throw new Error(`The database migrations are not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  return all.sort((a, b) => a.id - b.id);
}

/**
 * Applies every migration not yet applied. Refuses a database that has migrations this code does
 * not know (made by a newer version). Returns the ids applied now.
 */
export function migrate(db: Sqlite, lists: MigrationLists): number[] {
  const migrations = orderMigrations(lists);
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT');
  const applied = new Set((db.prepare('SELECT id FROM migrations').pluck().all() as number[]));
  const known = new Set(migrations.map((m) => m.id));
  const unknown = [...applied].filter((id) => !known.has(id));
  if (unknown.length) {
    throw new Error(`The database was made by a newer version of the server: it has migrations ${unknown.join(', ')}, which this version does not know.`);
  }
  const record = db.prepare('INSERT INTO migrations (id, name, applied_at) VALUES (?, ?, ?)');
  const done: number[] = [];
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    db.transaction(() => {
      if (typeof m.up === 'string') db.exec(m.up);
      else m.up(db);
      record.run(m.id, m.name, Date.now());
    })();
    done.push(m.id);
  }
  return done;
}
