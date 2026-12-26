// Picks the play site's screen from the controller's state: the place the server gave and the
// view the person opened within it.
import type { GameNotice } from '@river/shared';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { GameScreen, prefetchField, PracticeScreen } from '../field/index.js';
import { sound } from '../sound/index.js';
import { afterFonts } from '../ui/fonts.js';
import { SiteTitleContext, useSiteTitle } from '../ui/Page.js';
import { FlowStatusContext, type FlowStatus } from '../ui/status.js';
import type { GamePlace, PlayController, PlayState, PlayView, Place } from './controller.js';
import { Busy, Landing, Ready } from './screens/Home.js';
import { HowToPlay } from './screens/HowToPlay.js';
import { Create, JoinPage } from './screens/Friends.js';
import { Lobby } from './screens/Lobby.js';
import { FriendsResult, SoloResult } from './screens/Results.js';
import { Closed, Narrow, Opening, OtherTab, Phone, PlayError } from './screens/Status.js';
import { ruleOf } from './words.js';

/** The tab's title while a game with friends starts, so a person in another tab sees it. */
export function startingTitle(site: string): string {
  return `Your game is starting: ${site}`;
}
/** It goes back to the game's own title once the countdown is over. */
const STARTING_TITLE_MS = 6000;
/** The game screen's own title (GameView's GAME_TITLE, not imported: it is in the field's chunk). */
const GAME_SCREEN_TITLE = 'The game';

/**
 * The site's name before the visit answer has brought the play file's: the page's own title, which
 * the server wrote from the same file (apps/server/src/http/play-page.ts).
 */
const SERVED_TITLE = typeof document === 'undefined' ? '' : document.title;

