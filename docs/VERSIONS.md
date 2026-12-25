# Making a new version of the game

A version of the game is made of files, never of code. This page walks through seven versions,
from the file to a game you can play on your own computer, and says how to check each one before
people play it. Every field, its default and what it allows are in `docs/CONFIG.md`.

## Which file to change

| to change | edit | example |
|---|---|---|
| the rules: group size, rounds, trash, oranges, health, punishment, what the screen shows, computer players | a condition, `config/conditions/<id>.yaml` | `two-rounds.yaml` |
| the field: orchards, rivers, walls, where players start | a map, `config/maps/<id>.yaml`, named by a condition's `map:` | `two-orchards.yaml` |
| the platform, the steps, the questions, the pay, the waiting room, which conditions | a study, `config/studies/<id>.yaml` | `pilot-prolific.yaml` |
| the consent text | a Markdown file in `config/content/`, named by a study's `consent:` | `consent-example.md` |
| the words of an instruction page | the study's `instructions.overrides` | `docs/CONFIG.md`, "Instruction text" |

A condition lists only what it changes from the defaults (the 2023 game with the 2024 starvation
rule). A study lists its conditions, and a participant gets one of them for good when the session
starts. The instructions, the quiz and the practice round are made from that condition's rules, so
a new rule needs no new text: the pages and the quiz questions follow the numbers in the file.

Work in this order for each version:

1. Write the condition (and the map, if the field changes).
2. Write or change the study that lists it.
3. `npm run validate`, and fix what it names.
4. Try the rules with the simulator, if the change could make the game much harder or easier.
5. Play it on your own computer.

## Version a: three players, two orchards, own score only

Three seats, on the field with two orchards (each grows only while its own river is clean), and
each player sees only their own score. When the wait runs out, two people may start without the
third.

```yaml
# config/conditions/three-two-orchards.yaml
# Three players on two orchards, each fed by its own river. Each player sees only their own score.
id: three-two-orchards
label: Three players, two orchards, own score only
map: two-orchards
group: { size: 3, min: 2 }
hud: { scores: own }
```

A Prolific study for it. The codes come from the study's page on Prolific, one per outcome
(`docs/PLATFORMS.md`):

```yaml
# config/studies/orchards-a.yaml
id: orchards-a
title: Two orchards, own score only (pilot)
platform:
  kind: prolific
  completion:
    completed: { code: CA7Q2DNE }
    no_group: { code: CA7Q2NGR }
    dropped: { code: CA7Q2DRP }
    failed_quiz: { code: CA7Q2QZF }
    declined: { code: CA7Q2DCL }
conditions: { assign: fixed, list: [three-two-orchards] }
consent: content/consent-example.md
pay: { base: "£2.50", bonusPerPoint: 0.02, currency: GBP, waitingNote: "You are paid for the time you wait." }
questions:
  pre:
    - { id: age, type: number, text: "How old are you?", min: 18, max: 100, unit: years }
  post:
    - id: others_cleaned
      type: likert
      text: "How much did the other players take trash out of the rivers?"
      scale: 7
      labels: ["Not at all", "A great deal"]
    - { id: decided, type: text, long: true, text: "How did you decide what to do in the game?" }
waiting: { maxWaitSeconds: 480, onShortfall: start_smaller }
```

What changes for participants, without any text of yours: the field page says the field has two
orchards at the bottom and two rivers at the top and that each game has 2 to 3 players, the growth
page says each orchard counts only the trash in its own river, and the screen page says they see
their own score but not the scores of the others.

## Version b: a harder game

Trash comes twice as fast as in 2023, and oranges stop at 3 pieces of trash instead of 5:

```yaml
# config/conditions/fast-trash.yaml
# Trash every 0.5 to 1 seconds, and oranges stop growing at more than 3 pieces of trash.
id: fast-trash
label: Trash twice as fast, oranges stop at 3
trash:
  interval: { min: 0.5, max: 1 }
oranges:
  growth: { maxTrash: 3 }
```

