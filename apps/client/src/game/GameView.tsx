// The live game screen for one seat, given a way to join its room. GameScreen joins the real
// Colyseus room; the dev harness passes a simulated one, so both run exactly this code.
import { buildLayout, type MapDef, type Settings } from '@river/engine';
import type { GameEnd, GameNotice, GameOut } from '@river/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FieldCanvas } from '../field/FieldCanvas.js';
import type { FieldStage } from '../field/pixi/stage.js';
import { sound } from '../sound/index.js';
import { useScreenTitle } from '../ui/Page.js';
import { useAttention } from './attention.js';
import { GameConnection, type ConnectionStatus } from './connection.js';
import { HudBar } from './hud/HudBar.js';
import { Banner, Break, breakWords, Card, Countdown, FocusVeil, LiveLine, outWords, PlayNotice, playNoticeLive, Result } from './hud/Overlays.js';
import { punishNotice, usePunishNotices } from './hud/punish.js';
import { HudStore, useHud } from './hud/store.js';
import { listenToKeys } from './input.js';
import { NetGame } from './net-game.js';
import type { RoomLike } from './room.js';
import { playOwnEffect, useGameSounds } from './sounds.js';
import './game.css';

export interface GameViewProps {
  settings: Settings;
  map: MapDef;
  audio: boolean;
  seat: number;
  /** Joins (or joins again) the game room. Keep it the same function between renders. */
  join(): Promise<RoomLike>;
  /** Called once, on the first Continue. A promise: Continue waits until it settles. */
  onEnd(end: GameEnd | GameOut): void | Promise<void>;
  onNotice(notice: GameNotice): void;
  /** The server refused this tab's join (an old tab, or the session moved on): called at once, with nothing shown. */
  onRefused(): void;
  /**
   * Asks where the session is now; the flow goes there if it has left this game, and leaves this
   * screen as it is otherwise. Called when the room is gone, and then every few seconds while this
   * screen is still shown (the results are being saved); also every few seconds once the field has
   * said the game is over and no end has come for a while. Without it, a gone room says at once
   * that the game has ended, with Continue.
   */
  checkSession?(): Promise<void>;
  /** The words on the result card's button (default Continue). */
  continueLabel?: string;
  /** People's names by seat, for the HUD's list of others and the result card. */
  names?: Readonly<Record<number, string>>;
  /** The HUD's "Leave the game": the connection closes first, then this is called. */
  leave?(): void;
  /** The words of a button on the out-of-health line that does what `leave` does ("See the results now"). Needs `leave`. */
  outLeave?: string;
  /** Say over the field while no orange can grow because of the trash in the river. */
  growthNote?: boolean;
  /** The play site's labels on the field (GameScreenProps.playLabels). */
  playLabels?: boolean;
  /** A line shown with the countdown ("You play as B this game."). */
  startNote?: string;
  onStage?(stage: FieldStage | null): void;
  /** Called with the game's NetGame once it exists and with null when it goes (the dev harness reads its stats). */
  onGame?(game: NetGame | null): void;
}

interface Runtime {
  game: NetGame;
  connection: GameConnection;
  hud: HudStore;
}

/** Connection trouble shorter than this is not worth a message. */
const QUIET_MS = 600;
/** What GameScreen passes on when the room is gone and no end message came (the flow asks the session what is next). */
const UNREACHABLE_END: GameEnd = { reason: 'time', next: 'post' };
/** The field says the game is over: its end message usually comes with it, and is waited for this long before the session is asked. */
export const END_WAIT_MS = 5000;
/** How often the session is asked while the results are being saved. */
export const SAVING_CHECK_MS = 3000;
const SAVING = 'Saving the results. This can take a moment.';

/** The screen's heading (read when the game starts) and the tab's title. */
export const GAME_TITLE = 'The game';

