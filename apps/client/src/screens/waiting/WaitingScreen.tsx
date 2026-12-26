// The waiting step: joins the queue room and keeps the view in step with it. A ready check plays the
// chime, changes the tab title and, if the participant asked for it, shows a browser notification.
// Seated goes straight to the game; released (and a join the server refuses) asks the server for
// the session's step; another tab taking over shows that at once.
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { GameTicket, JoinOptions } from '@river/shared';
import type { QueueConnection, QueueConnector } from '../../net/queue.js';
import { sound } from '../../sound/index.js';
import { useNow } from '../../ui/hooks.js';
import type { StepSession } from '../types.js';
import { initialWaiting, waitingReducer } from './state.js';
import { WaitingView, type NotificationChoice } from './WaitingView.js';

export interface WaitingScreenProps {
  session: StepSession<'waiting'>;
  join: JoinOptions;
  connect: QueueConnector;
  onSeated(ticket: GameTicket): void;
  /** Ask the server where the session is now (after released, or when the queue will not take us). */
  onRefresh(): void;
  /** The session was opened in another tab: this one stops. */
  onTakenOver(): void;
}

/** After asking to leave, how long to wait for the queue's answer before asking the server directly. */
const LEAVE_FALLBACK_MS = 4000;

export const READY_TITLE = 'Your game is ready to start';

export function WaitingScreen({ session, join, connect, onSeated, onRefresh, onTakenOver }: WaitingScreenProps) {
  const [state, dispatch] = useReducer(waitingReducer, initialWaiting);
  const connection = useRef<QueueConnection | null>(null);
  const [notifications, setNotifications] = useState<NotificationChoice>(readPermission);
  // Seconds count only in a ready check; the waited time is shown in whole minutes.
  const now = useNow(state.phase === 'checking' ? 1000 : 10_000);

  // The latest callbacks, so the connection is made once and not on every render.
  const latest = useRef({ onSeated, onRefresh, onTakenOver, notifications });
  latest.current = { onSeated, onRefresh, onTakenOver, notifications };

  useEffect(() => {
    const conn = connect(join, {
      onStatus: (status) => dispatch({ type: 'status', status, at: Date.now() }),
      onReadyCheck: (check) => dispatch({ type: 'ready_check', check, at: Date.now() }),
      onMissed: () => dispatch({ type: 'missed' }),
      onSeated: (ticket) => latest.current.onSeated(ticket),
      onReleased: () => latest.current.onRefresh(),
      onConnection: (connectionState, how) => dispatch({ type: 'connection', state: connectionState, ...(how ? { how } : {}) }),
      onJoinFailed: () => latest.current.onRefresh(),
      onRefused: () => latest.current.onRefresh(),
      onTakenOver: () => latest.current.onTakenOver(),
    });
    connection.current = conn;
    return () => {
      conn.close();
      connection.current = null;
    };
  }, [connect, join]);

  // A new ready check: the chime, and a notification when the tab is out of sight. If the browser's
  // audio is not running at that moment, the chime plays once it does, while the check lasts.
  const checking = state.phase === 'checking';
  const checkAt = state.checkAt;
  useEffect(() => {
    if (!checking) return;
    sound.play('ready', { lateMs: session.config.waiting.readySeconds * 1000 });
    if (latest.current.notifications === 'granted' && document.visibilityState === 'hidden') notify(session.config.waiting.readySeconds);
  }, [checking, checkAt, session.config.waiting.readySeconds]);

  // The tab title says so while Start has not been pressed.
  const needsStart = checking && !state.pressedStart;
  useEffect(() => {
    if (!needsStart) return;
    const before = document.title;
    document.title = READY_TITLE;
    return () => {
      document.title = before;
    };
  }, [needsStart]);

  // Start was pressed but the server's latest word on the check (after a reconnection, say) has no
  // confirmation: the press was lost in a cut, so it goes again. Once per such word, until one confirms.
  const { startLost, checkWords } = state;
  useEffect(() => {
    if (startLost) connection.current?.send('ready');
  }, [startLost, checkWords]);

  // After leaving, the queue answers with released; if it does not, ask the server anyway.
  const leaving = state.phase === 'leaving';
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(() => latest.current.onRefresh(), LEAVE_FALLBACK_MS);
    return () => clearTimeout(id);
  }, [leaving]);

  const press = useCallback((message: 'ready' | 'back' | 'leave') => {
    sound.unlock();
    const sent = connection.current?.send(message) ?? false;
    dispatch({ type: 'pressed', press: message === 'ready' ? 'start' : message, sent });
  }, []);

  const askNotifications = useCallback(() => {
    if (!('Notification' in window)) return;
    void Notification.requestPermission().then(setNotifications, () => setNotifications(readPermission()));
  }, []);

  return (
    <WaitingView
      config={session.config}
      state={state}
      now={now}
      notifications={notifications}
      onStart={() => press('ready')}
      onBack={() => press('back')}
      onLeave={() => press('leave')}
      onAskNotifications={askNotifications}
    />
  );
}

function readPermission(): NotificationChoice {
  return typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';
}

function notify(seconds: number): void {
  try {
    const note = new Notification(READY_TITLE, { body: `Come back to the study tab and press Start within ${seconds} seconds.`, tag: 'river-ready' });
    note.onclick = () => {
      window.focus();
      note.close();
    };
  } catch {
    // Some browsers only allow notifications from a service worker; the chime and the title still tell.
  }
}