A change of difficulty is worth trying in the simulator first (see "Checking a version"). Here,
with four `step_in_early` computer players that eat when their health is under 10, the default
rules give about 184 oranges a game and 3% of players run out of health. `fast-trash` gives about
54 oranges, 22% of players run out (half of those within 58 seconds), and in 30 of 200 games every
player does. So this version is much harder, not a little harder.

## Version c: a key that freezes, at a cost

Anyone may press Space to freeze the nearest other player within 3 units for 5 seconds. Each press
that reaches someone costs the presser 1 point:

```yaml
# config/conditions/costly-freeze.yaml
# Pressing Space freezes the nearest other player within 3 units for 5 seconds and costs 1 point.
id: costly-freeze
label: Costly freeze (1 point, 5 seconds)
punishment:
  enabled: true
  cost: { points: 1 }
  effect: { freezeSeconds: 5 }
```

The instructions get a page about the key, titled "The space bar", with a demo of a press, and the
quiz asks about it. The text describes what the key does and never calls it a punishment. To give
the key to one player only, add `who: leader` and `leaderSeat: 1`. The computer players never press
the key, so the simulator cannot show what it does: play it.

## Version d: two rounds

Two rounds of two minutes, with a 15-second break. Scores add up over both rounds:

```yaml
# config/conditions/two-short-rounds.yaml
# Two rounds of 120 seconds with a 15-second break; scores carry over.
id: two-short-rounds
label: Two rounds of two minutes
rounds: { count: 2, durationSeconds: 120, breakSeconds: 15, carryScores: true }
```

Each round starts the field again: no items, new starting places, full health. In the data, each
round is also a game of its own in the 2023-format file (`docs/DATA.md`, "Several rounds").

**What cannot be made:** a different map or rule in round 2. Every round of a game uses the
condition's rules. The nearest you can do with files is two conditions, one per rule set, in
separate games.

## Version e: SONA, two conditions

A SONA study for course credit, giving each new participant the condition with the fewer sessions:
the default rules, or the costly freeze of version c. There are no questions before the game.

```yaml
# config/studies/orchards-sona.yaml
id: orchards-sona
title: Orchard study, credit, freeze or not
platform:
  kind: sona
  creditUrl: "https://example.sona-systems.com/webstudy_credit.aspx?experiment_id=123&credit_token=abc123&survey_code={id}"
conditions: { assign: balanced, list: [starvation-2024, costly-freeze] }
consent: content/consent-example.md
pay: { base: "1 course credit", waitingNote: "You receive your credit whether or not a group forms." }
steps: { pre: false }
questions:
  post:
    - { id: decided, type: text, long: true, text: "How did you decide what to do in the game?" }
```

Copy the credit link from the study's page in SONA and put `{id}` where it ends in
`survey_code=XXXX`. Until you do, validate warns that the address is an example. Each condition
has its own waiting room. The study's questions and any text of yours are shown in both
conditions.

## Version f: a short pilot with computer players and your own words

A 90-second game, computer players in the empty seats after a 2-minute wait, a different title on
the first page, a shorter trash page, and one quiz question of your own:

```yaml
# config/conditions/pilot-90s.yaml
# The default rules in a 90-second game, for a quick pilot.
id: pilot-90s
label: Pilot, 90 seconds
rounds: { durationSeconds: 90 }
```

