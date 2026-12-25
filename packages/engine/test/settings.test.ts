import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  checkSettings,
  DEFAULT_SETTINGS,
  expandSettings,
  settingsHash,
  sha256Hex,
  ValidationError,
  withSetting,
  type SettingsInput,
} from '../src/index.js';

/** The condition example in SPEC section 3, which lists every default. */
function specExample(): Record<string, unknown> {
  const spec = readFileSync(new URL('../../../docs/SPEC.md', import.meta.url), 'utf8');
  const section = spec.slice(spec.indexOf('## 3. Condition files'));
  const block = /```yaml\n([\s\S]*?)```/.exec(section)![1]!;
  return parse(block) as Record<string, unknown>;
}

function leafPaths(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([k, v]) => leafPaths(v, prefix ? `${prefix}.${k}` : k));
}

function problemsOf(input: unknown): string[] {
  const checked = checkSettings(input);
  if (checked.ok) throw new Error('expected problems');
  return checked.problems;
}

describe('defaults', () => {
  it('equal the condition example in the spec (the brief defaults)', () => {
    const example = specExample();
    const fromSpec = expandSettings(example as SettingsInput);
    expect(fromSpec).toEqual(expandSettings({ id: example.id as string, label: example.label as string }));
  });

  it('cover every field the spec lists, adding only bots.coordinate', () => {
    const specPaths = leafPaths(specExample());
    const ours = leafPaths(DEFAULT_SETTINGS);
    expect(ours.filter((p) => !specPaths.includes(p))).toEqual(['bots.coordinate']);
    expect(specPaths.filter((p) => !ours.includes(p))).toEqual([]);
  });

  it('match the brief table', () => {
    const s = DEFAULT_SETTINGS;
    expect([s.group.size, s.group.min]).toEqual([4, 3]);
    expect([s.rounds.count, s.rounds.durationSeconds, s.rounds.countdownSeconds]).toEqual([1, 300, 5]);
    expect(s.movement.speed).toBe(8);
    expect(s.trash.interval).toEqual({ min: 1, max: 2 });
    expect(s.oranges.interval).toEqual({ min: 1, max: 2 });
    expect(s.oranges.growth).toEqual({ mode: 'limit', maxTrash: 5 });
    expect(s.points).toEqual({ orange: 1, trash: 0 });
    expect(s.sizes).toEqual({ playerRadius: 0.7, orange: [1.5, 1.5], trash: [1, 1] });
    expect([s.trash.initial, s.oranges.initial]).toEqual([0, 0]);
    expect(s.starvation).toMatchObject({ enabled: true, startHealth: 30, lossPerSecond: 1, onOrange: { mode: 'reset', amount: 30 } });
    expect(s.punishment.enabled).toBe(false);
    expect(s.hud).toMatchObject({ timer: true, ownHealth: true, othersHealth: false, scores: 'all', cleaned: 'none' });
    expect(s.seed).toBeNull();
  });
});

