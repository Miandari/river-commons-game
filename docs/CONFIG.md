# The study files: every field

This is the reference for the files in `config/`. It lists every field of a condition, a map and a
study, with its default and what it allows, then short recipes, the limits, and what to know when
you change files during a study. For a walk-through that builds whole versions of the game, see
`docs/VERSIONS.md`. For the platforms, see `docs/PLATFORMS.md`.

| folder | one file per | what it holds |
|---|---|---|
| `config/conditions/` | condition | the rules of the game: group size, rounds, trash, oranges, health, punishment, what the screen shows, computer players |
| `config/maps/` | map | the field: orchards, rivers, walls, where players start |
| `config/studies/` | study | the platform, the steps, the questions, the pay, the waiting room, which conditions |
| `config/content/` | long text | the consent text, in Markdown |
| `config/bots/human_rates.csv` | | the rates the `human_like` computer player uses (from the 2023 games) |
| `config/play/` | the play site | `play.yaml` and the play site's own conditions in `play/conditions/`; read only by a server started with `SITE=play` (see "The play site" below) |

Rules that hold for every file:

- A file lists only what it changes. Everything left out takes its default.
- The `id` is the file name without `.yaml`. Use letters, digits, `-` and `_`.
- Run `npm run validate` after every change. It names the file and the field of each problem
  and says what is allowed, for example
  `conditions/fast.yaml: trash.intervall: is not a known setting. Did you mean "interval"?`.
