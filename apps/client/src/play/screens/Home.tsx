// The first page and the way to a game with computer players (docs/PLAY.md section 1): the
// landing with its code field and credit line, Ready with the choice of computer players and
// rules, and the busy screen.
import {
  BUSY_WORDS,
  goneMessage,
  leftMessage,
  lobbyClosedMessage,
  parsePlayFile,
  removedMessage,
  type PlayBusyWhy,
  type PlayLimits,
  type PlayPlace,
  type PublicPlayConfig,
} from '@river/shared';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { OrchardPicture } from '../../field/index.js';
import { Button, TextButton } from '../../ui/Button.js';
import { Page } from '../../ui/Page.js';
import type { PlayController, PlayState } from '../controller.js';
import { FirstPageButton, Heading, ProblemLine, RadioList, SteadyText } from '../ui.js';
import { KEYS_LINE, landingLines, lengthLine, readyLine, ruleOf } from '../words.js';
import { ResultEntries } from './Results.js';

interface ScreenProps {
  state: PlayState;
  controller: PlayController;
}

/** The play file's limits are not in the browser's copy; the landing's words use the defaults when the lobby's own words were not heard. */
let defaultLimits: Pick<PlayLimits, 'lobbyIdleMinutes' | 'lobbyHours'> | null = null;
function limits(): Pick<PlayLimits, 'lobbyIdleMinutes' | 'lobbyHours'> {
  if (!defaultLimits) {
    const parsed = parsePlayFile({});
    defaultLimits = parsed.ok ? parsed.value.limits : { lobbyIdleMinutes: 30, lobbyHours: 3 };
  }
  return defaultLimits;
}

/** Goes to Ready, or first to the pages when this browser has not read them for these rules. */
export function toReady(controller: PlayController, rules: string): void {
  controller.show(controller.hasRead(rules) ? { name: 'ready' } : { name: 'pages', for: 'solo' });
}

export function Landing({ state, controller, place }: ScreenProps & { place: Extract<PlayPlace, { at: 'home' }> }) {
  const config = state.config!;
  const [code, setCode] = useState(state.codeDraft);
  /** Where the last join was asked from: the field, or a line above ("Join it again"). */
  const [joinedFrom, setJoinedFrom] = useState<'field' | 'note'>('field');
  const [typedSince, setTypedSince] = useState(false);
  const id = useId();
  const joining = state.busy === 'join';
  const problem = state.problem?.action === 'join' ? state.problem : null;
  const fieldProblem = problem && joinedFrom === 'field' && !typedSince ? problem : null;
  const noteProblem = problem && joinedFrom === 'note' ? problem : null;

  const joinAgain = (again: string) => {
    setJoinedFrom('note');
    void controller.join(again);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setJoinedFrom('field');
    setTypedSince(false);
    void controller.join(code);
  };

  const start = config.rules[0]!;
  return (
    <Page>
      <Heading>{config.name}</Heading>
      <HomeNotes place={place} state={state} controller={controller} onJoinAgain={joinAgain} problem={noteProblem ? <JoinProblem problem={noteProblem} controller={controller} /> : null} />
      <div className="screen-body">
        {landingLines(config).map((line, i) => (
          <p key={line} className={i < 2 ? 'lead' : undefined}>
            {line}
          </p>
        ))}
      </div>
      <div className="actions play-landing-actions">
        <Button kind="primary" onClick={() => toReady(controller, state.choice.rules)}>
          Play with computer players
        </Button>
        <Button onClick={() => controller.show({ name: 'create' })}>Play with friends</Button>
      </div>
      <div className="field-picture play-picture" aria-hidden="true">
        <PlayPicture rule={start} />
      </div>
      <form className="play-code" onSubmit={submit} noValidate>
        <label htmlFor={`${id}-code`} className="play-code-label">
          Have a code from a friend?
        </label>
        <div className="play-code-row">
          <input
            id={`${id}-code`}
            className="input play-code-input"
            type="text"
            aria-label="Group code"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={code}
            aria-invalid={fieldProblem ? true : undefined}
            aria-describedby={fieldProblem ? `${id}-problem` : undefined}
            onChange={(event) => {
              setCode(event.target.value);
              setTypedSince(true);
            }}
          />
          <Button type="submit" busy={joining}>
            Join
          </Button>
        </div>
        {joining && joinedFrom === 'field' && <p className="quiet play-code-status">Joining the group</p>}
        {fieldProblem && (
          <div id={`${id}-problem`}>
            <JoinProblem problem={fieldProblem} controller={controller} />
          </div>
        )}
      </form>
      <Credit config={config} />
      <Notice config={config} />
    </Page>
  );
}

/** How many pieces of trash the first page's picture keeps on the river: a few, as in a game's first seconds. */
const PICTURE_TRASH = 2;

/** The field as a game under these rules starts: their oranges at the start (if any), a little trash, and every seat's character. */
export function PlayPicture({ rule }: { rule: PublicPlayConfig['rules'][number] }) {
  const { settings, map } = rule.condition;
  const start = settings.oranges.initial;
  return <OrchardPicture map={map} settings={settings} players={rule.seats} {...(start > 0 ? { oranges: start } : {})} trash={PICTURE_TRASH} playLabels />;
}