describe('expandSettings', () => {
  it('deep-merges a partial condition over the defaults', () => {
    const s = expandSettings({ trash: { interval: { min: 0.5 } }, starvation: { enabled: false } });
    expect(s.trash).toEqual({ interval: { min: 0.5, max: 2 }, perSpawn: 1, initial: 0 });
    expect(s.starvation.startHealth).toBe(30);
    expect(s.oranges).toEqual(DEFAULT_SETTINGS.oranges);
  });

  it('changes one setting of a rule with modes without naming the mode', () => {
    expect(expandSettings({ oranges: { growth: { maxTrash: 3 } } }).oranges.growth).toEqual({ mode: 'limit', maxTrash: 3 });
    expect(expandSettings({ starvation: { onOrange: { amount: 20 } } }).starvation.onOrange).toEqual({ mode: 'reset', amount: 20 });
  });

  it('resets health to maxHealth unless the condition says otherwise', () => {
    expect(expandSettings({ starvation: { startHealth: 60, maxHealth: 60 } }).starvation.onOrange).toEqual({ mode: 'reset', amount: 60 });
    expect(expandSettings({ starvation: { startHealth: 10, maxHealth: 10 } }).starvation.onOrange).toEqual({ mode: 'reset', amount: 10 });
    expect(problemsOf({ starvation: { onOrange: { amount: 40 } } })).toEqual([
      'starvation.onOrange.amount: cannot be more than starvation.maxHealth (30)',
    ]);
  });

  it('fills the defaults of the chosen growth mode', () => {
    expect(expandSettings({ oranges: { growth: { mode: 'linear' } } }).oranges.growth).toEqual({
      mode: 'linear',
      fullAtTrash: 0,
      zeroAtTrash: 10,
    });
    expect(expandSettings({ starvation: { onOrange: { mode: 'add' } } }).starvation.onOrange).toEqual({ mode: 'add', amount: 10 });
  });

  it('returns frozen settings and never shares defaults between calls', () => {
    const a = expandSettings({});
    const b = expandSettings({});
    expect(Object.isFrozen(a.sizes.orange)).toBe(true);
    expect(a.sizes.orange).not.toBe(b.sizes.orange);
  });

  it('accepts its own output again', () => {
    const s = expandSettings({ punishment: { enabled: true } });
    expect(expandSettings(s)).toEqual(s);
  });
});

