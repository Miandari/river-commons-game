# `@river/shared`

What the server and the browser share that is not game rules: study files, questions and
answers, platform adapters, the instruction and quiz generator with its demo scenes, and the
protocol (SPEC 8 to 10).

- `@river/shared` (`src/index.ts`) is browser-safe: no Node modules, no clocks, no `Math.random`. A test checks this.
- `@river/shared/node` (`src/node.ts`) loads and validates `config/studies/*.yaml`. Node only.

## Loading studies (server)

```ts
import { loadStudy, loadAllStudies, listStudies, validateAll } from '@river/shared/node';

const report = validateAll();          // maps, conditions and studies: { studies, conditions, maps, problems, warnings }; never throws
const pilot = loadStudy('pilot-prolific');  // { id, file, study, conditions: Map<id, LoadedCondition>, consent, warnings }
```

Refuse to start while `report.problems` is not empty; print `report.warnings` (a placeholder consent
text, a demo that could not be made). Problems are one line each and name the file and the field,
for example `studies/typo.yaml: qestions: is not a known field. Did you mean "questions"?`.
`loadStudy` and `loadAllStudies` throw the engine's `ConfigError` with the same lines.

Every loader takes the config directory as its last argument. Left out, it is the engine's
`defaultConfigDir()`: `CONFIG_DIR`, or the repository's `config/` when running from the source.
The bundled production server must set `CONFIG_DIR` (see `docs/ENGINE.md`).

A study file lists only what it changes. Every field, its default and what it allows are in
`docs/CONFIG.md`, the researcher's reference; the schema itself is `src/study/schema.ts`.
Two fields were added to SPEC 8: `onDevice` (default `declined`), the outcome the old `device`
outcome is shown as (nothing sets `device` now: a device problem never ends a session), and
`waiting.fillBot` (default `{ policy: human_like }`), the computer player `fill_bots` seats. Per-study page text goes in `instructions.overrides.<pageId>: { title, body }`; it is shown in every condition of the study, so `checkStudyConditions` warns when the conditions would show different text on that page, and when the quiz still asks about what the page said. The study's `title` is for researchers only (admin pages, export); participants never see it.

`checkStudyConditions` also refuses a condition in which every seat is a computer player, and
checks `waiting.fillBot` against each condition as the engine checks `bots.seats` (`hungerBelow`
needs starvation and `hud.ownHealth`; without it under starvation, a warning that it may starve).
`exampleValueWarnings` warns about links to example hosts (`example.com`, `*.example.*`...) and
the completion codes of the shipped example studies.

## A session, step by step (server)

```ts
import {
  readParticipantIds, chooseCondition, UNCOUNTED_FOR_BALANCE, deviceProblems, firstStep, nextStep,
  validateAnswers, gradeStudyQuiz, attentionResults, finishFor, publicStudyConfig,
} from '@river/shared';

const ids = readParticipantIds(study.platform, request.query);   // { ok, ids } | { ok: false, errors }
const conditionId = chooseCondition(study.conditions.assign, study.conditions.list, counts, Math.random);
const config = publicStudyConfig({ study, condition, consent });  // cache per study and condition
const step = firstStep(study.steps);                              // then nextStep(study.steps, step)
const answers = validateAnswers(study.questions.pre, body.answers); // { ok, answers } | { ok: false, problems }
const grade = gradeStudyQuiz(study, condition, body.answers);      // { passed, right, total, wrong: [{ id, explanation }] }
const done = finishFor(study, outcome, ids, { participant_id, player_id, game_id, condition, session_id }, reason);
```

- Missing or malformed ids are errors, never a fallback. Each `IdError` has `message` (for the
  participant), `detail` (for the log), `param` and `problem` (`missing`, `malformed`, `placeholder`
  for an unfilled `{{%PROLIFIC_PID%}}`, `repeated`).
- `counts` for balanced assignment leave out sessions that ended in `UNCOUNTED_FOR_BALANCE`.
- `finishFor` gives the done screen: `title`, `lines`, `code`, `redirect`, `button`, and `reason`.
  `device` and `interrupted` are shown as the study's `onDevice` and `onInterrupted`. When
  `after.redirect` is set, completed sessions go there instead (it may use `{code}` to pass the
  code on). For `no_group` it takes why the session ended (`NoGroupReason`: `left`, `timed_out`,
  `released`; null reads as `timed_out`): a participant who left reads "You chose to leave the
  waiting room, so the study ends here.", and the study's `pay.waitingNote` follows in the past
  tense where it says "you wait" (`waitedNote`: "You are paid for the time you waited.").
- `deviceProblems(study.device, info)` says what stands in the way on a device (`mobile`, cannot be
  fixed there; `narrow`, can). The server returns it in `CreateSessionResponse.deviceProblems` and
  never ends a session for it. The `narrow` message gives the width and says that zooming out
  makes room too (`ZOOM_HINT`), since a zoomed-in page on a full-width window is narrow in CSS
  pixels; the screen's title asks for a wider window, so the message does not repeat it.
