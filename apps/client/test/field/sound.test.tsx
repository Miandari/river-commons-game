import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MuteToggle, sound } from '../../src/sound/index.js';

/** A stand-in for WebAudio that counts what is made. */
function fakeAudio() {
  const made = { contexts: 0, oscillators: 0 };
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
  const node = () => ({ connect: vi.fn((next: unknown) => next), disconnect: vi.fn() });
  class FakeContext {
    state = 'running';
    currentTime = 0;
    sampleRate = 8000;
    destination = node();
    constructor() {
      made.contexts++;
    }
    resume = () => Promise.resolve();
    close = () => Promise.resolve();
    addEventListener = vi.fn();
    createGain = () => ({ ...node(), gain: param() });
    createBiquadFilter = () => ({ ...node(), type: '', frequency: param() });
    createOscillator = () => {
      made.oscillators++;
      return { ...node(), type: '', frequency: param(), start: vi.fn(), stop: vi.fn() };
    };
    createBuffer = (_c: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
    createBufferSource = () => ({ ...node(), buffer: null, start: vi.fn() });
  }
  return { made, FakeContext };
}

describe('sound', () => {
  let audio: ReturnType<typeof fakeAudio>;
  beforeEach(() => {
    audio = fakeAudio();
    vi.stubGlobal('AudioContext', audio.FakeContext);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sound.configure({ enabled: true });
    sound.setMuted(false);
  });

  it('does nothing at all when audio is disabled: no audio context, no sound, no toggle', () => {
    sound.configure({ enabled: false });
    sound.unlock();
    sound.play('eat');
    sound.play('ready');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
    expect(audio.made.contexts).toBe(0);
    expect(sound.enabled).toBe(false);
    const { container } = render(<MuteToggle />);
    expect(container.innerHTML).toBe('');
  });

  it('starts on the first gesture and plays small synthesised sounds', () => {
    sound.configure({ enabled: true });
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    expect(audio.made.contexts).toBe(1);
    sound.play('eat');
    expect(audio.made.oscillators).toBeGreaterThan(0);
  });

  it('stays quiet while muted and keeps the choice for the next visit', () => {
    sound.configure({ enabled: true });
    sound.unlock();
    sound.setMuted(true);
    const before = audio.made.oscillators;
    sound.play('clean');
    expect(audio.made.oscillators).toBe(before);
    expect(localStorage.getItem('river.sound.muted')).toBe('1');
    const { getByRole } = render(<MuteToggle />);
    expect(getByRole('button').textContent).toBe('Turn sound on');
  });
});
