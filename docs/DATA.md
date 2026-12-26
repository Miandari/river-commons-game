# The data

What the server records, where it keeps it, and every file and column of an export, written for
the researcher who will analyse the data. It follows `SPEC.md` sections 5 and 12. How the server
works is in `docs/SERVER.md`; the rules that make the events are in `docs/ENGINE.md`.

## Where the data is

Everything is written by the server as it happens, in one SQLite database: `DATA_DIR/river.sqlite`.
Events, positions and a game's rows of the connections table are written at least once a second,
so a crash loses at most about a second of a game. Nothing depends on a browser staying open.

| place | what |
|---|---|
| `DATA_DIR/river.sqlite` | the database (write-ahead log: `river.sqlite-wal` and `-shm` belong to it) |
| `DATA_DIR/archive/<game_id>/` | a bundle for each game that is over: `events.csv.gz`, `positions.csv.gz`, `game.json` |
| `DATA_DIR/backups/river-<time>.sqlite.gz` | a gzipped copy of the database every `BACKUP_MINUTES` (default 30), the newest 48 kept |
| `gs://<GCS_BUCKET>/<GCS_PREFIX>/archive/...` and `.../backups/...` | the same bundles and backups, when `GCS_BUCKET` is set |

**Platform ids** (the Prolific id, the SONA id, the typed lab id, and the other ids in the study
link) are kept in one place only: the `sessions` table. Every other table, bundle and export file
uses our own ids: session ids (`s-` and 16 hex digits) and player ids (`<game_id>-p<seat>`). The
only export files with platform ids are in `private/`. The database backups, in
`DATA_DIR/backups/` and the bucket's `backups/`, are full copies of the database, so they hold the
platform ids and every free-text answer too: keep them as private as the database.

## Getting an export

```sh
npm run export -- --study pilot-prolific --out exports/pilot-2027-01    # [--data <DATA_DIR>] [--games-ended-after <ISO time>]
```

- Reads `DATA_DIR/river.sqlite` (or the folder given with `--data`) read-only, from one snapshot,
  so it can run while the server runs and never changes the database.
- `--out` must be a new folder or an empty one. The files are written next to it and moved into
  place when complete, so a failed export leaves nothing behind. Relative paths are taken from
  the folder `npm` was started in.
