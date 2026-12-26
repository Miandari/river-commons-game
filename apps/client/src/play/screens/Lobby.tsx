// A group of friends between games (docs/PLAY.md section 1, "Lobby"): the code and the invite
// link, the players, I am ready or Start with the settings, your name, and the last game.
// Everything comes from the lobby's view; fields keep what the person typed until they save it.
import { formatCode, inviteLink, nameClash, spellCode, type LobbyOptions, type LobbyPlace, type LobbyView } from '@river/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, TextButton } from '../../ui/Button.js';
import { LiveText } from '../../ui/LiveText.js';
import { Page } from '../../ui/Page.js';
import { PlayerDot } from '../../ui/PlayerDot.js';
import { SoundToggle } from '../../ui/SoundToggle.js';
import type { LobbyState, PlayController, PlayState } from '../controller.js';
import { Heading, ProblemLine, Words } from '../ui.js';
import { inviteLine, leftOtherLine, lobbyTitle, memberWaitLine, personName, persons, playersHeading, playingLine, removedLine, settingsLine, startNote } from '../words.js';
import { NameInput, OptionsFields, useNameField } from './Friends.js';
import { ResultEntries } from './Results.js';

/** A dropped lobby connection is said only once it has lasted this long (the SDK is usually back within a second). */
export const LOBBY_LOST_GRACE_MS = 1750;
export const LOBBY_LOST = 'The connection was lost. Trying again.';

interface LobbyProps {
  state: PlayState;
  lobby: LobbyState;
  controller: PlayController;
}

export function Lobby({ state, lobby, controller }: LobbyProps) {
  const lost = useLostShown(lobby.connection === 'lost', lobby.lostHow === 'silent');
  const view = lobby.view;
  return (
    <Page aside={<SoundToggle />} banner={<LobbyBanner lost={lost} />}>
      {view ? (
        <LobbyBody state={state} lobby={lobby} view={view} controller={controller} />
      ) : (
        <>
          <Heading>Opening the group</Heading>
          <div className="screen-body">
            <LiveText className="lead quiet">{`Joining the group ${formatCode(lobby.code)}.`}</LiveText>
          </div>
        </>
      )}
    </Page>
  );
}

function LobbyBody({ state, lobby, view, controller }: LobbyProps & { view: LobbyView }) {
  const config = state.config!;
  const creator = view.you === view.creator;
  const me = view.places.find((p) => p.seat === view.you);
  const ready = me?.kind === 'person' && me.ready;
  const [changing, setChanging] = useState(false);
  const between = view.state === 'open';
  return (
    <>
      <Heading>{lobbyTitle(view)}</Heading>
      {view.state === 'playing' && (
        <div className="screen-body">
          <p className="lead">{playingLine(config, view)}</p>
        </div>
      )}
      {/* What changed, said once ("Sam joined."). */}
      <p className="visually-hidden" role="status" aria-live="polite">
        {lobby.said ?? ''}
      </p>
      {view.leftOther && (
        <div className="play-note">
          <p>
            {leftOtherLine(view.leftOther.code)}{' '}
            <TextButton className="play-inline-action" onClick={() => void controller.join(view.leftOther!.code)}>
              Go back to it
            </TextButton>
          </p>
        </div>
      )}
      <Invite code={view.code} />
      <Players view={view} creator={creator} controller={controller} />
      {/* The screen's one action comes before the forms, so it is in view in a 1280 by 720 window. */}
      <div className="play-start">
        {creator ? (
          <StartButton view={view} refused={lobby.refused} controller={controller} />
        ) : (
          <ReadyToggle view={view} ready={ready} controller={controller} />
        )}
        {lobby.unsent && <ProblemLine>The connection was lost, so this did not reach the group. Please press it again.</ProblemLine>}
        <div className="play-settings">
          {changing && creator && between ? (
            <ChangeSettings view={view} config={config} controller={controller} onDone={() => setChanging(false)} />
          ) : (
            <p>
              {settingsLine(config, view.options)}
              {creator && between && (
                <>
                  {' '}
                  <TextButton className="play-inline-action" onClick={() => setChanging(true)}>
                    Change
                  </TextButton>
                </>
              )}
            </p>
          )}
        </div>
      </div>
      {creator && view.removed && view.removed.length > 0 && (
        <div className="play-note">
          {view.removed.map((r) => (
            <p key={r.id}>
              <Words sentence={removedLine(r.label)} />{' '}
              <TextButton className="play-inline-action" onClick={() => controller.sendAllow(r.id)}>
                Let them join again
              </TextButton>
            </p>
          ))}
        </div>
      )}
      <YourName key={view.code} name={me?.kind === 'person' ? me.name : null} others={persons(view).filter((p) => p.seat !== view.you).map((p) => p.name)} leftOut={lobby.nameLeftOut} controller={controller} />
      <div className="play-quiet-actions">
        <TextButton onClick={() => controller.show({ name: 'pages', for: 'lobby' })}>How to play</TextButton>
        <TextButton onClick={() => controller.showToPlay({ name: 'practice', for: 'lobby' })}>Practice round</TextButton>
      </div>
      {view.last && (
        <section className="play-last" aria-labelledby="last-game">
          <h2 id="last-game" className="play-section-title">
            Last game
          </h2>
          <ResultEntries result={view.last} config={config} short />
        </section>
      )}
      <div className="play-leave">
        <Button busy={state.busy === 'leave'} onClick={() => void controller.leave()}>
          Leave this group
        </Button>
      </div>
    </>
  );
}

