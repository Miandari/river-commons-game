# Testing: which checks to run, and when

Every check is one command from the repository root. Each prints where its logs, screenshots and
data went, and ends with a summary line per step. A version of the game made only of files in
`config/` needs no code checks (see the first row below).

## Which checks after which change

| you changed | run | time |
|---|---|---|
| a study, condition or map file, the consent text, questions, instruction text | `npm run validate`, then play the version on your own computer (`docs/VERSIONS.md`, "Checking a version") | seconds, then a game |
| how the game looks or reads: colours, drawings, fonts, sounds, wording, layout of a screen | `npm run check`, then `npm run check:look` | 1 + 17 minutes |
| the rules engine (`packages/engine`) | `npm run check`; for a change that could move the results, also the tables of `docs/CHECKS.md` (`npx tsx packages/engine/src/cli/checks.ts`) | 1 minute, plus 30 seconds |
| the instruction and quiz text, the questions' or study files' code (`packages/shared/src/instructions`, `questions`, `study`) | `npm run check`, then `npm run check:look` | 1 + 17 minutes |
| the protocol or the platforms (`packages/shared/src/protocol`, `platforms`) | `npm run check`, then `npm run check:all` | 1 minute, then about 30 |
| the server, the waiting room or game rooms, the data, the export | `npm run check`, then `npm run check:all` | 1 minute, then about 30 |
| the browser's connection, the game screen, the waiting screen | `npm run check:all` | about 30 minutes |
| the deploy files (`Dockerfile`, `deploy/`) | `npm run check` (it tests `deploy/runtime-deps.mjs`), then build the image and run `npm run smoke -- --url <its address> --play` (`docs/DEPLOY.md`) | minutes |
| anything that handles many games at once (the game loop, the writers, the messages) | `npm run check:all`, then `npm run load` on a quiet machine | about 30 + 7 minutes |
| before a study starts | `npm run check:all` if any code changed since it last passed, then the smoke test against the live server (`docs/STUDY-DAY.md`) | about 30 minutes |
| only docs | nothing; for a changed config example in the docs, `npm run check` (it checks every whole-file example) | 1 minute |

A change to colours, drawings or wording does not need the network, flow or load suites: the
accessibility suite shows every screen state at four window sizes, light and dark, and the browsers
suite the whole flow in three browsers.

## The checks

