// The game's sounds, made with WebAudio: soft sine and triangle tones with gentle attacks, a low
// pass where they could be bright, and short tails. No sound files.
export type Voice = 'eat' | 'clean' | 'tick' | 'go' | 'ready' | 'out' | 'end';

interface Note {
  /** Seconds after the sound starts. */
  at: number;
  freq: number;
  /** Frequency at the end of the note, for a glide. */
  to?: number;
  type: OscillatorType;
  gain: number;
  attack: number;
  decay: number;
}

/** A bell-like note: the tone plus a faint inharmonic partial. */
function bell(at: number, freq: number, gain: number, decay: number): Note[] {
  return [
    { at, freq, type: 'sine', gain, attack: 0.008, decay },
    { at, freq: freq * 2.76, type: 'sine', gain: gain * 0.12, attack: 0.008, decay: decay * 0.5 },
  ];
}

export const VOICES: Record<Voice, { notes: Note[]; lowpass: number; noise?: { at: number; gain: number; freq: number; decay: number } }> = {
  eat: {
    notes: [
      { at: 0, freq: 620, to: 930, type: 'sine', gain: 0.2, attack: 0.006, decay: 0.16 },
      { at: 0.035, freq: 1240, type: 'triangle', gain: 0.05, attack: 0.006, decay: 0.1 },
    ],
    lowpass: 3200,
  },
  clean: {
    notes: [{ at: 0, freq: 540, to: 250, type: 'sine', gain: 0.18, attack: 0.01, decay: 0.24 }],
    lowpass: 1800,
    noise: { at: 0, gain: 0.035, freq: 1400, decay: 0.12 },
  },
  tick: { notes: [{ at: 0, freq: 880, type: 'sine', gain: 0.09, attack: 0.004, decay: 0.07 }], lowpass: 2600 },
  go: {
    notes: [...bell(0, 659, 0.12, 0.35), ...bell(0.12, 988, 0.12, 0.5)],
    lowpass: 4000,
  },
  ready: {
    notes: [...bell(0, 1047, 0.11, 0.9), ...bell(0.16, 1319, 0.1, 0.9), ...bell(0.32, 1568, 0.1, 1.1)],
    lowpass: 5000,
  },
  out: {
    notes: [
      { at: 0, freq: 587, type: 'sine', gain: 0.12, attack: 0.012, decay: 0.32 },
      { at: 0.22, freq: 440, to: 415, type: 'sine', gain: 0.12, attack: 0.012, decay: 0.5 },
    ],
    lowpass: 2000,
  },
  end: {
    notes: [
      { at: 0, freq: 784, type: 'triangle', gain: 0.08, attack: 0.01, decay: 0.35 },
      { at: 0.18, freq: 659, type: 'triangle', gain: 0.08, attack: 0.01, decay: 0.35 },
      { at: 0.36, freq: 523, type: 'triangle', gain: 0.09, attack: 0.01, decay: 0.7 },
    ],
    lowpass: 2400,
  },
};

/** Plays a voice now on `ctx`, into `out`. */
export function playVoice(ctx: AudioContext, out: AudioNode, voice: Voice): void {
  const spec = VOICES[voice];
  const start = ctx.currentTime + 0.01;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = spec.lowpass;
  filter.connect(out);
  let end = start;
  for (const note of spec.notes) {
    const t0 = start + note.at;
    const t1 = t0 + note.attack;
    const t2 = t1 + note.decay;
    const osc = ctx.createOscillator();
    osc.type = note.type;
    osc.frequency.setValueAtTime(note.freq, t0);
    if (note.to) osc.frequency.exponentialRampToValueAtTime(note.to, t2);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(note.gain, t1);
    gain.gain.exponentialRampToValueAtTime(0.0001, t2);
    osc.connect(gain).connect(filter);
    osc.start(t0);
    osc.stop(t2 + 0.02);
    end = Math.max(end, t2);
  }
  if (spec.noise) {
    const { at, gain: level, freq, decay } = spec.noise;
    const length = Math.ceil(ctx.sampleRate * (decay + 0.02));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // A fixed pattern, so the same sound plays the same way.
    let seed = 12345;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      data[i] = (seed / 0x7fffffff) * 2 - 1;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = freq;
    const gain = ctx.createGain();
    const t0 = start + at;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(level, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
    source.connect(band).connect(gain).connect(filter);
    source.start(t0);
    end = Math.max(end, t0 + decay);
  }
  // Let the filter go once everything has played.
  setTimeout(() => filter.disconnect(), (end - ctx.currentTime + 0.2) * 1000);
}
