// What sits over the field: the countdown, the break between rounds, the result, the focus veil,
// and plain messages about the connection.
//
// None of these is a live region itself: each is put on the page together with its words, and a
// region inserted with its text is often not read. The game screens keep one region of their own
// (LiveLine) mounted the whole time and put the words of the card or line now shown in it
// (overlayWords); the result's Continue, which takes focus, is described by the result instead.
import type { Settings } from '@river/engine';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Dot } from './HudBar.js';
import { growthNoteWords, points, type HudModel } from './model.js';
import { noticeWords, type PunishNotice } from './punish.js';

/**
 * Continue on a result waits this long before it can be pressed and takes focus: keys pressed in
 * play just as it ended (Space in a punishment condition) went straight to it and skipped the result.
 */
export const CONTINUE_DELAY_MS = 1000;

export function Card({ title, titleId, children }: { title?: string; titleId?: string; children?: ReactNode }) {
  return (
    <div className="rc-overlay">
      <div className="rc-card">
        {title && <h2 id={titleId}>{title}</h2>}
        {children}
      </div>
    </div>
  );
}

/** The screen's one live region: what `words` says is read once, each time it changes. */
export function LiveLine({ words }: { words: string | null }) {
  return (
    <p className="rc-sr" role="status" aria-live="polite">
      {words ?? ''}
    </p>
  );
}

/**
 * A compact line at the field's top edge, not a card in its middle: everyone's starting place is
 * shown during the countdown, and a card there covered about one in seven of them.
 */
export function Countdown({ seconds, note }: { seconds: number; note?: string }) {
  return (
    <div className="rc-countdown">
      <span>Starting in</span>
      <span className="rc-count" aria-live="polite">
        {Math.max(1, seconds)}
      </span>
      <span className="rc-countdown-hint">Use the arrow keys or W, A, S and D.</span>
      {note && <span className="rc-countdown-note">{note}</span>}
    </div>
  );
}

export function Break({ model }: { model: HudModel }) {
  const next = model.round ? model.round.number + 1 : null;
  return (
    <Card title={breakTitle(model)}>
      {model.you?.score !== undefined && <p>You have {points(model.you.score)}.</p>}
      {next !== null && model.secondsLeft !== null && (
        <p>
          Round {next} starts in {model.secondsLeft} {model.secondsLeft === 1 ? 'second' : 'seconds'}.
        </p>
      )}
    </Card>
  );
}

function breakTitle(model: HudModel): string {
  return model.round ? `Round ${model.round.number} is over` : 'This round is over';
}

/** What the break says once, without the seconds that tick down on the card. */
export function breakWords(model: HudModel): string {
  const score = model.you?.score !== undefined ? ` You have ${points(model.you.score)}.` : '';
  return `${breakTitle(model)}.${score}`;
}

export interface ResultProps {
  model: HudModel | null;
  settings: Settings;
  /** Why the game ended, if known. */
  reason: 'time' | 'all_out' | null;
  title?: string;
  seat: number | null;
  /** Continue was pressed and what comes next is on its way: the button waits. */
  busy?: boolean;
  /** The button's words (default Continue). */
  continueLabel?: string;
  /** People's names by seat, after their letters in the rows. */
  names?: Readonly<Record<number, string>>;
  onContinue(): void;
}

export function Result({ model, settings, reason, title = 'The game is over', seat, busy = false, continueLabel = 'Continue', names, onContinue }: ResultProps) {
  const id = useId();
  const ready = useContinueReady(settings);
  const button = useRef<HTMLButtonElement>(null);
  // Meanwhile no control keeps the focus (a key pressed in play would press the sound toggle, say).
  useEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== button.current && focused.closest('button, a, input')) focused.blur();
  }, []);
  useEffect(() => {
    if (ready) button.current?.focus();
  }, [ready]);
  const you = model?.you;
  const others = model?.others.filter((o) => o.score !== undefined) ?? [];
  // Without carry-over the score shown in play is the round's, but the total is what counts.
  const rounds = !settings.rounds.carryScores && you?.roundScores && you.roundScores.length > 1 ? you.roundScores : null;
  const scored =
    you?.score === undefined
      ? settings.hud.scores === 'none'
        ? 'Your points have been counted.'
        : null
      : rounds
        ? `You scored ${points(rounds.reduce((a, b) => a + b, 0))} in all: ${listed(rounds)}.`
        : `You scored ${points(you.score)}.`;
  return (
    <Card title={title} titleId={`${id}-title`}>
      {/* Continue takes focus and is described by this, so the result is read with it. */}
      <div id={`${id}-words`} className="rc-result-words">
        {reason === 'time' && <p>The time is up.</p>}
        {reason === 'all_out' && <p>{model?.players === 1 ? 'You ran out of health.' : 'Everyone ran out of health.'}</p>}
        {scored && <p>{scored}</p>}
      </div>
      {you?.score !== undefined && others.length > 0 && seat !== null && (
        <div className="rc-results">
          {rounds && model?.round && <p className="rc-results-caption">Points in round {model.round.number}</p>}
          <span className="rc-chip">
            <span className="rc-row">
              <Dot seat={seat} />
              <span className="rc-letter">{you.letter}</span> You
            </span>
            <span>{you.score}</span>
          </span>
          {others.map((o) => (
            <span className="rc-chip" key={o.seat}>
              <span className="rc-row">
                <Dot seat={o.seat} />
                <span className="rc-letter">{o.letter}</span>
                {names?.[o.seat] && <bdi className="rc-chip-name">{names[o.seat]}</bdi>}
                {o.computer && <span>(computer)</span>}
              </span>
              <span>{o.score}</span>
            </span>
          ))}
        </div>
      )}
      <button
        ref={button}
        type="button"
        className="rc-button rc-button-filled"
        onClick={onContinue}
        disabled={busy || !ready}
        aria-busy={busy || undefined}
        aria-describedby={`${id}-title ${id}-words`}
      >
        {continueLabel}
      </button>
    </Card>
  );
}

