// A small looping scene for an instruction page, played by the engine on the scene's own map, with
// the keys being pressed shown as key caps that light up, words that say what it shows, and a
// button that pauses it (it moves by itself for as long as the page is open). In the scene of the
// punish key, a faint circle shows how far it reaches and, when it changes points, both players'
// points are shown under it with what the press took.
import { parseMap, type Direction, type GameState } from '@river/engine';
import { createDemoGame, demoInputs, demoSettings, type DemoScene, type DemoShows } from '@river/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { HealthBar } from '../game/hud/HealthBar.js';
import { POINTS_CHANGE_MS } from '../game/hud/punish.js';
import '../game/hud/points.css';
import { Button } from '../ui/Button.js';
import { PlayerDot } from '../ui/PlayerDot.js';
import { LOW_HEALTH } from '../game/hud/model.js';
import { keyLabel } from '../game/input.js';
import { LocalGame } from '../game/local-game.js';
import type { DemoProps } from './index.js';
import { FieldCanvas } from './FieldCanvas.js';
import { height, FIELD_MARGINS, width } from './geometry.js';
import { FieldStage } from './pixi/stage.js';
import './field.css';

type Key = Direction | 'punish';

/** How long a key cap stays lit after its press. */
const LIT_MS = 420;

/** What each scene shows, for those who cannot see it (and as its text alternative). */
export function demoDescription(shows: DemoShows, key: string | null, points: { lost: number; cost: number } | null = null): string {
  switch (shows) {
    case 'turns':
      return 'An example: your character changes direction each time an arrow key is pressed.';
    case 'eat':
      return 'An example: your character walks into an orange and eats it.';
    case 'clean':
      return 'An example: your character walks into a piece of trash in the river and removes it.';
    case 'growth_stops':
      return 'An example: new oranges grow in the orchard, and stop growing as trash builds up in the river.';
    case 'blocked':
      return 'An example: a player who walks into another stops, and goes on once the way is clear.';
    case 'passes':
      return 'An example: one player walks through another.';
    case 'refill':
      return 'An example: your health goes down as time passes, and eating an orange raises it.';
    case 'out':
      return 'An example: a player whose health reaches 0 leaves the field, and the other plays on.';
    case 'punish': {
      const pressed = `An example: a player presses ${key ?? 'the key'} next to another player, and it reaches that player`;
      if (!points) return `${pressed}.`;
      const lost = points.lost > 0 ? `, who loses ${points.lost} ${points.lost === 1 ? 'point' : 'points'}` : '';
      const cost = points.cost > 0 ? `${lost ? ' and' : ','} the one who pressed loses ${points.cost}` : '';
      return `${pressed}${lost}${cost}.`;
    }
  }
}

