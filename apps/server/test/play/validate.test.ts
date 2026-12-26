// What `npm run validate`, the start-up log and `npm run export` say about the play site
// (docs/PLAY.md sections 3 and 6).
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadPlay, validateAll } from '@river/shared/node';
import { afterAll, describe, expect, it } from 'vitest';
import { Catalog } from '../../src/config/catalog.js';
import { DB_FILE_NAME } from '../../src/config/env.js';
import { describeReport, playLine } from '../../src/config/report.js';
import { syncCatalog } from '../../src/config/sync.js';
import { Db } from '../../src/db/index.js';
import { PLAY_SITE_MIGRATIONS } from '../../src/db/migrations/index.js';
import { playConfigDir } from './helpers.js';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('the validate report', () => {
  it('names the play site with both sites, and only the play site with SITE=play', () => {
    const dir = playConfigDir();
    dirs.push(dir);
    const both = describeReport(validateAll(dir), dir);
    expect(both[0]).toMatch(/^Checked \d+ studies, \d+ conditions and \d+ maps in /);
    expect(both[1]).toBe('Play site: 3 rules, 6 groups.');
    const play = describeReport(validateAll(dir, 'play'), dir);
    expect(play[0]).toBe('Play site: 3 rules, 6 groups.');
    expect(play.join('\n')).not.toContain('Checked');
    expect(describeReport(validateAll(dir, 'research'), dir).join('\n')).not.toContain('Play site');
  });

  it('says when there is no play file, or when it has problems', () => {
    const dir = playConfigDir();
    dirs.push(dir);
    writeFileSync(join(dir, 'play', 'play.yaml'), 'limits: { games: 0 }');
    expect(playLine(validateAll(dir))).toBe('Play site: config/play/play.yaml has problems.');
    rmSync(join(dir, 'play', 'play.yaml'));
    expect(playLine(validateAll(dir))).toBe('Play site: no config/play/play.yaml.');
  });
});

describe('problems by site', () => {
  it('say that a problem in config/play/ stops only the play site', () => {
    const dir = playConfigDir();
    dirs.push(dir);
    writeFileSync(join(dir, 'play', 'play.yaml'), 'limits: { games: 0 }');
    const out = describeReport(validateAll(dir), dir).join('\n');
    expect(out).toContain('1 problem in config/play/. The play site cannot start until it is fixed. The research server can.\n  - play/play.yaml: limits.games:');
    expect(out).not.toContain('must be fixed before the server can start');
    // With SITE=play the play site is the server.
    expect(describeReport(validateAll(dir, 'play'), dir).join('\n')).toContain('1 problem must be fixed before the server can start:');
  });

  it('list the research server\'s problems on their own, and then the play site\'s', () => {
    const dir = playConfigDir();
    dirs.push(dir);
    writeFileSync(join(dir, 'play', 'play.yaml'), 'limits: { games: 0 }');
    writeFileSync(join(dir, 'studies', 'broken.yaml'), 'id: broken\n');
    const out = describeReport(validateAll(dir), dir).join('\n');
    expect(out).toMatch(/\d+ problems? must be fixed before the server can start:\n  - studies\/broken\.yaml/);
    expect(out).toContain('1 problem in config/play/. The play site cannot start until it is fixed.\n');
    expect(out).not.toContain('The research server can.');
  });
});

describe('npm run export of study play', () => {
  it('has no private/ folder and says nothing of platform ids or bonus files, which play does not have', async () => {
    const config = playConfigDir();
    const data = mkdtempSync(join(tmpdir(), 'river-play-cli-'));
    const cwd = mkdtempSync(join(tmpdir(), 'river-play-cli-out-'));
    dirs.push(config, data, cwd);
    const db = Db.open(join(data, DB_FILE_NAME), PLAY_SITE_MIGRATIONS);
    syncCatalog(db, Catalog.forPlay(config, loadPlay(config)), Date.now());
    db.close();
    const serverDir = fileURLToPath(new URL('../..', import.meta.url));
    const tsx = join(serverDir, '..', '..', 'node_modules', '.bin', 'tsx');
    const { stdout } = await promisify(execFile)(tsx, ['src/cli/export.ts', '--study', 'play', '--out', 'play-data', '--data', data], { cwd: serverDir, env: { ...process.env, INIT_CWD: cwd } });
    expect(stdout).toContain('Exported 0 games and 0 sessions of play');
    expect(stdout).not.toContain('private/');
    expect(stdout).not.toContain('bonus');
    expect(readdirSync(cwd)).toEqual(['play-data']);
    expect(readdirSync(join(cwd, 'play-data'))).not.toContain('private');
  }, 60_000);
});
