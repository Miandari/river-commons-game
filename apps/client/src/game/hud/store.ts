// Keeps the HUD's model and tells React only when something it shows has changed, so 30 state
// messages a second do not mean 30 renders a second.
import type { PrivateView, PublicView, Settings } from '@river/engine';
import { useSyncExternalStore } from 'react';
import { hudKey, hudModel, type HudModel, type HudOptions } from './model.js';

/**
 * The growth note (the play site's "The oranges have stopped growing") shows once the oranges have
 * been stopped this long, in game time, and goes as soon as they can grow again: trash that sits
 * at the limit for a moment, taken out at once, does not make the line blink or be read out.
 */
export const GROWTH_NOTE_HOLD_SECONDS = 1;

export class HudStore {
  private model: HudModel | null = null;
  private key = '';
  private readonly listeners = new Set<() => void>();
  /** When the oranges last stopped growing (the round and tick of the first view that said so), while they still are. */
  private stoppedSince: { round: number; tick: number } | null = null;

  constructor(
    private readonly settings: Settings,
    private readonly options: HudOptions = {},
  ) {}

  update(view: PublicView | null, own: PrivateView | null): void {
    if (!view) return;
    const model = hudModel(this.settings, view, own, this.options);
    if (model.growthStopped !== undefined) model.growthStopped = this.heldStopped(model.growthStopped, view);
    const key = hudKey(model);
    if (key === this.key) return;
    this.key = key;
    this.model = model;
    for (const listener of this.listeners) listener();
  }

  readonly get = (): HudModel | null => this.model;

  private heldStopped(stopped: boolean, view: PublicView): boolean {
    if (!stopped) {
      this.stoppedSince = null;
      return false;
    }
    const since = this.stoppedSince;
    if (!since || since.round !== view.round || view.tick < since.tick) this.stoppedSince = { round: view.round, tick: view.tick };
    return view.tick - this.stoppedSince!.tick >= GROWTH_NOTE_HOLD_SECONDS * view.tickRate;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export function useHud(store: HudStore | null): HudModel | null {
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.get ?? noModel);
}

const noSubscribe = () => () => undefined;
const noModel = () => null;
