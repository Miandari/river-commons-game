// What the waiting screen shows in each of its states: waiting (how many are here, how long, the
// longest wait and what happens then), the ready check with its large Start button, "Are you still
// there?" after a missed check, and leaving.
import { useEffect, useRef, useState } from 'react';
import type { PublicStudyConfig, QueueStatus } from '@river/shared';
import { OrchardPicture } from '../../field/index.js';
import { Button, TextButton } from '../../ui/Button.js';
import { LiveText } from '../../ui/LiveText.js';
import { Page, Title } from '../../ui/Page.js';
import { SoundToggle } from '../../ui/SoundToggle.js';
import { duration, plural, wholeMinutes } from '../../ui/words.js';
import { secondsLeft, waitedSeconds, type WaitingState } from './state.js';

export type NotificationChoice = NotificationPermission | 'unsupported';

export interface WaitingViewProps {
  config: PublicStudyConfig;
  state: WaitingState;
  now: number;
  notifications: NotificationChoice;
  onStart(): void;
  onBack(): void;
  onLeave(): void;
  onAskNotifications(): void;
}

export const QUEUE_LOST = 'The waiting room cannot be reached right now. Trying again.';

/**
 * A drop is said only once it has lasted this long: the SDK's own reconnection is usually back
 * within a second, and the banner flashed for about 0.6 s each time. A link found silent is said
 * at once (it has been quiet for seconds already).
 */
export const LOST_GRACE_MS = 1750;

export function WaitingView(props: WaitingViewProps) {
  const { config, state } = props;
  const lost = useLostShown(state.connection === 'lost', state.lostSilent);
  return (
    <Page steps={config.steps} step="waiting" aside={<SoundToggle />} banner={<QueueBanner lost={lost} />}>
      <Body {...props} lost={lost} />
    </Page>
  );
}

/** Whether the screen says the connection is lost: after the grace, or at once for a silent link. */
function useLostShown(lost: boolean, silent: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!lost || silent) return;
    const timer = setTimeout(() => setLate(true), LOST_GRACE_MS);
    return () => clearTimeout(timer);
  }, [lost, silent]);
  return lost && (silent || late);
}

type ViewProps = WaitingViewProps & { lost: boolean };

function Body(props: ViewProps) {
  switch (props.state.phase) {
    case 'checking':
      return <ReadyCheckView {...props} />;
    case 'away':
      return <AwayView {...props} />;
    case 'leaving':
      return (
        <>
          <Title>Leaving the study</Title>
          <div className="screen-body">
            <LiveText className="lead">One moment. The next page says what happens next.</LiveText>
          </div>
        </>
      );
    case 'waiting':
      return <QueueView {...props} />;
  }
}

function QueueView({ config, state, now, notifications, onLeave, onAskNotifications, lost }: ViewProps) {
  return (
    <>
      <Title>Waiting for other players</Title>
      {state.backAfterCheck && <LiveText className="notice">Not everyone pressed Start in time, so the game did not start. You are at the front of the queue.</LiveText>}
      <div className="screen-body">
        <LiveText className="waiting-count">{countWords(state.status, lost)}</LiveText>
        {/* While the connection is lost the time is not known, so it is left out rather than guessed. */}
        {state.status && !lost && <p className="quiet">{`You have waited ${wholeMinutes(waitedSeconds(state, now))}.`}</p>}
      </div>
      <div className="field-picture">
        <OrchardPicture map={config.condition.map} settings={config.condition.settings} />
      </div>
      <div className="screen-body">
        <p>
          {config.audio.enabled
            ? 'Please keep this tab open. When your group is ready, you will hear a short sound and see a Start button here.'
            : 'Please keep this tab open. When your group is ready, a Start button appears here.'}
        </p>
        <p>{shortfallText(config)}</p>
        {config.pay.waitingNote && <p>{config.pay.waitingNote}</p>}
      </div>
      <NotificationTool choice={notifications} onAsk={onAskNotifications} />
      <LeaveTool waitingNote={config.pay.waitingNote} onLeave={onLeave} />
    </>
  );
}

function countWords(status: QueueStatus | null, lost: boolean): string {
  if (!status) return 'Joining the waiting room';
  const count = `${status.here} of ${plural(status.needed, 'player')}`;
  return lost ? `Last count: ${count}` : `${count} are here`;
}

/**
 * Leaving cannot be undone, so the quiet link first says so in place and offers to keep waiting;
 * a second press leaves.
 */
function LeaveTool({ waitingNote, onLeave }: { waitingNote: string; onLeave(): void }) {
  const [asked, setAsked] = useState(false);
  const consequence = useRef<HTMLParagraphElement>(null);
  const link = useRef<HTMLButtonElement>(null);
  const changed = useRef(false);

  // Focus follows a press, so it does not drop to the page; on the first render the title keeps it.
  useEffect(() => {
    if (!changed.current) return;
    if (asked) consequence.current?.focus();
    else link.current?.focus();
  }, [asked]);

  const ask = (next: boolean) => {
    changed.current = true;
    setAsked(next);
  };

  return (
    <div className="waiting-leave">
      {asked ? (
        <>
          <p ref={consequence} tabIndex={-1}>
            {['Leaving ends the study for you, and you cannot come back to the waiting room.', waitingNote].filter(Boolean).join(' ')}
          </p>
          <div className="actions actions--near">
            <Button onClick={onLeave}>Leave now</Button>
            <TextButton onClick={() => ask(false)}>Keep waiting</TextButton>
          </div>
        </>
      ) : (
        <>
          <p className="quiet">If you cannot wait any longer, you can leave the study now.</p>
          <TextButton ref={link} onClick={() => ask(true)}>
            Leave the study
          </TextButton>
        </>
      )}
    </div>
  );
}