export function GameView({ settings, map, audio, seat, join, onEnd, onNotice, onRefused, checkSession, continueLabel, names, leave, outLeave, growthNote = false, playLabels = false, startNote, onStage, onGame }: GameViewProps) {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('joining');
  const [troubleShown, setTroubleShown] = useState(false);
  const [end, setEnd] = useState<GameEnd | null>(null);
  /** Out of health in a condition where that means going on now (starvation.whenOut: leave). */
  const [out, setOut] = useState<GameOut | null>(null);
  const [restarting, setRestarting] = useState(false);
  /** Continue was pressed: what comes next is on its way, and further presses do nothing. */
  const [leaving, setLeaving] = useState(false);
  /** The room is gone and the session has been asked where it is (or there was no one to ask). */
  const [goneChecked, setGoneChecked] = useState(false);
  const attention = useAttention();
  const model = useHud(runtime?.hud ?? null);
  const notices = usePunishNotices(model?.frozenSeconds ?? 0);
  const handlers = useRef({ onEnd, onNotice, onRefused, checkSession, onGame, tell: notices.tell });
  handlers.current = { onEnd, onNotice, onRefused, checkSession, onGame, tell: notices.tell };
  const leavingRef = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useGameSounds(model);
  useScreenTitle(GAME_TITLE);

  // Focus starts at the top of the new screen (the ready check's Start has just gone).
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    sound.configure({ enabled: audio });
  }, [audio]);

  useEffect(() => {
    // Only this run's connection may change the screen. Closing it (when the screen goes, or when
    // StrictMode runs the effect twice in dev) says 'closed', which must not reach the next one.
    let current = true;
    const game = new NetGame({ settings, map, seat });
    const hud = new HudStore(settings, growthNote ? { growth: buildLayout(map, settings) } : {});
    const stopHud = game.subscribe(() => hud.update(game.latest, game.privateView));
    const connection = new GameConnection(join, game, {
      onStatus: (next) => {
        if (!current) return;
        setStatus(next);
        if (next === 'live') setRestarting(false);
        if (next === 'refused') handlers.current.onRefused();
      },
      onEnd: (result) => current && setEnd(result),
      onOut: (result) => current && setOut(result),
      onNotice: (notice) => {
        if (!current) return;
        if (notice.kind === 'server_restarting') setRestarting(true);
        else handlers.current.onNotice(notice);
      },
      onFx: (events) => {
        if (!current) return;
        const letterOf = (other: number) => game.latest?.players.find((p) => p.seat === other)?.letter ?? String.fromCharCode(64 + other);
        for (const e of events) {
          playOwnEffect(e, seat);
          const notice = punishNotice(e, seat, settings, letterOf);
          if (notice) handlers.current.tell(notice);
        }
      },
    });
    setStatus(connection.current);
    setEnd(null);
    setOut(null);
    setRestarting(false);
    setRuntime({ game, connection, hud });
    handlers.current.onGame?.(game);
    connection.start();
    return () => {
      current = false;
      stopHud();
      connection.close();
      setRuntime(null);
      handlers.current.onGame?.(null);
    };
  }, [settings, map, seat, join, growthNote]);

  // The room is gone: the session says where things stand, and its screen says what happened.
  useEffect(() => {
    if (status !== 'gone') return;
    let shown = true;
    const ask = handlers.current.checkSession;
    if (!ask) {
      setGoneChecked(true);
      return;
    }
    const done = () => {
      if (shown) setGoneChecked(true);
    };
    ask().then(done, done);
    return () => {
      shown = false;
    };
  }, [status]);

  // The field says the game is over and no end has come: the results may still be being saved.
  const endOverdue = useAfter(model?.phase === 'ended' && !end && !out, END_WAIT_MS);
  // Asked again every few seconds while saving goes on (the room gone and the session still at the
  // game, or no end), so the screen follows the session on as soon as it moves.
  const saving = !end && !out && ((status === 'gone' && goneChecked) || endOverdue);
  useEffect(() => {
    const ask = handlers.current.checkSession;
    if (!saving || !ask) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const again = () => {
        if (!stopped) timer = setTimeout(check, SAVING_CHECK_MS);
      };
      ask().then(again, again);
    };
    // A gone room has just been asked about; an overdue end is asked about now.
    if (status === 'gone') timer = setTimeout(check, SAVING_CHECK_MS);
    else check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [saving, status]);

  // Connection messages wait a moment, so a quick reconnection passes unnoticed.
  useEffect(() => {
    if (status !== 'joining' && status !== 'reconnecting') {
      setTroubleShown(false);
      return;
    }
    const timer = setTimeout(() => setTroubleShown(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [status]);

  const onField = model?.phase === 'countdown' || model?.phase === 'playing';
  const away = attention.hidden || attention.blurred;
  const live = useRef(false);
  live.current = Boolean(runtime) && onField && !end && !out && !away;

  useEffect(() => {
    if (!runtime) return;
    return listenToKeys(window, {
      punishKey: settings.punishment.enabled ? settings.punishment.key : null,
      live: () => live.current,
      onAction: (action) => {
        runtime.connection.press(action);
        sound.unlock();
      },
    });
  }, [runtime, settings]);

  // Which of the two it is goes with it: a hidden tab, or only a window that lost focus.
  const awayReason = attention.hidden ? 'hidden' : attention.blurred ? 'blur' : null;
  useEffect(() => {
    runtime?.connection.setHidden(awayReason !== null, awayReason);
  }, [runtime, awayReason]);

  /** The first Continue goes on; until what comes next has come, the button waits and more presses do nothing. */
  const finish = (result: GameEnd | GameOut) => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    runtime?.connection.close();
    const next = handlers.current.onEnd(result);
    // Still here once it has settled (the session did not move on): Continue may be pressed again.
    if (next) {
      const again = () => {
        leavingRef.current = false;
        setLeaving(false);
      };
      next.then(again, again);
    }
  };

  /** "Leave the game": nothing more goes to the room, then the page goes on without it. */
  const leaveNow = () => {
    if (leavingRef.current || !leave) return;
    leavingRef.current = true;
    setLeaving(true);
    runtime?.connection.close();
    leave();
  };

  const shown = overlay();
  return (
    <main className="rc-game">
      <h1 ref={heading} tabIndex={-1} className="rc-sr">
        {GAME_TITLE}
      </h1>
      <HudBar model={model} settings={settings} seat={seat} pointsChange={notices.pointsChange} {...(names ? { names } : {})}>
        {leave && !end && !out && (
          <button type="button" className="rc-text-button" onClick={leaveNow} disabled={leaving} onMouseUp={(e) => e.currentTarget.blur()}>
            Leave the game
          </button>
        )}
      </HudBar>
      <div className="rc-stage">
        <FieldCanvas map={map} settings={settings} source={runtime?.game ?? null} align="top" playLabels={playLabels} {...(onStage ? { onStage } : {})}>
          {shown.node}
        </FieldCanvas>
      </div>
      <LiveLine words={shown.words} />
    </main>
  );

  /** What is laid over the field, and what the screen's live region says about it. */
  function overlay(): { node: ReactNode; words: string | null } {
    const show = (node: ReactNode, words: string | null = null) => ({ node, words });
    const card = { model, settings, seat, busy: leaving, ...(continueLabel ? { continueLabel } : {}), ...(names ? { names } : {}) };
    if (end) return show(<Result {...card} reason={end.reason} onContinue={() => finish(end)} />);
    if (out) return show(<Result {...card} reason={null} title="You ran out of health" onContinue={() => finish(out)} />);
    // The flow is already asking the session where it is; the screen it lands on says what happened.
    if (status === 'refused') return show(null);
    if (status === 'gone') {
      // Said only if the session's answer left this screen here; until then the card the field
      // showed stays, so nothing flashes.
      if (!goneChecked) {
        return model?.phase === 'ended'
          ? show(
              <Card title="The game is over">
                <p>Saving the results.</p>
              </Card>,
              'The game is over. Saving the results.',
            )
          : show(null);
      }
      // The session is still at the game: its results are being saved, and the screen moves on by itself.
      if (handlers.current.checkSession) {
        return show(
          <Card title="The game has ended">
            <p>{SAVING}</p>
          </Card>,
          `The game has ended. ${SAVING}`,
        );
      }
      return show(
        <Card title="The game has ended">
          <button type="button" className="rc-button rc-button-filled" onClick={() => finish(UNREACHABLE_END)} disabled={leaving} aria-busy={leaving || undefined} autoFocus>
            Continue
          </button>
        </Card>,
      );
    }
    if (status === 'lost') {
      return show(
        <Card title="The connection was lost">
          <p>We tried to reconnect for two minutes. Please check your internet connection.</p>
          <button type="button" className="rc-button rc-button-filled" onClick={() => runtime?.connection.retryNow()}>
            Try again
          </button>
        </Card>,
        'The connection was lost. We tried to reconnect for two minutes. Please check your internet connection.',
      );
    }
    if (troubleShown && status === 'joining') return show(<Card title="Joining the game" />, 'Joining the game.');
    if (troubleShown && status === 'reconnecting') {
      return show(
        <Card title="Reconnecting">
          <p>The connection dropped. Your place in the game is kept while we reconnect.</p>
        </Card>,
        'Reconnecting. The connection dropped. Your place in the game is kept while we reconnect.',
      );
    }
    if (!model) return show(null);
    if (model.phase === 'ended') {
      const words = endOverdue ? SAVING : 'Saving the results.';
      return show(
        <Card title="The game is over">
          <p>{words}</p>
        </Card>,
        `The game is over. ${words}`,
      );
    }
    if (model.phase === 'break') return show(<Break model={model} />, breakWords(model));
    if (onField && away) return show(<FocusVeil onClick={() => window.focus()} />);
    if (model.phase === 'countdown' && model.secondsLeft !== null) return show(<Countdown seconds={model.secondsLeft} {...(startNote ? { note: startNote } : {})} />, startNote ?? null);
    if (restarting) return show(<Banner>The server is restarting. The game goes on in a moment.</Banner>, 'The server is restarting. The game goes on in a moment.');
    // Out early with a way on (the play site, alone with computer players): the results now, rather than watching.
    if (model.you?.out && outLeave && leave) {
      const words = outWords(model, settings);
      return show(
        <Banner>
          {words}{' '}
          <button type="button" className="rc-text-button rc-banner-action" onClick={leaveNow} disabled={leaving} onMouseUp={(e) => e.currentTarget.blur()}>
            {outLeave}
          </button>
        </Banner>,
        words,
      );
    }
    return show(<PlayNotice model={model} settings={settings} notice={notices.notice} />, playNoticeLive(model, settings, notices.notice));
  }
}

/** True once `on` has held for `ms`, false as soon as it does not. */
function useAfter(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!on) return;
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && late;
}