- The server reads the files only when it starts. A change needs a restart (see "Changing files
  during a study" below).

## Conditions

A condition is one set of rules. Every game of a condition uses the same rules, frozen when the
game starts and saved with its data. This block lists every setting at its default (the 2023 game
with the 2024 starvation rule), so a file with only `id` and `label` plays exactly like this:

```yaml
# config/conditions/defaults.yaml: every setting, at its default
id: defaults                  # the file name; may be left out
label: ""                     # for researchers only (admin pages, export)
map: open-field               # a file in config/maps/
group:
  size: 4                     # seats in a game, people and computer players together; 1 or more
  min: 3                      # the smallest game start_smaller may start, computer players included; 1 to size
rounds:
  count: 1                    # rounds in a game; every round has these same rules
  durationSeconds: 300        # seconds of play in each round
  countdownSeconds: 5         # everyone stands still before each round; 0 or more
  breakSeconds: 15            # between rounds; 0 or more
  carryScores: true           # true: the score on screen adds up over rounds; false: it starts at 0 each round (bonuses use the total either way)
tickRate: 30                  # game steps a second: 10 to 120, in tens; leave it at 30
movement:
  speed: 8                    # world units a second (the field is 56 wide)
  playersBlock: true          # true: players stop at each other; false: they pass through
sizes:
  playerRadius: 0.7           # world units
  orange: [1.5, 1.5]          # width and height of what counts as touching it
  trash: [1, 1]
trash:
  interval: { min: 1, max: 2 }      # seconds between new pieces, drawn evenly between min and max
  perSpawn: 1                       # pieces each time; 1 or more
  initial: 0                        # pieces at the start of each round
oranges:
  interval: { min: 1, max: 2 }
  perSpawn: 1
  initial: 0
  growth: { mode: limit, maxTrash: 5 }   # grow only while the river holds maxTrash pieces or fewer
spawn:
  avoidOverlap: true          # never two items of a kind on one cell (a spawn with no free cell is skipped)
points:
  orange: 1                   # any number, also negative or 0
  trash: 0
starvation:
  enabled: true               # false: no health at all, as in 2023
  startHealth: 30             # at most maxHealth
  maxHealth: 30
  lossPerSecond: 1            # health lost each second of play
  onOrange: { mode: reset, amount: 30 }  # reset: back up to amount (left out: maxHealth)
  whenOut: watch              # watch: a player at 0 watches the rest; leave: goes on to the questions at once
  reviveEachRound: true       # with watch: players who ran out play again in the next round
punishment:
  enabled: false
  who: everyone               # everyone | leader
  leaderSeat: 1               # with who: leader; at most group.min, and never a computer player's seat
  key: Space                  # a key name such as Space, Enter or KeyP; not an arrow key or W, A, S, D
  range: 3                    # how near the target must be, centre to centre, in world units
  cost: { points: 0, health: 0 }                      # paid by the player who presses
  effect: { points: 0, health: 0, freezeSeconds: 3 }  # taken from the nearest other player in range
  cooldownSeconds: 5          # before the key works again (a press with nobody in range costs nothing)
  reveal: target              # who is told who pressed: none | target | everyone
hud:
  timer: true                 # the time left
  ownHealth: true
  othersHealth: false
  scores: all                 # all | own | none
  cleaned: none               # how many pieces of trash were taken out: none | own | all
disconnect:
  avatarWhileAway: stay       # stay: an away player's character keeps moving, blocking and losing health; hide: off the field until back
  showToOthers: true          # a small mark on an away player's character
bots:
  disclose: true              # computer players are labelled as computer players
  seats: []                   # seats always played by a computer player, e.g. [{ seat: 4, policy: cleaner, hungerBelow: 12 }]
  coordinate: false           # true: computer players never chase the same item
seed: null                    # null: a new random seed for each game (saved); a whole number: the same field every game
```

The other modes of the two rules that have modes:

```yaml
oranges:
  growth: { mode: linear, fullAtTrash: 0, zeroAtTrash: 10 }   # each spawn's chance falls in a straight line, from 1 at fullAtTrash to 0 at zeroAtTrash
  # growth: { mode: always }                                  # oranges grow whatever the trash
starvation:
  onOrange: { mode: add, amount: 10 }                         # an orange adds amount, up to maxHealth
```

A rule left without `mode` keeps the default mode: `growth: { maxTrash: 3 }` means
`{ mode: limit, maxTrash: 3 }`. A setting of another mode is a problem
(`oranges.growth.zeroAtTrash: belongs to mode linear, but mode is limit`).

What the checks refuse, besides wrong types and unknown names:

- `group.min` more than `group.size`; `trash.interval.min` or `oranges.interval.min` more than its `max`.
- `startHealth`, or a `reset` amount, more than `maxHealth`.
- A health cost or effect, or a computer player's `hungerBelow`, without `starvation.enabled`.
  `hungerBelow` also needs `hud.ownHealth`, because a computer player sees only what a person in
  its seat would see.
- A `leaderSeat` above `group.min`, or one that `bots.seats` gives to a computer player.
- A bot seat above `group.size`, a seat listed twice, or an unknown policy.
- A map whose start area has no room for `group.size` players, or too few fixed starting points.

### Computer players

`bots.seats` puts a computer player on a seat in every game. Each entry has `seat`, `policy`, and
optionally `hungerBelow` (with starvation: go and eat when health is under this number, if there is
an orange) and `params` (settings for the policy; none of the shipped policies takes one of its
own). One param works with every policy: `wait`, how it waits when there is nothing to chase.
`middle`, the default, is `river_sim.c`'s: it heads for the middle line of the orchard or river,
and since nobody stops by themselves it goes back and forth across that line. `edge` parks it
against the field's edge across that region, where it stands still; the play site uses it. Leave
it out in research conditions to keep the bots as the reference simulation has them. The same
entry, without `seat`, is used by a study's `practice.bots` and `waiting.fillBot`.

| policy | letter in `npm run sim` | what it does |
|---|---|---|
| `greedy` | g | Only eats: chases the nearest orange and never cleans. |
| `cleaner` | c | Cleans whenever there is trash, and eats when the river is clean. |
| `wait_for_failure` | r | Eats until the oranges have stopped growing and none are left, then cleans until 2 pieces of trash are left. |
| `step_in_early` | a | Cleans when the trash is one short of stopping the oranges and nobody is in the river, until 1 piece is left. |
| `human_like` | h | Goes to the river and leaves it at random, at the rates people showed in 2023 (`config/bots/human_rates.csv`). |
| `idle` | i | Never presses a key. |
| `random` | x | Presses a random direction about once a second. |

Computer players press keys 5 times a second through the same rules as people. Without
`coordinate: true`, two computer players with the same job chase the same item, which costs a group
of cleaners a lot (`docs/CHECKS.md`). The first five are ports of the players in
`reference/river_sim.c`; how they compare with it is in `docs/CHECKS.md`.

## Maps

A map is the field. World units, with y pointing up. Orchards and rivers are ranges of
whole-number cells, both ends included; `bounds` and walls are in world units.

```yaml
# config/maps/my-field.yaml: every field of a map
id: my-field                  # the file name
name: My field                # for researchers only
bounds: { xMin: -27.45, xMax: 28.45, yMin: -14.45, yMax: 14.45 }   # where player centres may go
cells: { xMin: -27, xMax: 28, yMin: -14, yMax: 14 }                # the drawn grid of cells
orchards:                     # one or more, inside cells and bounds
  - { id: orchard, xMin: -27, xMax: 28, yMin: -14, yMax: 2 }
rivers:                       # one or more; an orchard and a river may not share a cell
  - { id: river, xMin: -27, xMax: 28, yMin: 6, yMax: 14 }
walls:                        # rectangles players cannot enter; default none
  - { xMin: -8.5, xMax: 8.5, yMin: 3.75, yMax: 4.25 }
starts: { mode: random, in: orchards }   # in: orchards | rivers | everywhere | a list of orchard and river ids
```

- An orchard may list `rivers: [<river ids>]`. Its growth rule then counts only the trash in those
  rivers (default: all rivers). `two-orchards.yaml` gives each orchard its own river.
- Fixed starting points, one per seat in seat order:
  `starts: { mode: fixed, points: [[-10, -5], [10, -5], [-10, -10], [10, -10]] }`. There must be at
  least `group.size` points, clear of walls and of each other.
- Put walls on half-unit lines (`3.75`, `-8.5`), so that each cell is either clear of a wall or
  not. No item ever appears on a cell it would share with a wall.
- The shipped maps: `open-field` (the 2023 field), `two-orchards` (two halves, each orchard fed by
  its own river) and `inner-walls` (a fence along the bank with two gaps, and two rocks).

## Studies

A study ties a platform, the steps, the questions and the conditions together. The study's id is
its address: `/s/<id>`. Fields without a default: `id`, `title`, `platform` and `conditions.list`.

```yaml
# config/studies/reference.yaml: every field of a study
id: reference                 # the file name, and the address /s/reference
title: Orchard study, spring pilot   # for researchers only (admin pages, export); participants never see it
platform:                     # where participants come from: docs/PLATFORMS.md
  kind: prolific
  completion:                 # one Prolific completion code per outcome, letters and digits
    completed: { code: C1ABCD }
    no_group: { code: C2ABCD }
    dropped: { code: C3ABCD }
    failed_quiz: { code: C4ABCD }
    declined: { code: C5ABCD }
  idPattern: "[A-Za-z0-9]{24}"     # what a Prolific id looks like
conditions:
  assign: balanced            # balanced | random | fixed (always the first in the list)
  list: [starvation-2024]     # files in config/conditions/
device:
  desktopOnly: true           # phones and tablets are asked to use a computer
  minWidth: 900               # narrower windows are asked to widen, in CSS pixels
consent: content/consent-example.md   # a Markdown file in config/content/; needed while steps.consent is on
pay:
  base: "£3.00"               # shown as written; "" for none
  bonusPerPoint: 0.02         # per point of the game's total, in currency; 0 for no bonus
  currency: GBP               # three capital letters; needed when bonusPerPoint is more than 0
  waitingNote: "You are paid for the time you wait."   # on the waiting screen, and in the past tense on the no-group done screen
steps: { consent: true, pre: true, instructions: true, quiz: true, practice: true, post: true }
questions:
  pre:
    - { id: age, type: number, text: "How old are you?", min: 18, max: 100, unit: years }
  post:
    - { id: decided, type: text, long: true, text: "How did you decide what to do in the game?" }
instructions:
  overrides: {}               # replace a page's title or text, by page id (below)
quiz:
  auto: true                  # questions made from the condition's rules
  attempts: 2                 # tries before the session ends with failed_quiz; 1 to 10
  extra: []                   # your own questions (below)
practice:
  durationSeconds: 60         # a practice round in the browser, under the condition's rules
  bots: []                    # computer players in practice, on seats 2, 3 and on, e.g. [{ policy: greedy }]
waiting:
  maxWaitSeconds: 480         # the longest anyone waits for a group
  readySeconds: 15            # the time to press Start once a group is ready
  onShortfall: start_smaller  # when the longest wait runs out: start_smaller | fill_bots | release
  fillBot: { policy: human_like }   # the computer player fill_bots seats; see "Fill empty seats"
after:
  redirect: null              # completed sessions go here instead of back to the platform (another survey)
audio:
  enabled: true               # small sounds, with a mute button
onInterrupted: completed      # the outcome whose code a person gets when the server stops their game
onDevice: declined            # for old data only: a device problem never ends a session now
```

- **Steps.** Waiting, the game and the done screen always happen. Each of the six optional steps
  can be turned off. A step that is on needs its content: `pre` and `post` need questions,
  `consent` needs the consent file, and `quiz` needs `quiz.auto` or `quiz.extra`.
- **Conditions.** `balanced` gives each new session the condition with the fewest sessions so
  far, leaving out sessions that ended `declined` or `failed_quiz`. The condition is chosen when
  the session starts, because the instructions, quiz and practice depend on it, and never changes.
- **Pay.** The pay page of the instructions says "You receive £3.00 for taking part. You also
  receive £0.02 for each point you score."
  The bonus in the export is the game's total times `bonusPerPoint`, never below 0, rounded to a
  cent. Each session is paid at the rate of the study file it started on.
- **Waiting.** When enough people are there for a game, they get a ready check of `readySeconds`.
  When the longest-waiting person reaches `maxWaitSeconds`: `start_smaller` starts a game with
  whoever is there if they are at least `group.min` (computer players counted); `fill_bots` starts
  with whoever confirms and gives the empty seats to `fillBot`; `release` ends their sessions
  with the `no_group` outcome. Anyone can also choose to leave the waiting room, which ends with
  `no_group` too. The waiting screen counts people only.
- **After.** `after.redirect` sends completed sessions to another page, such as a survey. It must be
  a full `https://` address and may use `{participant_id}`, `{player_id}`, `{game_id}`,
  `{condition}`, `{session_id}` and `{code}` (the platform's completion code, so the survey can
  pass it on). Other outcomes still go back to the platform.
- **Interrupted.** A game the server had to stop (a crash, or a restart that could not wait) ends
  its players' sessions with `interrupted`; they get the code of `onInterrupted`.

### The platform block

| kind | fields (default) |
|---|---|
| `prolific` | `completion`: a code for each of `completed`, `no_group`, `dropped`, `failed_quiz`, `declined` (all five needed); `idPattern` (`[A-Za-z0-9]{24}`) |
| `sona` | `creditUrl` (needed): SONA's credit link with `{id}` where the survey code goes; `idParam` (`id`); `creditFor` (every outcome); `idPattern` (`[A-Za-z0-9_-]{1,64}`); `name` (`SONA`), what participants call the system |
| `generic` | `idParam` (needed): the link parameter with the participant's id; `redirect` (needed): where everyone goes at the end, with `{id}` and `{outcome}`; `idPattern` (`[A-Za-z0-9_.-]{1,64}`); `name` (none), for the button "Back to ..." |
| `lab` | `idParam` (`participant`); `idPattern` (`[A-Za-z0-9_-]{1,40}`); `idLabel` (`Participant ID`), the label of the field the researcher types into |

`idPattern` is a regular expression the whole id must match. Links must be full `https://`
addresses (`http://localhost` is allowed for testing). What each platform does is in
`docs/PLATFORMS.md`.

### Questions

Questions go in `questions.pre` (before the instructions) and `questions.post` (after the game).
Every question has:

| field | default | meaning |
|---|---|---|
| `id` | needed | small letters, digits and `_`, starting with a letter; it becomes a column name, so it must be unique in the study |
| `type` | needed | `single`, `multi`, `likert`, `slider`, `number` or `text` |
| `text` | needed | the question |
| `help` | none | a short note under the question |
| `required` | `true` | `false` lets the participant leave it empty |
| `page` | `1` | questions with the same number are shown together, pages in increasing order; each page is saved when the participant goes on, so answers on an early page are kept even if the session ends before the last |

And by type:

```yaml
# config/studies/question-types.yaml: every kind of question, with every option
id: question-types
title: Every kind of question
platform: { kind: lab }
conditions: { list: [test-short] }
steps: { consent: false, instructions: false, quiz: false, practice: false }
questions:
  pre:
    - id: role
      type: single
      text: "What do you think you will do most?"
      help: "Choose the closest."
      choices: [Eat oranges, Take out trash, Both]        # stored as eat_oranges, take_out_trash, both
    - id: attention
      type: single
      text: "To show that you are reading, please choose Rarely."
      choices: [Never, Rarely, Sometimes, Often, Always]
      expected: rarely        # makes it an attention check: recorded as passed or not, never blocks anyone
    - id: did
      type: multi
      text: "Which of these have you done before?"
      choices:
        - { value: online_game, label: "Played an online game" }   # chooses the stored value
        - { value: study, label: "Taken part in a study" }
        - { value: neither, label: "Neither" }
      minPicks: 1
      maxPicks: 2
      required: false
  post:
    - id: rely
      type: likert
      text: "I could rely on the other players."
      scale: 7                # 2 to 11 points, stored as 1 to scale
      labels: ["Strongly disagree", "Strongly agree"]
      middle: "Neither"       # odd scales only
    - id: own_cleaning
      type: slider
      text: "About how much of your time did you spend taking out trash?"
      min: 0
      max: 100
      step: 1
      labels: ["None of it", "All of it"]
      unit: "%"               # there is no starting value, so nobody is anchored by where it starts
    - id: age
      type: number
      text: "How old are you?"
      min: 18
      max: 100
      integer: true           # false allows decimals
      unit: years
      page: 2
    - id: decided
      type: text
      text: "How did you decide what to do in the game?"
      long: true              # a large box instead of one line
      maxLength: 2000         # default 200, or 2000 when long
      page: 2
```

- A choice written as its label is stored as the label in small letters with `_` for spaces and
  other signs: "Prefer not to say" is stored as `prefer_not_to_say`. `expected` takes that stored
  value. Write `{ value, label }` to choose the stored value yourself.
- `minPicks` and `maxPicks` (multi): 1 or more, at most the number of choices.
- Free-text answers are kept out of `answers.csv` and go to `private/answers_text.csv` in the
  export, because people often type their id or name there.

### Quiz questions

With `quiz.auto: true` the quiz asks about the rules of the participant's condition: moving, the
points for an orange and for trash, how oranges grow, and, when they are on, health, running out
and the punishment key. Every answer must be right to pass; a participant who is wrong sees which
rule they missed and tries again, up to `quiz.attempts` tries. Add your own questions with
`quiz.extra`:

```yaml
quiz:
  extra:
    - id: bonus_rule          # small letters, digits and _; not one of the generated ids (rule_moving, rule_orange_points,
                              # rule_trash_points, rule_growth, rule_health_orange, rule_health_zero, rule_punishment)
      text: "How is your bonus worked out?"
      choices: ["From your own points", "From the group's points", "It is the same for everyone"]
      answer: "From your own points"    # the right choice, by its label or its stored value
      explanation: "Your bonus comes from your own points in the game."   # shown when the answer was wrong
```

Extra questions are asked in every condition of the study, after the generated ones.

### Instruction text

The instructions are made from the condition's rules: every number on them comes from the
settings, and each rule's page appears only when the rule is on. The pages, in order:

| page id | title | shown |
|---|---|---|
| `field` | The field | always |
| `moving` | Moving | always |
| `oranges` | Oranges | always |
| `trash` | Trash | always |
| `growth` | How oranges grow | always |
| `others` | Other players | always |
| `health` | Health | with starvation |
| `out` | Running out of health | with starvation |
| `punishment` | the key, such as The space bar | with punishment |
| `game` | How the game runs | always |
| `screen` | On the screen | always |
| `pay` | Payment | when `pay.base` or `pay.bonusPerPoint` is set |

`instructions.overrides` replaces a page's title, its text, or both. The text is a list of
paragraphs:

```yaml
instructions:
  overrides:
    field: { title: "Welcome to the orchard" }
    trash:
      body:
        - "Trash floats down the river. Walk into a piece to take it out."
        - "Taking out trash gives no points."
```

Your text is shown as written, in every condition of the study, so it can say something that is not
true in one of them or leave out what the quiz asks. `npm run validate` warns when the study's
conditions would show different text on that page, and names each quiz question that asks about
what the page said, so you can check that your text still says it. Never describe what a good
strategy is, and never call the key a punishment on participant screens.

## Recipes

Each recipe is a change to a file. Make a new condition file for each version rather than editing
one in use, and list it in a study.

**Group size.** Three seats, and a smaller game of two when the wait runs out:

```yaml
group: { size: 3, min: 2 }
```

With `group.min` equal to `group.size`, `start_smaller` can never start a smaller game, and
validate warns. For testing alone, `group: { size: 1, min: 1 }`.

**Another map.** `map: two-orchards`. To make a new one, copy `config/maps/open-field.yaml` to a new
name, change it, and name it in the condition.

**Hidden scores.** Each player sees only their own score, or none:

```yaml
hud: { scores: own }    # or none
```

`hud.timer: false` hides the clock on the screen only; the browser still knows the time.

**Trash rate.** Trash is the main difficulty control. Twice as fast as 2023:

```yaml
trash:
  interval: { min: 0.5, max: 1 }
```

**Growth limit.** Oranges stop at 3 pieces of trash instead of 5, or slow down gradually:

```yaml
oranges:
  growth: { maxTrash: 3 }
  # growth: { mode: linear, fullAtTrash: 0, zeroAtTrash: 10 }
```

Try a change with the simulator before people play it (`docs/VERSIONS.md`, "Checking a version").

**No starvation (the 2023 game).** `starvation: { enabled: false }`. Nobody can run out, and the
health pages and quiz questions go away.

**Punishment.** Anyone may press Space to freeze the nearest other player within 3 units for 5
seconds, at a cost of 1 point:

```yaml
punishment:
  enabled: true
  cost: { points: 1 }
  effect: { freezeSeconds: 5 }
```

Only one leader may press: `who: leader` and `leaderSeat: 1`. The leader's seat is always given to a
person. To take points instead of freezing: `effect: { points: 3, freezeSeconds: 0 }`. Each use is
an event in the data with both players (`punish`, and `punish_miss` for a press that did nothing).

**Rounds.** Two rounds of 150 seconds with a 15-second break, scores added up:

```yaml
rounds: { count: 2, durationSeconds: 150, breakSeconds: 15 }
```

Every round uses the same rules and map. A game this long lasts 2 x (5 + 150) + 15 = 325 seconds.
A restart lets running games finish for `DRAIN_SECONDS` (360 by default), so a condition longer
than that needs a longer drain (`docs/DEPLOY.md`); the server warns at start.

**Two conditions in one study.** Each new participant gets the condition with the fewest sessions:

```yaml
conditions: { assign: balanced, list: [starvation-2024, punishment-freeze] }
```

Each condition has its own waiting room, so people of different conditions never play together.

**SONA.** See `docs/PLATFORMS.md`:

```yaml
platform:
  kind: sona
  creditUrl: "https://example.sona-systems.com/webstudy_credit.aspx?experiment_id=123&credit_token=abc123&survey_code={id}"
```

**Fill empty seats with computer players.** When the wait runs out, whoever confirms plays and
computer players take the empty seats:

```yaml
waiting:
  maxWaitSeconds: 300
  onShortfall: fill_bots
  fillBot: { policy: cleaner, hungerBelow: 20 }
```

Under starvation, give the fill bot a `hungerBelow`. A computer player that does not eat when
hungry can run out of health early, and validate warns about it. In the engine, with the default
rules and 200 games each, a fill bot on seat 4 next to three computer players that keep the river
clean (`step_in_early` with `hungerBelow: 10`, standing in for careful people) ran out of health in
this share of games:

| `fillBot` | ran out | median time out |
|---|---|---|
| `{ policy: cleaner }` | every game | 30 s (it never stops cleaning to eat) |
| `{ policy: cleaner, hungerBelow: 10 }` | 31% | 104 s |
| `{ policy: cleaner, hungerBelow: 15 }` | 10% | 155 s |
| `{ policy: cleaner, hungerBelow: 20 }` | 2% | 196 s |
| `{ policy: human_like }` (the default) | 25% | 158 s |
| `{ policy: human_like, hungerBelow: 10 }` | 15% | 252 s |

Next to three `human_like` players, who let the river fill up, everyone ran out in nearly every
game, the fill bot included (median 58 s for a `human_like` fill bot, 76 s for a cleaner with
`hungerBelow: 10`). So how long a fill bot lasts depends most on whether its group keeps the river
clean. A cleaner also changes the game for the people with it, since it takes out trash for them.
`npm run sim -- --condition starvation-2024 --bots hhhh` and `--bots cccc --hunger-below 15` show
whole groups of one policy. With `bots.disclose: true` (the default) computer players are labelled,
and the instructions say that computer players may take empty places.

**Your own text.** See "Instruction text" above. **Extra questions and quiz items.** See
"Questions" and "Quiz questions" above.

## The play site

The public play site (`docs/PLAY.md`) is the same server started a second time with `SITE=play`,
with its own data folder and admin token. It reads `config/play/` and the shared `config/maps/`,
and no study file. The research server never reads `config/play/`, so a mistake there can never
stop a study. A change needs a restart of the play site, as every config change does.
`config/maps/` and `config/bots/` are shared: a change made there for the play site also changes
the research server's future games once it restarts (games already played keep their own copy of
the map and the rules).

