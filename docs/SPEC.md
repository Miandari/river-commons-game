# River Commons game: build spec (v1)

This is the contract every part of the build follows. The research brief is kept outside this repo. Where this spec and the brief disagree, the brief wins and the spec should be fixed.

Reference material outside this repo (read only, never copy anything from `data/private`):

- `~/Work/river-commons/game/unity_2023_scripts/` : the 2023 Unity + Photon game (movement in `CleanUp/Movement.cs`, spawning in `CleanUp/CleanUpGameManager.cs`).
- `~/Work/river-commons/simulation/river_sim.c`, `mixes.csv`, `human_rates.csv` : the rules with rule-based players and their results. Copies are in `reference/`.
- `~/Work/river-commons/data/clean/events_2023.csv.gz`, `events_H.csv.gz` : the event format our export must match.
- `~/Work/river-commons/analysis/` : the analysis code that will read our exports.

## 0. Principles

1. **The server is the only judge.** Browsers send key presses. The server moves everyone, spawns items, decides every touch, keeps time, scores and logs. No browser is a host.
2. **One rules engine** (`packages/engine`): plain TypeScript, no I/O, no timers, no `Math.random`, no `Date`. The same code runs on the server, in the browser (own-player prediction, practice round, instruction demos) and headless (simulations, tests, later RL or LLM agents).
3. **Everything about a condition is in files**: a condition file and a map file. They are validated before use, frozen for the whole game, and saved with the data. A new condition never needs code.
4. **Data is written by the server as it happens** (flushed at least once a second). Nothing depends on a browser staying open.
5. **Anyone can close the tab, refresh or lose the network at any moment** and come back with the same link to the same place: same screen, same seat in the same game.
6. **A player leaving, dying or disconnecting never changes the game for the others.**
7. **Plain, calm and careful look** (section 11). The game itself should be lovely to play.

## 1. Repo layout and tools

```
package.json            npm workspaces (owned by the orchestrator: agents do not edit root files)
tsconfig.base.json
vitest.config.ts        root test config with one project per package
config/
  conditions/*.yaml     one file per study condition
  maps/*.yaml           one file per map
  studies/*.yaml        one file per study (platform, flow, questions, conditions)
  content/*.md          consent text and other long texts
  bots/human_rates.csv  copy of simulation/human_rates.csv
packages/engine         @river/engine   rules, settings schema, maps, RNG, bots, headless sim CLI
packages/shared         @river/shared   protocol types, study schema, questions, instruction and quiz generator, platform adapters (pure)
apps/server             @river/server   Colyseus 0.18 + Express 5, storage, export, admin API
apps/client             @river/client   Vite 8 + React 19 + PixiJS 8
tests/e2e               @river/e2e      Playwright end-to-end, network and load tests
reference/              river_sim.c and its outputs, for comparison tests
docs/                   SPEC.md and docs written during the build
```