- `NEEDS_A_COMPUTER` (`needsAComputer(step)`): the steps up to the end of the game (consent to
  game). A phone or tablet stops at them, and the server never lets one take the session from
  the computer's tab at them; the questions after the game and the done screen work anywhere.
- `peopleSeats(settings)` is the order a group fills the seats people play: the punishment leader's
  seat first (`who: leader`), then the lowest. `fewestPeople` and `seatsOfSmallestGame` describe
  the smallest game `start_smaller` may start; `checkStudyConditions` uses them to refuse a study
  whose smaller games would show the leader with another letter than the instructions name.
- The quiz passes when every answer is right; the study's `quiz.attempts` is the server's to count.
- `attentionResults(questions, answers)` says whether each attention check was passed. It never blocks.

## The protocol

`src/protocol/rooms.ts` and `src/protocol/api.ts`: room names (`ROOMS`), message payload types for
both directions of the game and queue rooms, zod schemas for everything a browser sends
(`parseGameMessage`, `JoinOptionsSchema`, `CreateSessionRequestSchema`, `StepRequestSchema`), the
session API types (`SessionView` is one view per step), `fxEvents` to turn visible engine events
into `fx` messages, and errors with their HTTP status and plain words (`apiError`; `not_found`
404 and `not_admin` 401 among them; a `bad_link` error carries the study's `platform`, and a
`study_paused` error the `platform` and `why`: `paused` or `restarting`). The quiz step may carry
`attempt` (the try it is for: a resent request for a try already graded is not graded again), and
the pre and post steps `page` (the answers of one page, saved without finishing the step). The
game room's `visibility` message may carry `reason`: `hidden` (the tab) or `blur` (the window lost
focus). The queue room also sends `notice { kind: 'taken_over' }` before it closes a connection
another tab replaced.

## The browser

`PublicStudyConfig` holds everything the screens need and nothing they may not see: no completion
codes, quiz answers or attention-check answers, not the study's title, and the condition's settings
without its name, seed or bot seats (`browserSettings`). `waiting.groupSize` and `groupMin` count
people only (the seats the condition's computer players do not take, and `fewestPeople`), as the
queue does. Practice settings and seats are ready for `createGame`.

Instruction pages are `{ id, title, body, demo? }`. A demo scene is plain data played by the engine:

```ts
import { createDemoGame, demoInputs } from '@river/shared';
import { step, publicView } from '@river/engine';

let game = createDemoGame(scene, config.condition.settings);
// every tick:
step(game, demoInputs(scene, game.tick));
if (game.tick >= scene.loopTicks) game = createDemoGame(scene, config.condition.settings);
// draw publicView(game) on scene.map; scene.you is the seat with the "You" ring (null: none);
// scene.timeline lists the key presses, for showing the keys as they are pressed.
```

Each scene was directed and checked on the server with the engine, and the same seed and presses
replay the same game, so the browser shows exactly what was checked. `npx vitest run
packages/shared` checks that every scene shows its rule (an eat, a clean, a skipped orange, a death,
a punishment) for every shipped condition and many unusual ones.

## Writing the instruction text

`src/instructions/pages.ts` and `quiz.ts`. Describe rules only: never cooperation, commons,
dilemmas, fairness or what a good strategy is, and never suggest that cleaning is good or bad.
Short plain sentences, no em dashes, exclamation marks or emoji. Every number comes from the
settings. The punishment key is described by what it does ("cannot move for 3 seconds"), never
called a punishment. The tests enforce all of this.

## The play site

`src/play/` and `src/protocol/play.ts` are the play site's shared parts (`docs/PLAY.md`).

```ts
import { loadPlay, readPlay } from '@river/shared/node';              // config/play/play.yaml and play/conditions/
import { parsePlayFile, checkPlay, playStudy, publicPlayConfig, playPages, normalizeCode, normalizeName } from '@river/shared';

const loaded = loadPlay();                                     // { play, conditions, warnings }; throws a ConfigError
const study = playStudy(loaded.play);                          // the built-in study `play` (platform play)
const config = publicPlayConfig(loaded.play, loaded.conditions); // the browser's copy: no kinds, policies or seeds
const pages = playPages(rules, config.instructions, 'friends', { size: 3, fill: true }).pages;
normalizeCode('k7rw-3f9m');                                    // 'K7RW3F9M' (also takes a whole invite link)
normalizeName('  Zoë  ');                                      // { ok: true, name: 'Zoë' }
```

- `parsePlayFile` fills every default (an empty file is the shipped play site); `checkPlay` checks
  the file against its rules' conditions (`docs/CONFIG.md`, "The play site"). `validateAll(dir,
  site?)` checks the research files, the play site's, or both when `site` is not given.
- `playInstructionOptions(mode, { size, fill })` gives the instruction text's facts for a way of
  playing; `InstructionOptions.computers` (new) says how many of the others are computer players.
  Research never sets it.
- `practiceRules(practice, settings)` is the practice round for any practice block (a study's or
  the play file's); `practiceSettings(study, settings)` calls it.
- The study file's platform block never takes `play`; `Study.platform` may be `play` only for the
  built-in study. `loadStudy` refuses a study file called `play`.
