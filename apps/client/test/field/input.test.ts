import { describe, expect, it, vi } from 'vitest';
import { keyAction, keyLabel, listenToKeys, PressCounter, type KeyAction } from '../../src/game/input.js';

function press(code: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

describe('keys', () => {
  it('maps arrows and WASD to directions, and the punish key only when it is on', () => {
    expect(keyAction('ArrowUp', null)).toEqual({ kind: 'dir', dir: 'up' });
    expect(keyAction('KeyA', null)).toEqual({ kind: 'dir', dir: 'left' });
    expect(keyAction('KeyS', 'Space')).toEqual({ kind: 'dir', dir: 'down' });
    expect(keyAction('Space', null)).toBeNull();
    expect(keyAction('Space', 'Space')).toEqual({ kind: 'punish' });
    expect(keyAction('KeyP', 'KeyP')).toEqual({ kind: 'punish' });
    expect(keyAction('KeyQ', 'KeyP')).toBeNull();
  });

  it('names the punish key plainly', () => {
    expect(keyLabel('Space')).toBe('Space');
    expect(keyLabel('KeyE')).toBe('E');
    expect(keyLabel('Digit4')).toBe('4');
    expect(keyLabel('Enter')).toBe('Enter');
  });

  it('ignores key repeat, but still keeps it from scrolling the page', () => {
    const actions: KeyAction[] = [];
    const stop = listenToKeys(window, { punishKey: null, live: () => true, onAction: (a) => actions.push(a) });
    const first = press('ArrowDown');
    const held = press('ArrowDown', { repeat: true });
    stop();
    expect(actions).toEqual([{ kind: 'dir', dir: 'down' }]);
    expect(first.defaultPrevented).toBe(true);
    expect(held.defaultPrevented).toBe(true);
  });

  it('keeps arrows and space from scrolling while the field is live, and leaves them alone when it is not', () => {
    let live = true;
    const onAction = vi.fn();
    const stop = listenToKeys(window, { punishKey: null, live: () => live, onAction });
    expect(press('Space').defaultPrevented).toBe(true);
    expect(press('ArrowLeft').defaultPrevented).toBe(true);
    expect(press('PageDown').defaultPrevented).toBe(true);
    expect(press('KeyX').defaultPrevented).toBe(false);
    live = false;
    expect(press('Space').defaultPrevented).toBe(false);
    expect(press('ArrowLeft').defaultPrevented).toBe(false);
    stop();
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('leaves keys with Ctrl, Alt or Meta to the browser', () => {
    const onAction = vi.fn();
    const stop = listenToKeys(window, { punishKey: 'Space', live: () => true, onAction });
    expect(press('ArrowUp', { metaKey: true }).defaultPrevented).toBe(false);
    expect(press('KeyW', { ctrlKey: true }).defaultPrevented).toBe(false);
    stop();
    expect(onAction).not.toHaveBeenCalled();
  });

  it('stops listening when asked', () => {
    const onAction = vi.fn();
    listenToKeys(window, { punishKey: null, live: () => true, onAction })();
    press('ArrowUp');
    expect(onAction).not.toHaveBeenCalled();
  });
});

describe('PressCounter', () => {
  it('rises by one with every press and never goes back, across reconnections', () => {
    const counter = new PressCounter();
    expect(counter.ready).toBe(false);
    counter.observe(0);
    expect([counter.next(), counter.next(), counter.next()]).toEqual([1, 2, 3]);
    // The SDK reconnected: the server may have applied fewer; the counter does not go back.
    counter.observe(2);
    expect(counter.next()).toBe(4);
  });

  it('after a fresh join waits for the server and starts above its lastSeq', () => {
    const counter = new PressCounter();
    counter.observe(0);
    counter.next();
    counter.rejoin();
    expect(counter.ready).toBe(false);
    // Another tab of this session had pressed up to 40.
    counter.observe(40);
    expect(counter.ready).toBe(true);
    expect(counter.next()).toBe(41);
  });
});
