// Picks the screen for the session's state. Every step screen comes from the server's StepView.
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { GameNotice, SessionView, StepName } from '@river/shared';
import { prefetchField } from '../field/index.js';
import type { QueueConnector } from '../net/queue.js';
import { ConsentScreen } from '../screens/ConsentScreen.js';
import { DoneScreen } from '../screens/DoneScreen.js';
import { GameStep } from '../screens/GameStep.js';
import { InstructionsScreen } from '../screens/InstructionsScreen.js';
import { PracticeStep } from '../screens/PracticeStep.js';
import { QuestionsScreen } from '../screens/QuestionsScreen.js';
import { QuizScreen } from '../screens/QuizScreen.js';
import { DeviceCheckScreen, DeviceScreen, OpeningScreen, TypedIdScreen } from '../screens/StartScreens.js';
import { ErrorScreen, PausedScreen, TakenOverScreen } from '../screens/StatusScreens.js';
import { WaitingScreen } from '../screens/waiting/WaitingScreen.js';
import type { FlowState, SessionController } from '../session/controller.js';
import { sound } from '../sound/index.js';
import { afterFonts } from '../ui/fonts.js';
import { FlowStatusContext, type FlowStatus } from '../ui/status.js';

export interface FlowProps {
  controller: SessionController;
  connectQueue: QueueConnector;
}

export function Flow({ controller, connectQueue }: FlowProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const status = useMemo<FlowStatus>(
    () => ({ reconnecting: state.reconnecting, notice: state.notice, retryNow: controller.retryNow }),
    [state.reconnecting, state.notice, controller],
  );
  const config = sessionOf(state)?.config ?? null;

  useEffect(() => {
    if (!config) return;
    sound.configure({ enabled: config.audio.enabled });
  }, [config]);

  return (
    <FlowStatusContext.Provider value={status}>
      <ScreenFor state={state} controller={controller} connectQueue={connectQueue} />
    </FlowStatusContext.Provider>
  );
}

function sessionOf(state: FlowState): SessionView | null {
  const { screen } = state;
  return screen.name === 'step' || screen.name === 'device_check' || screen.name === 'device' ? screen.session : null;
}

function ScreenFor({ state, controller, connectQueue }: { state: FlowState; controller: SessionController; connectQueue: QueueConnector }) {
  const { screen } = state;
  switch (screen.name) {
    case 'opening':
      return <OpeningScreen />;
    case 'typed_id':
      return <TypedIdScreen field={screen.field} error={screen.error} busy={screen.busy} onStart={(id) => void controller.startWithTypedId(screen.field, id)} />;
    case 'device_check':
      return <DeviceCheckScreen problems={screen.problems} onResize={controller.recheckDevice} />;
    case 'device': {
      const { config, step } = screen.session;
      return <DeviceScreen platform={config.platform} underWay={step !== config.steps[0]} />;
    }
    case 'taken_over':
      return <TakenOverScreen onTakeBack={() => void controller.takeBack()} />;
    case 'paused':
      return <PausedScreen message={screen.message} why={screen.why} platform={screen.platform} onRetry={controller.retry} />;
    case 'error':
      return <ErrorScreen title={screen.title} lines={screen.lines} onRetry={screen.canRetry ? () => void controller.retry() : undefined} />;
    case 'step':
      return <StepScreen session={screen.session} controller={controller} connectQueue={connectQueue} />;
  }
}

/** Steps whose screens draw the field (demos, practice, the waiting picture, the game), or come before one that does. */
const BEFORE_THE_FIELD: readonly StepName[] = ['consent', 'pre', 'instructions', 'quiz', 'practice', 'waiting', 'game'];

function StepScreen({ session, controller, connectQueue }: { session: SessionView; controller: SessionController; connectQueue: QueueConnector }) {
  // PixiJS and the game load while the participant reads the consent and the instructions, once
  // the first screen's fonts are in (on a slow link they shared it, and headings came late).
  const needsField = BEFORE_THE_FIELD.includes(session.step);
  useEffect(() => {
    if (needsField) void afterFonts().then(prefetchField);
  }, [needsField]);
  const auth = controller.auth;
  const token = auth?.token ?? '';
  const tab = auth?.tab ?? '';
  const join = useMemo(() => ({ token, tab }), [token, tab]);
  const submit = controller.submit;
  const refresh = () => void controller.refresh();

  switch (session.step) {
    case 'consent':
      return <ConsentScreen key="consent" session={session} submit={submit} />;
    case 'pre':
    case 'post':
      return <QuestionsScreen key={session.step} session={session} submit={submit} />;
    case 'instructions':
      return <InstructionsScreen key="instructions" session={session} submit={submit} />;
    case 'quiz':
      return <QuizScreen key={`quiz-${session.quiz.attemptsUsed}`} session={session} submit={submit} />;
    case 'practice':
      return <PracticeStep key="practice" session={session} submit={submit} />;
    case 'waiting':
      return (
        <WaitingScreen
          key="waiting"
          session={session}
          join={join}
          connect={connectQueue}
          onSeated={controller.enterGame}
          onRefresh={refresh}
          onTakenOver={controller.showTakenOver}
        />
      );
    case 'game':
      return (
        <GameStep
          key={`game-${session.game.roomId}`}
          session={session}
          auth={join}
          onEnd={() => controller.refresh()}
          onNotice={(notice: GameNotice) => (notice.kind === 'taken_over' ? controller.showTakenOver() : refresh())}
          onRefused={() => void controller.afterRefusedGame()}
          checkSession={controller.afterRefusedGame}
        />
      );
    case 'done':
      return <DoneScreen key="done" session={session} />;
  }
}