- Always writes `private/`. Keep that folder apart from the rest; the rest can be shared. Free-text
  answers are in `private/` too (the lab's rule: names, ids and every free-text answer stay private).
- The bonus files list every game of the study that is over, so an export made after a batch was
  paid lists that batch again. `--games-ended-after 2027-01-15T18:00:00Z` limits
  `private/prolific_bonus.csv` and `private/bonus_detail.csv` to games that ended after that time;
  `bonus_detail.csv` says which game and when each line is for. The other files keep every game.
- Prints a warning naming any interrupted game that has no results (its players have no totals and
  no bonus line) and its sessions, so that nobody is left unpaid unseen; `export.json` holds the
  same lines as `warnings`.

The admin pages offer the same export as one `.tar.gz` file (`GET /api/admin/studies/<id>/export`,
see the admin API below), named `river-<study>-<YYYYMMDD-HHMM>.tar.gz` (UTC). It leaves `private/`
out unless asked (`?private=true`, the overview's "Download with private files"); with `private/`
the name ends in `-private`: `river-<study>-<YYYYMMDD-HHMM>-private.tar.gz`.

Only games that are over are exported: ended, or stopped by the server. A game still running is
left out until it ends (its players' sessions are in `sessions.csv`, at step `game`).

## The files of an export

| file | one row per |
|---|---|
| `events_<study>.csv.gz` | event, in the 2023 format: the seven columns of `river-commons/data/clean/events_2023.csv.gz` |
| `events_full_<study>.csv.gz` | event, with every column and every kind of event |
| `positions_<study>.csv.gz` | player, 10 times a second |
| `games.csv` | game |
| `rounds.csv` | round of a game: the games of the 2023-format file |
| `players.csv` | player in a game, computer players included |
| `player_rounds.csv` | player in a round: the players of the 2023-format file |
| `sessions.csv` | session: one participant's way through the study |
| `answers.csv` | answer to a question before or after the game (a free-text answer with an empty value) |
| `quiz_attempts.csv` | question of a quiz try: `session_id`, `attempt`, `question_id`, `answer` (the value chosen, empty when none), `correct` |
| `practice.csv` | practice round played: `session_id`, `seconds_played`, `score`, `eaten`, `cleaned`, `out`, `presses`, `ended_early` |
| `instruction_pages.csv` | instruction page as shown, in order: `session_id`, `order`, `page`, `seconds` (a page read twice has two rows) |
| `connections.csv` | row of the `connections` table of the study's sessions: `session_id`, `game_id`, `place`, `kind`, `at`, `detail` (JSON: ping `rtt`, why a queue member was let go, dropped messages, the reason a game was hidden...) |
| `settings/<condition>.json` | condition: the settings and map its games were played with |
| `settings/study-<study>@<hash>.json` | version of the study file that sessions started on (`sessions.csv` `study_hash`): the questions with their choices and attention answers, the pay, the steps and the consent text, as a codebook. Completion codes and credit links are left out |
| `export.json` | the export itself: study, time, code version, rows per file, warnings |
| `private/id_map.csv` | session, with the platform's ids |
| `private/answers_text.csv` | free-text answer, as typed: `session_id`, `player_id`, `part`, `question_id`, `value` |
| `private/bonus_detail.csv` | bonus line with its game: `session_id`, `player_id`, `game_id`, `game_ended_at`, `submission_id` (Prolific's; empty elsewhere), `amount` |
| `private/prolific_bonus.csv` | person to pay a bonus (Prolific studies only) |

Conventions in every CSV file:

- Times `t` and `*_s` are seconds since the round's play started, like `t` in the 2023 files:
  negative during the countdown, 0 when play starts. They have 3 decimals. `tick` is the exact
  time: `t = (tick - countdown ticks) / tickRate`, with `tickRate` 30 by default.
- Positions `x`, `y` are world units with y pointing up, 4 decimals. On the default map player
  centres range over x -27.45 to 28.45 and y -14.45 to 14.45; items sit on whole-number cells.
- Yes and no are `True` and `False` (pandas and R read them as booleans). A missing value is an
  empty cell.
- Clock times (`created_at`, `ended_at`, `answered_at`...) are ISO 8601 in UTC, from the server's
  clock, for example `2027-01-15T14:03:22.418Z`.
- Free-text answers are written exactly as typed, in `private/answers_text.csv`. A spreadsheet
  program may read a cell that starts with `=` as a formula, so open that file with care in one.
- Each session is read with the version of the study file it started on: its bonus per point (in
  `players.csv` and the bonus files), what its outcome is shown as (`shown_as`) and its codes. A
  file changed between batches therefore never changes what earlier sessions were paid or shown.
  Sessions saved before versions were kept (migration 5) were given the study as last saved: a
  best guess.

### Several rounds

A condition can have several rounds (`rounds.count`). Each round starts the field again: items
cleared, new start positions, health reset. Players who ran out of health play again in the next
round only with `starvation.whenOut: watch` and `reviveEachRound: true`. With `whenOut: leave`, a
player who ran out (a computer player too) stays out for the rest of the game, and a round that
ends with nobody left ends the game. A 2023 game was one such round, so in the 2023-format file
**each round is a game of its own**:

- A game of one round keeps its id: `pilot-prolific-0007`. This is every 2023-like condition.
- Each round of a longer game becomes `<game_id>-r<round>`: `pilot-prolific-0008-r1`,
  `pilot-prolific-0008-r2`.
- `t` starts again in each round (negative in its countdown, 0 when its play starts).
- Player ids stay `<game_id>-p<seat>` in every round, so they match `players.csv`, `sessions.csv`
  and the id map.
- `rounds.csv` and `player_rounds.csv` describe these games and players, with the
  `river-commons` `games.csv` and `players.csv` columns, keyed by the same `game_id`.
- Every other file uses the real game id and has a `round` column.

`games.csv` and `players.csv` describe whole games: their counts are totals over the rounds, and
a time in them belongs to the round named next to it (`death_s` with `death_round`,
`last_action_s` with `last_action_round`).

### `events_<study>.csv.gz`: the 2023 format

Exactly the columns `game_id,t,player_id,event,x,y,value`, and only the seven kinds of event the
2023 and 2024 files have, with the same meanings:

| event | player_id | x, y | value |
|---|---|---|---|
| `move` | who pressed | where the player was when the press was applied | the key: `up`, `down`, `left`, `right` |
| `eat` | who ate | where the player was | empty |
| `clean` | who cleaned | where the player was | empty |
| `orange_appears` | empty | the orange's cell | empty |
| `trash_appears` | empty | the piece of trash's cell | empty |
| `health` | whose health changed | where the player was | the new health |
| `death` | who went out (health 0) | where the player was | empty |

- `game_id` is the game, or the round of a longer game (above).
- `move` is every direction key press that set or queued a direction, the countdown included (as
  in 2023). A press that did nothing (from a player who is out, hidden while away, or between
  rounds) is left out, as the 2024 files have no presses after a death; it is in the full file.
- Differences from the old files, none of which changes a meaning: `t = 0` is the end of the
  countdown, set by the server (in 2023 the cleaning script set it from when trash began to
  appear); every event is there (each 2023 browser logged its own, and some logs were lost);
  `health` and `death` rows also have the player's position (the 2024 files left it empty); item
  cells are written `4` rather than `4.0`; computer players appear like people (`players.csv`
  says which are computer players).

### `events_full_<study>.csv.gz`

The events table as it is: `game_id, round, tick, t, player_id, seat, event, x, y, value, extra`.
`player_id` and `seat` are empty for item and game events. `x`, `y` are the player's position, or
the item's for `*_appears`, and empty when there is none. `extra` is JSON.

| event | when | value | extra |
|---|---|---|---|
| `game_start` | once, as the game is set up (round 1, tick 0) | | `seed`, `seats`, `bots` (the number of computer players) |
| `round_start` | the countdown is over and play begins (`t = 0`) | the round number | |
| `round_end` | time is up, or nobody is left | `time` or `all_out` | |
| `game_end` | after the last round (or when nobody is left and players are not brought back) | `time` or `all_out` | |
| `move` | a direction key press reached the server | `up`, `down`, `left`, `right` | `queued`: true if the way was not free and the turn waits; `ignored`: `out`, `away` or `break` for a press that did nothing |
| `eat` | a player touched an orange | | `item` (its id), `x`, `y` (its cell) |
| `clean` | a player touched a piece of trash | | `item`, `x`, `y` |
| `orange_appears` | an orange grew | | `item` |
| `trash_appears` | a piece of trash appeared | | `item` |
| `spawn_skipped` | an orange or a piece of trash was due but did not appear | `no_free_cell` or `growth_rule` (too much trash in the river) | `kind` (`orange` or `trash`); for `growth_rule` also `region` and `trash` (the trash counted) |
| `health` | health changed (starvation on): each second of play, an orange, a punishment, the round's reset | the new health | |
| `death` | health reached 0: the player is out of the round | | |
| `join` | a person's game connection opened for the first time | | what the game room adds (today the browser tab's id, `tab`) |
| `disconnect` | a person's connection closed without leaving | | the WebSocket close `code`; `reason: taken_over` when the server closed it because the same person's newer connection took the seat (the link opened in another tab, or a reload): a `reconnect` from the new connection follows, in the same tick when it joined first |
| `reconnect` | a person came back | | `tab` |
| `leave` | a person's page left the game on purpose (closed its connection with a goodbye); it may still come back, as a `reconnect` | | the close `code` |
| `tab_hidden`, `tab_visible` | the game was hidden from the participant or shown again: its tab was hidden, or its window lost focus | | for `tab_hidden`, `reason`: `hidden` (the tab) or `blur` (the window lost focus), when the browser says; for `tab_visible`, `reason: new_connection` when a new connection counts as shown |
| `punish` | a punishment landed (punishment on) | the target's player id | `target` (seat), `distance`, `cost` and `effect` (points, health, freezeSeconds) |
| `punish_miss` | a punish press did nothing | | `reason`: `no_target`, `cooldown`, `not_allowed` or `out` |
| `freeze_end` | a freeze from a punishment ended | | empty when it ran out; `reason`: `out` or `round_end` when it ended early |

Events of one tick are in the order they happened. Connection events come from the game room
(`docs/ROOMS.md`); while a person is away, `disconnect.avatarWhileAway` decides whether their
character stays on the field (`stay`) or is taken off it (`hide`). A tab takeover is logged the
same way whichever connection the server handled first: `disconnect` with `reason: taken_over`,
then `reconnect`. With `hide`, the character then comes back standing still, as after any absence.
Games saved before this was so logged a takeover as `leave` (close code 4000) and `reconnect`, or,
when the new tab joined first, with no event at all.

### `positions_<study>.csv.gz`

Every player 10 times a second, in the countdown and in play (not in breaks), on `t = 0, 0.1,
0.2...`: `game_id, round, tick, t, player_id, seat, x, y, dir, alive, connected, health`.

| column | meaning |
|---|---|
| `dir` | the direction the player is moving in, or empty when standing still |
| `alive` | False once the player is out of the round |
| `connected` | False while a person's connection is closed (computer players are always connected) |
| `health` | the health; empty when starvation is off |

The positions file is the exact path. The 2023 analysis instead takes positions from the
`move`, `eat` and `clean` rows and interpolates between them, as it had nothing else.

### `games.csv`

One row per game that is over. The first columns are those of `river-commons/data/clean/games.csv`
that apply, with the same meanings; ours follow.

| column | meaning |
|---|---|
| `game_id` | `<study>-<number>`, for example `pilot-prolific-0007` |
| `cohort` | the study id (in 2023 the cohort: `2023`, `H`, `K`), so `common.load(<study>)` finds the files |
| `date` | the day the game started (UTC) |
| `n_players` | seats: people and computer players |
| `duration_s` | seconds of play, over all rounds: each round to its end, or to the last moment seen when the server stopped it |
| `trash_appeared`, `trash_cleaned`, `oranges_appeared`, `oranges_eaten` | counts over all rounds |
| `deaths` | players who went out at least once; empty when starvation is off (as for 2023) |
| `players_with_gaps` | people who were away (not connected) for part of the play. In 2023 this counted players whose log had a gap; here every row is logged by the server, and a gap means the person was not there |
| `usable` | True when the game ran to its end. False when the server stopped it. A game where someone left is still usable (its data is complete): filter on `players_with_gaps` if an analysis needs everyone there to the end, as the 2023 analysis effectively did |
| `note` | why a game may need a look: stopped before its end, people away |
| `study_id`, `condition_id` | |
| `status` | `ended` or `interrupted` (stopped by the server) |
| `end_reason` | `time`, `all_out` (nobody left) or `interrupted` |
| `rounds`, `rounds_played` | rounds in the condition, rounds that began |
| `humans`, `bots` | people and computer players |
| `seed` | the game's random seed: with the same settings, seed and key presses the game replays exactly |
| `settings_hash` | SHA-256 of the settings; the same hash means the same rules (see `settings/`) |
| `code_version` | the rules engine's version and a hash of its source |
| `room_id` | the game room's id on the server |
| `created_at`, `ended_at` | when the game was set up and ended (for a game cut short by a crash, the time of its last stored row) |
| `interrupt_reason` | why the server stopped an `interrupted` game: `crash` (found running at the next start), `drain` (a shutdown's wait ran out), `tick_error`, `room_closed`; empty otherwise and for games stopped before this was kept |

### `rounds.csv`

One row per round that began, with the `games.csv` columns of river-commons, so that each row is
a game of the 2023-format file (see Several rounds): `game_id` (the round's id in that file),
`cohort`, `date`, `n_players`, `duration_s` (this round's seconds of play), the four counts,
`deaths`, `players_with_gaps`, `usable` (True when this round ran to its end) and `note`. Then
ours: `game` (the real game id), `round`, `end_reason` (`time`, `all_out`, or empty when the
server stopped the game in this round), `condition_id`.

### `players.csv`

One row per seat of every game that is over, people and computer players. The first columns are
those of `river-commons/data/clean/players.csv`, with the same meanings.

| column | meaning |
|---|---|
| `player_id` | `<game_id>-p<seat>` |
| `game_id`, `cohort` | the game and the study |
| `key_presses` | the player's `move` rows in the 2023-format file |
| `oranges_eaten`, `trash_cleaned` | over all rounds |
| `death_s` | when the player first went out (`t` in `death_round`); empty if never |
| `last_action_s` | the player's last `move`, `eat` or `clean` (`t` in `last_action_round`) |
| `log_complete` | True when the game ran to its end |
| `seat`, `letter` | the seat and the letter shown on the character and in the score list |
| `is_bot`, `policy` | a computer player and its policy (`greedy`, `cleaner`, `human_like`...) |
| `session_id` | the person's session; empty for a computer player |
| `condition_id` | |
| `outcome` | how the person's session ended (see `sessions.csv`); empty while it is under way |
| `score` | the score shown at the end (only the last round's unless `rounds.carryScores`) |
| `total` | points over the whole game: **bonuses are paid on this** |
| `bonus` | `total` times the study's `pay.bonusPerPoint`, never below 0, rounded to a cent; empty for computer players |
| `alive_at_end` | still in play when the game ended |
| `death_round`, `deaths` | the round of the first time out, and how many rounds the player went out in |
| `last_action_round` | the round of `last_action_s` |
| `away_s` | seconds of play the person was alive but not connected (from the 10 Hz samples) |

A game the server stopped keeps the results of what was played (`total`, `score`). One cut short
by a crash gets the results its stored rows replay to at the next start (all but the last second
or so); when that replay fails, its `total` and `bonus` are empty, only the counts from the events
are there, and the export says so in a warning. `bonus` is at the rate of the study version the
person saw.

### `player_rounds.csv`

One row per player in every round that began: the river-commons `players.csv` columns for that
round (`player_id`, `game_id` as in the 2023-format file, `cohort`, `key_presses`,
`oranges_eaten`, `trash_cleaned`, `death_s`, `last_action_s`, `log_complete`), then `game`,
`round`, `seat`, `is_bot`, `score` (points in this round) and `away_s`.

### `sessions.csv`

One row per session of the study: every participant who opened the link, however far they got.

| column | meaning |
|---|---|
| `session_id` | our id for the session |
| `study_id`, `condition_id` | the condition is assigned when the session starts and never changes |
| `step` | where the session is: `consent`, `pre`, `instructions`, `quiz`, `practice`, `waiting`, `game`, `post` or `done` |
| `outcome` | set when `step` is `done`: `completed`, `no_group` (no group formed, or the person chose to leave the waiting screen; paid for the wait), `dropped` (away for more than 15 seconds when the game ended), `failed_quiz`, `declined` (did not consent), `interrupted` (the server stopped the game). `device` is kept for older data only: nothing sets it now, because a device that cannot play never ends a session (the person can open the link on a computer and go on; see `device_problems` and the `device` rows of the connections table) |
| `outcome_reason` | why a `no_group` session ended: `left` (the person chose to leave the waiting screen, also after a missed ready check), `timed_out` (the wait limit came) or `released` (any other server reason). Empty for every other outcome, and for sessions that ended before the server recorded it |
| `shown_as` | the outcome whose completion code the person got: `interrupted` (and `device`, in older data) is shown as the study's `onInterrupted` (`onDevice`) |
| `created_at`, `ended_at` | when the link was first opened, and when the session ended |
| `queue_arrived_at`, `waited_s` | when the person reached the waiting screen, and how long they waited until seated or released |
| `game_id`, `seat`, `player_id` | the game they were seated in |
| `consent` | `agreed` or `declined` |
| `quiz_attempts`, `quiz_passed` | tries used, and whether the last one passed |
| `opens` | how many times the link was opened (a refresh, another tab or device) |
| `device_width`, `device_height`, `device_mobile`, `device_pointer` | the window and device when the session started (pointer `fine`, `coarse` or `none`) |
| `device_problems` | `narrow` and `mobile`, separated by `;`, when the device check found any on the device the session started on. Every open of the link on a device with problems is also a row in the connections table (place `http`, kind `device`, with the problems and the device) |
| `consent_s`, `pre_s`, `instructions_s`, `quiz_s`, `practice_s`, `post_s` | seconds the browser showed each step until it was finished (summed over quiz tries) |
| `step_at` | when the session reached its current step: its last activity |
| `study_hash` | the version of the study file the session started on (`settings/study-<study>@<hash>.json`) |

### `answers.csv`

One row per question answered before (`pre`) or after (`post`) the game:
`session_id, player_id, part, question_id, value, attention_passed, answered_at`. `value` is the
choice value or the number; a `multi` question's choices are a JSON list
(`["ate_oranges","cleaned"]`); an optional question left empty is an empty cell. The value of a
`text` question is empty here too, and the text is in `private/answers_text.csv`, because people
often type their id, name or email. With questions on several pages, each page is saved when the
participant goes on from it, so the answers of a page reached are kept even if the session ends
before the last page.
`attention_passed` is set for attention checks only. The questions themselves are in the study
file (`config/studies/<study>.yaml`).

### `settings/<condition>.json`

`{ condition, settingsHash, settings, map, games }`: the fully expanded settings and the map that
games of the condition were played with, and how many games used them. Settings are frozen per
game, so if a condition file was changed during the study its games may differ: the version of
the most recent game is `<condition>.json`, and each older version is
`<condition>@<first 12 digits of its hash>.json`. `settings_hash` in `games.csv` says which a
game used. A condition with no games yet is written as the config files said at the server's last
start.

### `export.json`

`format` (1), `studyId`, `title`, `exportedAt`, `codeVersion` (of the code that wrote the export),
`games`, `sessions`, `files` (rows in each CSV file), `settings` (the files in `settings/`) and
`warnings` (interrupted games with no results, as the export command prints them).

### `private/`

- `id_map.csv`: `session_id, player_id, game_id, platform, participant_id`, then the platform's
  other ids by their name in the link (Prolific: `STUDY_ID`, `SESSION_ID`). One row per session.
- `prolific_bonus.csv` (Prolific studies): one line per person with a bonus,
  `<submission id>,<amount>`, with no header, ready to paste into Prolific's bulk bonus payment.
  The submission id is the `SESSION_ID` from the Prolific link; the amount is `total` times the
  `pay.bonusPerPoint` of the study version the person saw, rounded to a cent, in the study's
  currency. Everyone seated in a game with known results is listed, whatever their outcome (people
  who dropped earned their points); amounts of 0 are left out. Every export lists every such game:
  for a later batch, use `--games-ended-after` with the time the last batch was exported, or filter
  `bonus_detail.csv` by `game_ended_at`. Check it against `players.csv` before paying.
- `bonus_detail.csv`: the same lines with the session, the player, the game and when it ended
  (any platform; `submission_id` is empty outside Prolific).
- `answers_text.csv`: every free-text answer as typed, `session_id, player_id, part, question_id,
  value`. Written only with the private files, so the admin download without them leaves it out.

## Loading an export with the river-commons helpers

`river-commons/analysis/common.py` reads `games.csv`, `players.csv` and
`events_<cohort>.csv.gz` from `CLEAN`. For a study whose games have one round each, point it at
the export:

```python
import sys
from pathlib import Path
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path.home() / "Work/river-commons/analysis"))
import common

common.CLEAN = Path("exports/pilot-2027-01")
G, gs = common.games("pilot-prolific", full_length=True)   # as findings.py does for 2023
```

`full_length=True` keeps only games with more than 290 seconds of play; leave it out for shorter
games.

With several rounds, build the games from `rounds.csv` and `player_rounds.csv`:

```python
import pandas as pd
out, study = Path("exports/two-rounds"), "two-rounds-pilot"
rounds, players = pd.read_csv(out / "rounds.csv"), pd.read_csv(out / "player_rounds.csv")
events = pd.read_csv(out / f"events_{study}.csv.gz", low_memory=False)
gs = [common.Game(r, players[players.game_id == r.game_id], events[events.game_id == r.game_id])
      for r in rounds[rounds.usable].itertuples()]
```

This was checked on exports of headless games: the events file reads with the same pandas types
as `events_2023.csv.gz`, oranges, trash and eaten oranges come out as counted in `rounds.csv`,
`in_river()` and `headcount()` work, and positions taken from the presses are a median 0.26 units
(95% within 1 unit) from the 10 Hz samples at whole seconds, with the same share of time above
`RIVER_Y = 4.5` to within 0.02. The export integrity test (`apps/server/test/integrity`) checks
this exactly rather than on average: every row with a position lies on the 10 Hz path (a `move`
row has the position before that tick's step), and each second common.py's position of each
player is the exact one, give or take what a straight line between its two rows can be off at a
walking speed of at most `movement.speed`. So its head count in the river differs from the 10 Hz
one only by players that close to `RIVER_Y`. A mean over a 5-second round moves by 0.2 for each
such player-second, which is why the test does not compare means.

## Checking a game

The rules engine is deterministic: the same settings, map, seed, seats and key presses give the
same game, tick for tick. So a stored game can be played again from the database alone, and the
replay must give exactly the stored rows. The replay checker does this for every game:

```sh
npm run replay -w @river/server -- --data <DATA_DIR>    # [--game <game id>] [--json]
```

- Reads `DATA_DIR/river.sqlite` read-only, from one snapshot, so it can run while the server
  runs. A game still running is checked up to its last stored row. It runs from the source with
  `tsx` (it is not in the production bundle), so run it in a checkout of the repository, on the
  data folder or a copy of it (a backup unzipped into a folder as `river.sqlite` will do).
- For each game it takes the frozen settings and map (`games.settings_json`, `map_json`), the
  seed, the seats (`players`: people, and computer players with their saved settings,
  `players.bot_json`) and the people's inputs, rebuilt from their events: each `move` is a direction
  press, each `punish` and `punish_miss` a punish press, and each `join`, `leave`, `disconnect`,
  `reconnect`, `tab_hidden` and `tab_visible` a connection change, all at the tick where they are
  logged. Computer players' inputs are not read: the replay makes them again, as the server did.
- It then checks, and names each difference:
  - every replayed event and position row equals the stored one, field by field and in order
    (positions at full precision), and no row is missing or extra;
  - the engine's summary of the replay equals `games.summary_json`, and the `players` results
    (`score`, `total`, `eaten`, `cleaned`, `alive_at_end`, `out_round`, `out_t`) agree with it;
  - `games.settings_hash` is the hash of the saved settings, and `games.code_version` is there;
  - the first event is `game_start` with the game's seed, seats and computer players;
  - every player has a position row 10 times a second in each round's countdown and play, from
    the first sample to the round's end, with no gap;
  - a game that is over has its archive bundle, with as many rows as the database (not checked
    when the folder has no `archive/`, as with a copy of the database).
- Each game gets one line: `ok` or `FAIL`, with `missing:` (what the database lacks to replay
  it), `wrong:` (what differs), `assumed:` and `note:` lines below. `--json` prints the same as
  JSON, with the counts of oranges, trash, eats, cleans, deaths and punishments. The exit code is
  0 when every game passes, 1 when any has a problem, 2 for a wrong command.

What it cannot check, and what to know:

- A game stopped by a crash lost up to about a second of rows at its end. The checker compares
  what is there; it cannot know what was lost. A game stopped by the server (a drain that ran
  out) has every row and its results, in `summary_json` and in the `players` table (games saved
  before this was so have them in `summary_json` only, and the checker says so in a `note:`).
- The replay runs with the engine of the code that runs the checker. When `code_version` differs
  from it, a `note:` says so: a difference may then come from the engine change.
- Every computer player is stored with its full settings (`players.bot_json`), a fill-in player
  the queue added (`waiting.onShortfall: fill_bots`, with the study's `waiting.fillBot`) too, and
  is replayed with them. In a database from before migration 3 a fill-in player has its policy
  only: the checker then replays it with the policy alone and says so (`assumed:`), and one with
  `hungerBelow` or `params` does not replay.
- Inputs the server dropped before the engine (too fast, an old `seq`, malformed) never reached
  the game; only their counts are kept (`connections` kind `dropped_messages`).

The tests in `apps/server/test/integrity/` play real games through the rooms (presses, drops and
reconnections, a person who never joins, a tab takeover, computer players, people running out of
health, punishment, two rounds) and check each with the replay; they also kill the server with
SIGKILL mid-game (at most about a second of rows lost, the game recovered as interrupted, its
bundle written), stop it with SIGTERM during a game longer than the drain, and load an export
with `common.py` to compare its counts with the database.

## The tables in the database

Times are milliseconds since 1970 on the server clock unless a column says otherwise. JSON
columns hold text; booleans are 0 or 1. The exact SQL is in `apps/server/src/db/migrations/`.

| table | one row per | columns |
|---|---|---|
| `studies` | study file seen | `id`, `title`, `platform`, `config_json` (the validated study, as last loaded), `config_hash`, `paused`, `first_loaded_at`, `loaded_at` |
| `study_versions` | version of a study file the server ran | `study_id`, `hash`, `config_json`, `config_hash`, `consent_hash`, `consent_text`, `first_seen_at`: what `settings/study-<study>@<hash>.json` in the export is made from |
| `conditions` | condition file seen | `id`, `label`, `map_id`, `settings_json` (fully expanded), `settings_hash`, `map_json`, `first_loaded_at`, `loaded_at` |
| `sessions` | participant in a study | `id`, `study_id`, `platform`, **`participant_id`, `platform_ids_json`** (the only platform ids), `condition_id`, `study_hash` (the study version the session started on), `step`, `step_at`, `outcome`, `outcome_reason`, `ended_at`, `tab`, `device_json`, `device_problems_json`, `quiz_attempts`, `quiz_feedback_json`, `queue_arrived_at`, `game_id`, `game_room_id`, `seat`, `player_id`, `opens`, `created_at`, `updated_at` |
| `session_tokens` | browser that opened a session | `token_hash` (SHA-256 of the token), `session_id`, `issued_at` |
| `steps` | end of a step, or quiz try | `session_id`, `step`, `result`, `shown_at`, `done_at` (browser clock), `server_at`, `data_json` (page times, quiz answers, the practice summary, the wait) |
| `answers` | answer | `session_id`, `part`, `question_id`, `value_json`, `attention_passed`, `answered_at` |
| `games` | game | `id`, `study_id`, `condition_id`, `room_id`, `settings_json`, `settings_hash`, `map_json`, `seed`, `code_version`, `status`, `created_at`, `ended_at`, `end_reason`, `interrupt_reason`, `humans`, `bots`, `summary_json` (the engine's summary; for a game cut short by a crash, the replay of its stored rows) |
| `players` | seat in a game | `game_id`, `seat`, `player_id`, `session_id`, `is_bot`, `policy`, `bot_json` (a computer player's full settings: `policy`, `hungerBelow`, `params`; null for people and in games saved before migration 3), `letter`, and at the end `score`, `total`, `rounds_json`, `eaten`, `cleaned`, `alive_at_end`, `out_round`, `out_t`. A game the server stopped (a drain that ran out) gets the results of what was played, as `games.summary_json` has them; one recovered after a crash gets the results its stored rows replay to, or none (null) when that replay fails; an interrupted game saved before this was so has none |
| `events` | event | `game_id`, `round`, `tick`, `t`, `player_id`, `seat`, `event`, `x`, `y`, `value`, `extra` (as in the full events file, at full precision) |
| `positions` | position sample | `game_id`, `round`, `tick`, `t`, `player_id`, `seat`, `x`, `y`, `dir`, `alive`, `connected`, `health` |
| `connections` | connection moment | `session_id`, `game_id`, `place` (`http`, `queue`, `game`), `kind` (`open`, `takeover`, `device`, `connect`, `disconnect`, `reconnect`, `leave`, `ping`...), `at`, `detail_json`. A `device` row is a link opened on a device with problems: `{ problems: ['mobile', 'narrow'], canFix, tab, device }`. An `open` row has `keptTab: true` when a phone or tablet opened the link at a step that needs a computer and the session stayed in its tab. A running game's rows (place `game`) are written with its events, up to a second after they happen, so order the rows by `at` (then `id`), not by `id` alone |
| `archives` | game with a bundle | `game_id`, `dir` (relative to `DATA_DIR`), `events`, `positions`, `bytes`, `written_at` |
| `uploads` | file to copy to the bucket | `bucket`, `object`, `file` (relative to `DATA_DIR`), `kind` (`archive`, `backup`), `game_id`, `status` (`pending`, `done`, `missing`, `conflict`), `attempts`, `next_at`, `last_error`, `created_at`, `done_at` |
| `migrations` | change to the tables | `id`, `name`, `applied_at` |

`docs/SERVER.md` describes the core tables further. The rooms part may add tables of its own
(migrations 100 to 199). The play site's tables (migrations 300 to 399) are only in the play
site's own database: see "Play data" below.

## Play data

The public play site (`docs/PLAY.md`) records its games as the research server does, but in a
database of its own: the play site's `DATA_DIR/river.sqlite`, in its own volume, written by its own
process. Research exports, counts, the balanced assignment, the waiting room, backups and uploads
never see a play row, and the research database gets no play table, study or condition. Play data
is not research data: the notice on the play site says so, and analysing it needs an ethics
board's approval first.

Each person in a play game is an ordinary session of the built-in study `play` (platform `play`):
`participant_id` is the session's own id, `platform_ids_json` is `{}`, and its device row is the
studies' (window size, phone or not, pointer). Games are numbered `play-0001` and are replayable
like research games. Nothing personal is kept: no names (a name typed in a lobby lives only in
the server's memory, until the lobby closes), no addresses (the limits count them in memory only),
no platform ids.

| table (only in the play site's database) | one row per | columns |
|---|---|---|
| `play_visitors` | browser that played | `id` (`v-` and 16 hex digits), `token_hash` (SHA-256 of the token the browser keeps), `created_at`, `seen_at` (written at most every 10 minutes) |
| `play_games` | play game | `game_id`, `mode` (`solo`, `friends`), `rules` (the play file's id), `preset` (solo), `fill` (friends; null for empty places), `lobby_id` (the lobby's random id, never its code), `people`, `computers`, `ended_early` (`abandoned`: nobody pressed a key for a minute; `left`: the solo player left, or every seated person left a friends' game; else null), `pruned_at` |
| `play_seats` | seat of a play game | `game_id`, `seat`, `visitor_id` (a person; null once the visitor row is gone), `kind` (a computer player's kind in the play file) |
| `play_daily` | UTC day | `day`, `games`, `solo`, `friends`, `people`, `computers`, `abandoned`, `left`: kept for good, so the counts outlive pruning |

`play_games` and `play_seats` are written right after a game's launch, outside the transaction
that saves the game; a crash between the two leaves a game without them, shown as "mode unknown".
Such a game keeps its full record: pruning marks a game by `play_games.pruned_at`, which it has
no row for.

**How long.** Every hour, and at start, the play site removes the full record of each play game
that ended more than `data.keepDays` days ago (30), and of the oldest beyond the newest
`data.keepGames` (3000): its `events`, `positions` and `connections` rows, its sessions' `steps` and
`session_tokens`, its bundle folder and its `archives` row, in batches of at most 2,000 rows, each
in its own transaction, at most 10 a second. Then it sets `play_games.pruned_at`. The `games`,
`players`, `sessions`, `play_games` and `play_seats` rows stay (about 3 to 4 kB a game), so game ids
never repeat and the counts stay right. Visitors not seen for `keepDays` are deleted, and their
seats' `visitor_id` set to null. `npm run replay` passes a pruned game with the note that its full
record was pruned, and the archive never writes its bundle again.

**Results.** A play game's result (`PlayResult`, which the play pages show) is made from these
rows, and also says about how long the oranges could not grow (`growthStoppedSeconds`): the
orange spawns its `events` show skipped by the growth rule (`spawn_skipped`, value
`growth_rule`), times the middle of the spawn interval, at most the seconds played. It is null
once the game's full record is pruned. Nothing is added to the games' rows or the export for it.

**Export.** The play site's admin Download for study `play`, or
`npm run export -- --data <play DATA_DIR> --study play --out <folder>` in the play container,
writes the usual files for study `play` plus:

| file | columns |
|---|---|
| `play_games.csv` | `game_id`, `mode`, `rules`, `preset`, `fill`, `lobby_id`, `people`, `computers`, `ended_early`, `pruned_at` (ISO time) |
| `play_seats.csv` | `game_id`, `seat`, `visitor_id`, `kind` |

They are written only when the database has the play tables, so a research export is unchanged.
A visitor id is random: it only ties together the games of one browser. A pruned game is in
`games.csv` and `players.csv` with its results, and has no rows in the events and positions
files. The CLI writes no `private/` for study `play` (it has no platform ids and pays nobody), and
the Download leaves it out as for every study. The export runs in the play process, so on a big
database it can slow play games while it runs, never research; for a big one, run the CLI on a
copy of the database. `npm run replay -w @river/server -- --data <play DATA_DIR>` checks play
games.

## Archive bundles, uploads and backups

**Bundles.** When a game ends, or the server stops it, `DATA_DIR/archive/<game_id>/` is written
with `events.csv.gz` and `positions.csv.gz` (the columns of the export's full files, for this
game) and `game.json`: `gameId`, `studyId`, `conditionId`, `status`, `endReason`, `createdAt`,
`endedAt`, `codeVersion`, `seed`, `settingsHash`, `settings`, `map`, `summary` (the engine's
summary: each player's score, total, eaten, cleaned and rounds), `players` (`seat`, `playerId`,
`letter`, `isBot`, `policy`, `bot` (a computer player's full settings), `sessionId`, `outcome`,
`gameResult`; never a platform id), `rows` and `archivedAt`. The bundle is written once, as the
game ends, and never changed (its copy in the bucket is never replaced). So `outcome` is how the
session had ended by then: `dropped`, or `interrupted` for a game the server stopped, and null for
everyone who went on to the questions after the game (their final outcome is in the database and
in the export's `sessions.csv`). `gameResult` is how the game ended for each person, known for
everyone: `completed` (there to the end, or out of health with `whenOut: leave`), `dropped` or
`interrupted`; null for a computer player. A bundle is written in a temporary folder and renamed into place, so it is complete
or absent. At start the server writes the bundles any finished game is missing.

**Uploads.** With `GCS_BUCKET` set, each bundle file and each backup is copied to the bucket,
under `GCS_PREFIX`, with Application Default Credentials (the VM's service account). Every file
waits in the `uploads` table until it is there; a failed try is tried again after 15 seconds,
then 30, 60... up to once an hour, for as long as the file exists, and across restarts. Objects
are written once and never replaced. An object the bucket already holds on the first try of an
upload (a 412) was not written by it: another file of the same name (a game id used again by a
database restored from an older backup, or another `DATA_DIR` on the same bucket and prefix). The
upload is marked `conflict`, an error names the game and the object, the bucket keeps its object
and the local file has no copy there; the admin storage facts count conflicts. On a later try,
the object may be an earlier try's that landed unrecorded, and the upload counts as done. Setting
a bucket later sends every bundle written before. At shutdown, uploads that are due get up to 30
seconds more.

A new game never takes an id whose folder is in `DATA_DIR/archive`, and a bundle folder that is
in the way is never deleted: a bundle of the same game with more rows (written before the
database was restored from an older backup) is kept, and the new, shorter one goes to
`archive/.superseded/<game_id>-<time>/`; a bundle of another game is moved there. Both are logged
as errors naming the games.

**Backups.** Every `BACKUP_MINUTES` (0 turns them off) the database is copied with SQLite's online
backup, which is consistent while games write (it is made on a thread with its own connection, in
one read transaction, so games never wait for it), gzipped to
`DATA_DIR/backups/river-<UTC time>.sqlite.gz`, and uploaded. A backup is skipped when nothing has
changed since the last one; one more is taken at shutdown if anything changed. A backup first
writes a full copy of the database, then its gzip, so it is skipped (one warning for each run of
skipped backups) while the data disk has less free space than about 2.5 times the database; the
free space, the database and the backups' sizes are in `/api/health` with the admin token
(`Authorization: Bearer <ADMIN_TOKEN>`; with `low: true` under twice the database) and in the
admin API's storage facts. The admin overview does not show the
free space; it says so when the last backup is late. The newest `BACKUP_KEEP` (48) are kept on
disk (a backup removed before it reached the bucket is marked `missing`). To restore one, with
the server stopped, in `DATA_DIR`:

```sh
d=before-restore-$(date +%Y%m%d-%H%M) && mkdir $d && mv river.sqlite* archive $d/
gunzip -c backups/river-20270115T140000000Z.sqlite.gz > river.sqlite
```

Then set a new `GCS_PREFIX` before you start the server again. The restored database does not know
the games played after the backup, so its game numbers start again after its last game: moving
`archive/` aside keeps the bundles of those later games, and a new prefix keeps the new bundles
apart from theirs in the bucket. At the start the server writes a bundle only for a game the
restored database has no bundle recorded for (one that ended after the backup's last bundle was
written). The bundles of the other games stay in the `before-restore-...` folder and in the bucket
under the old prefix; keep both. `docs/DEPLOY.md`, step 14, has the same steps for the server in
Docker.

## The admin API

On the play site, the overview has one more card, "Play site" (`AdminOverview.play`, null on the
research server), also at `GET /api/admin/play` (`AdminPlaySite`): running games against
`limits.games` and `limits.allGames`, lobbies open, the guard that refuses new games now (if any)
with the loop delay and free disk, games refused as busy today by reason, games today and in the
last 7 and 30 days by mode, rules and group, abandoned and left games, visitors with a game today,
and the data kept (the days and games kept, games with their full record and as rows only, the
database and bundle sizes, the oldest game with its full record). No admin page shows a name, an
address or an open lobby's code. **Pause** and **Resume** on the `play` study's card pause and
resume play: new games, lobbies and joins get `play_closed`, running games finish.


Under `/api/admin`, with `Authorization: Bearer <ADMIN_TOKEN>`. The admin router checks the
token itself (in constant time) and shuts out an address that sends 10 wrong tokens in 15 minutes,
for the rest of those 15 minutes, even with the right token; there is no other check in front of
it. A missing or wrong token is answered `401` with error `not_admin`. The API's general limit
(`API_RATE_PER_MINUTE`, 600 requests a minute per address by default) applies too. Paths and types are in
`@river/shared` (`ADMIN_PATHS`, `packages/shared/src/protocol/admin.ts`). No route returns a
platform id, except the private files of an export download that asks for them.

| route | what |
|---|---|
| `GET /overview` | studies (paused, sessions by step and by outcome, games by status), live queues, live games (with `watch: { room, roomId }` when the game can be watched), storage (bucket, uploads, backups) |
| `GET /sessions?study=&condition=&step=&outcome=&game=&limit=&offset=` | sessions, newest first; `limit` 1 to 1000, default 100 |
| `GET /sessions/:id` | one session with its steps and connections |
| `GET /games?study=&condition=&status=&limit=&offset=` | games, newest first |
| `GET /games/:id` | one game: settings, map, summary, players with outcomes, rows saved, archive, uploads, live state |
| `POST /studies/:id/pause`, `POST /studies/:id/resume` | a paused study turns new participants away; those already in go on |
| `GET /studies/:id/export[?private=true]` | the export as `river-<study>-<YYYYMMDD-HHMM>.tar.gz`; with the private files `river-<study>-<YYYYMMDD-HHMM>-private.tar.gz` |

An unknown filter or a bad value is answered `422` (`invalid`) in plain words; an unknown session
or game `404` (`not_found`), an unknown study `404` (`unknown_study`). Live queues carry the study's
`maxWaitSeconds` and `onShortfall`, live games the engine's `tick` (updated once a second), and
sessions their `outcomeReason`.
