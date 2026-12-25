// The game itself fills the window; the field's GameScreen does everything inside it. When it ends,
// or the server stops it, the flow asks the server what comes next.
import type { GameNotice } from '@river/shared';
import { GameScreen, type SessionAuth } from '../field/index.js';
import type { StepSession } from './types.js';

export interface GameStepProps {
  session: StepSession<'game'>;
  auth: SessionAuth;
  /** Continue on the result: ask the server for the next step (Continue waits for the answer). */
  onEnd(): void | Promise<void>;
  onNotice(notice: GameNotice): void;
  /** The game room would not take this tab: ask the server where the session is now. */
  onRefused(): void;
  /** Ask the server where the session is now, and go there if it has left the game (the room is gone, or the results are being saved). */
  checkSession?(): Promise<void>;
}

export function GameStep({ session, auth, onEnd, onNotice, onRefused, checkSession }: GameStepProps) {
  return (
    <GameScreen
      config={session.config}
      ticket={session.game}
      auth={auth}
      onEnd={() => onEnd()}
      onNotice={onNotice}
      onRefused={onRefused}
      {...(checkSession ? { checkSession } : {})}
    />
  );
}
