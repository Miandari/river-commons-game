// Making a group of friends and joining one (docs/PLAY.md section 1, "Friends"): the three sets
// of choices (also the creator's Change in the lobby) and the invite link's page.
import { formatCode, nameClash, NAME_MAX, NAME_PROBLEM, normalizeName, type LobbyOptions, type PlayPlace, type PublicPlayConfig } from '@river/shared';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button, TextButton } from '../../ui/Button.js';
import { Page } from '../../ui/Page.js';
import { plural } from '../../ui/words.js';
import type { PlayController, PlayState } from '../controller.js';
import { Heading, ProblemLine, RadioCards, RadioList } from '../ui.js';
import { BOTS_FILL, EMPTY_LINE, joinLine, landingLines, NAME_HELP } from '../words.js';
import { JoinProblem } from './Home.js';

/** The first choices of each group: the play file lists the default first. */
export function defaultOptions(config: PublicPlayConfig): LobbyOptions {
  return { size: config.friends.sizes[0]!, rules: config.rules[0]!.id, fill: config.friends.fill[0]?.id ?? null };
}

export interface OptionsFieldsProps {
  config: PublicPlayConfig;
  options: LobbyOptions;
  onChange(options: LobbyOptions): void;
  /** A lobby's Change: the game cannot be smaller than the people in it. */
  atLeast?: number;
  /** Names the radio groups apart from another form on the page. */
  name: string;
}

/** The groups that can fill empty places, in the order Ready lists them (the play file's solo.presets); the first in friends.fill stays the default. */
export function fillChoices(config: PublicPlayConfig): PublicPlayConfig['friends']['fill'] {
  const order = new Map(config.presets.map((p, i) => [p.id, i]));
  return [...config.friends.fill].sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
}

/**
 * Players, Rules and Empty places, compact as on Ready: the number of players side by side, and
 * one line per rule and per group of computer players, with the chosen one's description under
 * its list. Which computer players is set in under "Fill them with computer players", and only
 * there while that is chosen.
 */
export function OptionsFields({ config, options, onChange, atLeast = 1, name }: OptionsFieldsProps) {
  const id = useId();
  const [lastFill, setLastFill] = useState(options.fill ?? config.friends.fill[0]?.id ?? null);
  const sizes = config.friends.sizes.filter((size) => size <= Math.max(...config.rules.filter((r) => r.id === options.rules).map((r) => r.seats), 0));
  const filling = options.fill !== null;
  return (
    <div className="play-groups play-options-fields">
      <RadioCards
        legend="Players"
        help="Players in the game, you included."
        name={`${name}-size`}
        row
        value={String(options.size)}
        onChange={(value) => onChange({ ...options, size: Number(value) })}
        cards={sizes.map((size) => ({ value: String(size), label: String(size), disabled: size < atLeast }))}
      />
      {atLeast > 1 && sizes.some((size) => size < atLeast) && <p className="quiet play-group-note">{`The game cannot have fewer players than the ${plural(atLeast, 'person', 'people')} in it now.`}</p>}
      <RadioList
        legend="Rules"
        name={`${name}-rules`}
        value={options.rules}
        onChange={(rules) => onChange({ ...options, rules })}
        options={config.rules.map((r) => ({ value: r.id, label: r.label, about: r.description }))}
      />
      {config.friends.fill.length > 0 && (
        <fieldset className="question play-group">
          <legend className="question-text">Empty places</legend>
          <div className="choices play-places-choices">
            <label className="choice play-option">
              <input type="radio" name={`${name}-places`} value="fill" checked={filling} onChange={() => onChange({ ...options, fill: lastFill })} />
              <span className="play-option-label">{BOTS_FILL}</span>
            </label>
            {filling && (
              <RadioList
                className="play-list--nested"
                legend="Which computer players"
                name={`${name}-fill`}
                value={options.fill!}
                onChange={(fill) => {
                  setLastFill(fill);
                  onChange({ ...options, fill });
                }}
                options={fillChoices(config).map((f) => ({ value: f.id, label: f.label, about: f.description }))}
              />
            )}
            <label className="choice play-option play-option--about">
              <input type="radio" name={`${name}-places`} value="empty" checked={!filling} aria-describedby={`${id}-empty`} onChange={() => onChange({ ...options, fill: null })} />
              <span className="play-card-words">
                <span className="play-option-label">Leave them empty</span>
                <span id={`${id}-empty`} className="play-card-about">
                  {EMPTY_LINE.replace(/^Leave them empty\. /, '')}
                </span>
              </span>
            </label>
          </div>
        </fieldset>
      )}
    </div>
  );
}

