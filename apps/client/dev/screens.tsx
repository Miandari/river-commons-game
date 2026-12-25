// Every flow screen in every state, with the real study data (dev/fixtures, written by
// dev/make-fixtures.ts). Open /dev/screens.html for the list, /dev/screens.html?screen=<id> for one.
// Nothing here talks to a server: submissions answer from the gallery itself.
import '../src/app/styles.js';
import { StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ERROR_MESSAGES, ZOOM_HINT, type AnswerProblem, type PublicStudyConfig, type StepName, type StepRequest } from '@river/shared';
import { ConsentScreen } from '../src/screens/ConsentScreen.js';
import { DoneScreen } from '../src/screens/DoneScreen.js';
import { GameStep } from '../src/screens/GameStep.js';
import { InstructionsScreen } from '../src/screens/InstructionsScreen.js';
import { PracticeStep } from '../src/screens/PracticeStep.js';
import { QuestionsScreen } from '../src/screens/QuestionsScreen.js';
import { QuizScreen } from '../src/screens/QuizScreen.js';
import { DeviceCheckScreen, DeviceScreen, OpeningScreen, TypedIdScreen } from '../src/screens/StartScreens.js';
import { ErrorScreen, Landing, PausedScreen, TakenOverScreen } from '../src/screens/StatusScreens.js';
import type { StepSession } from '../src/screens/types.js';
import { initialWaiting, type WaitingState } from '../src/screens/waiting/state.js';
import { WaitingView } from '../src/screens/waiting/WaitingView.js';
import { idMessages, NOTICES, type SubmitResult } from '../src/session/controller.js';
import { saveDraft } from '../src/session/storage.js';
import { FlowStatusContext, type FlowStatus } from '../src/ui/status.js';
import { FIXTURES, fixtureConfig, QUESTION_SHOWCASE, type FixtureStudy } from './screens-fixtures.js';

interface Entry {
  id: string;
  group: string;
  label: string;
  render(): ReactNode;
  /** Runs once the screen is shown, to bring it into the state (a press, a filled page). */
  act?(): void | Promise<void>;
  /** The connection banner over the screen. */
  reconnecting?: boolean;
  notice?: string;
}

const params = new URLSearchParams(location.search);
const study = (params.get('study') ?? 'pilot-prolific') as FixtureStudy;
const config = fixtureConfig(study);
const NOW = Date.now();

function session<S extends StepName>(step: S, extra: Omit<StepSession<S>, 'sessionId' | 'config' | 'step'>, cfg: PublicStudyConfig = config): StepSession<S> {
  return { sessionId: `gallery-${step}`, config: cfg, step, ...extra } as unknown as StepSession<S>;
}

/** A submit that never ends (the screen stays as it is), or one that answers with problems. */
const pending = (): Promise<SubmitResult> => new Promise(() => {});
const answering = (problems: AnswerProblem[]) => (_request: StepRequest): Promise<SubmitResult> => Promise.resolve({ ok: false, problems });

const click = (text: string) => () => {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  button?.click();
};

const waiting = (change: Partial<WaitingState>): WaitingState => ({
  ...initialWaiting,
  connection: 'open',
  status: { here: Math.max(1, config.waiting.groupSize - 1), needed: config.waiting.groupSize, smallest: config.waiting.groupMin, waitedSeconds: 74, maxWaitSeconds: config.waiting.maxWaitSeconds, state: 'waiting' },
  statusAt: NOW,
  ...change,
});

const readyCheck = { secondsLeft: config.waiting.readySeconds - 3, players: config.waiting.groupSize, confirmed: 1, youConfirmed: false };

const waitingView = (state: WaitingState, notifications: NotificationPermission | 'unsupported' = 'default') => (
  <WaitingView config={config} state={state} now={NOW} notifications={notifications} onStart={() => {}} onBack={() => {}} onLeave={() => {}} onAskNotifications={() => {}} />
);

const finish = (outcome: keyof (typeof FIXTURES)['pilot-prolific']['finishes'], from: FixtureStudy = study) => (
  <DoneScreen session={session('done', { finish: FIXTURES[from].finishes[outcome] }, fixtureConfig(from))} />
);

const showcaseConfig: PublicStudyConfig = { ...config, questions: { pre: QUESTION_SHOWCASE, post: config.questions.post } };
const lastPage = config.instructions.length - 1;
const demoPage = Math.max(0, config.instructions.findIndex((p) => p.demo));
const conditionId = Object.keys(FIXTURES[study].conditions)[0]!;