/** The code, large, and the link to send, with Copy the link. */
function Invite({ code }: { code: string }) {
  const link = inviteLink(window.location.origin, code);
  const [copied, setCopied] = useState<'yes' | 'blocked' | null>(null);
  const linkRef = useRef<HTMLParagraphElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied('yes');
    } catch {
      // The clipboard is blocked: the link is selected, ready to copy.
      const node = linkRef.current;
      const selection = window.getSelection();
      if (node && selection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setCopied('blocked');
    }
  };
  return (
    <section className="code-box play-invite" aria-label="Invite your friends">
      <div className="play-invite-code">
        <span className="code-label" aria-hidden="true">
          Code
        </span>
        <span className="code play-code-big" aria-hidden="true">
          {formatCode(code)}
        </span>
        <span className="visually-hidden">{`Code: ${spellCode(code)}`}</span>
      </div>
      <div className="play-invite-link">
        <p>{inviteLine(window.location.host)}</p>
        <p ref={linkRef} className="play-link">
          {link}
        </p>
        <div className="play-copy">
          <Button small onClick={() => void copy()}>
            Copy the link
          </Button>
          <p className="quiet" role="status">
            {copied === 'yes' ? 'The link is copied.' : copied === 'blocked' ? 'Select the link and copy it.' : ''}
          </p>
        </div>
      </div>
    </section>
  );
}

