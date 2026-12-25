import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { settingsHash } from '@river/engine';
import { afterAll, describe, expect, it } from 'vitest';
import { Catalog } from '../../src/config/catalog.js';
import { workspaceRoot } from '../../src/config/env.js';
import { drainWarnings, gameSeconds } from '../../src/config/report.js';
import { syncCatalog } from '../../src/config/sync.js';
import { Db } from '../../src/db/index.js';
import { makeConfigDir, REPO_CONFIG, TEST_STUDIES } from '../helpers/config.js';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function config(...args: Parameters<typeof makeConfigDir>): string {
  const dir = makeConfigDir(...args);
  dirs.push(dir);
  return dir;
}

function load(dir: string): Catalog {
  const loaded = Catalog.load(dir);
  if (!loaded.ok) throw new Error(loaded.report.problems.join('\n'));
  return loaded.catalog;
}

describe('the catalog', () => {
  it("loads the repository's config with its example values as warnings: the consent text, the codes and the credit link", () => {
    const loaded = Catalog.load(REPO_CONFIG);
    expect(loaded.ok).toBe(true);
    expect(loaded.report.warnings.length).toBeGreaterThan(0);
    expect(loaded.report.warnings.every((w) => w.includes('is a placeholder') || w.includes('example'))).toBe(true);
  });

  it('gives studies, every condition and the browser copy of a study', () => {
    const catalog = load(config());
    expect(catalog.studyIds().sort()).toEqual(Object.keys(TEST_STUDIES).sort());
    expect(catalog.warnings).toEqual([]);
    expect(catalog.conditions().map((c) => c.id)).toContain('starvation-2024');
    const config1 = catalog.publicConfig('t-prolific', 'test-short');
    expect(config1.studyId).toBe('t-prolific');
    // Built once, then kept.
    expect(catalog.publicConfig('t-prolific', 'test-short')).toBe(config1);
    expect(catalog.publicConfig('t-prolific', 'points-2023')).not.toBe(config1);
    expect(catalog.rules('t-prolific', 'test-short').settings.group.size).toBe(2);
    expect(() => catalog.rules('t-prolific', 'missing')).toThrow('There is no condition "missing"');
    expect(catalog.study('nope')).toBeUndefined();
  });

  it('refuses a config folder with problems, naming the file and the field', () => {
    const dir = config({ 't-broken': { ...TEST_STUDIES['t-lab'], conditions: { list: ['no-such-condition'] } } });
    writeFileSync(join(dir, 'conditions', 'typo.yaml'), 'trash: { intervall: 3 }\n');
    const loaded = Catalog.load(dir);
    expect(loaded.ok).toBe(false);
    expect(loaded.report.problems).toContain('studies/t-broken.yaml: conditions.list[1]: there is no condition "no-such-condition" (looked for conditions/no-such-condition.yaml)');
    expect(loaded.report.problems.some((p) => p.startsWith('conditions/typo.yaml: trash.intervall'))).toBe(true);
  });

  it('is saved in the studies and conditions tables, keeping a paused flag', () => {
    const catalog = load(config());
    const db = Db.open(':memory:');
    syncCatalog(db, catalog, 1000);
    expect(db.studies.list().map((s) => s.id).sort()).toEqual(Object.keys(TEST_STUDIES).sort());
    const condition = db.conditions.get('test-short')!;
    const loaded = catalog.condition('test-short')!;
    expect(condition.settings).toEqual(JSON.parse(JSON.stringify(loaded.settings)));
    expect(condition.settingsHash).toBe(settingsHash(loaded.settings));
    expect(condition.map.id).toBe('open-field');

    db.studies.setPaused('t-lab', true);
    syncCatalog(db, catalog, 2000);
    expect(db.studies.get('t-lab')).toMatchObject({ paused: true, firstLoadedAt: 1000, loadedAt: 2000 });
  });

  it('keeps every version of a study file, and warns when pay or codes change for a study with sessions', () => {
    const dir = config();
    const db = Db.open(':memory:');
    const first = load(dir);
    expect(syncCatalog(db, first, 1000).warnings).toEqual([]);
    const hash = first.versionHash('t-prolific');
    expect(db.studies.version('t-prolific', hash)).toMatchObject({ study: { pay: { bonusPerPoint: 0.01 } }, consent: expect.stringContaining('consent text for tests') });
    db.sqlite.prepare("INSERT INTO sessions (id, study_id, platform, participant_id, platform_ids_json, condition_id, step, step_at, tab, device_json, device_problems_json, study_hash, created_at, updated_at) VALUES ('s-1', 't-prolific', 'prolific', 'p1', '{}', 'test-short', 'consent', 0, 'tab', '{}', '[]', ?, 0, 0)").run(hash);

    // The pay changes; the study without sessions changes too, silently.
    writeFileSync(join(dir, 'studies', 't-prolific.yaml'), readFileSync(join(dir, 'studies', 't-prolific.yaml'), 'utf8').replace('bonusPerPoint: 0.01', 'bonusPerPoint: 0.1'));
    writeFileSync(join(dir, 'studies', 't-lab.yaml'), readFileSync(join(dir, 'studies', 't-lab.yaml'), 'utf8').replace('bonusPerPoint: 0.01', 'bonusPerPoint: 0.1'));
    const second = load(dir);
    expect(syncCatalog(db, second, 2000).warnings).toEqual([
      "studies/t-prolific.yaml: the pay changed since the last start, and 1 session(s) started before. They keep what they saw: the export pays each session at its own version's rate and shows its own codes (settings/study-*.json)",
    ]);
    expect(second.versionHash('t-prolific')).not.toBe(hash);
    expect(db.studies.versions('t-prolific').map((v) => [v.hash, v.study.pay.bonusPerPoint, v.firstSeenAt])).toEqual([
      [hash, 0.01, 1000],
      [second.versionHash('t-prolific'), 0.1, 2000],
    ]);
  });
});

