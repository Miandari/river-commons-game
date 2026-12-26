// A whole game played in the browser by the engine, with the same field, keys and HUD as the live
// game: the practice round, and the dev harness's local game.
import { buildLayout, createGame, eventsVisibleTo, type MapDef, type SeatSpec, type Settings } from '@river/engine';
import type { PracticeSummary } from '@river/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FieldCanvas } from '../field/FieldCanvas.js';
import type { FieldStage } from '../field/pixi/stage.js';
import { sound } from '../sound/index.js';
import { useScreenTitle } from '../ui/Page.js';
import { useAttention } from './attention.js';
import { HudBar } from './hud/HudBar.js';
import { Break, breakWords, Countdown, FocusVeil, LiveLine, PlayNotice, playNoticeLive, Result } from './hud/Overlays.js';
import { punishNotice, usePunishNotices } from './hud/punish.js';
import { HudStore, useHud } from './hud/store.js';
import { listenToKeys } from './input.js';
import { LocalGame } from './local-game.js';
import { useGameSounds } from './sounds.js';
import './game.css';

export interface LocalPlayProps {
  settings: Settings;
  map: MapDef;
  seats: SeatSpec[];
  audio: boolean;
  /** The screen's heading (read when it starts, visually hidden) and the tab's title. */
  title: string;
  /** Title of the result card. */
  resultTitle: string;
  /** The label of the button that ends the game early, or null for none. */
  endLabel: string | null;
  footer?: ReactNode;
  seed?: number;
  /** Called once, when the participant presses Continue on the result. */
  onDone(summary: PracticeSummary): void;
  onStage?(stage: FieldStage | null): void;
  /** The quiet line while no orange can grow (GameScreenProps.growthNote): the play site only. */
  growthNote?: boolean;
  /** The play site's labels on the field (GameScreenProps.playLabels). */
  playLabels?: boolean;
}

/** A seed for a game played only in this browser. */
export function browserSeed(): number {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0]! >>> 1;
}

export function LocalPlayView({ settings, map, seats, audio, title, resultTitle, endLabel, footer, seed, onDone, onStage, growthNote = false, playLabels = false }: LocalPlayProps) {
  const [game, setGame] = useState<{ local: LocalGame; hud: HudStore } | null>(null);
  const [ended, setEnded] = useState<{ early: boolean } | null>(null);
  const attention = useAttention();
  const model = useHud(game?.hud ?? null);
  const notices = usePunishNotices(model?.frozenSeconds ?? 0);
  const tell = useRef(notices.tell);
  tell.current = notices.tell;
  const sent = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const you = seats.find((s) => !s.bot)?.seat ?? 1;
  useGameSounds(model);
  useScreenTitle(title);

  // Focus starts at the top of the new screen (the button that started it has just gone).
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    sound.configure({ enabled: audio });
  }, [audio]);

  useEffect(() => {
    const hud = new HudStore(settings, growthNote ? { growth: buildLayout(map, settings) } : {});
    const local = new LocalGame({
      create: () => createGame(settings, map, seats, seed ?? browserSeed(), { gameId: 'local' }),
      you,
      onStep: (state, events) => {
        for (const e of events) {
          if (e.seat !== you) continue;
          if (e.event === 'eat') sound.play('eat');
          else if (e.event === 'clean') sound.play('clean');
        }
        // A key press that reached someone, told as the server would tell it (punishment.reveal).
        const letterOf = (seat: number) => state.players.find((p) => p.seat === seat)?.letter ?? String.fromCharCode(64 + seat);
        for (const e of eventsVisibleTo(state, events, you)) {
          const notice = punishNotice(e, you, settings, letterOf);
          if (notice) tell.current(notice);
        }
      },
    });
    const stop = local.subscribe(() => {
      hud.update(local.view, local.own);
      if (local.state.phase === 'ended') setEnded((before) => before ?? { early: false });
    });
    hud.update(local.view, local.own);
    setGame({ local, hud });
    setEnded(null);
    sent.current = false;
    return () => {
      stop();
      local.stop();
      setGame(null);
    };
  }, [settings, map, seats, seed, you, growthNote]);

  const onField = model?.phase === 'countdown' || model?.phase === 'playing';
  const away = attention.hidden || attention.blurred;
  const live = useRef(false);
  live.current = Boolean(game) && onField && !ended && !away;

  useEffect(() => {
    if (!game) return;
    const p = settings.punishment;
    return listenToKeys(window, {
      punishKey: p.enabled ? p.key : null,
      live: () => live.current,
      onAction: (action) => {
        game.local.press(action);
        sound.unlock();
      },
    });
  }, [game, settings]);

  const endEarly = () => {
    if (!game || ended) return;
    game.local.stop();
    setEnded({ early: true });
  };

  const finish = () => {
    if (!game || sent.current) return;
    sent.current = true;
    onDone(summaryOf(game.local, ended?.early ?? false));
  };

  const shown = overlay();
  return (
    <main className="rc-game">
      <h1 ref={heading} tabIndex={-1} className="rc-sr">
        {title}
      </h1>
      <HudBar model={model} settings={settings} seat={you} pointsChange={notices.pointsChange}>
        {endLabel && !ended && (
          <button type="button" className="rc-button" onClick={endEarly} onMouseUp={(e) => e.currentTarget.blur()}>
            {endLabel}
          </button>
        )}
      </HudBar>
      <div className="rc-stage">
        {/* A game in the browser waits while the window is away: nobody else is playing. */}
        <FieldCanvas map={map} settings={settings} source={game?.local ?? null} playing={!away || Boolean(ended)} align="top" playLabels={playLabels} {...(onStage ? { onStage } : {})}>
          {shown.node}
        </FieldCanvas>
      </div>
      {footer && <p className="rc-footer">{footer}</p>}
      <LiveLine words={shown.words} />
    </main>
  );

  /** What is laid over the field, and what the screen's live region says about it. */
  function overlay(): { node: ReactNode; words: string | null } {
    if (ended) {
      return {
        node: (
          <Result
            model={model}
            settings={settings}
            reason={ended.early ? null : (game?.local.state.endReason ?? null)}
            title={resultTitle}
            seat={you}
            onContinue={finish}
          />
        ),
        words: null,
      };
    }
    if (!model) return { node: null, words: null };
    if (model.phase === 'break') return { node: <Break model={model} />, words: breakWords(model) };
    if (onField && away) return { node: <FocusVeil onClick={() => window.focus()} />, words: null };
    if (model.phase === 'countdown' && model.secondsLeft !== null) return { node: <Countdown seconds={model.secondsLeft} />, words: null };
    return { node: <PlayNotice model={model} settings={settings} notice={notices.notice} />, words: playNoticeLive(model, settings, notices.notice) };
  }
}

function summaryOf(local: LocalGame, endedEarly: boolean): PracticeSummary {
  const state = local.state;
  const me = state.players.find((p) => !p.isBot) ?? state.players[0]!;
  const round = me.rounds[me.rounds.length - 1];
  const played = Math.max(0, state.tick - state.timing.countdown);
  return {
    secondsPlayed: Math.round((played / state.timing.second) * 10) / 10,
    score: me.score,
    eaten: round?.eaten ?? 0,
    cleaned: round?.cleaned ?? 0,
    out: !me.alive,
    presses: local.presses,
    endedEarly,
  };
}
