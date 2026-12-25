// What the game screens say over the field: the line when a key press reaches someone (as the
// server tells each seat), being out in a game of several rounds, and the result's words.
import { createGame, eventsVisibleTo, expandSettings, privateView, publicView, step, type SettingsInput } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { fxEvents, type FxEvent } from '@river/shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HudBar } from '../../src/game/hud/HudBar.js';
import { hudModel, type HudModel } from '../../src/game/hud/model.js';
import { CONTINUE_DELAY_MS, outWords, PlayNotice, playNoticeLive, Result } from '../../src/game/hud/Overlays.js';
import { noticeWords, punishNotice, type PunishNotice } from '../../src/game/hud/punish.js';

const map = loadMap('open-field');
const letter = (seat: number) => String.fromCharCode(64 + seat);

/** A has B within reach and presses the key; C is far away. Returns what each seat is sent. */
function pressNear(punishment: SettingsInput['punishment'], change: SettingsInput = {}) {
  const settings = expandSettings({ rounds: { countdownSeconds: 1, durationSeconds: 60 }, punishment: { enabled: true, ...punishment }, ...change });
  const state = createGame(settings, map, [1, 2, 3].map((seat) => ({ seat, connected: true })), 1);
  while (state.phase !== 'playing') step(state);
  const places: [number, number][] = [
    [0, -5],
    [1.6, -5],
    [20, -10],
  ];
  state.players.forEach((p, i) => {
    [p.x, p.y] = places[i]!;
  });
  const { events } = step(state, [{ seat: 1, kind: 'punish', seq: 1 }]);
  const sentTo = (seat: number): FxEvent | null => fxEvents(eventsVisibleTo(state, events, seat)).find((e) => e.event === 'punish') ?? null;
  const told = (seat: number): PunishNotice | null => {
    const e = sentTo(seat);
    return e && punishNotice(e, seat, settings, letter);
  };
  return { settings, state, sentTo, told };
}

const said = (notice: PunishNotice | null) => (notice ? noticeWords(notice, null) : null);

