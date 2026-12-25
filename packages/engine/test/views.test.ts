import { describe, expect, it } from 'vitest';
import { eventsVisibleTo, observe, privateView, publicView, type SettingsInput } from '../src/index.js';
import { named, place, player, press, put, run, testGame } from './helpers.js';

const three = (settings: SettingsInput) =>
  testGame({ settings, seats: [{ seat: 1, connected: true }, { seat: 2, connected: true }, { seat: 3, bot: { policy: 'idle' } }] });

describe('public view', () => {
  it('shows players, items, phase and time to everyone', () => {
    const g = three({ rounds: { durationSeconds: 60 } });
    place(g, 'orange', 2, -3);
    run(g, 30);
    const v = publicView(g);
    expect(v).toMatchObject({ phase: 'playing', round: 1, rounds: 1, tick: 30, t: 1, tickRate: 30, ticksLeft: 30 * 59 });
    expect(v.items).toEqual([{ id: 1, kind: 'orange', x: 2, y: -3 }]);
    expect(v.players.map((p) => [p.seat, p.letter, p.isBot, p.away, p.frozen, p.onField])).toEqual([
      [1, 'A', false, false, false, true],
      [2, 'B', false, false, false, true],
      [3, 'C', true, false, false, true],
    ]);
    expect(Object.keys(v.players[0]!)).not.toContain('score');
  });

  it('hides who is a computer player unless bots.disclose, and who is away unless showToOthers', () => {
    const hidden = three({ bots: { disclose: false }, disconnect: { showToOthers: false } });
    run(hidden, 1, [{ seat: 2, kind: 'control', control: 'disconnect' }]);
    expect(publicView(hidden).players.map((p) => [p.isBot, p.away])).toEqual([
      [false, false],
      [false, false],
      [false, false],
    ]);
    const shown = three({});
    run(shown, 1, [{ seat: 2, kind: 'control', control: 'disconnect' }]);
    expect(publicView(shown).players.map((p) => [p.isBot, p.away])).toEqual([
      [false, false],
      [false, true],
      [true, false],
    ]);
  });

  it('hides the play timer when hud.timer is off', () => {
    expect(publicView(three({ hud: { timer: false } })).ticksLeft).toBeNull();
    expect(publicView(three({ hud: { timer: false }, rounds: { countdownSeconds: 3 } })).ticksLeft).toBe(90);
  });
});

describe('private view', () => {
  function scored(hud: SettingsInput['hud']) {
    const g = three({ hud, starvation: { enabled: true } });
    put(g, 1, 0, -5);
    put(g, 2, 5, -5);
    place(g, 'orange', 0, -5);
    place(g, 'trash', 5, -5);
    run(g, 1);
    return g;
  }

  it('shows own and others numbers as hud allows: everything', () => {
    const v = privateView(scored({ scores: 'all', ownHealth: true, othersHealth: true, cleaned: 'all' }), 1);
    expect(v).toMatchObject({ seat: 1, letter: 'A', score: 1, roundScores: [1], health: 30, maxHealth: 30, cleaned: 0 });
    expect(v.others).toEqual([
      { seat: 2, letter: 'B', score: 0, health: 30, cleaned: 1 },
      { seat: 3, letter: 'C', score: 0, health: 30, cleaned: 0 },
    ]);
  });

  it('shows own and others numbers as hud allows: own only', () => {
    const v = privateView(scored({ scores: 'own', ownHealth: true, othersHealth: false, cleaned: 'own' }), 2);
    expect(v).toMatchObject({ score: 0, health: 30, cleaned: 1 });
    expect(v.others).toEqual([
      { seat: 1, letter: 'A' },
      { seat: 3, letter: 'C' },
    ]);
  });

  it('shows own and others numbers as hud allows: nothing', () => {
    const v = privateView(scored({ scores: 'none', ownHealth: false, othersHealth: false, cleaned: 'none' }), 1);
    for (const key of ['score', 'roundScores', 'health', 'maxHealth', 'cleaned']) expect(v).not.toHaveProperty(key);
    expect(v.others.every((o) => Object.keys(o).length === 2)).toBe(true);
  });

  it('carries the last applied input seq and module fields', () => {
    const g = three({ punishment: { enabled: true } });
    run(g, 1, [{ seat: 1, kind: 'dir', dir: 'up', seq: 41 }]);
    expect(privateView(g, 1)).toMatchObject({ lastSeq: 41, punish: { allowed: true, readyInTicks: 0 }, frozenTicks: 0 });
    expect(() => privateView(g, 9)).toThrowError('There is no seat 9 in game test.');
  });
});

