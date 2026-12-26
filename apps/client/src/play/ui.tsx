// Small pieces the play pages share: the screen's heading, groups of radio cards, a compact radio
// list with one description, a problem line and a sentence with names in it.
import { Fragment, useEffect, useId, useRef, type ReactNode } from 'react';
import { TextButton } from '../ui/Button.js';
import { useSiteTitle } from '../ui/Page.js';
import type { PlayController, PlayState } from './controller.js';
import type { Sentence } from './words.js';

/**
 * The screen's heading, also the tab's title ("Ready to play: Clean Up"; the first page is the
 * site's name alone). The name is the play file's, from the visit answer (PlayFlow provides it).
 * It takes focus when the screen appears, or when `focusKey` changes (a new instruction page), so
 * screen readers start at the top. Unlike the study's Title, words that change in place (a lobby's
 * "Everyone is here") do not move the focus.
 */
export function Heading({ children, focusKey = '' }: { children: string; focusKey?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const site = useSiteTitle();
  useEffect(() => {
    // The first page's heading is the name itself, and the phone page's starts with it ("Clean Up needs a keyboard").
    document.title = !site || children.startsWith(site) ? children : `${children}: ${site}`;
  }, [children, site]);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [focusKey]);
  return (
    <h1 ref={ref} tabIndex={-1} className="screen-title">
      {children}
    </h1>
  );
}

export interface RadioCard {
  value: string;
  label: string;
  /** A quiet line under the label. */
  about?: string;
  /** Cannot be chosen now; `about` says why. */
  disabled?: boolean;
}

export interface RadioCardsProps {
  legend: string;
  /** A quiet line under the legend. */
  help?: string;
  name: string;
  cards: readonly RadioCard[];
  value: string;
  onChange(value: string): void;
  /** Cards side by side when they are short (the number of players). */
  row?: boolean;
}

/** A group of radio buttons as cards: each a label and a quiet line. */
export function RadioCards({ legend, help, name, cards, value, onChange, row = false }: RadioCardsProps) {
  const id = useId();
  return (
    <fieldset className="question play-group" aria-describedby={help ? `${id}-help` : undefined}>
      <legend className="question-text">{legend}</legend>
      {help && (
        <p id={`${id}-help`} className="question-help">
          {help}
        </p>
      )}
      <div className={row ? 'choices play-choices-row' : 'choices'}>
        {cards.map((card) => (
          <label key={card.value} className={card.disabled ? 'choice play-card play-card--disabled' : 'choice play-card'}>
            <input type="radio" name={name} value={card.value} checked={value === card.value} disabled={card.disabled} onChange={() => onChange(card.value)} />
            <span className="play-card-words">
              <span className="play-card-label">{card.label}</span>
              {card.about && <span className="play-card-about">{card.about}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export interface RadioListProps {
  legend: string;
  name: string;
  options: readonly { value: string; label: string; about: string }[];
  value: string;
  onChange(value: string): void;
  className?: string;
}

/**
 * A group of radio buttons, each one line (its label), with the chosen one's description under the
 * list, in one place that changes with the choice. The chosen radio is described by it, so a screen
 * reader says it with the label; the arrow keys move the choice as in any radio group.
 */
export function RadioList({ legend, name, options, value, onChange, className }: RadioListProps) {
  const id = useId();
  const chosen = options.find((o) => o.value === value) ?? options[0];
  return (
    <fieldset className={className ? `question play-group play-list ${className}` : 'question play-group play-list'}>
      <legend className="question-text">{legend}</legend>
      <div className="choices play-options">
        {options.map((option) => (
          <label key={option.value} className="choice play-option">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={chosen?.value === option.value}
              aria-describedby={chosen?.value === option.value ? `${id}-about` : undefined}
              onChange={() => onChange(option.value)}
            />
            <span className="play-option-label">{option.label}</span>
          </label>
        ))}
      </div>
      <SteadyText id={`${id}-about`} className="play-option-about" text={chosen?.about ?? ''} all={options.map((o) => o.about)} />
    </fieldset>
  );
}

/**
 * Words that change with a choice, in a place as tall as the longest of the words it can show:
 * the others hold the same cell unseen (drawn from an attribute by the style sheet, so they are
 * neither read out nor found as text on the page), so nothing below moves when the choice changes.
 */
export function SteadyText({ id, className, text, all }: { id?: string; className: string; text: string; all: readonly string[] }) {
  return (
    <div className={`play-steady ${className}`}>
      <p id={id}>{text}</p>
      {[...new Set(all)].map((words) => (
        <span key={words} className="play-steady-size" aria-hidden="true" data-words={words} />
      ))}
    </div>
  );
}

/** What went wrong with the last press, beside where it was pressed. Read at once. */
export function ProblemLine({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="problem play-problem" role="alert">
      {children}
    </p>
  );
}

/** A sentence's words, each name in a <bdi> so that a right-to-left name keeps to its place. */
export function Words({ sentence }: { sentence: Sentence }) {
  return (
    <>
      {sentence.map((part, i) => (
        <Fragment key={i}>{typeof part === 'string' ? part : <bdi className="play-name-in-line">{part.name}</bdi>}</Fragment>
      ))}
    </>
  );
}

/**
 * Back to the start: the first page, where a friend's code can be typed and a game with friends
 * made. From a result it leaves the result (the server's place becomes the first page). Not "the
 * first page", which the How to play pages' "Page 1 of 7" could be taken for.
 */
export function FirstPageButton({ state, controller }: { state: PlayState; controller: PlayController }) {
  return (
    <TextButton disabled={state.busy === 'leave'} onClick={() => void controller.toFirstPage()}>
      Back to the start
    </TextButton>
  );
}
