# The rules engine (`@river/engine`)

A short guide for the server, browser and bot code. The rules follow `SPEC.md` sections 2 to 6.

- `@river/engine` (`src/index.ts`) is browser-safe: plain TypeScript, no I/O, no timers, no `Math.random`, no `Date`. A test checks this.
- `@river/engine/node` (`src/node.ts`) loads and validates the YAML files in `config/`, and gives the engine's code version. Node only.
- The game state is plain data. `structuredClone` or a JSON round trip gives a copy that plays on exactly like the original.

## Loading a condition

```ts
import { loadCondition, validateConfig, listConditions, engineVersion } from '@river/engine/node';

const { settings, map } = loadCondition('starvation-2024'); // map: open-field -> <config>/maps/open-field.yaml
const report = validateConfig();                             // { conditions, maps, problems: string[] }
```

Problems are one plain line each and name the file and the field, for example
`conditions/typo.yaml: trash.intervall: is not a known setting. Did you mean "interval"?`.
`loadCondition`, `loadMap` and `loadAllConditions` throw a `ConfigError` whose `problems` list them all; `validateConfig` never throws.
A condition file may leave out `id`; it is taken from the file name, and a different `id` is an error.

**The config directory.** Every loader takes the directory as its last argument. Left out, it is `defaultConfigDir()`: the `CONFIG_DIR` environment variable, or else, when the code runs from the source (tsx, Vitest), the repository's `config/`. A bundle started without `CONFIG_DIR` gets the problem `there is no config directory: set CONFIG_DIR ...` instead of a guessed folder. **The production server must set `CONFIG_DIR`** (an addition to the SPEC 9 environment list).

**The code version.** `engineVersion()` gives `{ version, sourceHash }` for the games table (SPEC 12). From the source it hashes `packages/engine/src`. A bundle has no source to hash, so the server's build must fix the value at build time:

```js
// apps/server/scripts/build.mjs, run with tsx so that it can import the engine source
import { build } from 'esbuild';
import { engineVersionDefine } from '@river/engine/node';
await build({
  entryPoints: ['src/index.ts'], outfile: 'dist/index.js', bundle: true, platform: 'node', format: 'esm',
  define: engineVersionDefine(),
  // yaml is CommonJS and requires node built-ins; an ESM bundle needs this (or packages: 'external').
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
```

A bundle built without it throws `The engine version is unknown ...` from `engineVersion()`, so a game is never saved with a wrong version. `test/node.test.ts` bundles `node.ts` with esbuild and checks both cases.

Without files: `expandSettings(partial)` validates and fills every default (throws `ValidationError`), `checkSettings(partial)` does the same without throwing, `parseMap(input)` / `checkMap(input)` do it for maps, and `checkReferences(settings, map)` checks that the pair fits: fixed starting points clear of walls and of each other, start regions with room for `group.size` players, known bot policies. `settingsHash(settings)` is a SHA-256 of canonical JSON, the same in Node and the browser. `withSetting(partial, 'trash.interval.min', 1)` applies one command-line override. `describeIssues(issues, schema, { noun })` is the formatter behind all these messages; `@river/shared` uses it for study files with `noun: 'field'`.

Settings are deep-frozen. One setting was added to SPEC 3: `bots.coordinate` (default `false`), see Bots. A rule with modes (`oranges.growth`, `starvation.onOrange`) may leave out `mode`: `{ maxTrash: 3 }` means the default mode, `limit`. A setting of another mode is named as such: `oranges.growth.zeroAtTrash: belongs to mode linear, but mode is limit`.

## Creating and stepping a game

```ts
import { createGame, step, botInputs, seatsFor } from '@river/engine';

const seats = seatsFor(settings, 4);            // seats 1..4; the condition's bots.seats become bots
const state = createGame(settings, map, seats, seed, { gameId: 'pilot-01-0007' });

// every tick, at tickRate:
const result = step(state, [...peopleInputs, ...botInputs(state)]);
result.events;     // rows for the events table
result.positions;  // rows for the positions table (10 a second)
```