export function PlayFlow({ controller }: { controller: PlayController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const site = state.config?.name ?? SERVED_TITLE;
  const status = useMemo<FlowStatus>(() => ({ reconnecting: state.reconnecting, notice: state.notice, retryNow: controller.retryNow }), [state.reconnecting, state.notice, controller]);
  const audio = state.config?.audio.enabled;

  useEffect(() => {
    if (audio !== undefined) sound.configure({ enabled: audio });
  }, [audio]);

  // PixiJS and the game load once the first screen's fonts are in: the first page shows the
  // orchard, and every way of playing ends in the field.
  useEffect(() => {
    void afterFonts().then(prefetchField);
  }, []);

  return (
    <SiteTitleContext.Provider value={site}>
      <FlowStatusContext.Provider value={status}>
        <ScreenFor state={state} controller={controller} />
      </FlowStatusContext.Provider>
    </SiteTitleContext.Provider>
  );
}

function ScreenFor({ state, controller }: { state: PlayState; controller: PlayController }) {
  const { screen } = state;
  switch (screen.name) {
    case 'opening':
      return <Opening />;
    case 'phone':
      return <Phone config={state.config} code={screen.code} />;
    case 'closed':
      return <Closed why={screen.why} still={screen.still ?? false} onCheck={() => void controller.checkClosed()} onTryAgain={() => void controller.checkClosed(true)} />;
    case 'other_tab':
      return <OtherTab has={screen.has} onPlayHere={() => void controller.takeOver()} />;
    case 'error':
      return <PlayError title={screen.title} lines={screen.lines} onRetry={() => void controller.start()} />;
    case 'place':
      return <PlaceScreen key={placeKey(screen.place)} place={screen.place} view={screen.view} state={state} controller={controller} />;
  }
}

function placeKey(place: Place): string {
  if (place.at === 'lobby') return `lobby-${place.code}`;
  if (place.at === 'game') return `game-${place.game.roomId}`;
  if (place.at === 'result') return `result-${place.result.gameId}`;
  return place.at;
}

function PlaceScreen({ place, view, state, controller }: { place: Place; view: PlayView; state: PlayState; controller: PlayController }) {
  const config = state.config!;
  if (place.at === 'game') return <PlayGame place={place} state={state} controller={controller} />;

  switch (view.name) {
    case 'narrow':
      return <Narrow problems={controller.narrowProblems()} onResize={controller.recheckWidth} onBack={() => controller.show(view.back)} />;
    case 'busy':
      return <Busy why={view.why} state={state} controller={controller} />;
    case 'join':
      return <JoinPage code={view.code} place={place} state={state} controller={controller} />;
    case 'create':
      return <Create state={state} controller={controller} />;
    case 'ready':
      return <Ready state={state} controller={controller} />;
    case 'pages': {
      if (place.at === 'lobby') {
        const options = state.lobby?.view?.options;
        if (!options) break;
        return (
          <HowToPlay
            key={`lobby-${options.rules}-${options.size}-${options.fill !== null}`}
            config={config}
            rules={options.rules}
            mode="friends"
            size={options.size}
            fill={options.fill !== null}
            onDone={() => {
              controller.markRead(options.rules);
              controller.show({ name: 'main' });
            }}
          />
        );
      }
      const rules = state.choice.rules;
      return (
        <HowToPlay
          key={`solo-${rules}`}
          config={config}
          rules={rules}
          mode="solo"
          size={ruleOf(config, rules).seats}
          onDone={() => {
            controller.markRead(rules);
            controller.show({ name: 'ready' });
          }}
          onLeave={() => controller.show(view.from === 'ready' ? { name: 'ready' } : { name: 'main' })}
        />
      );
    }
    case 'practice': {
      const rules = place.at === 'lobby' ? state.lobby?.view?.options.rules : state.choice.rules;
      if (!rules) break;
      const back: PlayView = place.at === 'lobby' ? { name: 'main' } : { name: 'ready' };
      return <PlayPractice rules={rules} state={state} onDone={() => controller.show(back)} />;
    }
    case 'last': {
      const lobby = state.lobby;
      const result = [lobby?.result, lobby?.view?.last].find((r) => r?.gameId === view.gameId) ?? null;
      return <FriendsResult result={result} state={state} controller={controller} />;
    }
    case 'main':
      break;
  }

  switch (place.at) {
    case 'home':
      return <Landing place={place} state={state} controller={controller} />;
    case 'result':
      return <SoloResult result={place.result} state={state} controller={controller} />;
    case 'lobby':
      return state.lobby ? <Lobby state={state} lobby={state.lobby} controller={controller} /> : <Opening />;
  }
}

/**
 * The practice round under the chosen rules, alone, in the browser. Nothing goes to the server.
 * With nobody else taking trash out, the oranges soon stop growing, and the line over the field
 * says so as in a game: practice is where a newcomer first sees it.
 */
function PlayPractice({ rules, state, onDone }: { rules: string; state: PlayState; onDone(): void }) {
  const config = state.config!;
  const rule = ruleOf(config, rules);
  const practice = useMemo(() => ({ condition: rule.condition, audio: config.audio, practice: rule.practice }), [rule, config.audio]);
  return <PracticeScreen config={practice} onDone={onDone} growthNote playLabels />;
}

function PlayGame({ place, state, controller }: { place: GamePlace; state: PlayState; controller: PlayController }) {
  const config = state.config!;
  const rule = ruleOf(config, place.rules);
  const gameId = place.game.gameId;
  const gameConfig = useMemo(() => ({ condition: rule.condition, audio: config.audio }), [rule, config.audio]);
  const auth = useMemo(() => ({ token: place.token, tab: controller.tab }), [place.token, controller.tab]);
  const names = useMemo(() => Object.fromEntries(place.players.filter((p) => p.name).map((p) => [p.seat, p.name!])) as Record<number, string>, [place.players]);
  // Decided when the screen appears: the lobby has just started this game (not a refresh into it).
  const starting = useRef(state.starting === gameId);
  const site = useSiteTitle();

  // A game with friends has just started: the chime, and a tab title that says so for a while.
  useEffect(() => {
    if (!starting.current) return;
    starting.current = false;
    sound.play('ready', { lateMs: STARTING_TITLE_MS });
    const title = startingTitle(site);
    document.title = title;
    controller.startingSaid();
    const timer = setTimeout(() => {
      if (document.title === title) document.title = `${GAME_SCREEN_TITLE}: ${site}`;
    }, STARTING_TITLE_MS);
    return () => clearTimeout(timer);
  }, [controller, site]);

  const check = () => controller.checkGame(gameId);
  return (
    <GameScreen
      config={gameConfig}
      ticket={place.game}
      auth={auth}
      continueLabel={place.mode === 'solo' ? 'See what each player did' : 'See the results'}
      names={names}
      leave={() => void controller.leaveGame()}
      // Alone with computer players, someone who ran out early need not watch the rest.
      {...(place.mode === 'solo' ? { outLeave: 'See the results now' } : {})}
      growthNote
      playLabels
      {...(place.seatNote ? { startNote: place.seatNote } : {})}
      onEnd={() => controller.gameOver(gameId)}
      onNotice={(notice: GameNotice) => (notice.kind === 'taken_over' ? controller.showOtherTab() : void check())}
      onRefused={() => void check()}
      checkSession={check}
    />
  );
}