`config/play/play.yaml` holds everything about the play site: its name, the sentence of its link
preview, the credit and the notice on the first page, the rules people can choose, the computer players, the groups of them, the instruction pages, the
practice round, the limits, and how long games are kept. This block lists every field at its
default, so an empty file plays exactly like this:

```yaml
# config/play/play.yaml: the play site, every field at its default
name: Clean Up                # the first page's heading, every tab's title, the phone page and link previews
description: "A short game in your browser: eat oranges in an orchard, and take trash out of the river so that they keep growing."   # one sentence for link previews
credit:                       # one quiet line on the first page, or null; link.text is a part of text that links
  text: "Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and its code is open."
  link: { text: "its code is open", url: "https://github.com/Miandari/river-commons-game" }
notice:                       # shown on the landing page (section 8); {keepDays} is data.keepDays
  title: What is recorded
  body:
    - "Each game is recorded: every key press and everything that happens on the field, so the game can be played back."
    - "This page keeps a random id in your browser so that you can get back to your game. It does not ask who you are."
    - "A name you type in a group of friends is shown only to the players in that group. It is not saved."
    - "Games are kept for {keepDays} days to check that the site works. They are not used for research."
  link: { text: "About this project", url: "https://miandari.dev/#clean-up-game" }   # or null
rules:                        # the first is the default
  - { id: points, condition: play-points, label: Points, description: "Eat oranges to score points. Nobody runs out." }
  - { id: health, condition: play-health, label: With health, description: "Your health falls every second and an orange fills it up again. At 0 you are out for the rest of the game." }
kinds:                        # the computer players a group is made of
  people_like:  { label: People-like, about: "Goes to the river and leaves it at random, as often as people did in a 2023 study.", bot: { policy: human_like, params: { wait: edge } }, hungerBelow: 10 }
  eater:        { label: Eater, about: "Only eats oranges. It never takes out trash.", bot: { policy: greedy, params: { wait: edge } } }
  helper:       { label: Helper, about: "Takes out trash whenever there is some, and eats when the river is clean.", bot: { policy: cleaner, params: { wait: edge } }, hungerBelow: 15 }
  fixer:        { label: Last-minute fixer, about: "Takes out trash only when one more piece would stop the oranges, and only if nobody else is in the river.", bot: { policy: step_in_early, params: { wait: edge } }, hungerBelow: 10 }
  late_cleaner: { label: Late cleaner, about: "Eats until the oranges have stopped growing and are all gone, then takes out trash.", bot: { policy: wait_for_failure, params: { wait: edge } }, hungerBelow: 10 }
solo:
  presets:                    # in the order shown; the first is the default; each fills every seat but the person's
    - { id: people_like, label: People-like, description: "They come and go from the river as often as people did in a 2023 study.", seats: [people_like, people_like, people_like] }
    - { id: eaters, label: Only eaters, description: "They only eat oranges. The oranges soon stop growing unless you take out trash.", seats: [eater, eater, eater] }
    - { id: helpers, label: Helpers, description: "They take out trash whenever there is some.", seats: [helper, helper, helper] }
    - { id: fixers, label: Last-minute fixers, description: "They take out trash only just before the oranges would stop growing.", seats: [fixer, fixer, fixer] }
    - { id: mixed, label: Mixed, description: "A people-like player, an eater and a helper.", seats: [people_like, eater, helper] }
    - { id: surprise, label: Surprise me, description: "Three computer players picked at random. You find out after the game.", surprise: [people_like, eater, helper, fixer, late_cleaner] }
friends:
  sizes: [4, 3, 2]            # players in a game, people and computer players; the first is the default
  fill: [people_like, helpers, eaters, mixed, surprise]   # presets that can fill empty places; the first is the default
instructions:
  pages: [field, moving, oranges, trash, growth, others, health, out, screen]   # page ids (docs/CONFIG.md); health and out show only with health
  overrides: {}               # as a study's instructions.overrides
practice: { durationSeconds: 45, bots: [] }
device: { minWidth: 900 }     # play always needs a computer
audio: { enabled: true }
limits:
  games: 10                   # play games running at once with a person playing (a key press in the last minute), or started in the last 10 s
  allGames: 15                # play games running at once, counting those nobody plays any more
  lobbies: 500                # friends lobbies open at once, counted once someone has joined its lobby connection
  loopDelayMs: 40             # no new play game while the play site's event loop is this late (p99 over 10 s)
  minFreeMegabytes: 5000      # no new play game while the disk has less free space than this
  perAddress: { games: 3, lobbies: 8, lobbiesPerHour: 20, startsPerHour: 60, codeTries: 200, wrongCodes: 10, newVisitorsPerHour: 100 }
  lobbyIdleMinutes: 30        # a lobby with no game started for this long closes
  lobbyHours: 3               # a lobby closes this long after it was made (after its game, if one runs)
data:
  keepDays: 30                # a play game keeps its full record this long (section 6)
  keepGames: 3000             # and at most this many games keep their full record (about 1.2 MB each)
```