describe('a key press that reaches someone', () => {
  it('tells the player it reached who pressed and what they lost (reveal target)', () => {
    const { told } = pressNear({ reveal: 'target', cost: { points: 1, health: 0 }, effect: { points: 3, health: 0, freezeSeconds: 0 } });
    expect(said(told(2))).toBe('A pressed the space bar. You lost 3 points.');
    expect(said(told(1))).toBe('You pressed the space bar. B lost 3 points. It cost you 1 point.');
    // Nobody else hears of it with reveal target.
    expect(told(3)).toBeNull();
  });

  it('says only that someone pressed when the presser is not revealed (reveal none)', () => {
    const { told, sentTo } = pressNear({ reveal: 'none', effect: { points: 3, health: 0, freezeSeconds: 0 } });
    expect(sentTo(2)?.seat).toBeNull();
    expect(said(told(2))).toBe('Someone pressed the space bar. You lost 3 points.');
    expect(said(told(1))).toBe('You pressed the space bar. B lost 3 points.');
    expect(told(3)).toBeNull();
  });

  it('tells the others who pressed near whom with reveal everyone', () => {
    const { told } = pressNear({ reveal: 'everyone', effect: { points: 3, health: 0, freezeSeconds: 0 } });
    expect(said(told(3))).toBe('A pressed the space bar near B.');
    expect(said(told(2))).toBe('A pressed the space bar. You lost 3 points.');
  });

  it('says a freeze with its seconds, counting down with the HUD, and names another key', () => {
    const { told, settings } = pressNear({ reveal: 'target', key: 'KeyX', effect: { points: 0, health: 0, freezeSeconds: 3 } });
    const notice = told(2)!;
    expect(noticeWords(notice, null)).toBe('A pressed the X key. You cannot move for 3 seconds.');
    expect(noticeWords(notice, 2)).toBe('A pressed the X key. You cannot move for 2 seconds.');
    expect(noticeWords(notice, 1)).toBe('A pressed the X key. You cannot move for 1 second.');
    // Once the freeze is over the line no longer says it.
    expect(noticeWords(notice, 0)).toBe('A pressed the X key.');
    expect(said(told(1))).toBe('You pressed the X key. B cannot move for 3 seconds.');
    // On the field: one line, the press's and the countdown together, so they never take turns;
    // the live region says it once, with the seconds of the press.
    const model = { ...emptyModel(), frozenSeconds: 2 };
    render(<PlayNotice model={model} settings={settings} notice={notice} />);
    expect(screen.getByText('A pressed the X key. You cannot move for 2 seconds.')).toBeTruthy();
    expect(playNoticeLive(model, settings, notice)).toBe('A pressed the X key. You cannot move for 3 seconds.');
  });

  it('says points and a freeze together, and health', () => {
    const both = pressNear({ reveal: 'target', effect: { points: 2, health: 0, freezeSeconds: 3 } });
    expect(said(both.told(2))).toBe('A pressed the space bar. You lost 2 points and cannot move for 3 seconds.');
    expect(said(both.told(1))).toBe('You pressed the space bar. B lost 2 points and cannot move for 3 seconds.');
    const health = pressNear({ reveal: 'target', cost: { points: 0, health: 2 }, effect: { points: 0, health: 5, freezeSeconds: 0 } }, { starvation: { enabled: true } });
    expect(said(health.told(2))).toBe('A pressed the space bar. You lost 5 health.');
    expect(said(health.told(1))).toBe('You pressed the space bar. B lost 5 health. It cost you 2 health.');
  });

  it('gives the points change for the HUD: what the press took, or what it cost', () => {
    const { told } = pressNear({ reveal: 'target', cost: { points: 1, health: 0 }, effect: { points: 3, health: 0, freezeSeconds: 0 } });
    expect(told(2)?.pointsChange).toBe(-3);
    expect(told(1)?.pointsChange).toBe(-1);
  });

  it('never names the rule', () => {
    for (const reveal of ['none', 'target', 'everyone'] as const) {
      const { told } = pressNear({ reveal, cost: { points: 1, health: 0 }, effect: { points: 3, health: 0, freezeSeconds: 3 } });
      for (const seat of [1, 2, 3]) expect(said(told(seat)) ?? '').not.toMatch(/punish|fair|cooperat/i);
    }
  });

  it('floats the change beside the own points, unseen by screen readers (the line says it)', () => {
    const { settings, state } = pressNear({ reveal: 'target', effect: { points: 3, health: 0, freezeSeconds: 0 } });
    const model = hudModel(settings, publicView(state), privateView(state, 2));
    const { container } = render(<HudBar model={model} settings={settings} seat={2} pointsChange={{ amount: -3, id: 1 }} />);
    const float = container.querySelector('.rc-points-change')!;
    expect(float.textContent).toBe('\u22123');
    expect(float.getAttribute('aria-hidden')).toBe('true');
  });
});

function emptyModel(change: Partial<HudModel> = {}): HudModel {
  return { phase: 'playing', round: null, secondsLeft: 30, players: 3, you: { letter: 'A', score: 0, out: false }, others: [], punish: null, frozenSeconds: 0, ...change };
}

describe('out of health', () => {
  const rounds = expandSettings({ rounds: { count: 2 }, starvation: { enabled: true, whenOut: 'watch', reviveEachRound: true } });
  const out = { letter: 'A', out: true };

  it('says the player comes back in the next round, before the last round', () => {
    expect(outWords(emptyModel({ round: { number: 1, of: 2 }, you: out }), rounds)).toBe(
      'You ran out of health. You play again in the next round.',
    );
  });

  it('says to watch until the game ends in the last round, or with one round', () => {
    expect(outWords(emptyModel({ round: { number: 2, of: 2 }, you: out }), rounds)).toBe('You ran out of health. You can watch until the game ends.');
    const one = expandSettings({ starvation: { enabled: true, whenOut: 'watch' } });
    expect(outWords(emptyModel({ round: null, you: out }), one)).toBe('You ran out of health. You can watch until the game ends.');
  });

  it('says only that when being out is for the rest of the game', () => {
    const noRevive = expandSettings({ rounds: { count: 2 }, starvation: { enabled: true, whenOut: 'watch', reviveEachRound: false } });
    expect(outWords(emptyModel({ round: { number: 1, of: 2 }, you: out }), noRevive)).toBe('You ran out of health. You can watch until the game ends.');
    const leave = expandSettings({ rounds: { count: 2 }, starvation: { enabled: true, whenOut: 'leave' } });
    expect(outWords(emptyModel({ round: { number: 1, of: 2 }, you: out }), leave)).toBe('You ran out of health.');
  });

  it('is what the quiet line says in round 1 of 2', () => {
    const model = emptyModel({ round: { number: 1, of: 2 }, you: out });
    render(<PlayNotice model={model} settings={rounds} />);
    expect(screen.getByText(/You play again in the next round\./)).toBeTruthy();
    expect(playNoticeLive(model, rounds)).toMatch(/You play again in the next round\./);
  });
});