/** "2 and 4", "1, 2 and 3". */
function listed(values: readonly number[]): string {
  const words = values.map(String);
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** Keys that press a button or scroll; held while Continue waits, so they do nothing at all. */
const HELD_KEYS = new Set(['Space', 'Enter', 'NumpadEnter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']);

/** False for the first moments of a result card, true once Continue may be pressed. */
function useContinueReady(settings: Settings): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), CONTINUE_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  const punishKey = settings.punishment.enabled ? settings.punishment.key : null;
  useEffect(() => {
    if (ready) return;
    const hold = (event: KeyboardEvent) => {
      if (HELD_KEYS.has(event.code) || event.code === punishKey) event.preventDefault();
    };
    window.addEventListener('keydown', hold, true);
    window.addEventListener('keyup', hold, true);
    return () => {
      window.removeEventListener('keydown', hold, true);
      window.removeEventListener('keyup', hold, true);
    };
  }, [ready, punishKey]);
  return ready;
}

/** Shown when the window lost focus during play: one click brings the keys back. */
export function FocusVeil({ onClick }: { onClick(): void }) {
  return (
    <div className="rc-overlay">
      <button type="button" className="rc-veil" onClick={onClick}>
        <span>Click here to keep playing</span>
      </button>
    </div>
  );
}

export function Banner({ children }: { children: ReactNode }) {
  return <div className="rc-banner">{children}</div>;
}

/**
 * A quiet line over the field while playing: out of health, what a key press that reached someone
 * did (`notice`), or unable to move for a while.
 */
export function PlayNotice({ model, settings, notice = null }: { model: HudModel; settings: Settings; notice?: PunishNotice | null }) {
  const words = playNoticeWords(model, settings, notice);
  return words ? <Banner>{words}</Banner> : null;
}

function playNoticeWords(model: HudModel, settings: Settings, notice: PunishNotice | null): string | null {
  if (model.you?.out) return outWords(model, settings);
  // The freeze's count goes into the press's own line, so the two never take turns.
  if (notice?.role === 'reached') return noticeWords(notice, model.frozenSeconds);
  if (model.frozenSeconds > 0) return `You cannot move for ${model.frozenSeconds} ${model.frozenSeconds === 1 ? 'second' : 'seconds'}.`;
  if (notice) return noticeWords(notice, null);
  if (model.growthStopped) return growthNoteWords(settings);
  return null;
}

/** What the quiet line says once, without the seconds that tick down on it. */
export function playNoticeLive(model: HudModel, settings: Settings, notice: PunishNotice | null = null): string | null {
  if (model.you?.out) return outWords(model, settings);
  if (notice?.role === 'reached') return noticeWords(notice, null);
  if (model.frozenSeconds > 0) return 'You cannot move for a few seconds.';
  if (notice) return noticeWords(notice, null);
  if (model.growthStopped) return growthNoteWords(settings);
  return null;
}

/**
 * Out of health. With rounds that revive (whenOut watch), a player out before the last round plays
 * again in the next one, and must not think they are finished.
 */
export function outWords(model: HudModel, settings: Settings): string {
  const { whenOut, reviveEachRound } = settings.starvation;
  if (whenOut !== 'watch') return 'You ran out of health.';
  const round = model.round;
  if (round && reviveEachRound && round.number < round.of) return 'You ran out of health. You play again in the next round.';
  return 'You ran out of health. You can watch until the game ends.';
}
