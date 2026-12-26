// The browser's audio does not always run when a sound is asked for: it may still be starting, the
// browser may have stopped it, or (seen in Firefox) it may never start. These tests drive a fake
// AudioContext through those states.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STUCK_MS, WebAudioSound } from '../../src/sound/index.js';

type State = 'suspended' | 'running' | 'closed' | 'interrupted';

/** A stand-in for WebAudio whose contexts change state only when the test says so. */
function fakeAudio() {
  const contexts: FakeContext[] = [];
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
  const node = () => ({ connect: vi.fn((next: unknown) => next), disconnect: vi.fn() });
  class FakeContext {
    state: State = 'suspended';
    currentTime = 0;
    sampleRate = 8000;
    destination = node();
    oscillators = 0;
    resumes = 0;
    closed = false;
    private readonly onState: Array<() => void> = [];
    constructor() {
      contexts.push(this);
    }
    /** What the browser does: the state changes, then the page hears of it. */
    become(state: State) {
      this.state = state;
      for (const listener of this.onState) listener();
    }
    addEventListener(type: string, listener: () => void) {
      if (type === 'statechange') this.onState.push(listener);
    }
    resume = () => {
      this.resumes++;
      return new Promise<void>(() => undefined);
    };
    close = () => {
      this.closed = true;
      this.become('closed');
      return Promise.resolve();
    };
    createGain = () => ({ ...node(), gain: param() });
    createBiquadFilter = () => ({ ...node(), type: '', frequency: param() });
    createOscillator = () => {
      this.oscillators++;
      return { ...node(), type: '', frequency: param(), start: vi.fn(), stop: vi.fn() };
    };
    createBuffer = (_c: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
    createBufferSource = () => ({ ...node(), buffer: null, start: vi.fn() });
  }
  return { contexts, FakeContext };
}

describe('sound while the audio is not running', () => {
  let audio: ReturnType<typeof fakeAudio>;
  let sound: WebAudioSound;
  beforeEach(() => {
    vi.useFakeTimers();
    audio = fakeAudio();
    vi.stubGlobal('AudioContext', audio.FakeContext);
    localStorage.removeItem('river.sound.muted');
    sound = new WebAudioSound();
  });
  afterEach(() => {
    sound.configure({ enabled: false });
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const gesture = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));

  it('plays a ready chime once the audio has started, if that is soon enough', () => {
    sound.unlock();
    const ctx = audio.contexts[0]!;
    sound.play('ready', { lateMs: 10_000 });
    expect(ctx.oscillators).toBe(0);
    expect(ctx.resumes).toBeGreaterThan(0);
    vi.advanceTimersByTime(4000);
    ctx.become('running');
    expect(ctx.oscillators).toBeGreaterThan(0);
  });

  it('drops a chime the audio starts too late for, and sounds that only make sense at once', () => {
    sound.unlock();
    const ctx = audio.contexts[0]!;
    sound.play('eat');
    sound.play('ready', { lateMs: 5000 });
    vi.advanceTimersByTime(6000);
    ctx.become('running');
    expect(ctx.oscillators).toBe(0);
  });

  it('keeps a waiting chime quiet if sound is turned off before the audio starts', () => {
    sound.unlock();
    const ctx = audio.contexts[0]!;
    sound.play('ready', { lateMs: 10_000 });
    sound.setMuted(true);
    ctx.become('running');
    expect(ctx.oscillators).toBe(0);
  });

  it('puts a new context in place of one that never starts, at the next gesture, and the chime plays there', () => {
    sound.configure({ enabled: true });
    gesture();
    const stuck = audio.contexts[0]!;
    sound.play('ready', { lateMs: 15_000 });
    // Gestures soon after only ask the same context again.
    vi.advanceTimersByTime(STUCK_MS - 1);
    gesture();
    expect(audio.contexts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    gesture();
    expect(audio.contexts).toHaveLength(2);
    expect(stuck.closed).toBe(true);
    const fresh = audio.contexts[1]!;
    fresh.become('running');
    expect(fresh.oscillators).toBeGreaterThan(0);
    expect(stuck.oscillators).toBe(0);
  });

  it('does not replace a context that runs, and stops after a few tries in a browser that refuses all audio', () => {
    sound.configure({ enabled: true });
    gesture();
    audio.contexts[0]!.become('running');
    vi.advanceTimersByTime(STUCK_MS * 2);
    gesture();
    expect(audio.contexts).toHaveLength(1);

    const refusing = new WebAudioSound();
    const before = audio.contexts.length;
    refusing.unlock();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(STUCK_MS);
      refusing.unlock();
    }
    expect(audio.contexts.length - before).toBe(4);
  });

  it('starts the audio again at the next gesture after the browser stopped it', () => {
    sound.configure({ enabled: true });
    gesture();
    const ctx = audio.contexts[0]!;
    ctx.become('running');
    const resumes = ctx.resumes;
    ctx.become('interrupted');
    gesture();
    expect(ctx.resumes).toBe(resumes + 1);
    ctx.become('running');
    sound.play('clean');
    expect(ctx.oscillators).toBeGreaterThan(0);
  });
});
