// The HUD shows exactly what the hud settings and the private view allow, never more.
import { createGame, expandSettings, privateView, publicView, step, type PrivateView, type SettingsInput } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HudBar } from '../../src/game/hud/HudBar.js';
import { clockText, hudModel, LOW_HEALTH } from '../../src/game/hud/model.js';

const map = loadMap('open-field');

function game(change: SettingsInput, seats = 3) {
  const settings = expandSettings({ rounds: { countdownSeconds: 1, durationSeconds: 60 }, ...change });
  const state = createGame(settings, map, Array.from({ length: seats }, (_, i) => ({ seat: i + 1, connected: true })), 1);
  // A little over a second into play: everyone has lost 1 health.
  for (let i = 0; i < 70; i++) step(state);
  return { settings, state };
}

function modelFor(change: SettingsInput, own: (v: PrivateView) => PrivateView = (v) => v) {
  const { settings, state } = game(change);
  return hudModel(settings, publicView(state), own(privateView(state, 1)));
}

describe('hudModel', () => {
  it('shows every score with hud.scores all', () => {
    const m = modelFor({ hud: { scores: 'all' } });
    expect(m.you?.score).toBe(0);
    expect(m.others.map((o) => [o.letter, o.score])).toEqual([['B', 0], ['C', 0]]);
  });

  it('shows only the own score with hud.scores own, and no score with none', () => {
    const own = modelFor({ hud: { scores: 'own' } });
    expect(own.you?.score).toBe(0);
    expect(own.others).toEqual([]);
    const none = modelFor({ hud: { scores: 'none' } });
    expect(none.you?.score).toBeUndefined();
  });

  it('never shows more than the settings allow, even if a view carried it', () => {
    const forged = (v: PrivateView): PrivateView => ({ ...v, others: v.others.map((o) => ({ ...o, score: 9, health: 9, cleaned: 9 })), cleaned: 9, health: 9 });
    const m = modelFor({ hud: { scores: 'own', othersHealth: false, cleaned: 'none', ownHealth: false } }, forged);
    expect(m.others).toEqual([]);
    expect(m.you?.cleaned).toBeUndefined();
    expect(m.you?.health).toBeUndefined();
  });

  it('shows the time left only with hud.timer, but always counts down the countdown and the break', () => {
    expect(modelFor({ hud: { timer: true } }).secondsLeft).toBeGreaterThan(50);
    expect(modelFor({ hud: { timer: false } }).secondsLeft).toBeNull();
    const { settings } = game({ hud: { timer: false }, rounds: { countdownSeconds: 5, durationSeconds: 60 } });
    const fresh = createGame(settings, map, [{ seat: 1, connected: true }], 2);
    expect(hudModel(settings, publicView(fresh), privateView(fresh, 1)).secondsLeft).toBe(5);
  });

  it('shows own health with starvation and hud.ownHealth, low under 10, and others only with othersHealth', () => {
    const m = modelFor({ hud: { ownHealth: true, othersHealth: true, scores: 'none' } });
    expect(m.you?.health).toEqual({ value: 29, max: 30, low: false });
    expect(m.others.map((o) => o.health?.value)).toEqual([29, 29]);
    const hidden = modelFor({ hud: { ownHealth: false, othersHealth: false } });
    expect(hidden.you?.health).toBeUndefined();
    expect(hidden.others.every((o) => !o.health)).toBe(true);
    const low = modelFor({}, (v) => ({ ...v, health: LOW_HEALTH - 1 }));
    expect(low.you?.health?.low).toBe(true);
    const off = modelFor({ starvation: { enabled: false } });
    expect(off.you?.health).toBeUndefined();
  });

  it('shows trash removed as the hud.cleaned setting says', () => {
    expect(modelFor({ hud: { cleaned: 'own' } }).you?.cleaned).toBe(0);
    expect(modelFor({ hud: { cleaned: 'own', scores: 'none' } }).others).toEqual([]);
    expect(modelFor({ hud: { cleaned: 'all', scores: 'none' } }).others.map((o) => o.cleaned)).toEqual([0, 0]);
  });

  it('shows no punish key to a player who is out', () => {
    const out = modelFor({ punishment: { enabled: true }, starvation: { enabled: true } }, (v) => ({ ...v, alive: false }));
    expect(out.you?.out).toBe(true);
    expect(out.punish).toBeNull();
  });

  it('shows the punish key only to those who may use it', () => {
    const everyone = modelFor({ punishment: { enabled: true, key: 'KeyE' } });
    expect(everyone.punish).toEqual({ key: 'E', readyInSeconds: 0 });
    expect(modelFor({ punishment: { enabled: false } }).punish).toBeNull();
    const { settings, state } = game({ punishment: { enabled: true, who: 'leader', leaderSeat: 2 }, group: { size: 3, min: 2 } });
    expect(hudModel(settings, publicView(state), privateView(state, 1)).punish).toBeNull();
    expect(hudModel(settings, publicView(state), privateView(state, 2)).punish).not.toBeNull();
  });

  it('shows the round only when there is more than one', () => {
    expect(modelFor({}).round).toBeNull();
    expect(modelFor({ rounds: { count: 2, countdownSeconds: 1, durationSeconds: 60, breakSeconds: 5 } }).round).toEqual({ number: 1, of: 2 });
  });

  it('writes time as minutes and seconds', () => {
    expect(clockText(245)).toBe('4:05');
    expect(clockText(9)).toBe('0:09');
    expect(clockText(0)).toBe('0:00');
  });
});

describe('HudBar', () => {
  it('lists the others by letter only when their scores may be seen', () => {
    const { settings, state } = game({ hud: { scores: 'all', ownHealth: true } });
    const model = hudModel(settings, publicView(state), privateView(state, 1));
    const { unmount } = render(<HudBar model={model} settings={settings} seat={1} />);
    expect(screen.getByText("Others' points")).toBeTruthy();
    expect(screen.getByText('B')).toBeTruthy();
    expect(screen.getByText('Your points')).toBeTruthy();
    expect(screen.getByRole('meter', { name: 'Health' }).getAttribute('aria-valuenow')).toBe('29');
    unmount();

    const own = game({ hud: { scores: 'own', ownHealth: false } });
    render(<HudBar model={hudModel(own.settings, publicView(own.state), privateView(own.state, 1))} settings={own.settings} seat={1} />);
    expect(screen.queryByText("Others' points")).toBeNull();
    expect(screen.queryByText('B')).toBeNull();
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByText('Your points')).toBeTruthy();
  });

  it('shows low health in words, without a different alarm', () => {
    const { settings, state } = game({});
    const model = hudModel(settings, publicView(state), { ...privateView(state, 1), health: 7 });
    render(<HudBar model={model} settings={settings} seat={1} />);
    expect(screen.getByText('Health: low')).toBeTruthy();
  });
});