- `seed` is a whole number. When `settings.seed` is `null`, pick a fresh one and save it.
- A `SeatSpec` is `{ seat, bot?: { policy, hungerBelow?, params? }, connected? }`. People start not connected; send a `join` when their client joins (it matters for `avatarWhileAway: hide` and for the `connected` column). Bots are always connected.
- `seatsFor(settings, n)` makes seats 1..n only. For `start_smaller` (keeping a bot on seat 4) or `fill_bots`, build the `SeatSpec` list yourself.
- `createGame` sets up round 1 at once (start positions, `initial` items), so the state can be drawn before the first step. Its events (`game_start`, item appearances) come out of the first `step`. It throws a plain error when the seats cannot be played: unknown policies, too few fixed starting points, or start regions without room for every seat.
- `step` mutates the state and returns what happened in that tick. After `game_end` it returns nothing and changes nothing. It does not throw in the middle of a game.
- `botInputs(state)` advances the bots' memory and random streams: call it exactly once per tick, right before `step`.
- `playToEnd(state, { inputs?, onStep? })` runs a whole game headlessly with the bots and returns `summarize(state)`. In a summary, a player's `score` is the score shown at the end (only the last round's without `rounds.carryScores`) and `total` is the sum of the round scores: **pay bonuses on `total`**.

### Ticks and time

`state.tick` counts ticks since the round was set up. The countdown ends at tick `timing.countdown`, then play lasts `timing.play` ticks. In events, `t = (tick - countdown) / tickRate`: negative in the countdown, `0` at `round_start`, `300` at a 5-minute `round_end`. `state.phase` is `countdown | playing | break | ended`, and `state.phaseEnd - state.tick` is what is left of the phase. Bot decisions come every `timing.decide` ticks (5 a second). Position samples come every `timing.sample` ticks counted from the end of the countdown, so they fall on t = 0, 0.1, 0.2... whatever the countdown.

## Inputs

```ts
{ seat, kind: 'dir', dir: 'up' | 'down' | 'left' | 'right', seq }
{ seat, kind: 'punish', seq }
{ seat, kind: 'control', control: 'join' | 'leave' | 'disconnect' | 'reconnect' | 'tab_hidden' | 'tab_visible', extra? }
```

Inputs are applied in array order at the next tick. Every `dir` input is logged as `move` with `extra.queued` (true if the turn had to wait). A press from someone who cannot act right now (out, hidden while away, during a break) is still logged, with `extra.ignored` set to `out`, `away` or `break`. Punish presses outside play are dropped. Control inputs only change the connection state and are logged with the tick, with your `extra` (close code, reason). Inputs for unknown seats, and inputs no client can send (a `dir` that is not one of the four, a `seq` that is not a whole number, an unknown `control`), are dropped without a trace; the server should still check and rate-limit inputs before they get here. `player.lastSeq` is the highest applied `seq` and only goes up, so a fresh tab or a reconnect must start its `seq` above `privateView(...).lastSeq`.

While a person is not connected, `avatarWhileAway` applies: `stay` keeps the character on the field (it keeps moving, blocks, takes items and starves); `hide` takes it off the field (no blocking, no items, no health loss) until it is back. It comes back standing still (no direction, no queued turn), on its old spot or, if someone stands there now, on the nearest free spot. A person who joins late with `hide` comes onto the field the same way.

## Events and positions

Events have the SPEC 5 columns plus `seat` for convenience: `game_id, round, tick, t, player_id, seat, event, x, y, value, extra`. `player_id` is `<game_id>-p<seat>`, or `''` for item and game events. `x`, `y` are the player's position, or the item's for `*_appears`; `null` when there is no position. Values: direction for `move`, new health for `health`, target player id for `punish`, `time` or `all_out` for `round_end` and `game_end`, round number for `round_start`, `no_free_cell` or `growth_rule` for `spawn_skipped`. `extra` holds the seed, seat count and bot count (`game_start`), item ids and positions (`eat`, `clean`, `*_appears`), cost, effect and distance (`punish`), the reason (`punish_miss`: `no_target`, `cooldown`, `not_allowed`, `out`).

