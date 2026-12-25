// Starvation (2024): health drops every full second of play, an orange restores it,
// and a player at 0 is out. Players who were out come back at round setup (reviveEachRound).
import { setHealth } from '../rules.js';
import type { EngineModule } from './types.js';

export const starvation: EngineModule<Record<string, never>> = {
  id: 'starvation',
  enabled: (settings) => settings.starvation.enabled,

  init(state) {
    for (const player of state.players) player.health = state.settings.starvation.startHealth;
    return {};
  },

  onRoundStart(ctx) {
    const { startHealth } = ctx.state.settings.starvation;
    for (const player of ctx.state.players) setHealth(ctx, player, startHealth);
  },

  afterTouch(ctx, _data, player, item) {
    if (item.kind !== 'orange' || player.health === null) return;
    const { mode, amount } = ctx.state.settings.starvation.onOrange;
    // A reset brings health back up to its amount; it never lowers health.
    setHealth(ctx, player, mode === 'reset' ? Math.max(player.health, amount) : player.health + amount);
  },

  onTick(ctx) {
    const { state } = ctx;
    const played = state.tick - state.timing.countdown;
    // Nobody starves on the tick that ends the round by time: the round is over at that moment.
    if (played <= 0 || played >= state.timing.play || played % state.timing.second !== 0) return;
    const loss = state.settings.starvation.lossPerSecond;
    for (const player of state.players) {
      if (player.onField && player.health !== null) setHealth(ctx, player, player.health - loss);
    }
  },
};