| command | what it runs | time on the build laptop |
|---|---|---|
| `npm run validate` | the check of every file in `config/` that the server makes at start | 1 second |
| `npm run check` | type-check of every workspace; `validate`; the unit and integration tests of the engine, shared, server and client (about 1100, including the server's replay, crash and export integrity tests); the unit tests of the e2e tooling; the tests of the deploy and check scripts and of the config examples in the docs | about 1 minute |
| `npm run check:look` | build; the accessibility and look suite (keyboard, contrast, 61 screen states at four sizes, light and dark, about 400 screenshots); the three-browser suite (Chromium, Firefox, WebKit, with screenshots side by side) | about 17 minutes |
| `npm run check:all` | everything in `check`; build; the participant flows; the network chaos suite; the three-browser suite; the accessibility suite; the local smoke test; then the replay checker on every game those suites played | about 30 minutes |
| `npm run smoke` | build; a fresh server from the build (production settings, its own data folder); the smoke test with two scripted participants through `local-test`; the replay of their game | under a minute |
| `npm run smoke -- --url https://<domain> [--play]` | the smoke test of a server that is already running (`docs/DEPLOY.md`, step 10) | 10 seconds; a minute with `--play` |
| `npm run load` | 50 four-player games of 5 minutes at once on one server, checked against the targets (tick time p99 under 5 ms, no missed ticks, memory flat) | about 7 minutes |
| `npm run load -- --study load-quick --rooms 2 --ramp 4` | a 20-second check that the load test itself works | under a minute |

The suites that use browsers run the production build, so `check:look`, `check:all` and `smoke`
build first. Their browsers come from Playwright: `npx playwright install chromium firefox webkit`
once.

### What each suite checks

| suite | folder | what |
|---|---|---|
| unit and integration | `packages/*/test`, `apps/*/test` | the engine's rules and determinism, the computer players against `river_sim.c`, study files, questions, platforms, the instruction and quiz text, the server's sessions, rooms, data, export and admin API, the browser screens; `apps/server/test/integrity` plays real games through the rooms and replays them, kills the server mid-game, and loads an export with the river-commons analysis code |
| docs examples | `scripts/test/docs.test.mjs` | every YAML block in `README.md` and `docs/` whose first line names a file, such as `# config/conditions/fast-trash.yaml`, passes the server's check next to the shipped files, and the reference blocks of `docs/CONFIG.md` list every field at its default. Start a new whole-file example the same way |
| flows | `tests/e2e/flows` | every participant path in Chromium against the build: four people through Prolific to the code, the SONA, other-site and lab endings, refreshes and tab takeovers, restarts and a crash, the wait limit, a missed ready check, `start_smaller` and `fill_bots`, phones and narrow windows, the quiz, a paused study, the admin pages |
| net | `tests/e2e/net` | games and waiting rooms through a proxy that adds delay and cuts connections; browsers and SDK clients get back in, and the data stays complete |
| browsers | `tests/e2e/browsers` | the whole flow in Chromium, Firefox and WebKit, network cuts, sound, high-density screens, and the screens side by side (`<out>/browsers/compare/index.html`) |
| a11y | `tests/e2e/a11y` | every screen with the keyboard alone, contrast, text that fits, 61 states at four sizes in light and dark with reduced motion (`<out>/a11y/`) |
| smoke | `tests/e2e/smoke` | what a deployed server needs: health, the study page, headers, caching, certificate, WebSocket, and with `--play` a whole game saved, archived and uploaded |
| replay | `apps/server/src/cli/replay.ts` | each stored game played again from its settings, seed and key presses, compared row by row with the database (`docs/DATA.md`, "Checking a game") |
| load | `tests/e2e/load` | many games at once on one server |

## Options

After `--`, for `check`, `check:look`, `check:all` and `smoke`:

| option | what |
|---|---|
| `--out <folder>` | where everything goes (default: a new folder in the system's temporary folder, printed at the start and the end) |
| `--ports <first>` | run every server on the ten ports from `<first>`, for example to run beside another checkout. Without it each suite uses its own: integrity tests 2641 to 2643, flows 2620 to 2629, net 2630 to 2639, browsers 2651 to 2656, a11y 2660, smoke any free port |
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
- **Data**: each suite's servers keep their data folders under `<out>`, which the replay step reads.

## Running one suite

Each suite can also run alone, after `npm run build`. Their environment variables move their
ports and output folders (each suite's config file lists them):

```sh
npm run e2e                                                     # flows (E2E_PORT_BASE, E2E_TMP_DIR, E2E_OUTPUT_DIR, E2E_KEEP)
npx playwright test -c tests/e2e/net                            # net (NET_PORT_BASE, NET_TMP, NET_REPORT_DIR)
npx playwright test -c tests/e2e/browsers/playwright.config.ts  # browsers (XB_PORT_BASE, XB_OUT)
npx playwright test -c tests/e2e/a11y                           # a11y (A11Y_PORT, A11Y_OUT)
npx vitest run packages/engine                                  # one workspace's unit tests
npx vitest run --config tests/e2e/vitest.config.ts              # the e2e tooling's unit tests
node --import tsx --test deploy/test/*.test.mjs scripts/test/*.test.mjs
```

## On a busy machine

Timing on a busy laptop is noisy. The unit, flow, browser and look suites wait for what they expect
with generous limits, so they pass on a busy machine. The load test measures time: run it on a
quiet machine, and read its report (`report.json`, and the summary it prints) for whether late ticks
came from the server's own work or from the machine. It says at the start how busy the machine was.