describe('validation errors', () => {
  it('name the field and say what is allowed, in plain words', () => {
    expect(problemsOf({ trash: { interval: { min: 'fast' } } })).toEqual([
      'trash.interval.min: must be a number, but it is "fast"',
    ]);
    expect(problemsOf({ movement: { speed: 0 } })).toEqual(['movement.speed: must be more than 0, but it is 0']);
    expect(problemsOf({ hud: { scores: 'some' } })).toEqual(['hud.scores: must be one of all, own or none, but it is "some"']);
    expect(problemsOf({ tickRate: 25 })).toEqual(['tickRate: must be a multiple of 10, but it is 25']);
    expect(problemsOf({ group: { size: 2.5 } })).toEqual(['group.size: must be a whole number, but it is 2.5']);
    expect(problemsOf({ starvation: { enabled: 'yes' } })).toEqual(['starvation.enabled: must be true or false, but it is "yes"']);
  });

  it('suggest the setting a typo meant', () => {
    expect(problemsOf({ punishmnet: { enabled: true } })).toEqual(['punishmnet: is not a known setting. Did you mean "punishment"?']);
    expect(problemsOf({ trash: { intervall: { min: 1 } } })).toEqual(['trash.intervall: is not a known setting. Did you mean "interval"?']);
  });

  it('explain an unknown mode, and a setting that belongs to another mode', () => {
    expect(problemsOf({ oranges: { growth: { mode: 'sometimes' } } })).toEqual([
      'oranges.growth.mode: must be one of limit, linear or always, but it is "sometimes"',
    ]);
    expect(problemsOf({ oranges: { growth: { mode: 'linear', maxTrash: 3 } } })).toEqual([
      'oranges.growth.maxTrash: belongs to mode limit, but mode is linear',
    ]);
    // Without a mode the default one is meant, here limit.
    expect(problemsOf({ oranges: { growth: { zeroAtTrash: 3 } } })).toEqual([
      'oranges.growth.zeroAtTrash: belongs to mode linear, but mode is limit',
    ]);
    expect(problemsOf({ starvation: { onOrange: { mode: 'reset', amout: 20 } } })).toEqual([
      'starvation.onOrange.amout: is not a known setting. Did you mean "amount"?',
    ]);
    expect(problemsOf({ oranges: { growth: { mode: 'linear', zeroAtTrsh: 3 } } })).toEqual([
      'oranges.growth.zeroAtTrsh: is not a known setting. Did you mean "zeroAtTrash"?',
    ]);
  });

  it('check settings against each other', () => {
    expect(problemsOf({ trash: { interval: { min: 3 } } })).toEqual(['trash.interval.min: cannot be more than trash.interval.max (2)']);
    expect(problemsOf({ group: { size: 2 } })).toEqual(['group.min: cannot be more than group.size (2)']);
    expect(problemsOf({ starvation: { enabled: false }, punishment: { effect: { health: 5 } } })).toEqual([
      'punishment.effect.health: needs starvation.enabled, because health only exists with starvation',
    ]);
    expect(problemsOf({ bots: { seats: [{ seat: 2, policy: 'idle' }, { seat: 2, policy: 'idle' }] } })).toEqual([
      'bots.seats[2].seat: seat 2 is listed twice',
    ]);
    expect(problemsOf({ punishment: { enabled: true, who: 'leader', leaderSeat: 4 } })[0]).toMatch(/^punishment\.leaderSeat: must be a seat from 1 to group\.min \(3\)/);
  });

  it('refuse a punishment leader seat that the condition gives to a computer player', () => {
    const bot = { seats: [{ seat: 2, policy: 'cleaner' }] };
    expect(problemsOf({ punishment: { enabled: true, who: 'leader', leaderSeat: 2 }, bots: bot })).toEqual([
      'punishment.leaderSeat: is seat 2, which bots.seats gives to a computer player; the leader must be a person',
    ]);
    // Only a leader seat that is in use counts.
    expect(checkSettings({ punishment: { enabled: true, who: 'everyone', leaderSeat: 2 }, bots: bot }).ok).toBe(true);
    expect(checkSettings({ punishment: { enabled: false, who: 'leader', leaderSeat: 2 }, bots: bot }).ok).toBe(true);
    expect(checkSettings({ punishment: { enabled: true, who: 'leader', leaderSeat: 1 }, bots: bot }).ok).toBe(true);
  });

  it('check that a bot hunger rule can work', () => {
    const hungry = { seats: [{ seat: 4, policy: 'cleaner', hungerBelow: 12 }] };
    expect(problemsOf({ starvation: { enabled: false }, bots: hungry })).toEqual([
      'bots.seats[1].hungerBelow: needs starvation.enabled, because health only exists with starvation',
    ]);
    expect(problemsOf({ hud: { ownHealth: false }, bots: hungry })).toEqual([
      'bots.seats[1].hungerBelow: needs hud.ownHealth, because a computer player sees only what a person in its seat would see',
    ]);
  });

  it('list every problem at once, and the thrown error names the condition', () => {
    const input = { id: 'broken', movement: { speed: -1 }, hud: { timer: 'on' } };
    expect(problemsOf(input)).toHaveLength(2);
    expect(() => expandSettings(input as unknown as SettingsInput)).toThrowError(ValidationError);
    expect(() => expandSettings(input as unknown as SettingsInput)).toThrowError(/Condition "broken" is not valid:\n  - movement\.speed/);
  });

  it('count list entries from 1', () => {
    expect(problemsOf({ sizes: { orange: [1.5, -1] } })).toEqual(['sizes.orange[2]: must be more than 0, but it is -1']);
  });
});

describe('settingsHash', () => {
  it('is SHA-256 over canonical JSON', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('é'.repeat(100))).toHaveLength(64);
  });

  it('is stable for equal settings and changes with any value', () => {
    const a = expandSettings({ trash: { perSpawn: 2 }, id: 'x' });
    const b = expandSettings({ id: 'x', trash: { perSpawn: 2 } });
    expect(settingsHash(a)).toBe(settingsHash(b));
    expect(settingsHash(a)).not.toBe(settingsHash(expandSettings({ id: 'x', trash: { perSpawn: 3 } })));
    expect(settingsHash(DEFAULT_SETTINGS)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('withSetting', () => {
  it('sets a dotted path without touching the original', () => {
    const base = { trash: { perSpawn: 2 } };
    const next = withSetting(base, 'trash.interval.min', 0.5);
    expect(next).toEqual({ trash: { perSpawn: 2, interval: { min: 0.5 } } });
    expect(base).toEqual({ trash: { perSpawn: 2 } });
    expect(expandSettings(next as SettingsInput).trash.interval).toEqual({ min: 0.5, max: 2 });
  });
});