- **name**: what the play site is called, "Clean Up" (the name the research literature uses for
  the game). One line, at most 40 characters. It is the first page's heading, every tab's title
  ("Ready to play: Clean Up"), the phone page's heading ("Clean Up needs a keyboard") and the link
  preview's title. The browser gets it with the visit answer; no page writes it. The studies keep
  "The orchard game".
- **description**: one sentence, on one line of at most 200 characters, for link previews and
  `<meta name="description">` (`docs/PLAY.md`, "Link previews"). Previews show a picture too when
  the play site has a `PUBLIC_URL`.
- **credit**: one quiet line on the first page and the phone page about where the game comes from,
  or null for none. `text` is the line; `link`, or null, is `{ text, url }`, where `text` is a part
  of the line (there once) that becomes the link and `url` a full `https://` address. It may use
  the word cooperation, which describes what the original game was made to study; the rest of the
  play file may not.
- **rules**: the first is the default. Each names a condition file in `config/play/conditions/`.
  Its `label` and `description` are shown on the pages.
- **kinds**: the computer players a group is made of. `bot` is the engine's computer player
  (`policy`, and `params`; see "Computer players" above). The shipped kinds set `params: { wait:
  edge }`, so they stand still against the field's edge when there is nothing to chase instead of
  shaking on the middle line. `hungerBelow` is added only under rules with health, so one kind
  works under both rules. `label` and `about` are what the result shows after the game.