const ENTRIES: Entry[] = [
  { id: 'landing', group: 'Start', label: 'The bare site', render: () => <Landing /> },
  { id: 'opening', group: 'Start', label: 'Opening the study', render: () => <OpeningScreen /> },
  { id: 'opening-offline', group: 'Start', label: 'Opening, server out of reach', render: () => <OpeningScreen />, reconnecting: true },
  { id: 'typed-id', group: 'Start', label: 'Lab: the researcher types the id', render: () => <TypedIdScreen field={{ param: 'participant', label: 'Participant ID' }} error={null} busy={false} onStart={() => {}} /> },
  {
    id: 'typed-id-error',
    group: 'Start',
    label: 'Lab: the id was not right',
    render: () => (
      <TypedIdScreen
        field={{ param: 'participant', label: 'Participant ID' }}
        error="This ID does not look right. It may use letters, digits, hyphens and underscores. Please check it and type it again."
        busy={false}
        onStart={() => {}}
      />
    ),
  },
  {
    id: 'device-check',
    group: 'Start',
    label: 'Window too narrow (fixable)',
    render: () => (
      <DeviceCheckScreen
        problems={[{ kind: 'narrow', canFix: true, message: `Your browser window is 720 pixels wide. The game needs at least 900. ${ZOOM_HINT}` }]}
        onResize={() => {}}
      />
    ),
  },
  { id: 'device', group: 'Start', label: 'Phone, at the first step', render: () => <DeviceScreen platform={config.platform} underWay={false} /> },
  { id: 'device-under-way', group: 'Start', label: 'Phone, later in the study', render: () => <DeviceScreen platform={config.platform} underWay /> },

  { id: 'consent', group: 'Before the game', label: 'Consent', render: () => <ConsentScreen session={session('consent', {})} submit={pending} /> },
  { id: 'consent-offline', group: 'Before the game', label: 'Consent, server out of reach', render: () => <ConsentScreen session={session('consent', {})} submit={pending} />, reconnecting: true },
  { id: 'pre', group: 'Before the game', label: 'Questions before', render: () => <QuestionsScreen session={session('pre', { saved: null })} submit={pending} /> },
  { id: 'pre-problems', group: 'Before the game', label: 'Questions before, with messages', render: () => <QuestionsScreen session={session('pre', { saved: null })} submit={pending} />, act: click('Continue') },
  { id: 'all-types', group: 'Before the game', label: 'Every question type', render: () => <QuestionsScreen session={session('pre', { saved: null }, showcaseConfig)} submit={pending} /> },
  {
    id: 'all-types-problems',
    group: 'Before the game',
    label: 'Every question type, with messages',
    render: () => <QuestionsScreen session={session('pre', { saved: null }, showcaseConfig)} submit={pending} />,
    act: click('Next'),
  },
  {
    id: 'all-types-answered',
    group: 'Before the game',
    label: 'Every question type, answered',
    render: () => {
      saveDraft('gallery-pre', 'pre', { page: 0, values: { colour: 'teal', keys: ['arrow_keys'], agree: 4, calm: 7, yes_no: null, share: 35, age: '34', nickname: '' } });
      return <QuestionsScreen session={session('pre', { saved: null }, showcaseConfig)} submit={pending} />;
    },
  },
  {
    id: 'server-problems',
    group: 'Before the game',
    label: 'Problems sent back by the server',
    render: () => {
      saveDraft('gallery-pre', 'pre', { page: 0, values: { age: '34', gender: 'woman', gender_self: '' } });
      return (
        <QuestionsScreen
          session={session('pre', { saved: null })}
          submit={answering([
            { id: 'age', message: 'Please enter a number from 18 to 100.' },
            { id: '', message: 'Some answers need a change.' },
          ])}
        />
      );
    },
    act: click('Continue'),
  },
  {
    id: 'instructions',
    group: 'Before the game',
    label: 'Instructions, first page',
    render: () => {
      saveDraft('gallery-instructions', 'instructions', { page: 0, times: [] });
      return <InstructionsScreen session={session('instructions', {})} submit={pending} />;
    },
  },
  {
    id: 'instructions-demo',
    group: 'Before the game',
    label: 'Instructions, a page with a demo',
    render: () => {
      saveDraft('gallery-instructions', 'instructions', { page: demoPage, times: [] });
      return <InstructionsScreen session={session('instructions', {})} submit={pending} />;
    },
  },
  {
    id: 'instructions-last',
    group: 'Before the game',
    label: 'Instructions, last page',
    render: () => {
      saveDraft('gallery-instructions', 'instructions', { page: lastPage, times: [] });
      return <InstructionsScreen session={session('instructions', {})} submit={pending} />;
    },
  },
  { id: 'quiz', group: 'Before the game', label: 'Quiz', render: () => <QuizScreen session={session('quiz', { quiz: { attemptsUsed: 0, attemptsLeft: config.quiz.attempts, last: null } })} submit={pending} /> },
  {
    id: 'quiz-unanswered',
    group: 'Before the game',
    label: 'Quiz, checked with nothing chosen',
    render: () => <QuizScreen session={session('quiz', { quiz: { attemptsUsed: 0, attemptsLeft: config.quiz.attempts, last: null } })} submit={pending} />,
    act: click('Check my answers'),
  },
  {
    id: 'quiz-feedback',
    group: 'Before the game',
    label: 'Quiz, after a try with two wrong',
    render: () => {
      // The try that was sent, as the quiz keeps it: the next try starts from its right answers.
      saveDraft('gallery-quiz', 'quiz:0', FIXTURES[study].quizTry[conditionId]!);
      return (
        <QuizScreen
          session={session('quiz', { quiz: { attemptsUsed: 1, attemptsLeft: config.quiz.attempts - 1, last: FIXTURES[study].quizFeedback[conditionId]! } })}
          submit={pending}
        />
      );
    },
  },
  { id: 'practice', group: 'Before the game', label: 'Practice, introduction', render: () => <PracticeStep session={session('practice', {})} submit={pending} /> },
  { id: 'practice-playing', group: 'Before the game', label: 'Practice, playing', render: () => <PracticeStep session={session('practice', {})} submit={pending} />, act: click('Start the practice round') },

  { id: 'waiting-joining', group: 'Waiting', label: 'Joining the waiting room', render: () => waitingView({ ...initialWaiting }) },
  { id: 'waiting', group: 'Waiting', label: 'Waiting', render: () => waitingView(waiting({})) },
  { id: 'waiting-notify-on', group: 'Waiting', label: 'Waiting, notifications allowed', render: () => waitingView(waiting({ status: { ...waiting({}).status!, here: 3, waitedSeconds: 251 } }), 'granted') },
  { id: 'waiting-lost', group: 'Waiting', label: 'Waiting, connection lost', render: () => waitingView(waiting({ connection: 'lost', lostSilent: true })) },
  { id: 'waiting-leave', group: 'Waiting', label: 'Waiting, after pressing Leave the study', render: () => waitingView(waiting({})), act: click('Leave the study') },
  { id: 'waiting-back', group: 'Waiting', label: 'Back in the queue after a check', render: () => waitingView(waiting({ backAfterCheck: true, status: { ...waiting({}).status!, here: 3 } })) },
  { id: 'ready', group: 'Waiting', label: 'Ready check', render: () => waitingView(waiting({ phase: 'checking', check: readyCheck, checkAt: NOW })) },
  { id: 'ready-pressed', group: 'Waiting', label: 'Ready check, Start pressed', render: () => waitingView(waiting({ phase: 'checking', check: { ...readyCheck, confirmed: 3, youConfirmed: true }, checkAt: NOW, pressedStart: true })) },
  {
    id: 'ready-alone',
    group: 'Waiting',
    label: 'Ready check, one person',
    render: () => waitingView(waiting({ phase: 'checking', check: { secondsLeft: 15, players: 1, confirmed: 0, youConfirmed: false }, checkAt: NOW })),
  },
  { id: 'away', group: 'Waiting', label: 'Missed the ready check', render: () => waitingView(waiting({ phase: 'away', status: { ...waiting({}).status!, state: 'away' } })) },
  { id: 'leaving', group: 'Waiting', label: 'Leaving', render: () => waitingView(waiting({ phase: 'leaving' })) },

  {
    id: 'game',
    group: 'Game',
    label: 'Game',
    render: () => (
      <GameStep session={session('game', { game: { roomId: 'r1', gameId: 'pilot-01-0007', seat: 2 } })} auth={{ token: 't', tab: 'tab' }} onEnd={() => {}} onNotice={() => {}} onRefused={() => {}} />
    ),
  },
  { id: 'post', group: 'After the game', label: 'Questions after', render: () => <QuestionsScreen session={session('post', { saved: null })} submit={pending} /> },
  {
    id: 'post-game-over',
    group: 'After the game',
    label: 'Questions after, when the game room no longer took this tab',
    render: () => <QuestionsScreen session={session('post', { saved: null })} submit={pending} />,
    notice: NOTICES.gameOver,
  },
  {
    id: 'post-page-2',
    group: 'After the game',
    label: 'Questions after, page 2',
    render: () => {
      saveDraft('gallery-post', 'post', { page: 1, values: {} });
      return <QuestionsScreen session={session('post', { saved: null })} submit={pending} />;
    },
  },
  { id: 'done', group: 'Done', label: 'Completed', render: () => finish('completed') },
  { id: 'done-no-group', group: 'Done', label: 'No group', render: () => finish('no_group') },
  {
    id: 'done-left',
    group: 'Done',
    label: 'No group, after leaving the waiting room',
    render: () => <DoneScreen session={session('done', { finish: FIXTURES[study].noGroup.left })} />,
  },
  { id: 'done-dropped', group: 'Done', label: 'Dropped', render: () => finish('dropped') },
  { id: 'done-failed-quiz', group: 'Done', label: 'Failed the quiz', render: () => finish('failed_quiz') },
  { id: 'done-declined', group: 'Done', label: 'Declined', render: () => finish('declined') },
  { id: 'done-device', group: 'Done', label: 'Device', render: () => finish('device') },
  { id: 'done-interrupted', group: 'Done', label: 'Interrupted', render: () => finish('interrupted') },
  { id: 'done-sona', group: 'Done', label: 'SONA, completed', render: () => finish('completed', 'pilot-sona') },
  { id: 'done-lab', group: 'Done', label: 'Lab, completed', render: () => finish('completed', 'lab') },

  { id: 'paused', group: 'Other', label: 'Study paused', render: () => <PausedScreen message={ERROR_MESSAGES.study_paused} why="paused" platform={config.platform} onRetry={() => {}} /> },
  {
    id: 'paused-sona',
    group: 'Other',
    label: 'Study paused, SONA',
    render: () => <PausedScreen message={ERROR_MESSAGES.study_paused} why="paused" platform={fixtureConfig('pilot-sona').platform} onRetry={() => {}} />,
  },
  { id: 'paused-restarting', group: 'Other', label: 'Server restarting', render: () => <PausedScreen message={ERROR_MESSAGES.study_paused} why="restarting" platform={config.platform} onRetry={() => {}} /> },
  { id: 'taken-over', group: 'Other', label: 'Open in another tab', render: () => <TakenOverScreen onTakeBack={() => {}} /> },
  {
    id: 'error',
    group: 'Other',
    label: 'The server had a problem',
    render: () => (
      <ErrorScreen
        title="The server had a problem"
        lines={['Something went wrong on our side. Please try again in a moment.', 'Nothing you have done is lost.']}
        onRetry={() => {}}
      />
    ),
  },
  {
    id: 'bad-link',
    group: 'Other',
    label: 'Link not complete',
    render: () => (
      <ErrorScreen
        title="This study link is not complete"
        lines={idMessages(
          [
            { problem: 'missing', param: 'PROLIFIC_PID', message: 'The Prolific ID is missing. Please open the study again from Prolific.', detail: '' },
            { problem: 'missing', param: 'STUDY_ID', message: 'The Prolific study ID is missing. Please open the study again from Prolific.', detail: '' },
          ],
          '',
        )}
      />
    ),
  },
  {
    id: 'resumed',
    group: 'Other',
    label: 'Back where they left off',
    render: () => {
      saveDraft('gallery-instructions', 'instructions', { page: 2, times: [] });
      return <InstructionsScreen session={session('instructions', {})} submit={pending} />;
    },
    notice: 'You are back where you left off.',
  },
];