/** Who has pressed Start so far; with one person in the check, about them alone. */
export function startCounts(check: { players: number; confirmed: number } | null): string {
  if (!check) return '';
  if (check.players === 1) return check.confirmed > 0 ? 'You have pressed Start.' : 'You have not pressed Start yet.';
  return `${check.confirmed} of ${check.players} players have pressed Start.`;
}

function ReadyCheckView({ state, now, onStart }: ViewProps) {
  const check = state.check;
  const left = secondsLeft(state, now);
  const counts = startCounts(check);
  const alone = check?.players === 1;
  const start = useRef<HTMLButtonElement>(null);
  const pressed = state.pressedStart;

  // Start is the one thing to do, with only seconds to do it, so it takes the focus.
  useEffect(() => {
    if (!pressed) start.current?.focus();
  }, [pressed]);

  if (pressed) {
    return (
      <>
        <Title>You are ready</Title>
        <div className="screen-body">
          {alone ? (
            // Nobody else to wait for, and the server's count may not have this press yet.
            <p className="lead">The game begins in a moment.</p>
          ) : (
            <>
              <p className="lead">Waiting for the others to press Start. The game begins as soon as everyone is ready.</p>
              <p className="quiet">
                {counts} <span className="seconds">{`${plural(left, 'second')} left.`}</span>
              </p>
            </>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      <Title takeFocus={false}>Your group is ready</Title>
      <div className="screen-body">
        <p className="lead">Press Start to join the game.</p>
      </div>
      <div className="ready">
        <Button ref={start} kind="accent" large aria-describedby="ready-time" onClick={onStart}>
          Start
        </Button>
        <p className="lead seconds" aria-hidden="true">{`${plural(left, 'second')} left`}</p>
        <p id="ready-time" className="visually-hidden">{`Your group is ready. You have ${plural(check?.secondsLeft ?? 0, 'second')} to press Start.`}</p>
        {state.unsent && <p className="problem">Start could not be sent because the connection was lost. Please press it again.</p>}
        <p className="quiet">{counts}</p>
      </div>
    </>
  );
}

function AwayView({ config, state, onBack, onLeave }: ViewProps) {
  return (
    <>
      <Title>Are you still there?</Title>
      <div className="screen-body">
        <p className="lead">You did not press Start in time, so you are not in the queue right now.</p>
        <p>{['If you are still here, you can go back to waiting. If you cannot wait any longer, you can leave the study now.', config.pay.waitingNote].filter(Boolean).join(' ')}</p>
      </div>
      {state.unsent && <p className="problem form-problems">Your answer could not be sent because the connection was lost. Please try again.</p>}
      <div className="actions">
        <Button kind="primary" onClick={onBack}>
          I am still here
        </Button>
        <Button onClick={onLeave}>Leave the study</Button>
      </div>
    </>
  );
}

/** The waiting room's own connection, shown like the flow's connection banner and in the same place. */
function QueueBanner({ lost }: { lost: boolean }) {
  return (
    <div className={lost ? 'banner' : undefined}>
      <p role="status" className={lost ? undefined : 'visually-hidden'}>
        {lost ? QUEUE_LOST : ''}
      </p>
    </div>
  );
}

function NotificationTool({ choice, onAsk }: { choice: NotificationChoice; onAsk(): void }) {
  if (choice === 'unsupported') return null;
  return (
    <div className="waiting-tools">
      {choice === 'default' && <Button onClick={onAsk}>Notify me when the group is ready</Button>}
      {choice === 'granted' && <p className="quiet">You will get a notification when your group is ready.</p>}
      {choice === 'denied' && <p className="quiet">Notifications are turned off for this site, so keep an eye on this tab.</p>}
    </div>
  );
}

/** The longest wait and what happens if no full group forms by then, from the study's waiting rules. */
export function shortfallText(config: PublicStudyConfig): string {
  const { maxWaitSeconds, onShortfall, groupSize, groupMin } = config.waiting;
  const most = `You wait at most ${duration(maxWaitSeconds)}.`;
  const short = `If fewer than ${plural(groupSize, 'player')} are here by then,`;
  switch (onShortfall) {
    case 'start_smaller':
      if (groupMin < groupSize) {
        return `${most} ${short} the game starts with those who are here, as long as there are at least ${groupMin}. With fewer than ${groupMin}, the study ends here for you.`;
      }
      return `${most} If no group forms by then, the study ends here for you.`;
    case 'fill_bots':
      return config.condition.settings.bots.disclose ? `${most} ${short} computer players take the empty places.` : `${most} The game starts by then.`;
    case 'release':
      return `${most} If no group forms by then, the study ends here for you.`;
  }
}