describe('npm run validate', () => {
  const run = (dir: string) => {
    try {
      return { code: 0, out: execFileSync('npx', ['tsx', 'src/cli/validate.ts', '--config', dir], { cwd: join(workspaceRoot(process.cwd()), 'apps', 'server'), encoding: 'utf8' }) };
    } catch (error) {
      const e = error as { status: number; stdout: string };
      return { code: e.status, out: e.stdout };
    }
  };

  it('prints what it checked and exits 0 when the files are fine', () => {
    const { code, out } = run(REPO_CONFIG);
    expect(code).toBe(0);
    expect(out).toContain(`Checked 4 studies, 8 conditions and 3 maps in ${REPO_CONFIG}.`);
    expect(out).toContain('is a placeholder');
    expect(out).toContain('No problems found.');
  });

  it('takes a relative --config from the folder npm was started in', () => {
    const root = workspaceRoot(process.cwd());
    // tsx itself, not npx: npx sets INIT_CWD to the folder it runs in, as npm does.
    const out = execFileSync(join(root, 'node_modules', '.bin', 'tsx'), ['src/cli/validate.ts', '--config', 'config'], {
      cwd: join(root, 'apps', 'server'),
      encoding: 'utf8',
      env: { ...process.env, INIT_CWD: root },
    });
    expect(out).toContain(`Checked 4 studies, 8 conditions and 3 maps in ${REPO_CONFIG}.`);
  });

  it('lists the problems and exits 1', () => {
    const dir = config();
    writeFileSync(join(dir, 'studies', 't-lab.yaml'), 'id: t-lab\ntitle: Lab\nplatform: { kind: lab }\nconditions: { list: [test-short] }\nconsent: content/consent-test.md\nsteps: { pre: false, post: false }\nqestions: {}\n');
    const { code, out } = run(dir);
    expect(code).toBe(1);
    expect(out).toContain('1 problem must be fixed before the server can start:');
    expect(out).toContain('studies/t-lab.yaml: qestions: is not a known field. Did you mean "questions"?');
  });
});

describe('games longer than a shutdown waits for', () => {
  it('are named at start, since a restart during one would interrupt it', () => {
    const catalog = load(REPO_CONFIG);
    const rounds = (id: string) => catalog.condition(id)!.settings.rounds;
    expect(gameSeconds(rounds('starvation-2024'))).toBe(305);
    // Two rounds of 150 s with 5-second countdowns and a 15-second break.
    expect(gameSeconds(rounds('two-rounds'))).toBe(325);
    const shipped = ['starvation-2024', 'two-rounds'].map((id) => ({ id, rounds: rounds(id) }));
    expect(drainWarnings(shipped, 360)).toEqual([]);
    expect(drainWarnings(shipped, 310)).toEqual([
      'conditions/two-rounds.yaml: a game lasts about 325 seconds, longer than the 310 seconds a shutdown waits for running games (DRAIN_SECONDS), so a restart during one would interrupt it. Raise DRAIN_SECONDS, or restart only when no game of it is running',
    ]);
  });
});