```yaml
# config/studies/pilot-short.yaml
id: pilot-short
title: Short pilot with computer players
platform:
  kind: prolific
  completion:
    completed: { code: CP90DONE }
    no_group: { code: CP90NOGRP }
    dropped: { code: CP90DROP }
    failed_quiz: { code: CP90QUIZ }
    declined: { code: CP90DECL }
conditions: { assign: fixed, list: [pilot-90s] }
consent: content/consent-example.md
pay: { base: "£1.50", bonusPerPoint: 0.02, currency: GBP, waitingNote: "You are paid for the time you wait." }
steps: { pre: false }
questions:
  post:
    - { id: role, type: single, text: "What did you mostly do?", choices: [Ate oranges, Took out trash, Both] }
    - { id: enjoyed, type: likert, text: "I enjoyed the game.", scale: 7, labels: [Not at all, Very much] }
instructions:
  overrides:
    field: { title: "Welcome to the orchard" }
    trash:
      body:
        - "Trash floats on the river. Walk into a piece to take it out."
        - "Taking out trash gives no points."
quiz:
  extra:
    - id: bonus_rule
      text: "How is your bonus worked out?"
      choices: ["From your own points", "From the group's points", "It is the same for everyone"]
      answer: "From your own points"
      explanation: "Your bonus comes from your own points in the game."
practice: { durationSeconds: 30 }
waiting: { maxWaitSeconds: 120, onShortfall: fill_bots, fillBot: { policy: cleaner, hungerBelow: 20 } }
```

- The field page then says that computer players take the empty places if not enough people join,
  and that their labels say "(computer)" (`bots.disclose`, on by default).
