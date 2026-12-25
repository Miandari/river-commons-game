// Small sounds made with WebAudio (no files). CONTRACT: the flow screens use only what is exported
// here (sound.play('ready') on a ready check, sound.configure from the study config, <MuteToggle />
// on the waiting screen). The game screens play the rest.
import { useSyncExternalStore } from 'react';
import { playVoice } from './synth.js';

export type SoundName =
  /** An orange eaten by you. */
  | 'eat'
  /** Trash cleaned by you. */
  | 'clean'
  /** Each second of the countdown. */
  | 'tick'
  /** Play starts. */
  | 'go'
  /** A ready check: the group can start. */
  | 'ready'
  /** You ran out of health. */
  | 'out'
  /** The round or game ended. */
  | 'end';

export interface Sound {
  /** From config.audio.enabled; when false nothing plays and the mute toggle is hidden. */
  configure(options: { enabled: boolean }): void;
  /** Browsers allow audio only after a user gesture: call from a click or key handler. Safe to call often. */
  unlock(): void;
  play(name: SoundName): void;
  readonly enabled: boolean;
  readonly muted: boolean;
  setMuted(muted: boolean): void;
  /** Called when enabled or muted changes; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

const MUTED_KEY = 'river.sound.muted';
const VOLUME = 0.6;
const GESTURES = ['pointerdown', 'keydown', 'touchstart'] as const;

type AudioContextClass = typeof AudioContext;

function audioContextClass(): AudioContextClass | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextClass; webkitAudioContext?: AudioContextClass };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function savedMuted(): boolean {
  try {
    return localStorage.getItem(MUTED_KEY) === '1';
  } catch {
    return false;
  }
}

class WebAudioSound implements Sound {
  enabled = true;
  muted = savedMuted();
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly listeners = new Set<() => void>();
  private listening = false;
  private readonly onGesture = () => this.unlock();

  configure(options: { enabled: boolean }): void {
    if (this.enabled !== options.enabled) {
      this.enabled = options.enabled;
      this.notify();
    }
    if (this.enabled) this.listenForGesture();
    else this.stopListening();
  }

  unlock(): void {
    if (!this.enabled) return;
    if (!this.ctx) {
      const Context = audioContextClass();
      if (!Context) return;
      try {
        this.ctx = new Context();
      } catch {
        return;
      }
      this.master = this.ctx.createGain();
      this.master.gain.value = VOLUME;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    if (this.ctx.state !== 'suspended') this.stopListening();
  }

  play(name: SoundName): void {
    if (!this.enabled || this.muted) return;
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running') return;
    try {
      playVoice(ctx, this.master, name);
    } catch {
      // A sound that cannot play is no reason to disturb the game.
    }
  }

  setMuted(muted: boolean): void {
    if (muted === this.muted) return;
    this.muted = muted;
    try {
      localStorage.setItem(MUTED_KEY, muted ? '1' : '0');
    } catch {
      // Storage may be blocked; the choice still holds for this page.
    }
    if (!muted) this.unlock();
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private listenForGesture(): void {
    if (this.listening || typeof window === 'undefined') return;
    this.listening = true;
    for (const type of GESTURES) window.addEventListener(type, this.onGesture, { capture: true, passive: true });
  }

  private stopListening(): void {
    if (!this.listening) return;
    this.listening = false;
    for (const type of GESTURES) window.removeEventListener(type, this.onGesture, { capture: true });
  }
}

export const sound: Sound = new WebAudioSound();

function useSoundState(): { enabled: boolean; muted: boolean } {
  const enabled = useSyncExternalStore(
    (l) => sound.subscribe(l),
    () => sound.enabled,
  );
  const muted = useSyncExternalStore(
    (l) => sound.subscribe(l),
    () => sound.muted,
  );
  return { enabled, muted };
}

/**
 * A small outlined pill whose words say what a press does ("Turn sound off", "Turn sound on"), as
 * on the flow screens, sized like the game's other pills. Renders nothing when sound is disabled.
 */
export function MuteToggle() {
  const { enabled, muted } = useSoundState();
  if (!enabled) return null;
  return (
    <button
      type="button"
      onClick={() => sound.setMuted(!muted)}
      style={{
        font: '500 16px/1.5 var(--font-body)',
        color: 'var(--text)',
        background: 'var(--paper)',
        border: '1px solid var(--mid)',
        borderRadius: 'var(--pill)',
        padding: '8px 20px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      {muted ? 'Turn sound on' : 'Turn sound off'}
    </button>
  );
}