function Players({ view, creator, controller }: { view: LobbyView; creator: boolean; controller: PlayController }) {
  const playing = view.state === 'playing';
  return (
    <section className="play-lobby-players" aria-labelledby="players-title">
      <h2 id="players-title" className="play-section-title">
        {playersHeading(view)}
      </h2>
      <ul className="play-places">
        {view.places.map((place) => (
          <li key={place.seat} className={place.kind === 'empty' ? 'play-place play-place--empty' : 'play-place'}>
            {place.kind === 'empty' ? <span className="play-place-dot" aria-hidden="true" /> : <PlayerDot seat={place.seat} />}
            <span className="play-place-letter" aria-hidden="true">
              {place.letter}
            </span>
            <span className="play-place-words">
              <PlaceWords place={place} view={view} />
            </span>
            {/* The creator can take out anyone else who is not playing the game under way. */}
            {creator && place.kind === 'person' && place.seat !== view.you && !playing && (
              <TextButton className="play-place-remove" onClick={() => controller.sendRemove(place.seat)} aria-label={`Remove ${personName(place)}`}>
                Remove
              </TextButton>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function PlaceWords({ place, view }: { place: LobbyPlace; view: LobbyView }) {
  const letter = <span className="visually-hidden">{`${place.letter}: `}</span>;
  if (place.kind === 'empty') {
    return (
      <>
        {letter}
        <span className="quiet">Empty place</span>
      </>
    );
  }
  if (place.kind === 'computer') {
    return (
      <>
        {letter}
        {`Computer player: ${place.label}`}
      </>
    );
  }
  const status = place.seat === view.creator ? 'starts the games' : place.ready ? 'ready' : 'not ready yet';
  return (
    <>
      {letter}
      <bdi className="play-place-name">{personName(place)}</bdi>
      {place.seat === view.you && ' (you)'}
      <span className="quiet">{`, ${status}${place.away ? ' (away)' : ''}`}</span>
    </>
  );
}

/**
 * Your name: kept as typed until Save the name; the view never replaces it while it has focus or
 * is not saved. A name another member has is said here before it is sent (the lobby would leave it
 * out), and so is a name the join sent that the lobby left out.
 */
function YourName({ name, others, leftOut, controller }: { name: string | null; others: (string | null)[]; leftOut: LobbyState['nameLeftOut']; controller: PlayController }) {
  const id = useId();
  const [initial] = useState(() => name ?? leftOut?.name ?? controller.savedName());
  const field = useNameField(initial, leftOut?.problem ?? null);
  const [saved, setSaved] = useState(false);
  const focused = useRef(false);
  /** Text not yet saved (a name kept from before counts, until it is saved). */
  const dirty = useRef(initial !== (name ?? ''));
  const { setValue } = field;
  // The server's name for this member shows when the field is not being worked on.
  useEffect(() => {
    if (!focused.current && !dirty.current) setValue(name ?? '');
  }, [name, setValue]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const checked = field.checked();
    if (checked === undefined) return;
    const clash = checked === null ? null : nameClash(checked, others);
    if (clash) {
      field.setProblem(clash);
      field.input.current?.focus();
      return;
    }
    controller.saveName(checked ?? '');
    if (controller.sendName(checked ?? '')) {
      dirty.current = false;
      field.setValue(checked ?? '');
      setSaved(true);
    }
  };
  return (
    <form
      className="play-your-name"
      onSubmit={submit}
      noValidate
      onFocus={() => (focused.current = true)}
      onBlur={() => (focused.current = false)}
      onChange={() => {
        dirty.current = true;
        setSaved(false);
      }}
    >
      <NameInput
        field={field}
        id={`${id}-name`}
        action={
          <Button type="submit" className="play-name-save">
            Save the name
          </Button>
        }
      />
      <p className="quiet play-saved" role="status">
        {saved ? 'Saved.' : ''}
      </p>
    </form>
  );
}

function StartButton({ view, refused, controller }: { view: LobbyView; refused: string | null; controller: PlayController }) {
  const id = useId();
  const starting = view.state === 'starting';
  // Built here from the places, so each name sits in a <bdi>; the server's plain words if the two ever differ in what they cover.
  const built = startNote(view);
  const note = built && (view.state === 'playing' || view.startNote !== null) ? built : view.startNote ? [view.startNote] : null;
  const can = view.canStart && !starting;
  return (
    <>
      <div className="actions actions--near">
        <Button
          kind="primary"
          busy={starting}
          aria-disabled={can ? undefined : true}
          aria-describedby={note || refused ? `${id}-note` : undefined}
          onClick={() => {
            if (can) controller.sendStart();
          }}
        >
          {starting ? 'Starting the game' : 'Start the game'}
        </Button>
      </div>
      <div id={`${id}-note`}>
        {refused && <ProblemLine>{refused}</ProblemLine>}
        {note && (
          <p className="play-start-note">
            <Words sentence={note} />
          </p>
        )}
      </div>
    </>
  );
}

function ReadyToggle({ view, ready, controller }: { view: LobbyView; ready: boolean; controller: PlayController }) {
  return (
    <>
      <div className="actions actions--near">
        <Button kind="primary" aria-pressed={ready} onClick={() => controller.sendReady(!ready)}>
          I am ready
        </Button>
      </div>
      <p className="play-start-note">
        <Words sentence={memberWaitLine(view, ready)} />
      </p>
    </>
  );
}

function ChangeSettings({ view, config, controller, onDone }: { view: LobbyView; config: NonNullable<PlayState['config']>; controller: PlayController; onDone(): void }) {
  const [options, setOptions] = useState<LobbyOptions>(view.options);
  const save = () => {
    if (controller.sendOptions(options)) onDone();
  };
  return (
    <div className="play-change">
      <h2 className="play-section-title">Change the settings</h2>
      <OptionsFields config={config} options={options} onChange={setOptions} atLeast={persons(view).length} name="change" />
      <div className="actions actions--near">
        <Button onClick={save}>Save the changes</Button>
        <TextButton onClick={onDone}>Keep them as they are</TextButton>
      </div>
    </div>
  );
}

function useLostShown(lost: boolean, silent: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!lost || silent) return;
    const timer = setTimeout(() => setLate(true), LOBBY_LOST_GRACE_MS);
    return () => clearTimeout(timer);
  }, [lost, silent]);
  return lost && (silent || late);
}

function LobbyBanner({ lost }: { lost: boolean }) {
  return (
    <div className={lost ? 'banner' : undefined}>
      <p role="status" className={lost ? undefined : 'visually-hidden'}>
        {lost ? LOBBY_LOST : ''}
      </p>
    </div>
  );
}