export function Create({ state, controller }: { state: PlayState; controller: PlayController }) {
  const config = state.config!;
  const [options, setOptions] = useState(() => defaultOptions(config));
  const problem = state.problem?.action === 'create' ? state.problem : null;
  return (
    <Page>
      <Heading>Play with friends</Heading>
      <div className="screen-body">
        <p className="lead">Make a group, then send your friends the link or the code.</p>
      </div>
      <OptionsFields config={config} options={options} onChange={setOptions} name="create" />
      {problem && <ProblemLine>{problem.message}</ProblemLine>}
      <div className="actions">
        <Button kind="primary" busy={state.busy === 'create'} onClick={() => void controller.createLobby(options)}>
          Make the group
        </Button>
        <Button onClick={() => controller.show({ name: 'main' })}>Back</Button>
      </div>
      <p className="play-quiet-line">
        Have a code from a friend?{' '}
        <TextButton className="play-inline-action" disabled={state.busy === 'leave'} onClick={() => void controller.toFirstPage()}>
          Type it on the start page
        </TextButton>
      </p>
    </Page>
  );
}

/** The name field of the join page and the lobby: checked here with the server's rule, so its words show at once. */
export function useNameField(initial: string, initialProblem: string | null = null) {
  const [value, setValue] = useState(initial);
  const [problem, setProblem] = useState<string | null>(initialProblem);
  const input = useRef<HTMLInputElement>(null);
  /** The name to send (null to clear it), or undefined when it does not pass the rule (the problem is shown and the field has focus). */
  const checked = (): string | null | undefined => {
    const result = normalizeName(value);
    if (!result.ok) {
      setProblem(NAME_PROBLEM);
      input.current?.focus();
      return undefined;
    }
    setProblem(null);
    return result.name;
  };
  return { value, setValue, problem, setProblem, input, checked };
}

export function NameInput({ field, id, label = 'Your name', action }: { field: ReturnType<typeof useNameField>; id: string; label?: string; action?: ReactNode }) {
  return (
    <div className="question play-name">
      <label htmlFor={id} className="question-text">
        {label}
      </label>
      <p id={`${id}-help`} className="question-help">
        {NAME_HELP}
      </p>
      {field.problem && (
        <p id={`${id}-problem`} className="question-problem problem" role="alert">
          {field.problem}
        </p>
      )}
      <div className={action ? 'question-answer play-code-row' : 'question-answer'}>
        <input
          ref={field.input}
          id={id}
          className="input play-name-input"
          type="text"
          autoComplete="nickname"
          spellCheck={false}
          maxLength={NAME_MAX * 4}
          value={field.value}
          aria-invalid={field.problem ? true : undefined}
          aria-describedby={[`${id}-help`, field.problem ? `${id}-problem` : null].filter(Boolean).join(' ')}
          onChange={(event) => {
            field.setValue(event.target.value);
            field.setProblem(null);
          }}
        />
        {action}
      </div>
    </div>
  );
}

/**
 * The invite link's page: what the game is, in the first page's words with the site's name (a
 * friend who opens the link has seen nothing else), the group's code, and a name. Nothing about the
 * group is shown, and nothing is sent until Join the group is pressed, so a link scanner joins nothing.
 */
export function JoinPage({ code, place, state, controller }: { code: string; place: PlayPlace; state: PlayState; controller: PlayController }) {
  const config = state.config!;
  const id = useId();
  const name = useNameField(controller.savedName());
  const problem = state.problem?.action === 'join' ? state.problem : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const checked = name.checked();
    if (checked === undefined) return;
    // "Player B" or a name with "computer" in it would be left out of the game.
    const reserved = checked === null ? null : nameClash(checked, []);
    if (reserved) {
      name.setProblem(reserved);
      name.input.current?.focus();
      return;
    }
    controller.saveName(checked ?? '');
    void controller.join(code, checked ?? '');
  };
  return (
    <Page>
      <Heading>Join a group</Heading>
      <div className="screen-body">
        <p className="lead">{joinLine(config)}</p>
        {landingLines(config).map((line) => (
          <p key={line}>{line}</p>
        ))}
        <p>
          You have the code of a group: <span className="play-code-inline">{formatCode(code)}</span>.
        </p>
        {place.at === 'lobby' && place.code !== code && <p>{`Joining takes you out of the group ${formatCode(place.code)}.`}</p>}
      </div>
      <form className="questions" onSubmit={submit} noValidate>
        <NameInput field={name} id={`${id}-name`} />
        {problem && <JoinProblem problem={problem} controller={controller} />}
        <div className="actions">
          <Button kind="primary" type="submit" busy={state.busy === 'join'}>
            Join the group
          </Button>
        </div>
      </form>
      <div className="play-quiet-actions">
        <TextButton onClick={() => controller.show({ name: 'main' })}>Make your own group instead</TextButton>
      </div>
    </Page>
  );
}