- Node 22, TypeScript 5.9, ESM everywhere. Workspace packages export their TypeScript source (`"exports": {".": "./src/index.ts"}`); the server runs with `tsx` in dev and is bundled with esbuild for production; the client is built with Vite.
- Tests: Vitest 5 for unit and integration, Playwright for browsers.
- All dependencies are installed up front. Do not run `npm install`. If a part truly needs a new dependency, say so in your report and work without it.
- Colyseus 0.18 is newer than most training data. Read the installed type definitions in `node_modules/@colyseus/*` (and https://docs.colyseus.io if needed) before using an API; do not code from memory of 0.14 to 0.16.

## 2. Coordinates and maps

- World units, y pointing up (as in Unity). Items sit on whole-number cells.
- Default map `open-field` reproduces 2023: cells x -27..28 (56 columns), y -14..14 (29 rows). Orchard rows y -14..2 (17), bank rows 3..5, river rows 6..14 (9).
- In the 2023 data player centres range over x -27.45..28.45 and y -14.45..14.45. The map's `bounds` are these limits for player centres (a clamp, not a wall).
- Map file:

```yaml
id: open-field
name: Open field
bounds: { xMin: -27.45, xMax: 28.45, yMin: -14.45, yMax: 14.45 }   # where player centres may go
cells:  { xMin: -27, xMax: 28, yMin: -14, yMax: 14 }               # the drawn grid
orchards:
  - { id: orchard, xMin: -27, xMax: 28, yMin: -14, yMax: 2 }        # inclusive whole-number cell ranges
rivers:
  - { id: river,   xMin: -27, xMax: 28, yMin: 6,   yMax: 14 }
walls: []        # inner walls: axis-aligned rectangles in world units { xMin, xMax, yMin, yMax }
starts: { mode: random, in: orchards }   # or { mode: fixed, points: [[x, y], ...] } one per seat
```

- Several orchards and rivers are allowed. An orchard may list `rivers: [ids]`: its growth rule then counts only trash in those rivers (default: all rivers). A spawn picks a region with chance proportional to its number of free cells.
- Provide at least `open-field.yaml`, `two-orchards.yaml` (two orchards, each fed by its own river) and `inner-walls.yaml` (a few walls with gaps) so the generality is exercised.

## 3. Condition files

Every field has a default equal to the brief's defaults (2023 game plus 2024 starvation). A condition file only lists what it changes. The validated, fully expanded settings object is what gets frozen and saved. Validation errors must name the field and say what is allowed, in plain words.

```yaml
id: starvation-2024
label: 2023 game with the 2024 starvation rule        # for researchers only
map: open-field
group: { size: 4, min: 3 }        # size = seats in a game; min = smallest group the shortfall policy may start
rounds: { count: 1, durationSeconds: 300, countdownSeconds: 5, breakSeconds: 15, carryScores: true }
tickRate: 30
movement: { speed: 8, playersBlock: true }
sizes: { playerRadius: 0.7, orange: [1.5, 1.5], trash: [1, 1] }
trash:
  interval: { min: 1, max: 2 }    # seconds between spawns, uniform
  perSpawn: 1
  initial: 0
oranges:
  interval: { min: 1, max: 2 }
  perSpawn: 1
  initial: 0
  growth: { mode: limit, maxTrash: 5 }         # grow only while the river holds 5 or fewer
  # { mode: linear, fullAtTrash: 0, zeroAtTrash: 10 }   chance of each spawn falls in a straight line
  # { mode: always }
spawn: { avoidOverlap: true }     # never place an item on a cell that already holds one of the same kind
points: { orange: 1, trash: 0 }
starvation:
  enabled: true
  startHealth: 30
  maxHealth: 30
  lossPerSecond: 1
  onOrange: { mode: reset, amount: 30 }        # or { mode: add, amount: 10 } (capped at maxHealth)
  whenOut: watch                                # watch the rest | leave (go on to the questions)
  reviveEachRound: true
punishment:
  enabled: false
  who: everyone                   # everyone | leader
  leaderSeat: 1
  key: Space
  range: 3                        # centre to centre, world units
  cost:   { points: 0, health: 0 }
  effect: { points: 0, health: 0, freezeSeconds: 3 }
  cooldownSeconds: 5
  reveal: target                  # none | target | everyone   (who learns who punished)
hud:
  timer: true
  ownHealth: true
  othersHealth: false
  scores: all                     # all | own | none
  cleaned: none                   # none | own | all   (count of trash cleaned)
disconnect:
  avatarWhileAway: stay           # stay (still blocks, still starves) | hide (removed from the field until back)
  showToOthers: true              # a small mark on an absent player's character
bots:
  disclose: true                  # computer players are labelled as computer players
  seats: []                       # seats always played by bots, e.g. [{ seat: 4, policy: cleaner }]
seed: null                        # null = new random seed per game (saved); a number = fixed seed
```

One setting was added during the build: `bots.coordinate` (default `false`; when true, computer players never chase the same item, as in `river_sim.c`). Every setting with its default and allowed values is in `docs/CONFIG.md`.

Ship these conditions: `points-2023.yaml` (starvation off), `starvation-2024.yaml` (the defaults), `punishment-freeze.yaml`, `punishment-points.yaml`, `gradual-growth.yaml`, `two-rounds.yaml`, `with-bots.yaml`, `test-short.yaml` (30 s game, 2 s countdown, group size 2, for tests).

## 4. Engine rules

Fixed time step `dt = 1 / tickRate`. All timers are counted in ticks (seconds times tickRate, rounded). Order inside one tick:

1. **Inputs.** Apply the key presses received for this tick in arrival order. A direction press sets the player's wanted direction (section 4.1). A punish press is handled in step 2.
2. **Punishment** (if enabled): resolve presses (section 4.5).
3. **Movement** of every alive, unfrozen player, in an order that rotates by one seat each tick (fairness).
4. **Touches.** Any item whose rectangle overlaps a player's circle is taken. If two players touch the same item in the same tick, the one whose centre is closer to the item's centre gets it; a tie goes to the earlier player in this tick's rotation. An orange adds `points.orange` and applies `onOrange`; trash adds `points.trash`.
5. **Health** (if starvation is on): each full second of play every alive player loses `lossPerSecond`. At 0 or below the player is out (`death`), removed from the field, and no longer blocks.
6. **Spawns.** Trash, then oranges. The orange growth rule uses the trash count after this tick's touches.
7. **End checks.** A round ends when its time is up or when every human and bot is out. The game ends after the last round, or after a round that ended with nobody left when nobody comes back for the next one (no `reviveEachRound`, or `whenOut: leave`).
8. **Position sample** every `tickRate / 10` ticks (10 a second).

### 4.1 Movement (as in the 2023 Movement.cs)

- Each player has a current direction (none at start) and a queued direction.
- On a press: if the way in that direction is free, it becomes the current direction at once and the queue is cleared; otherwise it is queued and tried again every tick until it is free or another key is pressed. "Free" means a 0.75 x 0.75 box swept 1.5 units from the centre in that direction hits no wall (map bounds count as walls).
- The player keeps moving in the current direction at `speed` until something stops it. Stopped players keep their direction and move on as soon as the way clears (pressing against a wall is allowed).
- Movement is continuous (not cell by cell). Clamp the centre to `bounds`; circles may not overlap inner walls; with `playersBlock` a move that would make two circles overlap stops at contact. Nobody is pushed.
- Starting positions: `random` places players uniformly (not rounded) in the start regions with no overlap with other players or walls.

### 4.2 Spawning (as in CleanUpGameManager.cs)

- The first spawn of each kind comes after one interval drawn uniformly from `[min, max]` seconds; each later one after a new draw. Positions are whole-number cells chosen uniformly from the region's free cells.
- `perSpawn` items per spawn. `initial` items are placed at tick 0.
- Oranges: `limit` spawns only while the counted trash is `<= maxTrash`. `linear` spawns with chance `clamp((zeroAtTrash - trash) / (zeroAtTrash - fullAtTrash), 0, 1)`. `always` ignores trash. A skipped spawn still uses up its interval.
- With `avoidOverlap`, a spawn with no free cell is skipped.

### 4.3 Random numbers

A seeded generator (for example sfc32 or xoshiro128**) per game, split into independent streams for: spawns, starts, each bot. Bots deciding differently must not change the spawn sequence. The seed is saved with the game; the same seed and the same inputs give the same events, tick for tick.

### 4.4 Rounds

Each round starts with a countdown (players visible, frozen), then play. Between rounds there is a break screen of `breakSeconds`. Each round resets the field (items cleared, `initial` placed, new start positions, health reset; players who were out come back if `reviveEachRound` and `whenOut` is `watch`: with `leave`, being out is for the rest of the game). Scores carry over if `carryScores`; per-round scores are always recorded.

### 4.5 Punishment

- A press by an allowed player (everyone, or only `leaderSeat`, which is always a person's seat) whose cooldown has passed: the target is the nearest other alive player within `range`. No target in range: nothing happens and no cooldown is used, but the press is logged (`punish_miss`).
- The punisher pays `cost`; the target gets `effect` (points and health may go below the starting value; health at 0 means out; freeze stops movement for `freezeSeconds`, presses during a freeze are queued as usual).
- `reveal` decides who is told who punished (the target only, everyone, or nobody). The effect itself is always visible to the target.

### 4.6 Modules

Starvation and punishment are modules behind one small interface (hooks such as `init`, `onPress`, `beforeMove`, `afterTouch`, `onTick`, `onRoundStart`, plus the public and private HUD fields they add). Later additions (teams, chat, planning time, a leader, group rewards) must fit the same interface without changing the core.

### 4.7 Engine API (shape, names may change)

```ts
createGame(settings: Settings, map: MapDef, seats: SeatSpec[], seed: number): GameState
step(state: GameState, inputs: Input[]): StepResult   // advances one tick, returns events emitted this tick
observe(state, seat): Observation                       // what one seat may see (respects hud settings)
```

`Input` = `{ seat, kind: 'dir' | 'punish', dir?: 'up'|'down'|'left'|'right', seq }`. The state is plain data (serialisable, cloneable) so the client can predict and the server can snapshot it.

## 5. Events

One table of events, written as they happen. Columns:

| column | meaning |
|---|---|
| `game_id` | e.g. `pilot-01-0007` |
| `round` | 1-based |
| `tick` | tick within the round |
| `t` | seconds since the round's play started (negative during the countdown) |
| `player_id` | `<game_id>-p<seat>`, empty for item events |
| `event` | see below |
| `x`, `y` | the player's position; for `*_appears` the item's position |
| `value` | as in 2023: the key direction for `move`, the new health for `health`; see below |
| `extra` | JSON for anything else (item id and position for `eat` and `clean`, effects for `punish`) |

Events kept from 2023 (same meaning): `move` (every direction key press that reaches the engine, as in 2023 where every key press was logged; value = direction; `extra.queued` says whether the turn had to wait), `eat`, `clean`, `orange_appears`, `trash_appears`, `health` (each change, value = new health), `death`.
New: `game_start`, `round_start` (countdown over), `round_end`, `game_end` (value = `time` or `all_out`), `join`, `leave`, `disconnect`, `reconnect`, `tab_hidden`, `tab_visible`, `punish` (value = target player id), `punish_miss`, `freeze_end`, `spawn_skipped` (value = `no_free_cell` or `growth_rule`).

Positions, 10 a second, in their own table: `game_id, round, tick, t, player_id, x, y, dir, alive, connected, health`.

## 6. Bots

Policies ported from `river_sim.c`: `greedy` (g), `cleaner` (c, cleans whenever there is trash), `wait_for_failure` (r), `step_in_early` (a), `human_like` (h, uses `config/bots/human_rates.csv`), plus `random` and `idle`. They decide 5 times a second and act only through the same `Input`s a person sends, so they work unchanged in the engine, the server and the practice round. With starvation on, any policy can take `hungerBelow: N` (go and eat when health is under N). A bot policy sees only its seat's `observe()` output. Added for the play site: `params.wait: edge` (any policy) parks a bot with nothing to chase against the field's edge, where it stands still; the default keeps `river_sim.c`'s waiting on the middle line (`docs/ENGINE.md`).

## 7. Headless simulation

`npm run sim -- --condition points-2023 --bots gggc --games 200 --seed 1 [--set trash.interval.min=1 --set trash.interval.max=2]` prints and writes a CSV in the shape of `reference/mixes.csv` (oranges, sd, people in river) plus, with starvation, deaths and time of death. Runs many games per second.

## 8. Studies

A study file ties together the platform, the flow, the questions and the conditions.

```yaml
id: pilot-prolific
title: River commons
platform:
  kind: prolific                  # prolific | sona | generic | lab
  completion:                     # one code per outcome (Prolific supports several)
    completed:   { code: C1RIVER }
    no_group:    { code: C2NOGRP }
    dropped:     { code: C3DROP }
    failed_quiz: { code: C4QUIZ }
    declined:    { code: C5DECL }
  # sona:    { idParam: id, creditUrl: "https://example.sona-systems.com/webstudy_credit.aspx?experiment_id=1&credit_token=TOKEN&survey_code={id}" }
  # generic: { idParam: pid, redirect: "https://example.org/done?pid={id}&outcome={outcome}" }
  # lab:     ids typed by a researcher on the start screen, no redirect
conditions: { assign: balanced, list: [starvation-2024] }   # balanced | random | fixed
device: { desktopOnly: true, minWidth: 900 }
consent: content/consent-example.md
pay: { base: "£3.00", bonusPerPoint: 0.02, currency: GBP, waitingNote: "You are paid for the time you wait." }
steps: { consent: true, pre: true, instructions: true, quiz: true, practice: true, post: true }
questions:
  pre:
    - { id: age, type: number, text: "How old are you?", min: 18, max: 100, required: true }
  post:
    - { id: others_fair, type: likert, text: "The other players were fair.", scale: 7, labels: ["Strongly disagree", "Strongly agree"] }
    - { id: strategy, type: text, text: "Describe what you tried to do.", long: true, required: false }
quiz: { auto: true, attempts: 2, extra: [] }                # auto = questions made from the condition
practice: { durationSeconds: 60, bots: [] }                  # the condition's rules, played alone or with bots, in the browser
waiting: { maxWaitSeconds: 480, readySeconds: 15, onShortfall: start_smaller }   # start_smaller | fill_bots | release
after: { redirect: null }   # e.g. a Qualtrics URL with {participant_id} {player_id} {game_id} {condition} {session_id}
audio: { enabled: true }
onInterrupted: completed     # the outcome given if the server stops a game it cannot finish
```

Question types: `single` (choices), `multi`, `likert` (scale 2 to 11, end labels, optional middle label), `slider` (0 to 100 or a range, no preset thumb so nobody is anchored), `number`, `text` (short or long). Each has `id`, `text`, optional `help`, `required` (default true). Questions may be grouped into pages (`page: n`).

Platform adapters (in `@river/shared`, pure functions): read the ids from the link (Prolific: `PROLIFIC_PID`, `STUDY_ID`, `SESSION_ID`; SONA: the configured id param; generic: the configured param), build the final redirect for an outcome, and say what the participant sees. Adding a platform means adding an adapter and a config entry.

Auto instructions and quiz: a pure function in `@river/shared` turns a validated condition into instruction pages (title, short plain sentences, which demo scene to show) and quiz questions with correct answers. Every number in the text comes from the settings (for example "30 seconds", "5 pieces of trash", "+1 point"). Punishment pages appear only when punishment is on; health pages only when starvation is on.

## 9. Server

- One process: Colyseus 0.18 for rooms, Express 5 for the HTTP API and static files (the built client).
- At start it loads and validates every study, condition and map and refuses to start if any is invalid, with readable errors. `npm run validate` does the same check alone.
- **Sessions (HTTP).** `POST /api/session` with the link's query string creates or resumes a session keyed by platform + participant id, and returns a session token (the client keeps it in localStorage). `GET /api/session` returns the current step and what that step needs. `POST /api/session/step` records the end of a step with its data (answers, quiz results, practice summary, timings) and returns the next step. Each step is stored with its timestamp. The same participant opening the link again resumes; after finishing they see their code again; a second open tab takes over and the first one says so.
- **Devices.** `POST /api/session` checks the device against the study's `device` rules and returns what stands in the way (`deviceProblems`: a phone or tablet, a window narrower than `minWidth`). A device problem never ends a session, there or anywhere else: the session stays where it is, the start screen says what to change, and the participant can widen the window or open the same link on a suitable computer and go on. A phone or tablet never takes the session from a computer: at the steps that need one (consent to game) opening the link on it does not take the session over, so the computer keeps its place in the queue or its seat and plays on; the questions after the game and the done screen work on any device. Each refusal is a row in `connections` (place `http`, kind `device`, with the problems). The outcome `device` is kept for old data only; nothing sets it.
- **Condition assignment.** The instructions, quiz and practice depend on the condition, so the condition is assigned when the session starts (`balanced` = the condition with the fewest sessions that have not ended in `declined`, `failed_quiz` or `device`; `random`; `fixed` = the first in the list) and never changes for that participant.
- **Waiting.** One queue per study and condition. A participant enters the queue after practice. When there are enough for `group.size`, the server picks them in arrival order and starts a ready check of `readySeconds`. Everyone who confirms is seated; anyone who does not goes back to a "Are you still there?" screen they can leave from or rejoin from; the confirmed ones go back to the front of the queue. When the longest-waiting participant reaches `maxWaitSeconds`: `start_smaller` starts with whoever is there if at least `group.min`; `fill_bots` fills the empty seats with bots; `release` ends the session with outcome `no_group`. A participant can also choose to leave the waiting screen (outcome `no_group`). The session records why a `no_group` session ended (`left`, `timed_out`, or `released` for any other server reason), and the done screen says it. When a group smaller than the game is seated, a `punishment.leaderSeat` (with `who: leader`) is filled first, so the leader is always a person. A participant can never be stuck: every path ends in a code.
- **Game room.** Holds the engine state, runs a fixed 30 Hz loop with an accumulator (catches up if a tick runs late, never drifts), applies inputs at the next tick, sends public state 20 to 30 times a second, sends each player only what that player may see, writes events and positions every second, and on the end saves the results and sends everyone on.
- **Reconnection.** A seat belongs to the session for the whole game. Dropped connections are retried by the client automatically (Colyseus reconnection), and a fresh tab or browser with the same link gets the same seat back through the session. While away, `avatarWhileAway` applies. Being away never ends the game for anyone. A participant who is away at the end gets outcome `dropped` unless they come back before they close the study.
- **Bots in rooms** play through the engine's inputs, run on the server, and are logged like people (with `is_bot` and policy).
- **Crash and deploy safety.** On SIGTERM stop taking new participants, let running games finish (up to a limit), flush, then exit. On start, games that were running when the process died are marked `interrupted`; their participants get `onInterrupted`.
- **Admin API** (bearer `ADMIN_TOKEN`): live queues, games, sessions with outcomes, export download, pause and resume a study, watch a game live.
- Inputs are checked (types, rate-limited to a sensible number per second). A client can only control its own seat.
- Environment: `PORT`, `DATA_DIR`, `ADMIN_TOKEN`, `PUBLIC_URL`, `GCS_BUCKET` (optional), `GCS_PREFIX`, `BACKUP_MINUTES`, `API_RATE_PER_MINUTE` (API requests per address and minute, default 600, the same as a burst; lab computers can share one public address). Added during the build: `CONFIG_DIR`, `CLIENT_DIR`, `DRAIN_SECONDS`, `BACKUP_KEEP`, `TRUST_PROXY` and `NODE_ENV`, and later `SITE` (the play site, section 16); the full list is in `docs/SERVER.md`.

## 10. Protocol (`@river/shared`)

- Client to game room: `dir { seq, dir }`, `punish { seq }`, `ping { t }`, `visibility { hidden }`.
- Client to queue room: `ready`, `leave`.
- Game room to client: public state (players: seat, colour, label, x, y, dir, alive, connected, frozen, isBot; items with id, kind, x, y; phase `countdown | playing | break | ended`; round; ticks left) and per-player messages for private data (own score, own health, last processed `seq`, cooldowns, and others' scores or health only when `hud` allows). Short `fx` messages for effects (eat, clean, punish, death) go only to those allowed to see them.
- Hidden information is never sent to a browser that may not see it.

## 11. Client

- Vite + React 19 for screens, PixiJS 8 for the field. Fonts are self-hosted with `@fontsource` (Newsreader 600, IBM Plex Sans 400, 500, 600). No third-party requests while running.
- Screens, each driven by the server's session step so a refresh lands on the same screen: start (reads link ids, device check), consent, questions before, instructions (pages with small live demo scenes run by the engine), quiz, practice, waiting (with ready check), game (countdown, play, breaks), game over, questions after, done (code and redirect). Also: already taken part, device not supported, study paused, reconnecting overlay, game interrupted, plain error screen.
- A row of hollow dots on a thin line across the top shows the participant's place in the steps (one filled dot for now). This is the one decorative element of the flow screens.
- **Field rendering.** The canvas fits the window, keeps its proportions, is sharp on high-DPI screens and renders at the display rate. Other players are drawn about 100 ms in the past and interpolated; the own player is predicted with the engine's movement and corrected smoothly when the server disagrees. Items appear and disappear only when the server says so.
- **Input.** Arrow keys and WASD, plus the punish key when on. Page scrolling by arrows and space is prevented, key repeat is ignored. If the window loses focus during play, show a quiet overlay ("Click here to keep playing") and log it.
- **Look of the field.** Top-down, calm and pretty, drawn in code (no copied or downloaded art): soft grass in the orchard with a hint of tree shade, a sandy bank, a river with gentle moving water, round oranges with a small leaf, a few kinds of trash (bottle, can, bag) that bob in the water, small round characters with eyes that look where they are going. Gentle motion: oranges grow in, eaten oranges pop with a short burst, cleaned trash leaves a ripple, a character that is out fades away. The own character has a ring and a "You" label. Player colours must be easy to tell apart for colour-blind players, must stand out on grass and on water, must not look like an orange, and each player also has a letter that matches the score list. Low health (under 10) shows quietly in the health bar, without flashing red.
- **Look of the screens** (MK's design language, `~/.claude/skills/design-language/SKILL.md`, example `~/Work/library/sketches/chat.html`): start plain; Newsreader 600 for headings, IBM Plex Sans for everything else, 16px or more, generous space; colours: background `#f6f6f7` / `#0d0d10`, text `#1e1c1f` / `#f7f6f9`, quiet text `#54515a` / `#c6c4ce`, soft fill `#eaeaed` / `#26262e`, lines `#dddce1` / `#36363f`, the one accent `#bc5a1c` / `#ff9552` (light / dark, following the system setting). Buttons are pills, one filled and the rest outlined. Links are underlined text. Short plain sentences; no em dashes, emoji, exclamation marks or tracked capitals. Say what happened in plain words, also when something failed.
- **Waiting screen.** Says how many are here out of how many are needed, how long they have waited, and what happens if no group forms (from `waiting` and `pay.waitingNote`). Shows a quiet live picture of the orchard. When the group is ready: a soft chime, the tab title changes, an optional browser notification (asked for with a button, never on load), and a large "Start" button with the seconds left.
- **Sound.** Small sounds made with WebAudio (no files): eat, clean, countdown, ready check. A mute toggle. Off when `audio.enabled` is false.
- **Accessibility.** Every flow screen works with the keyboard alone, has visible focus, and honours reduced motion (the field keeps essential movement only). Flow screens work at 360 px wide; the game asks for a desktop.
- **Admin pages** at `/admin`: queues, live games (with a spectator view of the field), sessions, export, pause.

## 12. Data and export

- SQLite (better-sqlite3, WAL) in `DATA_DIR`. Tables: `studies`, `conditions` (expanded settings JSON and hash), `sessions` (platform ids live only here), `steps`, `answers`, `games` (settings JSON, settings hash, map JSON, seed, code version, times, end reason, humans, bots), `players`, `events`, `positions`, `connections` (connect, disconnect, reconnect, tab hidden and visible, pings). Added during the build: `study_versions` (each version of a study file, with its consent text; `sessions.study_hash` names the one a session started on), `session_tokens`, `archives` and `uploads` (`docs/DATA.md`).
- Events and positions are written in batches inside a transaction at least once a second. A crash loses at most about a second.
- When a game ends, write a bundle (`events.csv.gz`, `positions.csv.gz`, `game.json` with settings and summary) to `DATA_DIR/archive/<game_id>/` and, if `GCS_BUCKET` is set, upload it. Back up the database to the bucket every `BACKUP_MINUTES`.
- `npm run export -- --study <id> --out <dir>` writes (the full list as built, with the files added during the build, is in `docs/DATA.md`): `events_<study>.csv.gz` with exactly the 2023 columns `game_id,t,player_id,event,x,y,value` (same meanings), `events_full_<study>.csv.gz` with all columns, `positions_<study>.csv.gz`, `games.csv`, `players.csv` (same columns as `river-commons/data/clean/players.csv` where they apply), `sessions.csv` and `answers.csv` without platform ids, `settings/<condition>.json`, and in `private/` the id map (platform id to player id) and a Prolific bonus file (submission id, amount).
- The code version (package version plus a hash of the engine source) is saved with every game.

## 13. Testing and acceptance

- **Engine unit tests:** turning and queued turns, walls and bounds, players blocking, touch ties, every growth mode, avoidOverlap, initial items, starvation timing and death, punishment (range, cost, effect, cooldown, freeze, leader only), rounds and carry-over, end by time and by all out, determinism (same seed and inputs give identical events), readable validation errors.
- **Simulation checks** with `points-2023` and trash every 1.5 s on average: four greedy bots get about 5.5 oranges (accept 2 to 12); three greedy and one cleaner about 195 (accept 170 to 215). Run `reference/river_sim.c` for the reference numbers. With starvation, report deaths and time of death next to the spring 2024 numbers (71% died, half within 75 s, 25 of 63 groups all died), as a report, not a pass or fail.
- **Server integration:** a full group plays a short game to the end; one client disconnects mid-game and the others' game goes on (trash keeps appearing); the client reconnects to the same seat; the first player to join leaves and nothing changes; everyone leaves and the game still ends and is saved; every event appears in the database; positions come 10 a second; the settings hash is saved.
- **Network:** through a proxy that adds 150 ms plus or minus 50 ms of delay and cuts connections at random, the game stays playable and everyone gets back in.
- **Load:** 200 bot-driven clients in 50 rooms on one process: tick time p99 under 5 ms, no missed ticks, memory flat.
- **End to end (Playwright):** four browsers go through the whole Prolific flow and reach the completion redirect with the right code; a refresh mid-game comes back to the same seat; a wait past the limit gives the no-group code; a missed ready check; a phone-sized window gets the not-supported screen; the SONA redirect; admin export.
- **Look:** screenshots of every screen in light and dark at 1280 x 800 and 1920 x 1080 (flow screens also at 360 wide), with reduced motion, checked against section 11.
- **Export:** the exported events file has the same columns and meanings as `events_2023.csv.gz` and loads with the river-commons analysis helpers.

## 14. Deploy

A Dockerfile, a compose file with Caddy for HTTPS, and `docs/DEPLOY.md` for one small Google Cloud VM in Toronto (`northamerica-northeast2`) with a bucket in Canada for archives and backups. Nothing is deployed during the build.

## 16. The play site

Added after v1, so that anyone can try the game from one posted link (`docs/PLAY.md` is the spec
as built). It is this server started a second time with `SITE=play`, with its own hostname, config
folder (`config/play/`, plus the shared maps), data volume and admin token, so nothing on it can
stop, slow or change a research session. The research server never reads `config/play/` and its
database never gets a play table.

- **Two ways to play.** With computer players chosen from groups in the play file (People-like,
  Only eaters, Helpers, Last-minute fixers, Mixed, Surprise me), or with friends in a private game
  (a lobby) joined by an invite link or an 8-character code, with computer players in the empty
  places if the creator wants. No consent form, no questions, no completion code, no platform id.
- **One session per person per game**, in the built-in study `play` (platform `play`), so every
  rule of sessions, games, reconnection, takeovers, recovery, replay and export holds unchanged.
  People are anonymous visitors: a random token the browser keeps, made by the first action that
  succeeds, never by a visit.
- **Rules.** Two condition files (points only, and with health), each one round of 3 minutes, with
  computer players always labelled. The instruction pages are built for the way of playing
  (`InstructionOptions.computers`, new and never set by research). The play file's computer
  players set `params.wait: edge` (section 6), so they stand still rather than shake when there is
  nothing to chase; research bots are unchanged.
- **Friends' games keep the lobby's letters.** With computer players in the empty places, each
  person plays on their lobby place's seat, and the places of members left out get computer
  players; without, the people take seats 1, 2, 3... and someone whose letter changed is told.
- **Public safety.** Limits on running games and lobbies, per address (in memory only), on lobbies
  made an hour and on code guesses (only refused tries count), on the event loop's delay and the
  free disk; a game in which nobody presses a key for a minute stops, and only games someone plays
  count toward the cap; a lobby counts only once someone joins its room; a CPU cap and its own
  memory limit for the play container. Pause play in its admin pages stops new play games at once.
  Each site marks its database and refuses the other's. Without the admin token, `/api/health`
  says only that the server is up.
- **Data.** Play games are recorded and replayable like research games, in the play database only,
  kept in full for 30 days (and at most 3000 games), then as results only. Names typed in a lobby
  are never written down. Play data is not research data.

## 15. Not in v1

Teams or two colours, planning time, chat, a leader role beyond `leaderSeat`, group rewards, LLM players, an RL (PettingZoo) wrapper. The module interface and the bot seat interface must leave room for them.