function Gallery() {
  const groups = [...new Set(ENTRIES.map((e) => e.group))];
  return (
    <main className="flow-column flow-main">
      <h1 className="screen-title">Every screen</h1>
      <p className="screen-body quiet">{`Study: ${study}. Other studies: ${Object.keys(FIXTURES).join(', ')} (add ?study=).`}</p>
      {groups.map((group) => (
        <section key={group} className="screen-body">
          <h2>{group}</h2>
          <ul>
            {ENTRIES.filter((e) => e.group === group).map((e) => (
              <li key={e.id}>
                <a href={`?screen=${e.id}&study=${study}`}>{e.label}</a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}

function One({ entry }: { entry: Entry }) {
  useEffect(() => {
    if (!entry.act) return;
    const id = setTimeout(() => void entry.act?.(), 50);
    return () => clearTimeout(id);
  }, [entry]);
  const status: FlowStatus = {
    reconnecting: entry.reconnecting ? { attempt: 3, nextTryAt: Date.now() + 4000 } : null,
    notice: entry.notice ?? null,
    retryNow: () => {},
  };
  return <FlowStatusContext.Provider value={status}>{entry.render()}</FlowStatusContext.Provider>;
}

function App() {
  const id = params.get('screen');
  const entry = ENTRIES.find((e) => e.id === id);
  return entry ? <One entry={entry} /> : <Gallery />;
}

// The screenshot script reads the list of screens from here.
(window as unknown as { __screens: string[] }).__screens = ENTRIES.map((e) => e.id);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