export function Demo({ scene, settings, playing = true, playLabels = false }: DemoProps) {
  const [paused, setPaused] = useState(false);
  const map = useMemo(() => parseMap(scene.map), [scene]);
  const rules = useMemo(() => demoSettings(scene, settings), [scene, settings]);
  const seat = shownSeat(scene);
  const [pressed, setPressed] = useState<{ key: Key; n: number } | null>(null);
  const [health, setHealth] = useState<number | null>(null);
  const count = useRef(0);
  const showsHealth = rules.starvation.enabled && scene.you !== null;
  const punish = rules.punishment;
  // The punish key's scene: who presses, and whether it changes points (then they are shown).
  const presser = scene.shows === 'punish' ? (scene.timeline.find((p) => p.key === 'punish')?.seat ?? null) : null;
  const showsPoints = presser !== null && (punish.effect.points > 0 || punish.cost.points > 0);
  const [scores, setScores] = useState<Score[] | null>(null);
  const [changes, setChanges] = useState<Change[]>([]);
  const shownScores = useRef('');
  const game = useMemo(
    () =>
      new LocalGame({
        create: () => createDemoGame(scene, settings),
        you: scene.you,
        loopTicks: scene.loopTicks,
        ...(presser !== null ? { reach: { seat: presser, radius: punish.range } } : {}),
        onStep: (state, events) => {
          if (showsPoints) {
            // Only when a score changes, not 30 times a second.
            const now = scoresOf(state);
            const key = JSON.stringify(now);
            if (key !== shownScores.current) {
              shownScores.current = key;
              setScores(now);
            }
            for (const e of events) {
              if (e.event !== 'punish') continue;
              const target = Number(e.extra?.['target']);
              const made: Change[] = [];
              if (punish.effect.points > 0) made.push({ seat: target, amount: -punish.effect.points, id: ++count.current });
              if (punish.cost.points > 0 && e.seat !== null) made.push({ seat: e.seat, amount: -punish.cost.points, id: ++count.current });
              setChanges(made);
            }
          }
          if (!showsHealth) return;
          const me = state.players.find((p) => p.seat === scene.you);
          setHealth(me?.health ?? null);
        },
        scripted: (state) => {
          const inputs = demoInputs(scene, state.tick);
          for (const input of inputs) {
            if (input.seat !== seat) continue;
            if (input.kind === 'dir') setPressed({ key: input.dir, n: ++count.current });
            else if (input.kind === 'punish') setPressed({ key: 'punish', n: ++count.current });
          }
          return inputs;
        },
      }),
    [scene, settings, seat, showsHealth, showsPoints, presser, punish],
  );

  // A change floats for a moment, then goes.
  useEffect(() => {
    if (!changes.length) return;
    const timer = setTimeout(() => setChanges([]), POINTS_CHANGE_MS);
    return () => clearTimeout(timer);
  }, [changes]);
  const view = FieldStage.viewOf(map, rules.sizes.playerRadius, FIELD_MARGINS);
  const punishKey = scene.timeline.some((p) => p.key === 'punish') ? keyLabel(rules.punishment.key) : null;
  const described = demoDescription(scene.shows, punishKey, showsPoints ? { lost: punish.effect.points, cost: punish.cost.points } : null);

  return (
    <figure className="rc-demo">
      <div className="rc-demo-field" style={{ aspectRatio: `${width(view)} / ${height(view)}` }} role="img" aria-label={described}>
        <FieldCanvas map={map} settings={rules} source={game} playing={playing && !paused} playLabels={playLabels} />
      </div>
      <div className="rc-demo-below">
        {showsHealth && health !== null && (
          <HealthBar health={{ value: health, max: rules.starvation.maxHealth, low: health < LOW_HEALTH }} out={health <= 0} label="Health in this example" />
        )}
        {showsPoints && <DemoPoints scores={scores ?? scoresOf(game.state)} changes={changes} you={scene.you} />}
        {seat !== null && <KeyCaps pressed={pressed} punishKey={punishKey} />}
        <Button small className="rc-demo-pause" onClick={() => setPaused((p) => !p)}>
          {paused ? 'Play the example' : 'Pause the example'}
        </Button>
      </div>
    </figure>
  );
}

interface Score {
  seat: number;
  letter: string;
  score: number;
}

interface Change {
  seat: number;
  /** A negative number of points. */
  amount: number;
  id: number;
}

function scoresOf(state: GameState): Score[] {
  return state.players.map((p) => ({ seat: p.seat, letter: p.letter, score: p.score }));
}

/** Each player's points in the example, with what a press just took floating beside them. */
function DemoPoints({ scores, changes, you }: { scores: readonly Score[]; changes: readonly Change[]; you: number | null }) {
  return (
    <div className="rc-demo-points">
      <span className="rc-demo-points-label">Points in this example</span>
      <span className="rc-demo-points-list">
        {scores.map((p) => {
          const change = changes.find((c) => c.seat === p.seat);
          return (
            <span key={p.seat} className="rc-demo-score">
              <PlayerDot seat={p.seat} />
              <span className="rc-demo-letter">{p.letter}</span>
              {p.seat === you && <span>You</span>}
              <span className="rc-points rc-demo-number">
                {p.score}
                {change && (
                  <span key={change.id} className="rc-points-change" aria-hidden="true">
                    {`\u2212${Math.abs(change.amount)}`}
                  </span>
                )}
              </span>
            </span>
          );
        })}
      </span>
    </div>
  );
}

/** The seat whose keys are shown: You, or else the one who presses the punish key. */
function shownSeat(scene: DemoScene): number | null {
  if (scene.you !== null) return scene.you;
  return scene.timeline.find((p) => p.key === 'punish')?.seat ?? scene.timeline[0]?.seat ?? null;
}

function KeyCaps({ pressed, punishKey }: { pressed: { key: Key; n: number } | null; punishKey: string | null }) {
  const [lit, setLit] = useState<Key | null>(null);
  useEffect(() => {
    if (!pressed) return;
    setLit(pressed.key);
    const timer = setTimeout(() => setLit(null), LIT_MS);
    return () => clearTimeout(timer);
  }, [pressed]);
  const cap = (key: Key, label: string, name: string) => (
    <kbd className={`rc-keycap${lit === key ? ' rc-keycap-lit' : ''}`} aria-label={name} style={{ gridArea: key }}>
      {label}
    </kbd>
  );
  return (
    <div className="rc-demo-keys" aria-hidden="true">
      <div className="rc-arrows">
        {cap('up', '↑', 'Up')}
        {cap('left', '←', 'Left')}
        {cap('down', '↓', 'Down')}
        {cap('right', '→', 'Right')}
      </div>
      {punishKey && cap('punish', punishKey, punishKey)}
    </div>
  );
}
