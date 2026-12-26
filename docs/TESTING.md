# Testing: which checks to run, and when

Every check is one command from the repository root. Each prints where its logs, screenshots and
data went, and ends with a summary line per step. A version of the game made only of files in
`config/` needs no code checks (see the first row below).

## Which checks after which change

| you changed | run | time |
|---|---|---|
| a study, condition or map file, the consent text, questions, instruction text | `npm run validate`, then play the version on your own computer (`docs/VERSIONS.md`, "Checking a version") | seconds, then a game |
| how the game looks or reads: colours, drawings, fonts, sounds, wording, layout of a screen (the studies' or the play site's) | `npm run check`, then `npm run check:look` | 1 + 22 minutes |
| the rules engine (`packages/engine`) | `npm run check`; for a change that could move the results, also the tables of `docs/CHECKS.md` (`npx tsx packages/engine/src/cli/checks.ts`) | 1 minute, plus 30 seconds |
| the instruction and quiz text, the questions' or study files' code (`packages/shared/src/instructions`, `questions`, `study`) | `npm run check`, then `npm run check:look` | 1 + 22 minutes |
| the protocol or the platforms (`packages/shared/src/protocol`, `platforms`) | `npm run check`, then `npm run check:all` | 1 minute, then about 35 |
| the server, the waiting room or game rooms, the data, the export | `npm run check`, then `npm run check:all` | 1 minute, then about 35 |
| the browser's connection, the game screen, the waiting screen | `npm run check:all` | about 35 minutes |
| the play site's files (`config/play/`) | `npm run validate`, then play it on your own computer with `SITE=play` (`docs/PLAY.md`) | seconds, then a game |
| the play site's code (`apps/server/src/play`, `apps/client/src/play`, `packages/shared/src/play`, `protocol/play.ts`) | `npm run check`, then `npm run check:all` (its `play` step is the play site's flows; `-- --only build,play,replay` for those alone) | 1 minute, then about 35 |
| the deploy files (`Dockerfile`, `deploy/`) | `npm run check` (it tests `deploy/runtime-deps.mjs`, and `deploy/test/compose.test.mjs` checks `deploy/compose.yaml`, `deploy/Caddyfile` and `deploy/.env.example`: the two sites stay apart and the play site keeps its caps), then build the image and run `npm run smoke -- --url <its address> --play` (`docs/DEPLOY.md`), and `--url <the play site's address> --play-site --solo` for the play site | minutes |
| anything that handles many games at once (the game loop, the writers, the messages) | `npm run check:all`, then `npm run load` on a quiet machine, and `npm run load -- --play 100` when the play site is deployed beside the studies | about 35 + 7 minutes |
| before a study starts | `npm run check:all` if any code changed since it last passed, then the smoke test against the live server (`docs/STUDY-DAY.md`) | about 35 minutes |
| only docs | nothing; for a changed config example in the docs, `npm run check` (it checks every whole-file example) | 1 minute |

A change to colours, drawings or wording does not need the network, flow or load suites: the
accessibility suite shows every screen state at four window sizes, light and dark, and the browsers
suite the whole flow in three browsers, for the studies and the play site alike.

## The checks