- **solo.presets**: the groups people choose from, in the order shown; the first is the default.
  Each has either `seats` (one kind per seat after the person's, in seat order) or `surprise` (each
  seat gets a kind drawn at random from the list, at each game). The pages never say which kinds
  a group holds before the game.
- **friends.sizes**: how many players a game with friends may have, people and computer players
  together; the first is the default. **friends.fill**: the groups that can fill empty places, the
  first the default. Create and the lobby's Change list them in the order of `solo.presets`, as
  Ready does, whatever their order here. A lobby uses the chosen group's kinds in order, for as
  many places as are empty.
- **instructions.pages**: the pages shown, by id (as in "Instruction text" above). `health` and
  `out` show only under rules with health. Never `pay` or `punishment`. **instructions.overrides**:
  as a study's.
- **practice**, **device**, **audio**: as a study's. The play site always needs a computer.
- **limits**: see `docs/PLAY.md` section 7. `games` counts play games started in the last 10
  seconds or with a person playing in them (a key press in the last minute, or out of health and
  watching, and 20 seconds after); `allGames` every play game. A game nobody presses a key in for a
  minute stops. `lobbies` counts lobbies someone has joined the lobby room of; one nobody joins
  closes after 25 seconds. `loopDelayMs` and `minFreeMegabytes` stop new games while the server is
  slow or its disk is nearly full. `perAddress` counts by network address, in memory only:
  `lobbiesPerHour` the lobbies made, `codeTries` the refused joins by code (malformed, or naming no
  open game) and `wrongCodes` the wrong codes, both over 10 minutes; joins that work never count. A
  lobby closes after `lobbyIdleMinutes` with no game started, and `lobbyHours` after it was made.
