// Keeps the HUD's model and tells React only when something it shows has changed, so 30 state
// messages a second do not mean 30 renders a second.
import type { PrivateView, PublicView, Settings } from '@river/engine';
import { useSyncExternalStore } from 'react';
import { hudKey, hudModel, type HudModel } from './model.js';

export class HudStore {
  private model: HudModel | null = null;
  private key = '';
  private readonly listeners = new Set<() => void>();

  constructor(private readonly settings: Settings) {}

  update(view: PublicView | null, own: PrivateView | null): void {
    if (!view) return;
    const model = hudModel(this.settings, view, own);
    const key = hudKey(model);
    if (key === this.key) return;
    this.key = key;
    this.model = model;
    for (const listener of this.listeners) listener();
  }

  readonly get = (): HudModel | null => this.model;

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
