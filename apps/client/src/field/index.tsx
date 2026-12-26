// The field: everything drawn with PixiJS, and the screens built around it.
//
// CONTRACT for the rest of the client: the flow screens and the admin pages import ONLY what this
// file exports, with exactly these props; how the field works inside is in docs/FIELD.md.
//
// PixiJS and the game are a chunk of their own (live.ts), loaded with import() the first time a
// field is drawn, or earlier with prefetchField(). The components here wait for it behind a
// placeholder of the same size, so nothing on the page moves when it arrives.
import { parseMap, type MapDef, type Settings } from '@river/engine';
import { demoSettings, type DemoScene, type GameEnd, type GameNotice, type GameOut, type GameTicket, type PracticeSummary, type PublicStudyConfig } from '@river/shared';
import type { Room } from '@colyseus/sdk';
import { Component, lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import { FIELD_MARGINS, height, NO_MARGINS, viewRect, width, type ViewMargins } from './geometry.js';
import { RETRY_MS, withRetries } from './load.js';
import { LiveText } from '../ui/LiveText.js';
import { NotLoadedMessage } from './NotLoaded.js';
import './field.css';

/** The session's credentials, as the flow screens hold them. */
export interface SessionAuth {
  token: string;
  /** This browser tab's id (sessionStorage), sent with every join so a second tab can take over. */
  tab: string;
}

export interface GameScreenProps {
  /** The game's rules and map, and whether it has sound. */
  config: Pick<PublicStudyConfig, 'condition' | 'audio'>;
  ticket: GameTicket;
  auth: SessionAuth;
  /**
   * The game is over for this player and they have seen the result (the game screen shows the
   * final scores itself, with one Continue button). The flow then asks GET /api/session for the next step.
   * When the room could not be reached again and the session still said 'game', `end` is
   * { reason: 'time', next: 'post' } after the participant has been told that the game has ended:
   * take the next step from the session, not from `end.next`. A player who ran out of health in a
   * condition with starvation.whenOut: leave goes on before the game ends, with the server's GameOut.
   * Called once per press of Continue; while the promise it returns is pending, Continue waits.
   */
  onEnd(end: GameEnd | GameOut): void | Promise<void>;
  /**
   * taken_over or interrupted: the flow shows the matching screen. server_restarting is handled
   * inside the game screen (a quiet overlay while it reconnects) and is not passed on.
   */
  onNotice(notice: GameNotice): void;
  /**
   * The server refused to let this tab join the room (code 525): another tab has the session, or
   * it has moved on from the game. Nothing is shown over the field; the flow asks GET /api/session
   * at once, and the screen it lands on says what happened.
   */
  onRefused(): void;
  /**
   * Asks GET /api/session where the session is now: the flow goes to that step if the session has
   * left this game, and leaves the game screen as it is otherwise. Called when the game's room is
   * gone (codes 522 and 524: it closed while this tab was away, or the server stopped and started
   * again; or the room closed without sending this tab its end), and the screen it lands on says
   * what happened (the done screen for a game the server had to stop). If the session still says
   * 'game', the game's results are still being saved: the game screen says so and calls this again
   * every few seconds, as it does when the field says the game is over and no end has come.
   */
  checkSession?(): Promise<void>;
  /** The words on the button of the game's own result card (default Continue). */
  continueLabel?: string;
  /** People's names by seat (games with friends on the play site), shown in the HUD's list of others and the result card's rows. */
  names?: Readonly<Record<number, string>>;
  /**
   * The HUD's "Leave the game" (the play site): the game screen closes its connection to the
   * room, then calls this. Without it there is no such button.
   */
  leave?(): void;
  /**
   * With `leave`: the words of a button on the out-of-health line that does the same ("See the
   * results now", the play site alone with computer players, where leaving shows the result).
   */
  outLeave?: string;
  /**
   * Says in the quiet line over the field while no orange can grow because the river holds too
   * much trash ("The oranges have stopped growing. The river holds more than 5 pieces of trash.").
   * The play site only; studies leave it out, so their screens do not change.
   */
  growthNote?: boolean;
  /**
   * The play site's labels on the field: the own character's letter and the word You in one tag
   * above it ("You, A"), and a label that would cover a character or another label on every side
   * moved along that side or a little further out until it is free. Studies leave it out.
   */
  playLabels?: boolean;
  /** A line shown with the countdown, and read once ("You play as B this game."). */
  startNote?: string;
}

export interface PracticeScreenProps {
  /** Uses config.practice (settings, seats, durationSeconds) and config.condition.map. */
  config: Pick<PublicStudyConfig, 'condition' | 'audio' | 'practice'>;
  /**
   * Called once, when the participant presses Continue on the short result: after the time is up,
   * after running out of health, or after "End practice" (then summary.endedEarly is true).
   */
  onDone(summary: PracticeSummary): void;
  /** As GameScreenProps.growthNote: the play site only. */
  growthNote?: boolean;
  /** As GameScreenProps.playLabels: the play site only. */
  playLabels?: boolean;
}

export interface DemoProps {
  scene: DemoScene;
  /** The condition's browser settings (config.condition.settings); the scene's changes are merged over them. */
  settings: Settings;
  /** False pauses the scene (for example when its page is not shown). Default true. */
  playing?: boolean;
  /** As GameScreenProps.playLabels (the play site's How to play). */
  playLabels?: boolean;
}

export interface OrchardPictureProps {
  map: MapDef;
  settings: Settings;
  /**
   * Characters standing still in the picture (at most 4; none by default): seat 1 drawn as you,
   * with its ring and the word You, the others labelled as computer players ("B (computer)").
   */
  players?: number;
  /** How many oranges the picture keeps in the orchard (the play site: as many as a game starts with). By default a share of the orchard. */
  oranges?: number;
  /** How many pieces of trash it keeps on the river. By default a share of the river, at most 5. */
  trash?: number;
  /** As GameScreenProps.playLabels (the play site's first page). */
  playLabels?: boolean;
  /** False: the characters without their labels (the link preview's picture, apps/client/dev/preview.tsx). Default true. */
  labels?: boolean;
}

export interface SpectatorFieldProps {
  map: MapDef;
  settings: Settings;
  /** A game room joined as a spectator: it receives 'state' and 'fx' messages like a player, but no 'self'. */
  room: Room;
}

// ---------------------------------------------------------------- loading the field's chunk

type FieldModule = typeof import('./live.js');

let loading: Promise<FieldModule> | null = null;
/** The chunk once it is here. */
let loaded: FieldModule | null = null;

function loadField(): Promise<FieldModule> {
  loading ??= withRetries(() => import('./live.js'), RETRY_MS).then(
    (module) => (loaded = module),
    (error: unknown) => {
      // A later field may try again; this one shows the reload.
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** Starts loading PixiJS and the game now (once), so the screens that draw the field never wait for it. Never rejects. */
export function prefetchField(): Promise<void> {
  return loadField().then(
    () => undefined,
    () => undefined,
  );
}

/**
 * The chunk, if it was here when the component was first drawn. A lazy component suspends on its
 * first draw even when its module has arrived, and React then holds the fallback for about 300 ms;
 * drawing the loaded component directly avoids that blank. Decided once per mount, so a component
 * drawn while loading is not drawn again from the start when the chunk comes.
 */
function useLoaded(): FieldModule | null {
  const [ready] = useState(() => loaded);
  return ready;
}

const LiveGameScreen = lazy(() => loadField().then((m) => ({ default: m.GameScreen })));
const LivePracticeScreen = lazy(() => loadField().then((m) => ({ default: m.PracticeScreen })));
const LiveDemo = lazy(() => loadField().then((m) => ({ default: m.Demo })));
const LiveOrchardPicture = lazy(() => loadField().then((m) => ({ default: m.OrchardPicture })));
const LiveSpectatorField = lazy(() => loadField().then((m) => ({ default: m.SpectatorField })));

/**
 * The live game: joins the game room with ticket.roomId, draws the field, predicts the own
 * player, interpolates the others, shows the HUD, countdown, breaks and the result, handles
 * focus loss, reconnects by itself, and plays the sounds.
 */
export function GameScreen(props: GameScreenProps) {
  const ready = useLoaded();
  if (ready) return <ready.GameScreen {...props} />;
  return (
    <Loaded whole fallback={<Opening words="Opening the game." />}>
      <LiveGameScreen {...props} />
    </Loaded>
  );
}

/** The practice round, run by the engine in the browser. Nothing is sent to the server until onDone. */
export function PracticeScreen(props: PracticeScreenProps) {
  const ready = useLoaded();
  if (ready) return <ready.PracticeScreen {...props} />;
  return (
    <Loaded whole fallback={<Opening words="Opening the practice round." />}>
      <LivePracticeScreen {...props} />
    </Loaded>
  );
}

/** A small looping scene on an instruction page, played by the engine; shows the keys being pressed. Pauses off screen. */
export function Demo(props: DemoProps) {
  const { scene, settings } = props;
  const ready = useLoaded();
  const ratio = useMemo(() => (ready ? '' : aspect(parseMap(scene.map), demoSettings(scene, settings).sizes.playerRadius, FIELD_MARGINS)), [ready, scene, settings]);
  if (ready) return <ready.Demo {...props} />;
  return (
    <Loaded
      fallback={
        <figure className="rc-demo">
          <div className="rc-demo-field rc-placeholder" style={{ aspectRatio: ratio }} />
        </figure>
      }
    >
      <LiveDemo {...props} />
    </Loaded>
  );
}

/** A quiet, slowly living picture of the field for the waiting screen (no players to control). */
export function OrchardPicture(props: OrchardPictureProps) {
  const ready = useLoaded();
  if (ready) return <ready.OrchardPicture {...props} />;
  const ratio = aspect(props.map, props.settings.sizes.playerRadius, NO_MARGINS);
  return (
    <Loaded fallback={<div className="rc-picture rc-placeholder" style={{ aspectRatio: ratio }} />}>
      <LiveOrchardPicture {...props} />
    </Loaded>
  );
}

/** The field as a researcher watching a live game sees it (admin pages). */
export function SpectatorField(props: SpectatorFieldProps) {
  const ready = useLoaded();
  if (ready) return <ready.SpectatorField {...props} />;
  const ratio = aspect(props.map, props.settings.sizes.playerRadius, FIELD_MARGINS);
  return (
    <Loaded
      fallback={
        <div className="rc-spectator">
          <div className="rc-spectator-field rc-placeholder" style={{ aspectRatio: ratio }} />
        </div>
      }
    >
      <LiveSpectatorField {...props} />
    </Loaded>
  );
}

/** Player colours by seat, for anything outside the canvas that names players (admin lists). */
export { playerColour, PLAYER_COLOURS } from './palette.js';

// ---------------------------------------------------------------- inside

function aspect(map: Pick<MapDef, 'cells' | 'bounds'>, playerRadius: number, margins: ViewMargins): string {
  const view = viewRect(map, playerRadius, margins);
  return `${width(view)} / ${height(view)}`;
}

function Opening({ words }: { words: string }) {
  return (
    <LiveText as="div" className="rc-opening">
      {words}
    </LiveText>
  );
}

/**
 * Waits for the chunk behind `fallback`; if it cannot be loaded, says so with a way to reload.
 * `whole`: the field is the whole screen (the game, the practice round), so Reload is its main
 * button; elsewhere the page has its own, and Reload is outlined.
 */
function Loaded({ fallback, whole = false, children }: { fallback: ReactNode; whole?: boolean; children: ReactNode }) {
  return (
    <NotLoaded primary={whole}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </NotLoaded>
  );
}

class NotLoaded extends Component<{ primary: boolean; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? <NotLoadedMessage primary={this.props.primary} /> : this.props.children;
  }
}