- **data**: a play game keeps its full record (every event and position, and its bundle) for
  `keepDays` days, and only the newest `keepGames` games keep it. After that its results stay.
- **notice**: shown under the buttons of the first page, in quiet text. `{keepDays}` is filled in
  with `data.keepDays`. `link` is null or `{ text, url }` with a full `https://` address; as
  shipped, "About this project" to https://miandari.dev/#clean-up-game. The words are a draft:
  decide them, and check with your institution, before you post the link.

The two rules' conditions:

```yaml
# config/play/conditions/play-points.yaml
# The play site's default rules: the 2023 game (points only, nobody runs out), 3 minutes.
id: play-points
label: Play site, points only (2023 rules), 3 minutes
group: { size: 4, min: 2 }
rounds: { durationSeconds: 180 }
oranges: { initial: 8 }      # the field starts with 8 oranges, so the first seconds look like a game
starvation: { enabled: false }
bots: { disclose: true, coordinate: true }
```

```yaml
# config/play/conditions/play-health.yaml
# The play site's "with health" rules: the 2024 starvation rule (the defaults), 3 minutes.
id: play-health
label: Play site, with health (2024 rules), 3 minutes
group: { size: 4, min: 2 }
rounds: { durationSeconds: 180 }
oranges: { initial: 8 }      # the field starts with 8 oranges, so the first seconds look like a game
bots: { disclose: true, coordinate: true }
```