- `npm run validate` names the quiz question that asks about the trash page ("The quiz still asks:
  ..."), so you can check that your text still says what the quiz asks. Your trash text replaces
  the generated one in every condition of the study.
- The fill bot here takes out trash for the people with it. Choose the fill bot with that in mind:
  `docs/CONFIG.md`, "Fill empty seats", has how long each kind lasts.

## Version g: a smaller field for pairs

A new map: 36 by 21 cells, with the orchard at the bottom and the river at the top, for groups of
two.

```yaml
# config/maps/small-field.yaml
# A smaller field, 36 by 21 cells: orchard rows -10 to 0, bank rows 1 to 3, river rows 4 to 10.
id: small-field
name: Small field
bounds: { xMin: -17.45, xMax: 18.45, yMin: -10.45, yMax: 10.45 }
cells: { xMin: -17, xMax: 18, yMin: -10, yMax: 10 }
orchards:
  - { id: orchard, xMin: -17, xMax: 18, yMin: -10, yMax: 0 }
rivers:
  - { id: river, xMin: -17, xMax: 18, yMin: 4, yMax: 10 }
walls: []
starts: { mode: random, in: orchards }
```

```yaml
# config/conditions/pairs-small-field.yaml
# Pairs on the small field, with the default rules.
id: pairs-small-field
label: Pairs on the small field
map: small-field
group: { size: 2, min: 2 }
```

`bounds` are 0.45 beyond the outer cells on every side, as on the 2023 field, so a player can reach
the items on the edge. A smaller river fills up sooner at the same trash rate, and the oranges are
nearer, so check the version in the simulator. With two `step_in_early` players that eat when their
health is under 10, the pair eats about 189 oranges a game (four such players on the 2023 field:
about 184), and almost nobody runs out of health.

## Checking a version

### 1. Validate

```sh
npm run validate
```

It checks every file in `config/` as the server does at start, and ends with "No problems found."
or a list of problems to fix. Each names the file and the field and says what is allowed:

```
conditions/fast-trash.yaml: trash.intervall: is not a known setting. Did you mean "interval"?
conditions/costly-freeze.yaml: punishment.leaderSeat: must be a seat from 1 to group.min (3), so that every game that starts has its leader
studies/orchards-a.yaml: questions.post[1].scale: must be 11 or less, but it is 12
studies/pilot-short.yaml: conditions.list[1]: there is no condition "pilot-90" (looked for conditions/pilot-90.yaml)
```

Warnings do not stop the server, but read them: a placeholder consent text, example codes or links,
a fill bot that may run out of health, instruction text that does not fit every condition, a
quiz question about a page you rewrote. To check a copy of `config/`, give its folder:
`CONFIG_DIR=/path/to/copy npm run validate`.

### 2. Simulate

The simulator plays whole games with computer players on every seat, hundreds a second, and prints
the oranges eaten and, with starvation, how many players ran out of health and when. Compare the
new condition with the one it changes:

```sh
npm run sim -- --condition starvation-2024 --bots aaaa --hunger-below 10
npm run sim -- --condition fast-trash --bots aaaa --hunger-below 10
```

```
Condition fast-trash: 200 games per mix from seed 1, on 11 threads.
Trash every 0.5 to 1 s; oranges grow while the river holds 3 pieces of trash or fewer; starvation on; bots coordinate: no.
mix              types  trash_interval  oranges     sd  people_in_river  games  deaths  died_share  median_death_t  all_died
4 step_in_early  aaaa             0.75     54.1  21.66             2.54    200    0.89        0.22              58        30
```

`oranges` is the mean number eaten per game, `deaths` the mean number of players who ran out per
game, `died_share` the share of players who did, `median_death_t` the median time they did (in
seconds of play), and `all_died` the games in which everyone did.

- `--bots` gives one letter per seat (`g` greedy, `c` cleaner, `r` wait_for_failure, `a`
  step_in_early, `h` human_like, `i` idle, `x` random); repeat it to compare mixes. Use as many
  letters as the condition has seats.
- `--hunger-below 10` makes every computer player eat when its health is under 10. Without it,
  most groups run out of health early under starvation, whatever the rules.
- `--set path=value` tries a change without a file: `--set trash.interval.min=0.5 --set trash.interval.max=1`.
- Computer players are not people. Use the numbers to compare versions with each other, not to
  predict what people will do (`docs/CHECKS.md`, "What it does not tell us").

### 3. Play it

Try a version on your own computer, never on the live server, so that test sessions never reach the
study's data. Keep files only for trying things out of `config/`: work in a copy. For example, a
study that lets you play a condition alone, with computer players in the empty seats after 15
seconds:

```yaml
# config/studies/preview.yaml
# For trying a condition alone on your own computer. Keep it out of the config/ you deploy.
id: preview
title: Preview (local only)
platform: { kind: lab }
conditions: { assign: fixed, list: [three-two-orchards] }
steps: { consent: false, pre: false, post: false }
practice: { durationSeconds: 20 }
waiting: { maxWaitSeconds: 15, onShortfall: fill_bots, fillBot: { policy: human_like, hungerBelow: 10 } }
```

```sh
cp -R config ~/orchard-preview                    # a copy, with your new files and preview.yaml in it
CONFIG_DIR=~/orchard-preview npm run validate
CONFIG_DIR=~/orchard-preview DATA_DIR=$(mktemp -d) npm run dev
```

Open `http://localhost:5173/s/preview`, type any id (letters and digits), and go through the
instructions, the quiz, the practice round, the wait and a game. For a game of people only, open
one window per seat with the study's real link and other ids each (for Prolific,
`http://localhost:5173/s/<study id>?PROLIFIC_PID=<24 letters or digits>&STUDY_ID=<24>&SESSION_ID=<24>`).
The admin pages are at `http://localhost:5173/admin`, with the token the terminal prints. A new
`mktemp -d` folder each time starts with no data. Stop the server with Ctrl-C.

What to look at:

- **The instructions.** Every number should be the one you meant, and each rule you turned on should
  have its page. Read your own text in place.
- **The quiz.** It asks about the rules of the condition; your extra questions come last.
- **The practice round.** It plays the condition's rules, alone or with `practice.bots`, in the
  browser: the quickest way to feel the speed and the trash rate.
- **The game.** What the screen shows (`hud`), the key if there is one, the end.
- **The data.** "Download data" on the admin overview, then open `games.csv` and `players.csv`
  (`docs/DATA.md`).

### 4. The code checks

A version made of files needs no code checks: `npm run validate` and playing it are enough. If you
also changed code, `docs/TESTING.md` says which checks to run.