/** Where the game comes from, in one quiet line (the play file's credit); its link is a part of the sentence. */
export function Credit({ config }: { config: PublicPlayConfig }) {
  const credit = config.credit;
  if (!credit) return null;
  const link = credit.link;
  const at = link ? credit.text.indexOf(link.text) : -1;
  return (
    <p className="quiet play-credit">
      {link && at >= 0 ? (
        <>
          {credit.text.slice(0, at)}
          <a href={link.url}>{link.text}</a>
          {credit.text.slice(at + link.text.length)}
        </>
      ) : (
        credit.text
      )}
    </p>
  );
}

/** What happened to the last game with friends, said on the first page. */
function HomeNotes({ place, state, controller, onJoinAgain, problem }: ScreenProps & { place: Extract<PlayPlace, { at: 'home' }>; onJoinAgain(code: string): void; problem: ReactNode }) {
  const config = state.config!;
  const lines: { text: string; again?: string }[] = [];
  if (place.left) lines.push({ text: leftMessage(place.left.code), again: place.left.code });
  if (place.removed) lines.push({ text: removedMessage(place.removed.why, place.removed.code), ...(place.removed.why === 'away' ? { again: place.removed.code } : {}) });
  if (place.closed) lines.push({ text: controller.closedWords(place.closed.code) ?? lobbyClosedMessage(place.closed.why, place.closed.code, limits()) });
  if (!lines.length && state.gone) lines.push({ text: goneMessage(state.gone) });
  if (!lines.length && !place.lastResult) return null;
  return (
    <div className="play-note">
      {lines.map((line) => (
        <p key={line.text}>
          {line.text}{' '}
          {line.again && (
            <TextButton className="play-inline-action" disabled={state.busy === 'join'} onClick={() => onJoinAgain(line.again!)}>
              Join it again
            </TextButton>
          )}
        </p>
      ))}
      {problem}
      {place.lastResult && (
        <div className="play-last">
          <h2 className="play-section-title">Last game</h2>
          <ResultEntries result={place.lastResult} config={config} short />
        </div>
      )}
    </div>
  );
}

export function JoinProblem({ problem, controller }: { problem: NonNullable<PlayState['problem']>; controller: PlayController }) {
  return (
    <ProblemLine>
      {problem.message}
      {problem.error === 'in_game' && (
        <>
          {' '}
          <TextButton className="play-inline-action" onClick={() => void controller.refresh({ name: 'main' })}>
            Back to my game
          </TextButton>
        </>
      )}
    </ProblemLine>
  );
}

/** What is recorded, in quiet text under the rest (the play file's notice). */
export function Notice({ config }: { config: PublicPlayConfig }) {
  const id = useId();
  const { notice } = config;
  return (
    <section className="play-notice" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="play-notice-title">
        {notice.title}
      </h2>
      {notice.body.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {notice.link && (
        <p>
          <a href={notice.link.url}>{notice.link.text}</a>
        </p>
      )}
    </section>
  );
}

/** How long the game lasts under these rules, and the keys. */
const readyLength = (rule: PublicPlayConfig['rules'][number]) => `${lengthLine(rule)} ${KEYS_LINE}`;

export function Ready({ state, controller }: ScreenProps) {
  const config = state.config!;
  const { preset, rules } = state.choice;
  const rule = ruleOf(config, rules);
  const problem = state.problem?.action === 'solo' ? state.problem : null;
  const starting = state.busy === 'solo';
  return (
    <Page>
      <Heading>Ready to play</Heading>
      <p className="play-ready-intro">{readyLine(rule)}</p>
      <div className="play-groups play-ready-groups">
        <RadioList
          legend="Computer players"
          name="preset"
          value={preset}
          onChange={(value) => controller.setChoice({ preset: value, rules })}
          options={config.presets.map((p) => ({ value: p.id, label: p.label, about: p.description }))}
        />
        <RadioList
          legend="Rules"
          name="rules"
          value={rules}
          onChange={(value) => controller.setChoice({ preset, rules: value })}
          options={config.rules.map((r) => ({ value: r.id, label: r.label, about: r.description }))}
        />
      </div>
      <SteadyText className="play-ready-length" text={readyLength(rule)} all={config.rules.map(readyLength)} />
      {problem && <ProblemLine>{problem.message}</ProblemLine>}
      <div className="actions play-ready-actions">
        <Button kind="primary" busy={starting} onClick={() => void controller.playSolo()}>
          Start the game
        </Button>
        <Button disabled={starting} onClick={() => controller.showToPlay({ name: 'practice', for: 'solo' })}>
          Practice first
        </Button>
      </div>
      <div className="play-quiet-actions">
        <TextButton onClick={() => controller.show({ name: 'pages', for: 'solo', from: 'ready' })}>How to play</TextButton>
        <FirstPageButton state={state} controller={controller} />
      </div>
    </Page>
  );
}

export function Busy({ why, state, controller }: ScreenProps & { why: PlayBusyWhy }) {
  const words = BUSY_WORDS[why];
  return (
    <Page>
      <Heading>{words.title}</Heading>
      <div className="screen-body">
        <p className="lead">{words.below}</p>
      </div>
      <div className="actions">
        <Button kind="primary" busy={state.busy === 'solo'} onClick={() => void controller.playSolo()}>
          Try again
        </Button>
        <Button onClick={() => controller.showToPlay({ name: 'practice', for: 'solo' })}>Practice meanwhile</Button>
      </div>
      <div className="play-quiet-actions">
        <FirstPageButton state={state} controller={controller} />
      </div>
    </Page>
  );
}