Every freeze ends with a `freeze_end` for the frozen player: when it runs out (`extra` null), when that player is out (`extra.reason: 'out'`, in the same tick as the `death`), or when the round ends first (`extra.reason: 'round_end'`, right after `round_end`). A second freeze while frozen extends the first; one `freeze_end` closes both.

Position rows: `game_id, round, tick, t, player_id, seat, x, y, dir ('' for none), alive, connected, health (null without starvation)`. They come in the countdown and in play, not in breaks.

## Views

- `publicView(state)`: phase, round, tick, `t`, `ticksLeft` (null during play when `hud.timer` is off), every player (`seat, letter, x, y, dir, alive, onField, away, isBot, frozen`) and every item. `away` is only true with `disconnect.showToOthers`, `isBot` only with `bots.disclose`. No scores, health or queued turns are in it.
- `privateView(state, seat)`: `lastSeq`, `me` (the own `{ tick, x, y, dir, queued }`, for prediction), own `score`, `roundScores`, `health`, `maxHealth`, `cleaned`, and `others` with only the numbers `hud` lets this seat see; module fields such as `punish: { allowed, readyInTicks }` and `frozenTicks`. A field this seat may not see is absent, not zero.
- `eventsVisibleTo(state, events, seat)`: the events one seat may be told about, for effects and messages. Moves, misses and tab changes go only to their own seat; health follows `hud`; connection changes follow `showToOthers`. `game_start` keeps only the seat count (the seed would let a browser work out every spawn). Another player's `eat` names the eater only with `hud.scores: all`, and another player's `clean` names the cleaner only with `hud.cleaned: all`; otherwise the event comes without player and position, and `extra` still says which item went and where, so the pop or ripple can be drawn. Punishments follow `punishment.reveal` (with `none`, the target gets the event without the punisher). Pass `null` for a researcher view. Player letters (A, B, C...) follow seat order; colours are up to the browser.
- `observe(state, seat)`: what a bot sees: `{ seat, self, view, own, settings, layout, world }`.

What cannot be hidden: `publicView` always has `tick` and `t`, so `hud.timer: false` hides the clock on screen only. With `hud.scores: all`, a score that goes up tells everyone an orange was eaten, and so (with a reset rule) that the eater's health is full again.

## Prediction in the browser

```ts
import { movementWorld, predictTick } from '@river/engine';

const world = movementWorld({ tickRate, movement, sizes }, { bounds, walls });   // once per game
const { queued } = predictTick(world, me, others, presses, held);
```

`movementWorld` needs only `tickRate`, `movement` and `sizes.playerRadius` from the settings and `bounds` and `walls` from the map, so the browser never needs the seed or the bot seats. `me` is `{ x, y, dir, queued }` and is moved in place; `others` are the other players as last seen, `{ x, y, onField }`; `held` is true while frozen or before play. It calls the same `applyPress` and `movePlayer` that `step()` uses, so a prediction only differs from the server when the others moved differently.

