// WAL checkpoints run on a thread of their own, never inside a commit on the game thread.
import { existsSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Checkpoints } from '../../src/db/checkpoints.js';
import { Db } from '../../src/db/index.js';
import { memoryLogger } from '../../src/log.js';
import { tempDir } from '../helpers/config.js';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fileDb(): { db: Db; file: string } {
  const dir = tempDir('checkpoints');
  dirs.push(dir);
  const file = join(dir, 'river.sqlite');
  const db = Db.open(file);
  db.sqlite.exec('CREATE TABLE filler (b BLOB)');
  return { db, file };
}

/** About `pages` pages of 4 KB, written in many small commits as the game writers do. */
function write(db: Db, pages: number): void {
  const insert = db.sqlite.prepare('INSERT INTO filler (b) VALUES (?)');
  for (let i = 0; i < pages / 10; i++) db.transaction(() => { for (let j = 0; j < 10; j++) insert.run(Buffer.alloc(3500, i % 251)); });
}

const walPages = (file: string) => (existsSync(`${file}-wal`) ? statSync(`${file}-wal`).size / 4096 : 0);

describe('database checkpoints', () => {
  it('are never made by the server connection itself while the thread runs them', async () => {
    const { db, file } = fileDb();
    const checkpoints = Checkpoints.start(db.sqlite, memoryLogger(), { everyMs: 60_000 })!;
    try {
      expect(db.sqlite.pragma('wal_autocheckpoint', { simple: true })).toBe(0);
      // Past the 1000 pages at which a commit would checkpoint by itself: the log just grows.
      write(db, 2500);
      expect(walPages(file)).toBeGreaterThan(2000);
    } finally {
      await checkpoints.stop();
    }
    expect(db.sqlite.pragma('wal_autocheckpoint', { simple: true })).toBe(1000);
    // The server's connection closes last and checkpoints what is left.
    db.close();
    expect(walPages(file)).toBe(0);
  });

  it('copy the log into the database every second, so the log starts over and stays small', async () => {
    const { db, file } = fileDb();
    const checkpoints = Checkpoints.start(db.sqlite, memoryLogger(), { everyMs: 50 })!;
    try {
      for (let round = 0; round < 5; round++) {
        write(db, 600);
        const before = checkpoints.count;
        await vi.waitFor(() => expect(checkpoints.count).toBeGreaterThan(before + 1), { timeout: 10_000 });
      }
      expect(checkpoints.last).toMatchObject({ busy: 0 });
      expect(checkpoints.last!.checkpointed).toBe(checkpoints.last!.log);
      // 3000 pages were written; the log was started over and holds about one round of them.
      expect(walPages(file)).toBeLessThan(1500);
      expect(db.sqlite.prepare('SELECT COUNT(*) FROM filler').pluck().get()).toBe(3000);
    } finally {
      await checkpoints.stop();
      db.close();
    }
  });

  it('fall back to the server connection if the thread stops', async () => {
    const { db } = fileDb();
    const log = memoryLogger();
    const checkpoints = Checkpoints.start(db.sqlite, log, { everyMs: 60_000 })!;
    await (checkpoints as unknown as { worker: { worker: { terminate(): Promise<number> } } }).worker.worker.terminate();
    await vi.waitFor(() => expect(db.sqlite.pragma('wal_autocheckpoint', { simple: true })).toBe(1000));
    expect(log.lines.filter((l) => l.level === 'error').map((l) => l.message)).toEqual([
      'The database thread stopped; the server checkpoints the database itself from now on',
    ]);
    await checkpoints.stop();
    db.close();
  });

  it('are not needed for a database in memory', () => {
    const db = Db.open(':memory:');
    expect(Checkpoints.start(db.sqlite, memoryLogger())).toBeNull();
    db.close();
  });
});
