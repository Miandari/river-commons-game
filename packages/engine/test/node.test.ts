import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/index.js';
import {
  ConfigError,
  defaultConfigDir,
  engineVersion,
  engineVersionDefine,
  listConditions,
  listMaps,
  loadAllConditions,
  loadCondition,
  loadMap,
  validateConfig,
} from '../src/node.js';

describe('the repository config', () => {
  it('lists the conditions and maps the spec asks for', () => {
    expect(listConditions()).toEqual([
      'gradual-growth',
      'points-2023',
      'punishment-freeze',
      'punishment-points',
      'starvation-2024',
      'test-short',
      'two-rounds',
      'with-bots',
    ]);
    expect(listMaps()).toEqual(['inner-walls', 'open-field', 'two-orchards']);
  });

  it('validates without problems', () => {
    expect(validateConfig().problems).toEqual([]);
    expect(loadAllConditions().size).toBe(8);
  });

  it('resolves a condition map by id', () => {
    const { settings, map, file } = loadCondition('starvation-2024');
    expect(map.id).toBe('open-field');
    expect(file).toMatch(/config\/conditions\/starvation-2024\.yaml$/);
    expect({ ...settings, id: 'default', label: '' }).toEqual(DEFAULT_SETTINGS);
  });

  it('each condition changes what its name says', () => {
    expect(loadCondition('points-2023').settings.starvation.enabled).toBe(false);
    expect(loadCondition('punishment-freeze').settings.punishment).toMatchObject({ enabled: true, effect: { freezeSeconds: 3 } });
    expect(loadCondition('punishment-points').settings.punishment).toMatchObject({ enabled: true, cost: { points: 1 }, effect: { points: 3, freezeSeconds: 0 } });
    expect(loadCondition('gradual-growth').settings.oranges.growth.mode).toBe('linear');
    expect(loadCondition('two-rounds').settings.rounds.count).toBe(2);
    expect(loadCondition('with-bots').settings.bots.seats).toEqual([{ seat: 4, policy: 'cleaner', hungerBelow: 12 }]);
    expect(loadCondition('test-short').settings).toMatchObject({ group: { size: 2 }, rounds: { durationSeconds: 30, countdownSeconds: 2 } });
  });
});

describe('readable problems', () => {
  let dir = '';
  const write = (path: string, text: string) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const setup = () => {
    dir = mkdtempSync(join(tmpdir(), 'river-config-'));
    write('maps/open-field.yaml', 'id: open-field\nbounds: { xMin: -5.45, xMax: 5.45, yMin: -5.45, yMax: 5.45 }\ncells: { xMin: -5, xMax: 5, yMin: -5, yMax: 5 }\norchards: [{ id: o, xMin: -5, xMax: 5, yMin: -5, yMax: 0 }]\nrivers: [{ id: r, xMin: -5, xMax: 5, yMin: 2, yMax: 5 }]\n');
  };
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('name the file and the field', () => {
    setup();
    write('conditions/typo.yaml', 'trash:\n  intervall: { min: 1 }\n');
    write('conditions/wrong-id.yaml', 'id: other\n');
    write('conditions/bad-yaml.yaml', 'trash: [1, 2\n');
    write('conditions/no-map.yaml', 'map: lake\n');
    write('conditions/a-list.yaml', '- 1\n- 2\n');
    write('conditions/robot.yaml', 'bots: { seats: [{ seat: 1, policy: robot }] }\n');
    write('conditions/empty.yaml', '');
    const { problems } = validateConfig(dir);
    expect(problems).toEqual([
      'conditions/a-list.yaml: the file must hold a group of settings (name: value lines)',
      expect.stringMatching(/^conditions\/bad-yaml\.yaml: the file is not valid YAML: /),
      'conditions/no-map.yaml: map: there is no map "lake" (looked for maps/lake.yaml)',
      expect.stringMatching(/^conditions\/robot\.yaml: bots\.seats\[1\]\.policy: there is no bot policy "robot"; known policies are .*\bidle\b/),
      'conditions/typo.yaml: trash.intervall: is not a known setting. Did you mean "interval"?',
      'conditions/wrong-id.yaml: id is "other" but the file is called wrong-id.yaml; they must match',
    ]);
    expect(loadCondition('empty', dir).settings.id).toBe('empty');
    expect(() => loadAllConditions(dir)).toThrowError(ConfigError);
    expect(() => loadCondition('missing', dir)).toThrowError('The config files are not valid:\n  - conditions/missing.yaml: there is no such file');
  });

  it('report a broken map once, however many conditions use it', () => {
    setup();
    write('maps/open-field.yaml', 'id: open-field\nbounds: { xMin: 0, xMax: 0, yMin: 0, yMax: 1 }\n');
    write('conditions/one.yaml', '');
    write('conditions/two.yaml', '');
    const { problems } = validateConfig(dir);
    expect(problems.filter((p) => p === 'maps/open-field.yaml: cells: is missing; it must be a group of settings')).toHaveLength(1);
    expect(problems.every((p) => p.startsWith('maps/'))).toBe(true);
    expect(() => loadMap('open-field', dir)).toThrowError(/maps\/open-field\.yaml: cells: is missing/);
  });
});