To correct: take `privateView(...).me` (the server's own player at `me.tick`, including a turn that is still queued), and replay on top of it, tick by tick up to now, the presses with `seq > lastSeq`. `test/predict.test.ts` does exactly this through the views with a 3-tick delay and matches the server to the last bit.

Movement facts worth knowing:

- The "is the way free" test sweeps a box 1.5 units from the centre against the inner walls and against outer walls placed at `bounds` plus the player radius (so a player at a bound touches them). The box is 0.75 wide as in Movement.cs, or a hair narrower than the player when `sizes.playerRadius` is under 0.375, so that a player standing against a wall can always turn along it. Near a bound, within about 1.2 units, a turn toward it is queued.
- Movement is continuous; the centre is clamped to `bounds`; circles stop at contact with inner walls and, with `playersBlock`, with each other, in an order that rotates by one seat each tick. Nobody is pushed.
- **Corners.** A turn into a gap can be free by the box while the wider circle still catches the wall's corner. Unity's physics let the circle slide off such a corner, so here too: a circle stopped only by wall corners that lie outside the box's width, all on one side, slides sideways with the rest of its step until it clears them. A slide never moves a player more than one step in a tick and never overlaps a wall. A corner inside the box's width stops the circle (the turn test would have queued a turn there), a gap narrower than the player stops it at both corners, and players never slide off each other.

## Adding a module

A module is rules a setting switches on, written against `EngineModule` (`src/modules/types.ts`) and listed in `MODULES` (`src/modules/index.ts`). The core does not change. Starvation and punishment are the two examples.

```ts
export const teams: EngineModule<TeamsData> = {
  id: 'teams',
  enabled: (settings) => settings.teams.enabled,   // add the settings block to the schema
  init: (state) => ({ ... }),                       // plain data, kept in state.modules.teams
  onRoundStart(ctx, data) {},                       // the field is cleared and the players placed
  presses: ['punish'],                              // input kinds it handles (add new kinds to PressInput)
  onPress(ctx, data, input, player) {},             // step 2, in arrival order
  beforeMove(ctx, data) {},                         // once per play tick, before movement
  holds: (state, data, player) => false,            // true keeps a player from moving (shown as frozen)
  afterTouch(ctx, data, player, item) {},           // after each item taken
  onTick(ctx, data) {},                             // once per play tick, after touches, in MODULES order
  onRoundEnd(ctx, data) {},
  publicFields: (state, data, player) => ({ team: 'red' }),  // merged into each public player
  privateFields: (state, data, viewer) => ({}),              // merged into that seat's private view
};
```

Use the helpers in `src/rules.ts`: `emit(ctx, event, player, { value, extra, at })`, `setHealth` (logs `health`, puts the player out at 0), `addPoints`, `knockOut`, `updateOnField`. Add a new event name to `EventName` in `src/types.ts`. Module fields in the views are not typed (`[field: string]: unknown`), so keep their names distinct and documented.

## Adding a bot policy

One file per policy in `src/bots/`, added to `BUILT_IN` in `src/bots/index.ts` (one import and one list entry). `registerBotPolicy(policy)` also works from outside the engine. Import only from `./types.js`, `./helpers.js` and the engine's own modules, never from `src/index.ts`.

```ts
import { chase, countItems } from './helpers.js';
import type { BotPolicy } from './types.js';

export const cleaner: BotPolicy<null> = {
  name: 'cleaner',
  letter: 'c',                                   // for the sim's --bots string
  init: () => null,                              // the policy's memory: plain data, mutate it in place
  decide: ({ obs }) => chase(obs, countItems(obs, 'trash') > 0),   // also given: memory, rng, config
};
```

The shipped policies are `greedy` (g), `cleaner` (c), `wait_for_failure` (r), `step_in_early` (a) and `human_like` (h), ported from `river_sim.c`, plus `idle` (i) and `random` (x). Helpers for policies (`src/bots/helpers.ts`, also exported by the engine): `chase(obs, cleaning)` (the move of every river_sim.c policy once it knows its role), `countItems`, `inRiver`, `playersInRiver`, `waitPoint`, `growthLimit`, `nearestRegion`, `regionCentre`.

A decision is one of `{ kind: 'none' }`, `{ kind: 'press', dir }`, `{ kind: 'goto', x, y }` or `{ kind: 'seek', item: 'orange' | 'trash', otherwise?: { x?, y? } }`, plus `punish?: true`. The runner (`botInputs`, `src/bots/run.ts`) does the rest:

- `seek` heads for the nearest item of that kind by Manhattan distance, as in `river_sim.c`. With `bots.coordinate: true`, the nearest bot and item are matched first and no two bots chase the same item (the reference simulation does this). With no item left it goes to `otherwise` (a missing coordinate keeps the current one). Players never stop by themselves, so a bot that has reached its `otherwise` point overshoots it between decisions (8 units a second is 1.6 units a decision) and turns back, several times a second for as long as it waits. With `params.wait: 'edge'` (any policy; the default `'middle'` is the behaviour above), a waiting bot that is inside the orchard or river its `otherwise` point lies in presses toward the field's bound across that region (the nearer one: down in the 2023 orchard, up in its river) and stands still against it; it does not step aside while parked. Research games leave it out, so they play exactly as before (`test/bots-waiting.test.ts` holds a hash of two whole games). Without coordination, several bots with the same job all head for the same item and do much worse (see `docs/CHECKS.md`); consider `bots.coordinate: true` in conditions or studies that fill several seats with bots.
- Steering: on a map without inner walls, along the axis with the larger distance, taking the other axis if that way is walled. With inner walls, toward the neighbouring cell that is fewest steps from the target on a shortest path over the cells (`src/bots/navigate.ts`).
- A bot that moved less than half a step since its last decision while it should be moving (pushing on, waiting for a queued turn, or leaned on after arriving) steps aside, in a direction in which a trial move with the engine's own `movePlayer` really moves it. Players block without pushing, so without this two bots can block each other for good.
- A key is pressed only when the wanted direction changes. Inputs carry the bot's own increasing `seq`.
- `hungerBelow` works for every policy: while own health (as `hud.ownHealth` lets the bot see it) is under it and there is an orange on the field, the bot goes to eat; with no orange it goes on with its policy. Validation refuses `hungerBelow` without starvation or without `hud.ownHealth`.
- `rng` is the bot's own stream (`bot:<seat>`), so a bot's choices never change spawns or other bots.

**On the play site** (`docs/PLAY.md`) the engine's only addition is the opt-in `params.wait: 'edge'` above: the play file's kinds of computer player are these policies with their `params` (each sets `wait: edge`), and the play site gives a kind's `hungerBelow` only under rules with health (where validation allows it), so one kind works under both rules. Its rules set `bots.coordinate: true`, so several helpers do not chase the same piece of trash. The play site's conditions are loaded by `readPlay` in `@river/shared/node` from `config/play/conditions/`, with maps from `config/maps/`, and checked with `checkSettings` and `checkReferences` as `loadCondition` does.

`decide` is called 5 times a second while the bot is on the field, in the countdown and in play. It sees only `observe(state, seat)`. How the ported bots compare with `river_sim.c` is in `docs/CHECKS.md` (four greedy bots 5.55 oranges, three greedy and a cleaner 193.69; reference 5.54 and 195.26).

## Choices made where the spec left room

- Starvation counts "full seconds of play" on the round clock (t = 1, 2, 3...), so health first drops at t = 1. Nobody loses health on the tick that ends the round by time, so a round that runs out of time always ends with `time`, and nobody dies at the final whistle.
- `onOrange: { mode: reset }` brings health back up to `amount`, which is `maxHealth` unless the condition gives one. A reset never lowers health. Health is clamped to 0 and to `maxHealth`. Punishment `cost` and `effect` are amounts taken away (0 or more); health costs need starvation on.
- A growth rule is decided per orchard: the spawn first draws a free cell over all orchards, then that orchard's rule decides. Spawn streams are separate for trash and oranges.
- Random starts are uniform over the region's cell-centre rectangle (as in `river_sim.c`), retried until they clear walls and other players. When 2000 draws cannot place a player (a crowded region), everyone is placed on a grid packing instead. `createGame` refuses more seats than that packing holds, and `checkReferences` refuses a `group.size` larger than it, so no round fails to start.
- Cells whose item would overlap a wall never get items.
- `leaderSeat` must be at most `group.min`, so every game that starts has its leader, and may not be a seat `bots.seats` gives to a computer player: the leader is always a person. (The server fills the leader's seat first when it seats a group smaller than the game; `@river/shared` refuses a study whose `start_smaller` games would show the leader with another letter than the instructions name.)
- A punishment uses at least one tick of cooldown, so a burst of presses in one tick punishes once, even with `cooldownSeconds: 0`.
- The round ends with `all_out` when nobody is alive. A hidden away player is still alive. A round that ends with nobody alive ends the game when nobody would come back for the next one (without `reviveEachRound`, or with `whenOut: leave`), so no empty round is played.
- Round setup, in order: items cleared, players who were out brought back (with `reviveEachRound` and `whenOut: watch` only, `revivesEachRound`: with `leave`, a person who ran out has gone on to the questions, so the seat stays out for the rest of the game; computer players follow the same rule), start positions, the modules' `onRoundStart` (health reset, so its `health` events carry the new start positions), then the `initial` items.
- Position samples are taken before the end check in a tick, which moves nobody.
- Health drops on the round clock, so the time from eating to the next death is 29 to 30 s depending on when in the second the orange is eaten.
