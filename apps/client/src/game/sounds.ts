// Which sound goes with what happens in a game: a tick for each second of the countdown, a chime
// when play starts, a soft close when a round ends, and the own player's eats, cleans and going out.
import { useEffect, useRef } from 'react';
import { sound } from '../sound/index.js';
import type { HudModel } from './hud/model.js';

/** Plays the sounds that follow from the HUD's model changing. */
export function useGameSounds(model: HudModel | null): void {
  const before = useRef<{ phase: HudModel['phase']; seconds: number | null; out: boolean } | null>(null);
  useEffect(() => {
    if (!model) return;
    const was = before.current;
    const out = model.you?.out ?? false;
    before.current = { phase: model.phase, seconds: model.secondsLeft, out };
    if (!was) return;
    if (model.phase === 'countdown' && model.secondsLeft !== was.seconds && model.secondsLeft !== null && model.secondsLeft > 0) sound.play('tick');
    if (was.phase === 'countdown' && model.phase === 'playing') sound.play('go');
    if (was.phase === 'playing' && (model.phase === 'break' || model.phase === 'ended')) sound.play('end');
    if (!was.out && out && model.phase === 'playing') sound.play('out');
  }, [model]);
}

/** The sound for an effect message, if it is the own player's eat or clean. */
export function playOwnEffect(event: { event: string; seat: number | null }, seat: number | null): void {
  if (seat === null || event.seat !== seat) return;
  if (event.event === 'eat') sound.play('eat');
  else if (event.event === 'clean') sound.play('clean');
}