describe('events a seat is told about', () => {
  it('never carry the seed or, for players, the number of computer players', () => {
    const g = three({ bots: { disclose: false }, seed: 12345 });
    const events = run(g, 1).events;
    expect(named(events, 'game_start')[0]!.extra).toMatchObject({ seed: 1, bots: 1 });
    for (const seat of [1, 2, 3]) {
      const start = named(eventsVisibleTo(g, events, seat), 'game_start');
      expect(start).toHaveLength(1);
      expect(start[0]!.extra).toEqual({ seats: 3 });
    }
    expect(eventsVisibleTo(g, events, null)).toEqual(events);
  });

  function takes(hud: SettingsInput['hud']) {
    const g = three({ hud });
    put(g, 1, 0, -5);
    put(g, 2, 5, -5);
    place(g, 'orange', 0, -5);
    place(g, 'trash', 5, -5);
    // Sorted, so that the rotation order of this tick does not matter.
    const events = run(g, 1)
      .events.filter((e) => e.event === 'eat' || e.event === 'clean')
      .sort((a, b) => a.event.localeCompare(b.event));
    return { g, events, seen: (seat: number) => eventsVisibleTo(g, events, seat) };
  }

  it('name who ate only when every score shows, and who cleaned only when every count shows', () => {
    const shown = takes({ scores: 'all', cleaned: 'all' });
    expect(shown.seen(3)).toEqual(shown.events);

    for (const hud of [{ scores: 'own', cleaned: 'own' }, { scores: 'none', cleaned: 'none' }] as const) {
      const { events, seen } = takes(hud);
      const eat = events.find((e) => e.event === 'eat')!;
      expect(seen(1).find((e) => e.event === 'eat')).toEqual(eat);
      // Another seat still learns where the item went, to draw it, but not who took it.
      expect(seen(3)).toEqual(
        events.map((e) => ({ ...e, player_id: '', seat: null, x: null, y: null })),
      );
      expect(seen(3).map((e) => e.extra)).toEqual([
        { item: 2, x: 5, y: -5 },
        { item: 1, x: 0, y: -5 },
      ]);
    }
  });

  it('by default name who ate but not who cleaned', () => {
    const { seen } = takes({});
    expect(seen(3).map((e) => [e.event, e.seat])).toEqual([
      ['clean', null],
      ['eat', 1],
    ]);
    expect(seen(2).map((e) => [e.event, e.seat])).toEqual([
      ['clean', 2],
      ['eat', 1],
    ]);
  });
});

describe('the own mover', () => {
  it('is in the private view with the queued turn, which nobody else can see', () => {
    const g = three({});
    put(g, 1, 0, -9.45, 'right');
    run(g, 1, [press(1, 'down')]);
    const own = privateView(g, 1);
    expect(own.me).toEqual({ tick: g.tick, x: player(g, 1).x, y: -9.45, dir: 'right', queued: 'down' });
    expect(JSON.stringify(publicView(g))).not.toContain('queued');
    expect(JSON.stringify(privateView(g, 2))).not.toContain('"queued":"down"');
  });
});

describe('observe', () => {
  it('gives a bot its own view and the rules, and nothing it may not see', () => {
    const g = three({ hud: { scores: 'own' } });
    const obs = observe(g, 3);
    expect(obs.seat).toBe(3);
    expect(obs.self).toMatchObject({ seat: 3, letter: 'C' });
    expect(obs.view.players).toHaveLength(3);
    expect(obs.own.others.every((o) => o.score === undefined)).toBe(true);
    expect(obs.settings).toBe(g.settings);
    expect(player(g, 3).isBot).toBe(true);
  });
});