Both start with 8 oranges on the field (`oranges.initial`), so a game's first seconds, and the
first page's picture of them, look like a game. A play condition is an ordinary condition, checked
as every other, with these rules: one round,
no punishment, `starvation.whenOut: watch`, `bots.disclose: true`, no `bots.seats` (the play file
decides the computer players), and `group.size` at least the largest of `friends.sizes`.

`npm run validate` checks the files of the site `SITE` names: with `SITE=research` today's files,
with `SITE=play` only `config/play/` and the maps it uses, and with `SITE` unset (the repository's
check) both. It prints `Play site: 2 rules, 6 groups.`, or `Play site: no config/play/play.yaml.`
when there is none. With both, a problem in `config/play/` is listed apart: "1 problem in
config/play/. The play site cannot start until it is fixed. The research server can." Beyond every
field's type and the rules above, it refuses: a group with both `seats` and `surprise` or neither,
an unknown kind, `seats` that do not fill every seat but the person's under every rule, a
`friends.fill` that names no group, a size outside 2 to `group.size`, a computer player that does
not work under a rule, a `bot.params.wait` other than `middle` or `edge`, a `hungerBelow` above a
rule's `maxHealth`, the `pay` or `punishment` page, a practice round that does not fit, a notice
placeholder other than `{keepDays}`, a link that is not `https://`, a `name` or `description` on
more than one line or too long, a `credit.link.text` that is not in `credit.text` exactly once, a
limit that is not a whole
number of 1 or more, `allGames` below `games`, and a study file called `play` or with
`platform.kind: play`. It warns about a kind with no `hungerBelow` under health (but `greedy`,
which only eats), an override the pages do not use or that differs between ways of playing, and an
em dash or a dash between words (" - "), an exclamation mark or the words cooperate, fair, punish
or commons in the play file's words (the name, the description, the credit, the labels and
descriptions, the notice) or the built pages; the credit alone may say cooperation.

