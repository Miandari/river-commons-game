// Keys: arrows and WASD for directions, plus the punish key when that rule is on. Key repeat is
// ignored, and the keys the game uses do not scroll the page while it is on.
import type { Direction } from '@river/engine';

export type KeyAction = { kind: 'dir'; dir: Direction } | { kind: 'punish' };

const DIRECTION_KEYS: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  KeyW: 'up',
  KeyS: 'down',
  KeyA: 'left',
  KeyD: 'right',
};

/** Keys that scroll the page; the game holds them while it is on. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'PageUp', 'PageDown']);

/** What a key (KeyboardEvent.code) does in the game. `punishKey` is null when punishment is off. */
export function keyAction(code: string, punishKey: string | null): KeyAction | null {
  const dir = DIRECTION_KEYS[code];
  if (dir) return { kind: 'dir', dir };
  if (punishKey !== null && code === punishKey) return { kind: 'punish' };
  return null;
}

/** "Space", "E", "7", "Enter": the punish key as the HUD names it. */
export function keyLabel(code: string): string {
  if (code === 'Space') return 'Space';
  const match = /^Key([A-Z])$/.exec(code) ?? /^Digit([0-9])$/.exec(code);
  return match ? match[1]! : code;
}

/** "the space bar", "the X key": the punish key in a sentence. */
export function keyName(code: string): string {
  return code === 'Space' ? 'the space bar' : `the ${keyLabel(code)} key`;
}

export interface KeyOptions {
  punishKey: string | null;
  /** Whether presses count right now (the field is live and the window has focus). */
  live(): boolean;
  onAction(action: KeyAction): void;
}

/**
 * Listens for the game's keys on `target` (the window) and returns a function that stops it.
 * Keys with Ctrl, Alt or Meta are left to the browser.
 */
export function listenToKeys(target: Pick<Window, 'addEventListener' | 'removeEventListener'>, options: KeyOptions): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (!options.live()) return;
    const action = keyAction(event.code, options.punishKey);
    if (action || SCROLL_KEYS.has(event.code)) event.preventDefault();
    if (!action || event.repeat) return;
    options.onAction(action);
  };
  target.addEventListener('keydown', onKeyDown);
  return () => target.removeEventListener('keydown', onKeyDown);
}

/**
 * The press counter. It only goes up, also across reconnections; after a fresh join it waits for
 * the server's lastSeq (privateView.lastSeq) and continues above it.
 */
export class PressCounter {
  private value = 0;
  private known = false;

  /** The server's highest applied seq for this seat, from each private view. */
  observe(lastSeq: number): void {
    this.value = Math.max(this.value, lastSeq);
    this.known = true;
  }

  /** A fresh join (new tab or a join after reconnection failed): wait for the server's lastSeq. */
  rejoin(): void {
    this.known = false;
  }

  /** Whether a press may be sent now. */
  get ready(): boolean {
    return this.known;
  }

  next(): number {
    this.value += 1;
    return this.value;
  }
}
