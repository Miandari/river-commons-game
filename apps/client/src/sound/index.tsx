// Small sounds made with WebAudio (no files). CONTRACT: the flow screens use only what is exported
// here (sound.play('ready', { lateMs }) on a ready check, sound.configure from the study config,
// <MuteToggle /> on the waiting screen). The game screens play the rest.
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

export interface PlayOptions {
  /**
   * If the browser's audio is not running yet (still starting, or stopped), play the sound once it
   * runs, up to this many milliseconds late. Default 0: now or not at all, for sounds that only make
   * sense at the moment (an orange eaten).
   */
  lateMs?: number;
}

export interface Sound {
  /** From config.audio.enabled; when false nothing plays and the mute toggle is hidden. */
  configure(options: { enabled: boolean }): void;
  /** Browsers allow audio only after a user gesture: call from a click or key handler. Safe to call often. */
  unlock(): void;
  play(name: SoundName, options?: PlayOptions): void;
  readonly enabled: boolean;
  readonly muted: boolean;
  setMuted(muted: boolean): void;
  /** Called when enabled or muted changes; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

const MUTED_KEY = 'river.sound.muted';
const VOLUME = 0.6;
const GESTURES = ['pointerdown', 'keydown', 'touchstart'] as const;

/**
 * A context that a gesture asked to start and that is still suspended this long after is taken to
 * be stuck, and the next gesture puts a new one in its place. Firefox keeps a context suspended, and
 * its resume() unsettled, when it cannot start its audio output; once, on a busy machine, no sound
 * played on a page after a reload.
 */
export const STUCK_MS = 3000;
/** At most this many new contexts a page, so a browser that refuses all audio is not asked forever. */
const MAX_REPLACEMENTS = 3;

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

/** Exported for tests; the app uses the one `sound` below. */
export class WebAudioSound implements Sound {
  enabled = true;
  muted = savedMuted();
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  /** When a gesture first asked the current context to start, if it has not run since. */
  private askedAt: number | null = null;
  private replacements = 0;
  /** The latest sound asked for while the audio was not running, and until when it may still play. */
  private pending: { name: SoundName; until: number } | null = null;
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
    if (this.ctx && this.isStuck()) this.replace();
    if (!this.ctx && !this.open()) return;
    const ctx = this.ctx!;
    if (ctx.state === 'running') {
      this.askedAt = null;
      this.stopListening();
      return;
    }
    this.askedAt ??= Date.now();
    wake(ctx);
  }

  play(name: SoundName, options: PlayOptions = {}): void {
    if (!this.enabled || this.muted) return;
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state === 'running') {
      this.playNow(ctx, name);
      return;
    }
    const lateMs = options.lateMs ?? 0;
    if (lateMs <= 0 || ctx.state === 'closed') return;
    this.pending = { name, until: Date.now() + lateMs };
    // Browsers allow this without a gesture once the page has had one; if not, the next gesture does it.
    wake(ctx);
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

  private open(): boolean {
    const Context = audioContextClass();
    if (!Context) return false;
    let ctx: AudioContext;
    try {
      ctx = new Context();
    } catch {
      return false;
    }
    const master = ctx.createGain();
    master.gain.value = VOLUME;
    master.connect(ctx.destination);
    ctx.addEventListener('statechange', () => this.stateChanged(ctx));
    this.ctx = ctx;
    this.master = master;
    return true;
  }

  private isStuck(): boolean {
    return this.ctx?.state === 'suspended' && this.askedAt !== null && Date.now() - this.askedAt >= STUCK_MS && this.replacements < MAX_REPLACEMENTS;
  }

  /** Lets the stuck context go; the caller makes a new one. A sound waiting to play waits for that one. */
  private replace(): void {
    const old = this.ctx!;
    this.ctx = null;
    this.master = null;
    this.askedAt = null;
    this.replacements++;
    void old.close().catch(() => undefined);
  }

  private stateChanged(ctx: AudioContext): void {
    if (ctx !== this.ctx) return;
    if (ctx.state === 'running') {
      this.askedAt = null;
      this.stopListening();
      const pending = this.pending;
      this.pending = null;
      if (pending && Date.now() <= pending.until && this.enabled && !this.muted) this.playNow(ctx, pending.name);
    } else if (ctx.state !== 'closed' && this.enabled) {
      // The browser stopped it (another app took the audio, say): the next gesture starts it again.
      this.listenForGesture();
    }
  }

  private playNow(ctx: AudioContext, name: SoundName): void {
    if (!this.master) return;
    try {
      playVoice(ctx, this.master, name);
    } catch {
      // A sound that cannot play is no reason to disturb the game.
    }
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

/** Asks a context that is not running to start (Safari also has 'interrupted'). */
function wake(ctx: AudioContext): void {
  if (ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => undefined);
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
