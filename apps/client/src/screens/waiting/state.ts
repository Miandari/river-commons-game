// What the waiting screen knows, built from the queue room's messages and the participant's presses.
import type { QueueStatus, ReadyCheck } from '@river/shared';
import type { LostHow, QueueConnectionState } from '../../net/queue.js';

export type WaitingPhase =
  /** In the queue. */
  | 'waiting'
  /** A ready check is on: Start must be pressed within the time. */
  | 'checking'
  /** Missed a ready check: "Are you still there?" */
  | 'away'
  /** Chose to leave; the session is moving on to the done screen. */
  | 'leaving';

export interface WaitingState {
  connection: QueueConnectionState;
  /** The connection was found silent (no word from the waiting room for seconds), not dropped by the SDK. */
  lostSilent: boolean;
  phase: WaitingPhase;
  status: QueueStatus | null;
  /** When the status came (ms), so the waited time keeps counting between messages. */
  statusAt: number;
  check: ReadyCheck | null;
  checkAt: number;
  /** Counts the server's words on ready checks, so each one can be acted on once. */
  checkWords: number;
  /** Start was pressed in this check (shown at once, before the server confirms). */
  pressedStart: boolean;
  /**
   * The server's word on the check, sent after Start was pressed, says it has no confirmation from
   * this browser: the press was lost on the way (a cut). The screen sends it again; the server
   * takes a second one as nothing new.
   */
  startLost: boolean;
  /** The last check ended without a game although this participant pressed Start. */
  backAfterCheck: boolean;
  /** A press could not be sent because there was no connection at that moment. */
  unsent: boolean;
}

export type WaitingAction =
  | { type: 'connection'; state: QueueConnectionState; how?: LostHow }
  | { type: 'status'; status: QueueStatus; at: number }
  | { type: 'ready_check'; check: ReadyCheck; at: number }
  | { type: 'missed' }
  | { type: 'pressed'; press: 'start' | 'back' | 'leave'; sent: boolean };

export const initialWaiting: WaitingState = {
  connection: 'connecting',
  lostSilent: false,
  phase: 'waiting',
  status: null,
  statusAt: 0,
  check: null,
  checkAt: 0,
  checkWords: 0,
  pressedStart: false,
  startLost: false,
  backAfterCheck: false,
  unsent: false,
};

export function waitingReducer(state: WaitingState, action: WaitingAction): WaitingState {
  if (state.phase === 'leaving' && action.type !== 'connection') return state;
  switch (action.type) {
    case 'connection': {
      // A drop the SDK reports while a silence is already being said keeps it said.
      const silent = action.state === 'lost' && (action.how === 'silent' || (state.connection === 'lost' && state.lostSilent));
      return { ...state, connection: action.state, lostSilent: silent, unsent: action.state === 'open' ? false : state.unsent };
    }

    case 'status': {
      const { status, at } = action;
      const phase: WaitingPhase = status.state;
      const checkEnded = state.phase === 'checking' && phase === 'waiting';
      const pressed = state.pressedStart || state.check?.youConfirmed === true;
      return {
        ...state,
        status,
        statusAt: at,
        phase,
        check: phase === 'checking' ? state.check : null,
        pressedStart: phase === 'checking' ? state.pressedStart : false,
        startLost: phase === 'checking' && state.startLost,
        backAfterCheck: checkEnded ? pressed : phase === 'waiting' && state.backAfterCheck,
      };
    }

    case 'ready_check':
      return {
        ...state,
        phase: 'checking',
        check: action.check,
        checkAt: action.at,
        checkWords: state.checkWords + 1,
        // Start stays pressed on this screen; if the server did not get it, it is sent again.
        pressedStart: state.pressedStart || action.check.youConfirmed,
        startLost: state.pressedStart && !action.check.youConfirmed,
        backAfterCheck: false,
      };

    case 'missed':
      return { ...state, phase: 'away', check: null, pressedStart: false, startLost: false, backAfterCheck: false };

    case 'pressed': {
      if (!action.sent) return { ...state, unsent: true };
      if (action.press === 'start') return { ...state, pressedStart: true, startLost: false, unsent: false };
      if (action.press === 'back') return { ...state, phase: 'waiting', unsent: false };
      return { ...state, phase: 'leaving', unsent: false };
    }
  }
}

/** Seconds left in the ready check now. */
export function secondsLeft(state: WaitingState, now: number): number {
  if (!state.check) return 0;
  return Math.max(0, Math.ceil(state.check.secondsLeft - elapsed(state.checkAt, now)));
}

/** Seconds waited so far now. */
export function waitedSeconds(state: WaitingState, now: number): number {
  if (!state.status) return 0;
  return Math.max(0, Math.floor(state.status.waitedSeconds + elapsed(state.statusAt, now)));
}

/** Seconds since a message came. The clock that drives the screen ticks once a second, so it can be a little behind. */
function elapsed(at: number, now: number): number {
  return Math.max(0, now - at) / 1000;
}