describe('the result', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const others = [{ seat: 2, letter: 'B', computer: false, score: 3 }];

  it('gives the total over rounds when scores do not carry over, with each round', () => {
    const settings = expandSettings({ rounds: { count: 2, carryScores: false } });
    const model = emptyModel({ phase: 'ended', round: { number: 2, of: 2 }, you: { letter: 'A', score: 4, roundScores: [2, 4], out: false }, others });
    render(<Result model={model} settings={settings} reason="time" seat={1} onContinue={() => {}} />);
    expect(screen.getByText('You scored 6 points in all: 2 and 4.')).toBeTruthy();
    // The rows are this round's, and say so.
    expect(screen.getByText('Points in round 2')).toBeTruthy();
  });

  it('gives the score as it is when scores carry over', () => {
    const settings = expandSettings({ rounds: { count: 2, carryScores: true } });
    const model = emptyModel({ phase: 'ended', round: { number: 2, of: 2 }, you: { letter: 'A', score: 6, roundScores: [2, 4], out: false }, others });
    render(<Result model={model} settings={settings} reason="time" seat={1} onContinue={() => {}} />);
    expect(screen.getByText('You scored 6 points.')).toBeTruthy();
    expect(screen.queryByText(/Points in round/)).toBeNull();
  });

  it('says "You ran out of health" to a player alone, and "Everyone" in a group', () => {
    const settings = expandSettings({ starvation: { enabled: true } });
    const { unmount } = render(<Result model={emptyModel({ phase: 'ended', players: 1 })} settings={settings} reason="all_out" seat={1} onContinue={() => {}} />);
    expect(screen.getByText('You ran out of health.')).toBeTruthy();
    unmount();
    render(<Result model={emptyModel({ phase: 'ended', players: 3 })} settings={settings} reason="all_out" seat={1} onContinue={() => {}} />);
    expect(screen.getByText('Everyone ran out of health.')).toBeTruthy();
  });

  it('marks disclosed computer players in its rows and in the bar', () => {
    const settings = expandSettings({ bots: { disclose: true, seats: [{ seat: 2, policy: 'greedy' }] } });
    const state = createGame(settings, map, [{ seat: 1, connected: true }, { seat: 2, bot: { policy: 'greedy' } }], 1);
    const model = hudModel(settings, publicView(state), privateView(state, 1));
    expect(model.others[0]).toMatchObject({ letter: 'B', computer: true });
    render(<HudBar model={model} settings={settings} seat={1} />);
    expect(screen.getByLabelText('Player B (computer): 0 points')).toBeTruthy();
    render(<Result model={{ ...model, phase: 'ended' }} settings={settings} reason="time" seat={1} onContinue={() => {}} />);
    expect(screen.getAllByText('(computer)')).toHaveLength(2);
  });

  it('does not mark computer players the condition keeps undisclosed', () => {
    const settings = expandSettings({ bots: { disclose: false, seats: [{ seat: 2, policy: 'greedy' }] } });
    const state = createGame(settings, map, [{ seat: 1, connected: true }, { seat: 2, bot: { policy: 'greedy' } }], 1);
    const model = hudModel(settings, publicView(state), privateView(state, 1));
    expect(model.others[0]?.computer).toBe(false);
    render(<HudBar model={model} settings={settings} seat={1} />);
    expect(screen.queryByText('(computer)')).toBeNull();
  });

  it('lets Continue be pressed only after its first moment, then gives it focus', async () => {
    const onContinue = vi.fn();
    // A control in the bar had the focus during play: it loses it, so keys pressed now press nothing.
    const toggle = document.createElement('button');
    document.body.append(toggle);
    toggle.focus();
    render(<Result model={emptyModel({ phase: 'ended' })} settings={expandSettings({})} reason="time" seat={1} onContinue={onContinue} />);
    expect(document.activeElement).toBe(document.body);
    toggle.remove();
    const button = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onContinue).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(CONTINUE_DELAY_MS));
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});
