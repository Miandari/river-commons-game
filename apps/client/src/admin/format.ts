// Words and numbers for the admin pages: labels for steps, outcomes and phases, and times and
// sizes written the same way everywhere.
import type { Phase } from '@river/engine';
import type { AdminGameStatus, AdminLiveGame, AdminQueue, NoGroupReason, Outcome, QueueStatus, StepName } from '@river/shared';

export const STEP_WORDS: Record<StepName, string> = {
  consent: 'Consent',
  pre: 'Questions before',
  instructions: 'Instructions',
  quiz: 'Quiz',
  practice: 'Practice',
  waiting: 'Waiting',
  game: 'Game',
  post: 'Questions after',
  done: 'Done',
};

export const OUTCOME_WORDS: Record<Outcome, string> = {
  completed: 'Completed',
  no_group: 'No group',
  dropped: 'Dropped',
  failed_quiz: 'Failed the quiz',
  declined: 'Declined',
  device: 'Device not supported',
  interrupted: 'Interrupted',
};

export const PHASE_WORDS: Record<Phase, string> = {
  countdown: 'Counting down',
  playing: 'Playing',
  break: 'Break',
  ended: 'Over',
};

export const STATUS_WORDS: Record<AdminGameStatus, string> = {
  running: 'Running',
  ended: 'Ended',
  interrupted: 'Interrupted',
};

/** What happens when the longest wait runs out (waiting.onShortfall), after "After 8 min of waiting, ". */
export const SHORTFALL_WORDS: Record<AdminQueue['onShortfall'], string> = {
  start_smaller: 'a smaller group starts if enough are here',
  fill_bots: 'computer players fill the empty seats',
  release: 'those waiting get the no-group code',
};

/** Why a no_group session ended. */
export const NO_GROUP_WORDS: Record<NoGroupReason, string> = {
  left: 'chose to leave',
  timed_out: 'the wait ran out',
  released: 'let go by the server',
};

export const QUEUE_STATE_WORDS: Record<QueueStatus['state'], string> = {
  waiting: 'Waiting',
  checking: 'In the ready check',
  away: 'Missed the ready check',
};

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const dayWithYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** "14:02:31" today, "21 Dec 14:02:31" another day this year, "3 Mar 2025 14:02:31" before. */
export function timeOf(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  const time = clock.format(date);
  if (date.toDateString() === today.toDateString()) return time;
  const which = date.getFullYear() === today.getFullYear() ? day : dayWithYear;
  return `${which.format(date)} ${time}`;
}

/** "just now", "12 s ago", "3 min ago", "2 h ago", "4 days ago". */
export function ago(at: number, now = Date.now()): string {
  const seconds = Math.floor((now - at) / 1000);
  if (seconds < 2) return 'just now';
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** 75 -> "1:15", 3725 -> "1:02:05": a time on a clock face, for time left in a game. */
export function clockFace(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** 532 -> "532 bytes", 2_400_000 -> "2.4 MB". */
export function bytes(n: number): string {
  if (n < 1000) return `${n} bytes`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} kB`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  return `${(n / 1_000_000_000).toFixed(2)} GB`;
}

/** 4512 -> "4,512". */
export function count(n: number): string {
  return n.toLocaleString('en-GB');
}

/** 41 -> "41 s", 192 -> "3 min 12 s", 3780 -> "1 h 3 min": a wait, short enough for a table. */
export function shortDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

export const END_WORDS: Record<string, string> = {
  time: 'Time ran out',
  all_out: 'Everyone was out',
  interrupted: 'Interrupted',
};

/** "Playing, 3:12 left", with the round when there are several; the time left is brought up to the server's now. */
export function phaseLine(game: AdminLiveGame, serverTime: number): string {
  const round = game.rounds > 1 ? `, round ${game.round} of ${game.rounds}` : '';
  const left = game.secondsLeft === null || game.phase === 'ended' ? '' : `, ${clockFace(game.secondsLeft - Math.max(0, serverTime - game.updatedAt) / 1000)} left`;
  return `${PHASE_WORDS[game.phase]}${round}${left}`;
}
