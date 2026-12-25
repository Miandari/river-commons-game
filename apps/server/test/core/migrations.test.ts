import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../../src/db/index.js';
import { migrate, orderMigrations, type Migration, type MigrationLists } from '../../src/db/migrate.js';
import { MIGRATIONS } from '../../src/db/migrations/index.js';
import { openSqlite } from '../../src/db/sqlite.js';
import { tempDir } from '../helpers/config.js';

const CORE_TABLES = ['answers', 'conditions', 'connections', 'events', 'games', 'players', 'positions', 'session_tokens', 'sessions', 'steps', 'studies'];

const lists = (changes: Partial<MigrationLists>): MigrationLists => ({ core: [], rooms: [], data: [], ...changes });
const table = (id: number, name: string): Migration => ({ id, name: `add ${name}`, up: `CREATE TABLE ${name} (id INTEGER PRIMARY KEY) STRICT` });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fileDb(): string {
  const dir = tempDir('db');
  dirs.push(dir);
  return join(dir, 'river.sqlite');
}

describe('migrations', () => {
  it('make every core table in a new database, once', () => {
    const file = fileDb();
    const db = Db.open(file);
    const tables = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all();
    expect(tables).toEqual(expect.arrayContaining(['migrations', ...CORE_TABLES]));
    // The rooms and data parts add their own tables after the core's.
    const applied = db.sqlite.prepare('SELECT id, name FROM migrations ORDER BY id').all();
    expect(applied).toEqual(orderMigrations(MIGRATIONS).map(({ id, name }) => ({ id, name })));
    expect(applied[0]).toEqual({ id: 1, name: 'core tables' });
    db.close();

    const again = openSqlite(file);
    expect(migrate(again, MIGRATIONS)).toEqual([]);
    again.close();
  });

  it('open the file with WAL, foreign keys and a busy timeout', () => {
    const db = Db.open(fileDb());
    expect(db.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.sqlite.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(db.sqlite.pragma('synchronous', { simple: true })).toBe(1);
    db.close();
  });

  it('apply the rooms and data migrations in id order, after the core ones', () => {
    const sqlite = openSqlite(':memory:');
    const applied = migrate(sqlite, { ...MIGRATIONS, rooms: [table(101, 'queue_b'), table(100, 'queue_a')], data: [table(200, 'uploads')] });
    expect(applied).toEqual([...MIGRATIONS.core.map((m) => m.id), 100, 101, 200]);
    // A migration added later is applied on the next start, whatever its id.
    expect(migrate(sqlite, { ...MIGRATIONS, rooms: [table(100, 'queue_a'), table(101, 'queue_b')], data: [table(200, 'uploads'), table(201, 'backups')] })).toEqual([201]);
  });

  it('may be code instead of SQL', () => {
    const sqlite = openSqlite(':memory:');
    migrate(sqlite, lists({ core: [{ id: 1, name: 'by code', up: (db) => db.exec('CREATE TABLE made_by_code (x INTEGER) STRICT') }] }));
    expect(sqlite.prepare("SELECT COUNT(*) FROM sqlite_master WHERE name = 'made_by_code'").pluck().get()).toBe(1);
  });

  it('keep each part to its own range of ids', () => {
    expect(() => orderMigrations(lists({ rooms: [table(5, 'x')] }))).toThrow('rooms migration 5 (add x): ids for rooms must be whole numbers from 100 to 199');
    expect(() => orderMigrations(lists({ data: [table(150, 'x')] }))).toThrow('ids for data must be whole numbers from 200 to 299');
    expect(() => orderMigrations(lists({ rooms: [table(100, 'x'), table(100, 'y')] }))).toThrow('migration id 100 is used twice');
  });

  it('roll a failing migration back and leave it unapplied', () => {
    const sqlite = openSqlite(':memory:');
    const broken: Migration = { id: 100, name: 'broken', up: 'CREATE TABLE half_done (x INTEGER); SELECT * FROM no_such_table' };
    expect(() => migrate(sqlite, { ...MIGRATIONS, rooms: [broken] })).toThrow('no such table');
    expect(sqlite.prepare("SELECT COUNT(*) FROM sqlite_master WHERE name = 'half_done'").pluck().get()).toBe(0);
    expect(sqlite.prepare('SELECT id FROM migrations').pluck().all()).toEqual(MIGRATIONS.core.map((m) => m.id));
  });

  it('refuse a database made by a newer version', () => {
    const file = fileDb();
    const sqlite = openSqlite(file);
    migrate(sqlite, { ...MIGRATIONS, data: [...MIGRATIONS.data, table(299, 'future')] });
    sqlite.close();
    expect(() => Db.open(file)).toThrow('The database was made by a newer version of the server: it has migrations 299, which this version does not know.');
  });
});

describe('the core tables', () => {
  it('keep an outcome exactly on sessions that are done', () => {
    const db = Db.open(':memory:');
    db.sqlite.exec(`INSERT INTO studies VALUES ('s', 'S', 'prolific', '{}', 'h', 0, 1, 1)`);
    db.sqlite.exec(`INSERT INTO conditions VALUES ('c', '', 'm', '{}', 'h', '{}', 1, 1)`);
    const insert = (step: string, outcome: string | null) =>
      db.sqlite
        .prepare(
          `INSERT INTO sessions (id, study_id, platform, participant_id, platform_ids_json, condition_id, step, step_at, outcome, tab, device_json, device_problems_json, created_at, updated_at)
           VALUES (?, 's', 'prolific', ?, '{}', 'c', ?, 1, ?, 't', '{}', '[]', 1, 1)`,
        )
        .run(`id-${step}-${outcome}`, `p-${step}-${outcome}`, step, outcome);
    expect(() => insert('done', null)).toThrow('CHECK constraint failed');
    expect(() => insert('consent', 'completed')).toThrow('CHECK constraint failed');
    expect(() => insert('done', 'finished')).toThrow('CHECK constraint failed');
    expect(() => insert('lobby', null)).toThrow('CHECK constraint failed');
    insert('done', 'completed');
    insert('consent', null);
  });

  it('add a reason column to sessions made before it existed, keeping their rows', () => {
    const sqlite = openSqlite(':memory:');
    migrate(sqlite, lists({ core: MIGRATIONS.core.filter((m) => m.id === 1) }));
    sqlite.exec(`INSERT INTO studies VALUES ('s', 'S', 'prolific', '{}', 'h', 0, 1, 1)`);
    sqlite.exec(`INSERT INTO conditions VALUES ('c', '', 'm', '{}', 'h', '{}', 1, 1)`);
    sqlite.exec(`INSERT INTO sessions (id, study_id, platform, participant_id, platform_ids_json, condition_id, step, step_at, outcome, tab, device_json, device_problems_json, created_at, updated_at)
      VALUES ('old', 's', 'prolific', 'p', '{}', 'c', 'done', 1, 'no_group', 't', '{}', '[]', 1, 1)`);
    expect(migrate(sqlite, MIGRATIONS)).toContain(2);
    expect(sqlite.prepare("SELECT outcome, outcome_reason FROM sessions WHERE id = 'old'").get()).toEqual({ outcome: 'no_group', outcome_reason: null });
    sqlite.close();
  });

  it('refuse rows for games that do not exist', () => {
    const db = Db.open(':memory:');
    expect(() => db.rows.write([], [{ game_id: 'nope', round: 1, tick: 0, t: 0, player_id: 'nope-p1', seat: 1, x: 0, y: 0, dir: '', alive: true, connected: true, health: null }])).toThrow(
      'FOREIGN KEY constraint failed',
    );
  });
});