**Recipes.** A new group: add a preset to `solo.presets` (and its id to `friends.fill` to offer it
for empty places). A new kind of computer player: add it to `kinds`, then use it in a group.
Stop new play games now, before a big study session say: **Pause play** in the play site's admin
pages; running games finish, and **Resume play** opens it again.

## Limits

- **Every round of a game uses the condition's rules.** A different map or rule in round 2 cannot
  be made with the files. Use one condition per rule set, in different games.
- **A study's text and questions are the same in all its conditions.** Instruction overrides,
  extra quiz questions and the questions before and after apply to every condition the study
  lists. For text that differs by condition, make one study per condition (each has its own link
  and codes, and the platform splits people between them).
- **The study title is for researchers only.** It appears in the admin pages and the export.
  Participants see "The orchard game" in the tab title and never the study's title.
- **What cannot be hidden from a browser.** `hud.timer: false` hides the clock on screen only. With
  `hud.scores: all`, a score going up tells everyone that player ate an orange.

## Changing files during a study

1. **Check.** Run `npm run validate`. On the server, `npm run validate -- --data <DATA_DIR>` also
   names any study or condition file that sessions in its database use but that is gone.
2. **Restart.** The server reads the files only at start. When it stops:
   - new participants see "Not open right now"; the page tries again by itself and goes on once the
     server is back;
   - people reading, answering or practising carry on after a short pause, without losing anything;
   - people in the waiting room keep their place and their wait clock; no new group forms until the
     server is back, and a ready check under way ends without a game;
   - running games may finish, for up to `DRAIN_SECONDS` (360 by default). A game still running
     after that is stopped, and its players get the `onInterrupted` outcome.

   So restart when the admin overview shows no game running. `docs/DEPLOY.md` (steps 12 and 13) has
   the commands and the safe order: pause on the platform, pause in the admin pages, wait for the
   games to end, restart, resume.
3. **What a change does to people already in.** A session keeps its condition. Its completion codes,
   and its bonus rate in the export, are those of the study file it started on. Everything it has
   not reached yet comes from the files as they are now: the questions, instructions, quiz, practice
   and waiting rules, and the rules of its game. A game already played keeps the settings it was
   played with.
   - To change the rules, add a new condition file and list it instead of the old one. Two versions
     of a condition under one name are told apart in the export only by their settings hash.
   - To change the pay, make a new study (a new file and id, so a new link), or change it only when
     nobody is under way: someone who started before the change is paid the old rate even if they
     read the new one on the pay page.
   - Take a condition out of `conditions.list` rather than deleting its file. A deleted or renamed
     study or condition file that sessions use is served from the database's copy, so those people
     can finish, and it is given to nobody new. The server and `validate -- --data` name such files.
4. **Pause.** Pausing a study in the admin pages turns away new participants only. Everyone already
   in goes on, and people waiting can still be put into games.
5. **Export.** The admin overview's "Download data" works at any time, also during games.

The full checklist for a study day is in `docs/STUDY-DAY.md`.

## Previewing a version

Try a version on your own computer, never on the live server, so test sessions never reach the
study's data. With the repository set up (`README.md`):

```sh
npm run validate
DATA_DIR=$(mktemp -d) npm run dev
```

Then open `http://localhost:5173/s/<study id>` with the ids the platform would send (for Prolific,
`?PROLIFIC_PID=<24 letters or digits>&STUDY_ID=<24>&SESSION_ID=<24>`). For a game, open as many
windows as the condition has seats, each with other ids, or use a preview copy of the study whose
empty seats are filled (`docs/VERSIONS.md`, "Playing it"). Each run of `mktemp -d` gives a new,
empty data folder, so every preview starts from nothing.