| command | what it runs | time on the build laptop |
|---|---|---|
| `npm run validate` | the check of every file in `config/` that the server makes at start | 1 second |
| `npm run check` | type-check of every workspace; `validate`; the unit and integration tests of the engine, shared, server and client (about 1100, including the server's replay, crash and export integrity tests); the unit tests of the e2e tooling; the tests of the deploy and check scripts and of the config examples in the docs | about 1 minute |
| `npm run check:look` | build; the accessibility and look suite (keyboard, contrast, 61 study screen states and about 35 play site states at four sizes, light and dark, about 600 screenshots); the three-browser suite (Chromium, Firefox, WebKit: the study flow and the play site, with screenshots side by side) | about 22 minutes |
| `npm run check:all` | everything in `check`; build; the participant flows; the play site's flows; the network chaos suite; the three-browser suite; the accessibility suite; the local smoke test of a research server and a play site; then the replay checker on every game those suites played | about 35 minutes |
| `npm run smoke` | build; a fresh server from the build (production settings, its own data folder) and the smoke test with two scripted participants through `local-test`; then a fresh play site (`SITE=play`, the shipped `config/play/`) and its smoke test with one scripted game; the replay of their games | about a minute |
| `npm run smoke -- --url https://<domain> [--play]` | the smoke test of a server that is already running (`docs/DEPLOY.md`, step 10) | 10 seconds; a minute with `--play` |
| `npm run smoke -- --url https://<play domain> --play-site [--solo]` | the smoke test of a play site that is already running: health, the play pages, a visit, the link preview tags and their picture, the headers (the Content-Security-Policy must name the play site's address), assets, HTTPS, the WebSocket, and with `SMOKE_ADMIN_TOKEN` the Play site card; `--solo` adds one scripted game with computer players, left after a few seconds, and checks that it was saved | 10 seconds; 30 seconds with `--solo` |
| `npm run load` | 50 four-player games of 5 minutes at once on one server, checked against the targets (tick time p99 under 5 ms, no missed ticks, memory flat) | about 7 minutes |
| `npm run load -- --play 100` | the same, with a play site beside the research server and 100 visitors each playing a whole 3-minute game with three computer players over the same ramp; the research targets must still hold, and the report adds the play site's tick times, its event-loop delay against `limits.loopDelayMs`, and whether every visitor got a whole game and its result | about 7 minutes |
| `npm run load -- --study load-quick --rooms 2 --ramp 4` | a 20-second check that the load test itself works (add `--play 4 --play-rules quick` for its play part) | under a minute |

The suites that use browsers run the production build, so `check:look`, `check:all` and `smoke`
build first. Their browsers come from Playwright: `npx playwright install chromium firefox webkit`
once.

### What each suite checks

| suite | folder | what |
|---|---|---|
| unit and integration | `packages/*/test`, `apps/*/test` | the engine's rules and determinism, the computer players against `river_sim.c`, study files, questions, platforms, the instruction and quiz text, the server's sessions, rooms, data, export and admin API, the browser screens; `apps/server/test/integrity` plays real games through the rooms and replays them, kills the server mid-game, and loads an export with the river-commons analysis code |
| the preview picture | `scripts/test/preview.test.mjs` | the play site's link preview, `apps/client/public/play-preview.png` (the card `apps/client/dev/preview.tsx`: the site's name beside the field), is 1200 by 630, under 200 kB and the file `play.html` names; `scripts/preview-image.mjs`'s palette keeps few colours exactly. After a change to the site's name, the field's drawing, the play conditions' oranges or the map, make it again: `npm run build && node scripts/preview-image.mjs` |
| docs examples | `scripts/test/docs.test.mjs` | every YAML block in `README.md` and `docs/` whose first line names a file, such as `# config/conditions/fast-trash.yaml`, passes the server's check next to the shipped files, and the reference blocks of `docs/CONFIG.md` list every field at its default. Start a new whole-file example the same way |
| flows | `tests/e2e/flows` | every participant path in Chromium against the build: four people through Prolific to the code, the SONA, other-site and lab endings, refreshes and tab takeovers, restarts and a crash, the wait limit, a missed ready check, `start_smaller` and `fill_bots`, phones and narrow windows, the quiz, a paused study, the admin pages |
| play | `tests/e2e/play` | the play site in Chromium against the build, each test on a `SITE=play` server of its own with 20-second rules (`fixtures/play`, `support/play-site.ts`): a whole game against each group of computer players to the result that says what each was; the pages the first time and not again, practice, health rules; the choice of computer players and rules on Ready itself (two radio groups, one description each that changes in its place, Start whole in a 1280 by 720 window); play again, other computer players, leaving a game; a refresh and a second tab in a game and in a lobby; three friends through a lobby (the invite link, a code typed loosely, names, ready, Start with a computer player, results, play again together); the creator leaving; joining during a game; wrong, unknown, full, removed and closed codes; the busy screens at the site's and a network's cap, too many lobbies, play paused; a restart with a game under way; a research server beside it, whose data, counts and export never see a play game while a study runs to its code; the shipped play file's name, credit, notice link and 8 oranges at the start; `play.html`'s link preview tags (whole addresses, the picture there, noindex kept) and none on the research page; and the growth cue in a game with Only eaters, said once in the polite live region, and never in a study (`fixtures/config`, `e2e-full-river`) |
| net | `tests/e2e/net` | games and waiting rooms through a proxy that adds delay and cuts connections; browsers and SDK clients get back in, and the data stays complete |
| browsers | `tests/e2e/browsers` | the whole flow in Chromium, Firefox and WebKit, network cuts, sound, high-density screens; the play site in each (a game with computer players, a game with friends: the fields draw, the keys reach the server, no console error or CSP violation); and the screens side by side (`<out>/browsers/compare/index.html`, the play site's as `play-*`) |
| a11y | `tests/e2e/a11y` | every screen with the keyboard alone, contrast, text that fits, 61 study states and the play site's (`play.spec.ts`: the first page with each of its lines and the credit, how to play, Ready with its choice of computer players and rules (the arrow keys in each group, Start in a 1280 by 720 window), the game and its end, the growth cue (said once), each result, Create, the join page (also from someone in another group), the lobby as creator and member, ready, refused and playing, busy, closed, being updated, another tab, a phone, a narrow window, long names in several scripts) at four sizes in light and dark with reduced motion (`<out>/a11y/`); the word rules (`a11y/lib/words.ts`) let only the play site's credit line say "cooperation" |
| smoke | `tests/e2e/smoke` | what a deployed server needs: health, the study page, headers, caching, certificate, WebSocket, and with `--play` a whole game saved, archived and uploaded; with `--play-site` the same for a play site (its title is the name its visit answer gives, and its link preview tags name its own address and a picture that is there), and with `--solo` one game there, saved |
| replay | `apps/server/src/cli/replay.ts` | each stored game played again from its settings, seed and key presses, compared row by row with the database (`docs/DATA.md`, "Checking a game") |
| load | `tests/e2e/load` | many games at once on one server; with `--play <n>` a play site beside it with n games of its own |

## Options

After `--`, for `check`, `check:look`, `check:all` and `smoke`:

| option | what |
|---|---|
| `--out <folder>` | where everything goes (default: a new folder in the system's temporary folder, printed at the start and the end) |
| `--ports <first>` | run every server on the ten ports from `<first>`, for example to run beside another checkout. Without it each suite uses its own: integrity tests 2641 to 2643, flows 2620 to 2629, play 2690 to 2693, net 2630 to 2639, browsers 2651 to 2656 and their play sites 2694 to 2696, a11y 2660 and its play site 2697, smoke any free port (the load test's own: 2670, and 2698 for its play site) |
| `--only <steps>`, `--skip <steps>` | run only some steps of the suite, or leave some out, for example `npm run check:all -- --only flows,replay` |
| `--quiet` | write the steps' output to their logs only |
| `--list` | print the steps and stop |

For example: `npm run check:all -- --out ~/checks/before-pilot --ports 2780`.

## Reading the results

- **The summary** is printed at the end and kept in `<out>/summary.txt`: each step with `ok`, `FAIL`
  or `skipped`, its time and its log. A failed step does not stop the others; only the steps that
  need the build are skipped when the build fails. The exit code is 1 when any step failed.
- **Logs**: `<out>/logs/<step>.log`, the whole output of each step.
- **Screenshots**: `<out>/browsers/compare/index.html` puts every screen of the three browsers side
  by side; `<out>/a11y/` has every screen state at each size, light and dark.
- **A failed Playwright test** leaves a trace: `npx playwright show-trace <the trace.zip named in
  the log>`.
- **Sound in the browsers suite**: the flow test prints, for each browser, the participant's audio
  contexts since the last refresh: when each was made, its states with times, each `resume()` and
  how it ended, and how many oscillators it made. When the chime is missing, this shows whether the
  browser's audio ever ran on that page.
- **Data**: each suite's servers keep their data folders under `<out>`, which the replay step reads.

## Running one suite

Each suite can also run alone, after `npm run build`. Their environment variables move their
ports and output folders (each suite's config file lists them):

```sh
npm run e2e                                                     # flows (E2E_PORT_BASE, E2E_TMP_DIR, E2E_OUTPUT_DIR, E2E_KEEP)
npx playwright test -c tests/e2e/play                           # play (PLAY_PORT_BASE, PLAY_PORT_COUNT, PLAY_WORKERS, E2E_TMP_DIR, E2E_OUTPUT_DIR, E2E_KEEP)
npx playwright test -c tests/e2e/net                            # net (NET_PORT_BASE, NET_TMP, NET_REPORT_DIR)
npx playwright test -c tests/e2e/browsers/playwright.config.ts  # browsers (XB_PORT_BASE, XB_PLAY_PORT_BASE, XB_OUT)
npx playwright test -c tests/e2e/browsers/playwright.config.ts play.spec.ts   # the play site alone in the three browsers
npx playwright test -c tests/e2e/a11y                           # a11y (A11Y_PORT, A11Y_PLAY_PORT, A11Y_OUT)
npx playwright test -c tests/e2e/a11y play.spec.ts              # the play site's screens alone
npx vitest run packages/engine                                  # one workspace's unit tests
npx vitest run --config tests/e2e/vitest.config.ts              # the e2e tooling's unit tests
node --import tsx --test deploy/test/*.test.mjs scripts/test/*.test.mjs
```

## On a busy machine

Timing on a busy laptop is noisy. The unit, flow, browser and look suites wait for what they expect
with generous limits, so they pass on a busy machine. The load test measures time: run it on a
quiet machine, and read its report (`report.json`, and the summary it prints) for whether late ticks
came from the server's own work or from the machine. It says at the start how busy the machine was.