describe('engineVersion', () => {
  it('is the package version and a hash of the engine source', () => {
    const v = engineVersion();
    expect(v.version).toBe('0.1.0');
    expect(v.sourceHash).toMatch(/^[0-9a-f]{16}$/);
    expect(engineVersion()).toEqual(v);
  });
});

describe('the config directory', () => {
  it('is CONFIG_DIR when set, else the repository config when running from the source', () => {
    const repo = fileURLToPath(new URL('../../../config', import.meta.url));
    const saved = process.env.CONFIG_DIR;
    try {
      delete process.env.CONFIG_DIR;
      expect(defaultConfigDir()).toBe(repo);
      process.env.CONFIG_DIR = '/srv/river/config';
      expect(defaultConfigDir()).toBe('/srv/river/config');
    } finally {
      if (saved === undefined) delete process.env.CONFIG_DIR;
      else process.env.CONFIG_DIR = saved;
    }
  });
});

// SPEC 1: the production server is bundled with esbuild. In a bundle import.meta.url is the
// bundle's own folder, so nothing may be found from it.
describe('in a bundle', () => {
  const nodeEntry = fileURLToPath(new URL('../src/node.ts', import.meta.url));
  const repoConfig = fileURLToPath(new URL('../../../config', import.meta.url));
  const probe = [
    `import { engineVersion, validateConfig } from ${JSON.stringify(nodeEntry)};`,
    'let version;',
    'try { version = engineVersion(); } catch (error) { version = error.message; }',
    'const { conditions, problems } = validateConfig();',
    'console.log(JSON.stringify({ version, conditions: conditions.length, problems }));',
  ].join('\n');

  const made: string[] = [];
  afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  async function bundled(define: Record<string, string>): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'river-bundle-'));
    made.push(dir);
    writeFileSync(join(dir, 'entry.mjs'), probe);
    const outfile = join(dir, 'server.mjs');
    // yaml is CommonJS and requires node built-ins, which an ESM bundle needs createRequire for.
    const banner = { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" };
    await build({ entryPoints: [join(dir, 'entry.mjs')], outfile, bundle: true, platform: 'node', format: 'esm', banner, define, logLevel: 'silent' });
    return outfile;
  }

  function run(file: string, configDir?: string) {
    const env = { ...process.env };
    delete env.CONFIG_DIR;
    if (configDir) env.CONFIG_DIR = configDir;
    return JSON.parse(execFileSync(process.execPath, [file], { env, encoding: 'utf8' })) as {
      version: unknown;
      conditions: number;
      problems: string[];
    };
  }

  it('reads the config from CONFIG_DIR and carries the version fixed at build time', async () => {
    const file = await bundled(engineVersionDefine());
    expect(run(file, repoConfig)).toEqual({ version: engineVersion(), conditions: 8, problems: [] });
  });

  it('says what is missing instead of guessing a folder or a version', async () => {
    const file = await bundled({});
    const result = run(file);
    expect(result.version).toMatch(/^The engine version is unknown: this bundle was built without engineVersionDefine\(\)/);
    expect(result.problems).toEqual([
      'there is no config directory: set CONFIG_DIR to the folder that holds conditions/, maps/ and studies/',
    ]);
  });
});
