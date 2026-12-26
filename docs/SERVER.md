# The server (`@river/server`)

How the server is put together, what each service and table holds, and how the rooms and data parts plug in. It follows `SPEC.md` sections 9 and 12. The rules engine is in `docs/ENGINE.md`, the study files and protocol in `packages/shared/README.md`.

One Node process runs everything: Express 5 for the HTTP API and the built client, Colyseus 0.18 for the queue and game rooms, both on one HTTP server and one port, and one SQLite file for the data.

## Running it

```sh
npm run dev -w @river/server         # tsx watch src/index.ts, port 2567
npm run validate                     # checks every study, condition and map file; exit 1 on problems
npm run validate -- --data <DATA_DIR>  # also names study or condition files that sessions there use but that are gone
npm run build -w @river/server       # esbuild bundle into apps/server/dist (run under tsx)
npm run start -w @river/server       # node dist/index.js
npx vitest run apps/server           # the tests
```

`scripts/build.mjs` bundles `src/index.ts` to `dist/index.js`, `src/cli/validate.ts` to `dist/cli/validate.js` and `src/cli/export.ts` to `dist/cli/export.js`. It passes `define: engineVersionDefine()`, so the code version saved with every game is fixed at build time. The workspace packages (`@river/*`) are bundled because they ship TypeScript; every other package stays external and is loaded from `node_modules` at run time (better-sqlite3 is native, Colyseus and the Google Cloud client load parts of themselves dynamically). Because `yaml` stays external, no `createRequire` banner is needed. A production image therefore needs `node_modules` with the server's dependencies next to `dist/`.

### Environment

| variable | default | meaning |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `production` or `test` |
| `SITE` | `research` | `research`: the studies, as below. `play`: the public play site (`docs/PLAY.md`, and "The play site" below): it reads `config/play/` and the maps, no study file, and needs a data folder of its own |
| `PORT` | `2567` | HTTP and WebSocket port (`0` picks a free one) |
| `DATA_DIR` | `<repo>/data` | the database `river.sqlite` and the archive |
| `ADMIN_TOKEN` | made for each run and printed | bearer token for `/api/admin`; required (16 characters or more) in production; only letters, digits and `. _ ~ + / = -`, the characters a browser can send in a Bearer header (for example `openssl rand -hex 24`) |
| `PUBLIC_URL` | none | the address participants use, e.g. `https://game.example.org`; used for the printed study links, the CSP and HSTS |
| `CONFIG_DIR` | `<repo>/config` | `conditions/`, `maps/`, `studies/`, `content/` |
| `CLIENT_DIR` | `<repo>/apps/client/dist` | the built client |
| `GCS_BUCKET` | none | archive and backup bucket (data part) |
| `GCS_PREFIX` | `''` | prefix for objects in the bucket |
| `BACKUP_MINUTES` | `30` (`0` with `SITE=play`) | minutes between database backups; `0` for none. A play site refuses a value above 0, and any `GCS_BUCKET` ("The play site makes no backups and uploads nothing: leave GCS_BUCKET empty and BACKUP_MINUTES at 0 for it.") |
| `BACKUP_KEEP` | `48` | how many backups stay in `DATA_DIR/backups` |
| `DRAIN_SECONDS` | `360` | how long a shutdown lets running games finish (a default game is 305 s) |
| `API_RATE_PER_MINUTE` | `600` | API requests each address may make in a minute, and at once (see Limits); lab computers can share one public address |
| `TRUST_PROXY` | `loopback, linklocal, uniquelocal` | which proxies' `X-Forwarded-For` to believe, as Express's `trust proxy` takes it: `false`, a number of hops, or addresses, ranges and those names. The default suits Caddy in the compose file; a lab run without a proxy should use `loopback` or `false`, or any machine on its network could pose as another address. The admin overview shows the address the server sees for the researcher's browser |

Values given in the environment are taken from the current folder. The defaults are folders of the repository, found by walking up from the current folder to the `package.json` that lists the workspaces, so `npm run start -w @river/server` (which runs in `apps/server`) finds them too. Empty values count as unset. A wrong value stops the start with one plain line per variable (`PORT: must be a whole number of the port`). A Docker image should set `CONFIG_DIR`, `DATA_DIR` and `CLIENT_DIR` explicitly.

## Start-up, in order (`src/server.ts`)

1. **Config.** `Catalog.load(CONFIG_DIR)` runs `validateAll(CONFIG_DIR, 'research')`, which never reads `config/play/`. Problems stop the start: the process prints them in plain words and exits 1. Warnings (a placeholder consent text, example links or completion codes, a fill bot that may starve, an instruction override that does not fit every condition) are logged, and so is each listed condition whose whole game (rounds, countdowns and breaks) lasts longer than `DRAIN_SECONDS`, since a restart during one would interrupt it. Every study's browser copy is built now, once per study and condition.
2. **Database.** `Db.open(DATA_DIR/river.sqlite)`: WAL, `synchronous = NORMAL`, foreign keys on, busy timeout 5 s, then every pending migration. Then `Checkpoints.start` (below): the server's connection stops checkpointing by itself and a thread of its own does it.
3. **Sync.** Every study and every condition is upserted into `studies` and `conditions` (a study keeps its `paused` flag), and each new version of a study file with its consent text is added to `study_versions` (new sessions record theirs in `sessions.study_hash`). A warning is logged when the pay or the platform settings (codes, links) changed for a study that has sessions: they keep what they saw. A study or condition that sessions use but whose file is gone (removed or renamed) is added back to the catalog as retired, from the database's copy (the newest version the sessions used; `conditions.settings_json` and `map_json`), with a warning naming the file and its sessions: those sessions go on (their pages, their queue, their done screen), but a retired condition is never given to anyone new and a retired study's link lets nobody new in (`unknown_study`). `npm run validate -- --data <DATA_DIR>` names such files before a restart.
4. **Services.** `SessionService`, `GameWriters`, `LiveRegistry`, then `createArchive(core)`.
5. **Recovery.** See below.
6. **HTTP and Colyseus.** `http.createServer(expressApp)` is passed to `new WebSocketTransport({ server })` and `new Server({ transport, gracefullyShutdown: false })`. Colyseus routes its own paths (`POST /matchmake/:method/:roomName`, `GET /__healthcheck`, WebSocket upgrades) and hands every other request to the Express app. Colyseus logs through the server's logger. The matchmaker offers only `joinOrCreate`, `joinById` and `reconnect` (`src/rooms/matchmaker.ts`; `create` and `join` would let anyone make rooms and seat reservations), and answers cross-origin requests only from `PUBLIC_URL`'s origin (none in production without `PUBLIC_URL`; any in development, for the Vite dev server).
7. **Rooms.** `registerRooms(gameServer, deps)` defines the rooms and returns `{ drain(seconds) }`.
8. **Listen** on `PORT` on every address (`StartOptions.host` names one address instead; the tests use 127.0.0.1). Then the request gate (`src/http/gate.ts`) goes in front of Colyseus's listener and Express: Colyseus reads and parses a matchmaking body of any size before any check, so the gate answers a `POST /matchmake/...` with 413 before anything reads it when it has no `Content-Length` or more than 8 kB (join options are well under 1 kB), limits matchmaking requests per address like the API, and answers `OPTIONS` outside `/matchmake/` with 404. A refused body is read and thrown away for up to 2 MB or 5 s so that the reply reaches the sender, then the connection is cut. WebSocket upgrades are not request events and pass untouched. Then `archive.start()`.

With `SITE=play` the start differs in four places (see "The play site" below): step 1 reads the play site's files instead (`readPlay`, then `Catalog.forPlay`); step 2 opens the database with `PLAY_SITE_MIGRATIONS`; step 5 also releases every play session still waiting; step 7 defines the game room and the lobby room (`registerPlaySite`) instead of the queue.

`src/index.ts` is the process: it parses the environment, starts the server, prints the study links (on the play site the line "Play site: <PUBLIC_URL>/" instead) (for Prolific with the `{{%PROLIFIC_PID%}}` placeholders to paste into Prolific) and, outside production, the admin token made for this run.

`npm run validate` with `SITE` unset checks both sites' files and lists the problems by site: those in `config/play/` under "N problems in config/play/. The play site cannot start until they are fixed.", with "The research server can." when nothing else is wrong; every other problem (studies, conditions, the shared maps) under "must be fixed before the server can start". `npm run export -- --study play` leaves out `private/` and its closing lines about platform ids and bonus files: study play has neither.

### Start-up recovery (`src/recovery.ts`)

No game can be running when the process starts, so every game still `running` was left by a process that died: it is marked `interrupted` (`end_reason` `interrupted`, `interrupt_reason` `crash`). Its stored inputs are replayed with the engine up to its last stored tick (`replayStored` in `src/replay.ts`, the replay checker's core); when the replay gives exactly the stored rows, its summary is saved as the game's results, so the players table, `players.csv` and the bonus file carry the points earned up to the last stored second. When the replay fails or disagrees, an error is logged and the results stay empty. The game's `ended_at` is the time of its newest stored row (its newest `connections` row, or its start plus the game time of its last stored tick, whichever is later), not the time of the restart. Every session still at the `game` step moves on: if its game had ended, as if the game had ended for it (`gameEnded(..., 'completed')`); otherwise to the done screen with outcome `interrupted` and the game's `ended_at`, which `finishFor` shows as the study's `onInterrupted`. `archive.gameEnded(gameId)` is called for each game marked interrupted. Sessions at the `waiting` step stay there and rejoin the queue when their browser reconnects.

### Shutdown (SIGTERM, SIGINT)

`RunningServer.stop()`, in order: `sessions.stopAccepting()` (new participants get `study_paused` with `why: 'restarting'`; everyone already in goes on; on the play site also `play.stopAccepting()`, below), `rooms.drain(DRAIN_SECONDS)`, `gameServer.gracefullyShutdown(false)` (disconnects clients, closes the WebSocket and HTTP servers; open HTTP connections are cut after 2 s), `writers.closeAll()` (a last flush of every writer; rows that still cannot be written are logged as lost), `archive.stop()`, `checkpoints.stop()` (ends the checkpoint thread and its connection), `db.close()` (the last connection, so SQLite checkpoints what is left and removes the log). Then the process exits with 0. A second signal exits at once with 1. An uncaught exception or unhandled rejection is logged and stops the server the same way without waiting for games (drain 0), exit 1, so the last second of rows is not lost; the next start recovers the games.

## Services (`ServerDeps`, `src/deps.ts`)

Every part of the server gets the same object:

```ts
interface ServerDeps {
  env: Env;                 // src/config/env.ts
  log: Logger;              // info, warn, error(message, error?)
  now: () => number;        // the server clock, ms since 1970 (tests replace it)
  db: Db;                   // src/db/index.ts
  catalog: Catalog;         // src/config/catalog.ts
  sessions: SessionService; // src/sessions/service.ts
  writers: GameWriters;     // src/db/writer.ts
  live: LiveRegistry;       // src/live.ts
  archive: Archive;         // src/archive/index.ts
}
```

### Catalog

`catalog.studyIds()` (the studies in the folder), `study(id)` (the `LoadedStudy`: study, conditions, consent, warnings; a retired one too), `isRetired(id)`, `requireStudy(id)`, `conditions()` (every condition in the folder, listed by a study or not) and `condition(id)` (a retired one too), `rules(studyId, conditionId)` (`{ settings, map }`), `publicConfig(studyId, conditionId)` (the browser's `PublicStudyConfig`, built once and kept), `versionHash(studyId)` (the current version, for new sessions), `warnings`.

### Db

`Db.open(file)` (`':memory:'` for tests) gives one repository per table, each with prepared statements, plus `db.transaction(fn)` and `db.sqlite` (the better-sqlite3 handle, for tables other parts add). Repositories map snake_case columns to camelCase records.

| repository | what it does |
|---|---|
| `db.studies` | `upsert(study, consent, at)` (returns the version hash), `get`, `list`, `savedConfig`, `version(studyId, hash)`, `versions(studyId)`, `setPaused(id, paused)`, `isPaused` |
| `db.conditions` | `upsert(id, settings, map, at)`, `get` |
| `db.sessions` | `insert`, `byId`, `byKey(study, platform, participant)`, `atStep`, `byGame`, `balanceCounts(study)` and the step changes the session service makes |
| `db.tokens` | `add(hash, session, at)`, `sessionFor(hash)` |
| `db.steps` | `add`, `forSession` |
| `db.answers` | `addAll(session, part, answers, attention, at)`, `forSession`, `saved` |
| `db.games` | `create(game, players)` (numbers the game `<study>-0001` unless an id is given; saves the settings, their hash, the map, the seed and `codeVersion()`, and each computer player's full settings (`NewPlayer.bot`); returns the id), `setRoom`, `get`, `withStatus`, `players(gameId)`, `finish(gameId, summary, at)` (status `ended`, `end_reason`, summary and every player's results, in one transaction), `interrupt(gameId, at, summary, reason)` (status `interrupted` and its `InterruptReason`; with a summary, every player's results so far too), `skipIdsWhere(taken)` (ids `create` never hands out: the archive passes the bundle folders on disk, which outlive a database restored from a backup) |
| `db.rows` | `write(events, positions, connections?)` (one transaction; used by the writers), `events(gameId)`, `positions(gameId)`, `count(gameId)` |
| `db.connections` | `add({ sessionId, gameId, place, kind, at, detail })` (one row now; a running game's rows go through its writer), `forSession` (in time order: `at`, then `id`), `lastAtForGame` |

`playerIdFor(gameId, seat)` gives the engine's player id, `<game_id>-p<seat>`.

### GameWriters

Events, positions and a game's rows of the connections table are buffered per game and written in one transaction per game at least once a second, when 5000 rows are waiting, on `flush()` and on `close()`. One timer flushes the writers, spread over the second: it turns ten times a second, each writer has its own turn (a new one takes the turn with the fewest writers), and a turn flushes only the writers whose turn it is, so each is flushed once a second and a turn writes about a tenth of the games. A write that fails (a locked database, a full disk) keeps its rows and is tried again on the next flush; it never throws into the game loop. That holds after `close()` too: a closed writer takes no more rows, but keeps the ones a failed final write left and stays on the timer until they are written; only then does it go, and `writer.written` resolves (the archive bundle waits for it).

```ts
const writer = deps.writers.open(gameId);   // the game's row must exist (foreign key)
writer.add(step(state, inputs));            // StepResult: { events, positions }
writer.addConnection(row);                  // a connections row of this game (the game room's)
writer.flush();                             // optional: write now
writer.close();                             // at the end of the game: flush, and detach once all is written
await writer.written;                       // every row of the game is in the database
```

What it costs the game loop. In `test/core/writer.test.ts` (50 games of four players on the 2024 rules, 30 ticks a second, on a laptop), the rows cost 0.28 ms per tick for all 50 games together, about 3 µs a row on average, and the longest turn of the timer was 2 to 8 ms. The test checks the time the work could have taken on a quiet machine, the wall-clock time or the CPU the process used if that is less (under 1 ms a tick, under 20 ms a turn): with the whole suite running at once on a busy machine, the clock alone once gave a turn 32 ms. That average hides how the writes land, and the load test (`tests/e2e/load`) measured it on the running server: before the writes were spread, one flush of every game once a second took 25 ms on average and up to 60 ms at 50 games (42 and 88 ms at 100, 61 and 104 ms at 150; about 9 µs a row in the live server, where each game's commit also rewrites shared pages), a block longer than the 33 ms between ticks, so ticks due meanwhile started late (0.12% of them at 50 games, 1.3% at 100). Spread over ten turns, a turn writes a tenth of that: a few milliseconds. The other long blocks were commits that happened to run SQLite's WAL checkpoint (below): 20 to 60 ms each, in a game's flush or in a single connections row.

With the turns, the connection rows in the writers, and the checkpoints on their own thread, the same load test on the same laptop gave: at 50 games (200 clients), a longest turn of 3 ms in the median second and 17 ms at worst (23.5 ms of writing a second in all), no tick late outside one second in which the whole machine stalled (the four client drivers' loops stalled 75 to 78 ms in that same second, and the 71 ticks due then ran late); at 100 games (400 clients), 1 tick late (11 s into the ramp, with the writers idle; 11,552 before), a longest turn of 5 ms in the median second and 17 ms at worst, and the clients' gaps between states p99 38 ms and at most 70 ms (68 and 127 ms before). The connections rows still written on their own (pages, the queue) took at most 0.4 ms each.

Which late ticks count as missed. A tick can start late because the server was busy with its own work, or because the system did not run the process on time (a busy machine). The opt-in metrics (`src/metrics.ts`, `LoopTimeline`) tell these apart for every tick over a period late: the server's own work is at most the part of the lateness its event loop did not spend waiting in poll, and no more than the CPU time the process used meanwhile. A thread the system took the CPU from uses none, and neither does one blocked in the system (a slow disk), so both count as the system's. Nor does the CPU the process spends catching up after a stall: running ticks that were themselves late because of the system, and what runs between such a tick and the next (the messages and rows that piled up meanwhile). A process the system had run on time would have done that work earlier. A piece of work between two ticks that takes more than a period still counts as the server's, since on its own it makes ticks late. The timeline keeps 8192 samples (at least 8 s); for a tick later than that, the time before the oldest sample counts as the server's. Before the catch-up was left out, a stall long enough that catching up took more than a period was charged to the server, and so was every tick later than the history then kept (256 samples, about a quarter of a second of catching up). In a 3-minute 50-game run on a machine with its swap nearly full, for about 5 s the loop was busy 60 to 99% of the time on 12 to 23% of a core, ticks started up to 0.75 s late, and 473 of them were charged to the server. A 35-game run that stopped the server for 0.6 s and then let it run a tenth of the time for 2.4 s (`SIGSTOP` and `SIGCONT`) charged it with 1387 of 2952 late ticks before, and with none of 3018 after. Leaving out only the late ticks was not enough: a 5-minute 50-game run with a 0.6 s stall still charged 31 ticks to the server, behind the work between the ticks of the catch-up. The simulated loops in `tests/e2e/load/test/metrics.test.ts` check these cases, and that ticks behind a server too slow for the period, or behind 60 ms of its own work in one piece (also during a stall or its catch-up), are still charged to it. The load test counts a tick as missed when it never reached the clients, or when the server's own work explains more than a period of its lateness; the other late ticks are counted and shown (`lateTicks`, `lateTicksBusy`). Two 50-game runs on the laptop while other programs kept it busy: in the first, 120 of its 126 late ticks came in one second in which writing the rows took 104 ms instead of about 15 while the process used less CPU than in the seconds around it (180 ms against 185 to 250); in the second, 198 late ticks in four seconds, none of them explained by the server's work (in two of those seconds the client drivers' loops stalled 12 to 43 ms as well).

### Checkpoints and backups off the game thread

In WAL mode SQLite by default checkpoints inside whichever commit takes the log past 1000 pages, and the checkpoint copies the log into the database and syncs both files: 20 to 60 ms in the middle of a game's flush or of a connections row. So `Checkpoints.start(db.sqlite, log)` (`src/db/checkpoints.ts`) sets `wal_autocheckpoint = 0` on the server's connection and starts a thread (`src/db/worker.ts`, a `worker_threads` Worker with a connection of its own to the same file) that runs a PASSIVE checkpoint every second. A PASSIVE checkpoint never blocks the server's writes; when it has copied the whole log, the next commit starts the log over, so it stays at about a second of writes. If the thread stops, the error is logged and the server's connection checkpoints by itself again (`wal_autocheckpoint = 1000`). A database in memory has no log and no thread.

Backups (`src/archive/backups.ts`) use the same kind of thread, one per backup: SQLite's online backup of every page in one step (one read transaction, so the copy is consistent and the server's writes meanwhile neither wait for it nor restart it), then the gzip, both on that thread. On the server's own connection, as before, a backup of a 25 to 100 MB database held the game loop for 31 to 73 ms (the copy's last step and its sync, and the gzip's chunks), and a 40 MB one used 180 ms of the loop's time; on the thread it uses 8 ms of it, with no stretch over 2 ms (`test/data/backups.test.ts` checks it on 30 MB).

### SessionService

The participant's way through a study. Used by the HTTP API and by the rooms. Every path ends in an outcome with a code; no step can hold a participant for good (the queue's limits end the waiting step, the rooms end the game step, recovery ends both after a crash).

**From the link.** `open(request, presentedToken)` reads the ids with `readParticipantIds`. The study, the platform and the participant id are the key: a returning participant resumes, and after the done step they see the same done screen and code again. A new session gets its condition once, with `chooseCondition` and counts that leave out `UNCOUNTED_FOR_BALANCE`, and starts at the study's first step. The device is checked with `deviceProblems` and the problems are returned in `CreateSessionResponse.deviceProblems`. A device problem never ends a session, new or under way, a fixable one (a narrow window) or not (a phone): the session stays where it is, the start screen says what to change, and the participant can open the same link on a suitable computer and go on. Each open with a problem is a `connections` row (place `http`, kind `device`, detail `{ problems: ['mobile', 'narrow'], canFix, tab, device }`). The session keeps the device it was first opened on (`device_json`, `device_problems_json`). Nothing sets the outcome `device` any more; it stays in `OUTCOMES` for sessions saved before. A paused study (or a server that is shutting down) refuses new sessions with `study_paused`, whose body carries the study's `platform` and `why`: `paused` (the researcher paused it; this can last) or `restarting` (the server is shutting down; back in minutes). People already in go on.

**Tokens and tabs.** Each browser gets a token (32 random bytes; only the SHA-256 hash is stored, in `session_tokens`). A browser that sends its token back when it opens the link keeps it; a new browser gets its own. The tab that opens the link becomes the session's tab: the newest tab wins. Requests and room joins from any other tab get `taken_over`. When the tab changes, `sessions.events` emits `takeover { sessionId, tab, previousTab }`, so the rooms can close the old tab's connection. One exception: a device that cannot play (`deviceProblems` with a problem that `canFix` is false, a phone or tablet) never takes the session at a step that needs a computer (`NEEDS_A_COMPUTER` in `@river/shared`: consent to game). Its open is counted (`opens`) and logged (an `open` row with `keptTab: true`, and the `device` row), it gets a token and the view with its problems, and the session stays in its tab: the computer keeps its place in the queue or its seat in the game. At the questions after the game and the done screen a phone takes over as any tab does, and a narrow window on a computer (a problem it can fix) always does.

**Steps.** `submitStep(token, tab, request)` for the steps the browser finishes:

| step | what is recorded | next |
|---|---|---|
| consent | agreed or declined | declined ends with `declined` |
| pre, post | each answer (cleaned by `validateAnswers`), attention-check results; invalid answers come back as `invalid` with `problems` by question and nothing is stored. With `page` (questions on several pages) the answers to that page are checked and saved, replacing earlier answers to the same questions, and the step stays: the main measures are kept even if the participant leaves before the last page | the last page, or a submission without `page`, once every page's required answers are in |
| instructions | the page times | |
| quiz | each attempt: answers (only to this quiz's questions), right, total, wrong ids; feedback (`QuizState.last`) for the browser. With `attempt` (the try the browser sent), a request for a try already graded (resent after its response was lost) grades nothing and gets the session as it is, with that try's feedback | the last failed attempt ends with `failed_quiz` |
| practice | the practice summary | |

A submission for another step than the session's gets `wrong_step` with the session's `step`. The step after the last browser step is `waiting` (its arrival time is set then, once). The step after `post` is done with outcome `completed`.

**For the rooms.**

| method | when |
|---|---|
| `forQueue(token, tab)` | queue `onAuth`: `{ sessionId, studyId, conditionId, study, settings, map, arrivedAt }`; throws a `SessionError` unless the session is at `waiting` in this tab |
| `setQueueArrival(sessionId, at)` | to move someone in the queue's order |
| `seat(sessionId, { gameId, roomId, seat })` | after `db.games.create`: the session's step becomes `game` with its ticket |
| `endInQueue(sessionId, reason)` | outcome `no_group`, with why (`NoGroupReason`, saved as `outcome_reason`): `left` (the participant chose to leave the waiting screen, also after a missed ready check), `timed_out` (the wait limit came), `released` (any other server reason). They are paid for the wait. `finishFor` gives each its own words |
| `forGame(token, tab)` | game `onAuth`: `{ sessionId, gameId, roomId, seat, playerId, ... }` |
| `isCurrentTab(sessionId, tab)` | check again on a reconnection |
| `gameEnded(sessionId, 'completed' \| 'dropped')` | for each person at the end of the game; returns the next step (`post` or `done`) |
| `interrupt(sessionId, at?)` | the server stopped the game (outcome `interrupted`); `at` when that was not now (recovery) |
| `finishFor(sessionId)` | the done screen, with the `AfterContext` values filled in |
| `events.on('ended', ...)` | `{ sessionId, studyId, outcome }` when a session reaches done |

`DROPPED_AFTER_AWAY_SECONDS` (15) is the fixed rule: a participant still away for more than 15 seconds when the game ends gets `dropped`; anyone back by then goes on normally. The calls that end a step are idempotent where a room may call them twice (`endInQueue` and `interrupt` on a done session, `gameEnded` after the game), and throw a plain `Error` when the session is at a step where the call makes no sense (a bug in the caller).

**Studies.** `pauseStudy(id)`, `resumeStudy(id)`, `isPaused(id)`, for the admin API.

### LiveRegistry

What is happening now, in memory, for the admin pages: `setQueue(queue)`, `removeQueue(studyId, conditionId)`, `queues()`, `setGame(game)`, `updateGame(gameId, changes)`, `removeGame(gameId)`, `games()`, `game(gameId)`. The rooms write it; the admin API reads it. A `LiveQueue` carries its members, the ready check on now, and the study's `maxWaitSeconds` and `onShortfall` (so the admin pages can say when a wait runs out); a `LiveGame` its phase, round, `tick` (the engine's tick in the round, updated once a second and on connection changes), seconds left and seats, and may carry `spectate(onSnapshot) => stop`, a way to follow the game's public snapshots for the admin's live view. The types are in `src/live.ts`; the admin API passes them on as `AdminQueue` and `AdminLiveGame`.

## HTTP (`src/http/`)

| path | what |
|---|---|
| `POST /api/session` | `CreateSessionRequestSchema`: 201 for a new session, 200 for a resumed one. The body is `CreateSessionResponse`, with `deviceProblems`. A link with missing or wrong ids is `bad_link` with `idErrors` and the study's `platform` (`PublicPlatform`, so the start screen knows when a researcher types the ids) |
| `GET /api/session` | `SessionView` for the bearer token and the tab in `x-river-tab` |
| `POST /api/session/step` | `StepRequestSchema`; the next `SessionView` |
| `GET /api/health` | `{ ok: true, accepting }`; with the admin token as `Authorization: Bearer`, also `codeVersion` and `disk: { freeBytes, databaseBytes, backupsBytes, low }` (`low`: free space under twice the database). The posted play link makes the hostname public, and the code version matches the public repo's history, so nobody else gets them. A wrong token is not counted as on the admin routes; it only gets the short answer |
| `/api/admin/*` | the router from `src/http/admin/index.ts`. It checks the `ADMIN_TOKEN` bearer token itself, in constant time (`src/http/admin/guard.ts`), and shuts out an address that sends 10 wrong tokens in 15 minutes for the rest of those 15 minutes, even with the right token. There is no separate check in front of it |
| `/`, `/s/*`, `/admin`, `/admin/*` | `index.html` from `CLIENT_DIR`, `Cache-Control: no-cache` |
| other files in `CLIENT_DIR` | `assets/*` (Vite's hashed files) cached for a year, `immutable`; the rest `no-cache` |

Every error is an `ApiError` with its `ERROR_STATUS`, in plain words; stack traces go to the log only. A body that is not the expected shape, or not JSON, is `invalid` ("The page sent something the server could not read. Please reload the page."); one over 256 kB is 413 `invalid` ("What was sent is too long. Please shorten your answers and try again."). An `/api` path with no route, and an unknown session or game in the admin API, is 404 `not_found` ("There is nothing at this address.", or which one). A missing or wrong admin token (admin API and spectator joins) is 401 `not_admin` ("The admin token is missing or not right."). Spectator joins are WebSocket joins whose address cannot be trusted, so wrong spectator tokens are counted for the whole server: after 5 in a minute every spectator join, the right token too, is refused for the rest of that minute (`too_many_requests`, one warning logged); the admin pages are not affected. A page that does not exist is a 404 in plain text, and a missing client build is a 503 page. Every `/api` response is `Cache-Control: no-store`.

**Limits.** Each address may make `API_RATE_PER_MINUTE` API requests (600 by default) in a burst, refilled at the same number a minute; then `too_many_requests` with `Retry-After`. Lab computers often share one public address, so a lab with many seats may need more: a participant's browser makes a request or two per step, and a waiting or playing browser none. Behind a proxy that `TRUST_PROXY` trusts (by default one on this machine or a private network, such as Caddy), the address is taken from `X-Forwarded-For`. An IPv6 address counts by its /64. The matchmaking routes are counted by the request gate in the same way, against the same limit; the rooms limit messages themselves (`MAX_PRESSES_PER_SECOND`).

**Headers.** `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self' ws://<host> wss://<host>; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'` (the host is `PUBLIC_URL`'s, or the request's), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (study links carry participant ids), `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`, a `Permissions-Policy` that turns off camera, microphone and location, and HSTS when `PUBLIC_URL` is https. Colyseus adds CORS headers to every response; they are removed from everything but its own routes, and its own routes allow only `PUBLIC_URL`'s origin (outside production, any origin: the Vite dev server connects to Colyseus directly). A preflight outside `/matchmake/` gets 404.

## Tables (`src/db/migrations/core.ts`)

Times are milliseconds since 1970 on the server clock, except `steps.shown_at` and `done_at` (the browser's clock). JSON columns hold text. Booleans are 0 or 1. Tables are `STRICT`.

- **studies**: `id`, `title`, `platform` (kind), `config_json` (the validated study, canonical JSON), `config_hash`, `paused`, `first_loaded_at`, `loaded_at`.
- **conditions**: `id`, `label`, `map_id`, `settings_json` (fully expanded), `settings_hash` (`settingsHash`), `map_json`, `first_loaded_at`, `loaded_at`.
- **study_versions** (migration 5): every version of a study file the server ran, with its consent text: `study_id`, `hash` (of the file's `config_hash` and the consent text's hash), `config_json`, `config_hash`, `consent_hash` (`none` for a study without consent; null when not known), `consent_text`, `first_seen_at`. Sessions saved before migration 5 were given a version made from the study as last saved, with its consent unknown: a best guess, since the file may have changed during them.
- **sessions**: `id` (`s-` and 16 hex digits, never the platform's id), `study_id`, `platform`, `participant_id` and `platform_ids_json` (the platform's ids: **they live in this table only**), `condition_id`, `study_hash` (the study version it started on: its pay, codes, questions and consent; its done screen shows that version's codes), `step`, `step_at`, `outcome` (set exactly when `step` is `done`; a check enforces it; nothing sets `device` any more), `outcome_reason` (for `no_group`: `left`, `timed_out` or `released`; null otherwise and for sessions saved before migration 2), `ended_at`, `tab`, `device_json`, `device_problems_json`, `quiz_attempts`, `quiz_feedback_json`, `queue_arrived_at`, `game_id`, `game_room_id`, `seat`, `player_id`, `opens`, `created_at`, `updated_at`. Unique on (`study_id`, `platform`, `participant_id`).
- **session_tokens**: `token_hash` (SHA-256), `session_id`, `issued_at`.
- **steps**: one row each time a step ends, and each quiz attempt: `session_id`, `step`, `result` (`agreed`, `declined`, `answered`, `read`, `passed`, `failed`, `played`, `seated`, `no_group`, `completed`, `dropped`, `interrupted`; for `done` rows the outcome; `reopened` only in data from before devices stopped ending sessions), `shown_at`, `done_at`, `server_at`, `data_json` (page times, quiz answers and results, the practice summary, `{ gameId, seat, waitedSeconds }`, `{ waitedSeconds, reason }` for a waiting step that ended with `no_group`...).
- **answers**: `session_id`, `part` (`pre`, `post`), `question_id`, `value_json` (null for an optional question left empty), `attention_passed` (attention checks only), `answered_at`. Unique on (`session_id`, `part`, `question_id`).
- **games**: `id`, `study_id`, `condition_id`, `room_id`, `settings_json`, `settings_hash`, `map_json`, `seed`, `code_version` (`<engine version>+<source hash>`), `status` (`running`, `ended`, `interrupted`), `created_at`, `ended_at`, `end_reason` (`time`, `all_out`, `interrupted`), `interrupt_reason` (migration 4: why an interrupted game was stopped: `crash` at recovery, `drain` when a shutdown's wait ran out, `tick_error`, `room_closed`; null otherwise and for games stopped before), `humans`, `bots`, `summary_json` (the engine's `GameSummary`; for a game cut by a crash, the replay of its stored inputs).
- **players**: `game_id`, `seat`, `player_id`, `session_id` (null for bots), `is_bot`, `policy`, `bot_json` (a computer player's full `BotConfig`, migration 3), `letter`, and from the summary at the end (or when the server stops the game with a summary): `score`, `total` (pay bonuses on this), `rounds_json`, `eaten`, `cleaned`, `alive_at_end`, `out_round` and `out_t` (the first time out).
- **events**: SPEC 5 plus `seat`: `game_id`, `round`, `tick`, `t`, `player_id` (`''` for item and game events), `seat`, `event`, `x`, `y`, `value` (keeps its type), `extra` (JSON). Indexed by game.
- **positions**: the engine's rows: `game_id`, `round`, `tick`, `t`, `player_id`, `seat`, `x`, `y`, `dir` (`''` for none), `alive`, `connected`, `health`. Indexed by game.
- **connections**: `session_id`, `game_id`, `place` (`http`, `queue`, `game`), `kind`, `at`, `detail_json`. The session service writes `open`, `takeover` and `device` (`http`; `device` for each open on a device with problems, with the problems); the rooms write `connect`, `disconnect`, `reconnect`, `leave`, `tab_hidden`, `tab_visible`, `ping` and the others in `docs/ROOMS.md`. A running game's rows go through its writer, in the transaction with its events, so they reach the table up to a second after their `at`.
- **migrations**: `id`, `name`, `applied_at`.

### Migrations

`src/db/migrate.ts` applies every migration not yet applied, each in its own transaction, in id order, and refuses a database with a migration it does not know (made by a newer version). Each part owns a file and a range of ids, so no part edits another's file:

| file | owner | ids |
|---|---|---|
| `src/db/migrations/core.ts` | server core | 1 to 99 (1: the core tables; 2: `sessions.outcome_reason`; 3: `players.bot_json`; 4: `games.interrupt_reason`; 5: `study_versions` and `sessions.study_hash`) |
| `src/db/migrations/rooms.ts` | rooms | 100 to 199 |
| `src/db/migrations/data.ts` | data | 200 to 299 (200: `archives` and `uploads`; 201: the `conflict` upload status) |

```ts
// src/db/migrations/data.ts
export const DATA_MIGRATIONS: readonly Migration[] = [
  { id: 200, name: 'uploads', up: 'CREATE TABLE uploads (game_id TEXT PRIMARY KEY REFERENCES games (id), uploaded_at INTEGER NOT NULL) STRICT' },
];
```

`up` may also be a function `(sqlite) => void`. Never change a migration that has shipped; add another.

## How the rooms plug in

Replace `src/rooms/index.ts`, keeping its exports:

```ts
export interface Rooms { drain(seconds: number): Promise<void> }
export function registerRooms(gameServer: Server, deps: ServerDeps): Rooms | Promise<Rooms>;
```

`registerRooms` is called once before the server listens; define `ROOMS.queue` and `ROOMS.game` there. Game state travels as plain JSON messages built from the engine's views (`room.send`, `onMessage`), not as Colyseus Schema state. The contract with the rest of the server:

1. **Queue `onAuth`**: `deps.sessions.forQueue(options.token, options.tab)` (a `SessionError` thrown there reaches the browser with its plain message). Order the queue by `arrivedAt`. Add each connection to `connections` (`place: 'queue'`).
2. **No group, or the participant leaves**: `deps.sessions.endInQueue(sessionId, reason)` (`left` or `timed_out`), then send `released`.
3. **A group forms**: create the game room; in it, `const gameId = deps.db.games.create({ studyId, conditionId, roomId: this.roomId, settings, map, seed, at: deps.now() }, players)` with one `NewPlayer` per seat (bots with `sessionId: null`), then `createGame(settings, map, seats, seed, { gameId })`. Then `deps.sessions.seat(sessionId, { gameId, roomId, seat })` for each person, and send `seated`.
4. **Game `onAuth`**: `deps.sessions.forGame(options.token, options.tab)` gives the seat. On a Colyseus reconnection check `deps.sessions.isCurrentTab(sessionId, tab)`. Listen to `deps.sessions.events.on('takeover', ...)` and close the connection of `previousTab` with the `taken_over` notice (in the queue room too).
5. **Every tick**: `const result = step(state, [...inputs, ...botInputs(state)])`, then `writer.add(result)` with `const writer = deps.writers.open(gameId)`. The game's connection rows go to `writer.addConnection(row)` while it runs.
6. **The end**: `writer.close()` (it keeps trying rows a failed write left; `writer.written` resolves when all are in), `deps.db.games.finish(gameId, summarize(state), deps.now())`, then for each person `deps.sessions.gameEnded(sessionId, awayForMoreThan15s ? 'dropped' : 'completed')` (`DROPPED_AFTER_AWAY_SECONDS`), send `end` with the returned step, and, once `writer.written`, call `deps.archive.gameEnded(gameId)` (it returns a promise; catch and log its errors). A failed `finish` or `gameEnded` is tried again (docs/ROOMS.md, "The end"); `end` never carries a step the session is not at.
7. **Live view**: keep `deps.live` up to date (`setQueue`, `setGame`, `updateGame`, `removeGame`).
8. **`drain(seconds)`**: form no new games; let running games finish for up to `seconds`; then for each game still running: `writer.close()`, `deps.db.games.interrupt(gameId, deps.now(), summarize(state), 'drain')`, `deps.sessions.interrupt(sessionId)` for each person, `notice { kind: 'interrupted' }`, `deps.archive.gameEnded(gameId)`. People in the queue stay at `waiting` and rejoin after the restart. Anything `drain` leaves is cleaned up by the next start's recovery.

Room tests go in `apps/server/test/rooms/`.

## How the data part plugs in

Replace `src/archive/index.ts`, keeping:

```ts
export interface Archive {
  gameEnded(gameId: string): Promise<void>;  // after the game's rows are flushed; also for interrupted games
  start(): void;                             // after listen: start the backup timer (BACKUP_MINUTES)
  stop(): Promise<void>;                     // at shutdown, before the database closes
}
export function createArchive(deps: CoreDeps): Archive;
```

Replace `src/http/admin/index.ts`, keeping `export function adminRouter(deps: ServerDeps): Router`. It is mounted at `/api/admin` after `express.json()`, the rate limit and `no-store`, and checks `ADMIN_TOKEN` itself (`guard.ts`: constant-time compare, lockout after 10 wrong tokens in 15 minutes per address); throw a `SessionError` (`fail(code, extra)`) or any error and the error handler answers in plain words. Pausing goes through `deps.sessions.pauseStudy` and `resumeStudy`; live queues and games come from `deps.live`; everything else from `deps.db` (and `deps.db.sqlite` for your own queries and tables). The export CLI is `src/cli/export.ts` (`npm run export`); `npm run build` bundles it to `dist/cli/export.js`. Data tests go in `apps/server/test/data/`.

## Test helpers (`apps/server/test/helpers/`)

For every server test, the rooms' and the data part's included:

- `config.ts`: `makeConfigDir(studies?)` copies the repository's conditions, maps, bots and content to a temporary folder and adds the test studies `TEST_STUDIES`: `t-prolific` (every step, two conditions, balanced), `t-sona`, `t-generic`, `t-lab`, and `t-quick` (every optional step off, so a new session starts at `waiting`; the `test-short` condition, two seats, `release` after 30 s). `tempDir(prefix)`.
- `server.ts`: `startTestServer(options?)` starts the whole server on a free port of 127.0.0.1 (`TEST_HOST`, where the tests send their requests: on every address, macOS can hand out a free port that another program holds on 127.0.0.1 alone, and the requests would reach that program) with a temporary data folder, the test config, a stand-in client build and a logger that keeps its lines; it returns `{ server, url, deps, dirs, log, stop() }`. `options.rateLimit` replaces the API limit (with its own clock, `now`), `options.env` adds environment variables. `stop({ keep: true })` keeps the folders, to start again on the same data (`startTestServer({ dirs })`). Colyseus keeps its matchmaker in one module-wide object, so run one test server at a time in a test file (files run in separate workers).
- `sessions.ts`: `serviceHarness()` (a `SessionService` on an in-memory database with a `Clock` the test moves), `openSession(h, study, options?)`, `walkTo(h, participant, step)`, `seatInGame(h, participants, roomId?)`; `ApiClient(url)` for the HTTP API as the browser calls it; `httpParticipant(testServer, study, step = 'waiting')` opens a fresh participant's link over HTTP and walks them to a step, returning the token and tab to pass to the rooms.
- `participants.ts`: devices (`DESKTOP`, `NARROW`, `PHONE`), `freshId()`, `linkQuery(study)`, `newTab()`, `validAnswers(questions)`, `rightQuizAnswers` and `wrongQuizAnswers(study, rules)`, `submission(step, study, rules)`.

`test/core/colyseus.test.ts` shows a room defined on a running test server and joined with `@colyseus/sdk`, its `onAuth` checking the session.

Real-time tests wait for what they expect (a message, a row, a state) with generous limits, never for a fixed time: `test/rooms/helpers.ts` has `Inbox.first` and `next`, `eventually` and `within`, each giving up after `WAIT_MS` (30 s) with a message that says what did not come; `vi.waitFor` calls get 20 s. A test that must hold a limit fixed uses its own clock (the rate limit's `now`, the queue's clock in `queue.test.ts`, the loop's `ManualClock`). Tests that run side by side share a study's queue, so `seatGroup` seats the groups of one study one after another: otherwise, on a busy machine, the queue pairs people from different tests (that was why two resilience tests failed under load). The suite's test timeout is 60 s, longer for the tests that play whole games.

## The play site (`SITE=play`, `src/play/`)

The public play site (`docs/PLAY.md`) is this server started a second time, with `SITE=play`, its
own `DATA_DIR`, `PUBLIC_URL` and `ADMIN_TOKEN`. Inside it there is one world: the built-in study
`play` (platform `play`, every optional step off), whose games are written, ended, recovered,
archived, replayed, exported and shown in the admin pages by the code above. What it adds:

| file | what |
|---|---|
| `play/site.ts` | `registerPlaySite(gameServer, deps, loadedPlay)`: the game room (`defineGameRoom`, the same as the research server's), the lobby room, the `PlayService` and the pruner; its `drain` stops new games, waits for the running ones and their results, then closes the lobbies. `releaseWaitingPlay` |
| `play/service.ts` | `PlayService`: visitors, lobbies, codes, the limits, starting every play game, results, games nobody plays. Plain logic on the clock it is given; `tick()` runs every second |
| `play/lobby-room.ts` | `LobbyRoom` (`ROOMS.lobby`): a lobby member's connection, the queue room's twin (`docs/ROOMS.md`) |
| `play/routes.ts` | `/api/play` (`PLAY_PATHS`) |
| `play/limits.ts` | `AddressLimits`: per address, in memory only |
| `play/guards.ts` | the event loop's delay and the free disk space, read in the background |
| `play/results.ts` | `playResult`: a game's `PlayResult` from the database |
| `play/prune.ts` | `PlayPruner`: the full record of old games, removed in batches (`docs/DATA.md`) |
| `play/tables.ts` | the play tables (migrations 300 to 399, `src/db/migrations/play.ts`) |
| `http/admin/play.ts` | the admin overview's "Play site" card, `GET /api/admin/play` |

**Its own files and data.** `readPlay(CONFIG_DIR)` reads `config/play/play.yaml`, its rules'
conditions in `config/play/conditions/` and the maps they use; without the file the server stops
with "SITE is play, but there is no config/play/play.yaml.". `Catalog.forPlay` makes the catalog of
the built-in study and those conditions only, so `catalog.rules('play', conditionId)`,
`versionHash('play')` and `syncCatalog` work as for a study. `Db.open(file, PLAY_SITE_MIGRATIONS)`
applies every research migration and the play ones. Before migrating, each site marks the
database as its own in SQLite's `application_id` (research `0x52435253`, play `0x52435053`; `Db`'s
`SITE_MARKS`), and refuses one the other site marked. A database from before the marks is told by
what is in it: a play server refuses one with studies, games or sessions of any study but `play`
("This database holds research sessions. Give the play site its own DATA_DIR."), and a research
server one with migrations 300 to 399 or a `play` study ("This database belongs to the play site.
Start it with SITE=play, or set DATA_DIR to the research data."). The check and the mark are one
`BEGIN IMMEDIATE` transaction, so of two servers opening one fresh folder at once the second is
refused, and so is a site started on a folder the other one is running on. Swapped volumes are
caught before anything is written.

**Three `SessionService` methods**, used only by the play site: `startUnlinked(studyId,
conditionId, { tab, device })` (a session at `waiting` with its own id as `participant_id`, `{}`
as platform ids, and its first token), `browserToken(sessionId, presented)` (the token the browser
holds if it belongs to the session, else a new one) and `moveTab(sessionId, tab)` (a `takeover`
row and the takeover event, so the game room closes the old tab's connection). Seating, the end,
an interruption and a failed launch use today's `seat`, `gameEnded`, `interrupt` and
`endInQueue(id, 'released')`.

**Starting a game.** `PlayService` checks the guards, makes a session per person
(`startUnlinked`), a `GamePlan` with the computer players of the chosen group (each kind's `bot`,
with `hungerBelow` only under rules with health; with fill the people keep their lobby places'
seats and computer players take the others), and calls the launcher exactly as the queue does;
`Match.start` saves the game and seats the sessions. Then it writes `play_games` and `play_seats`,
and waits for the game's `settled` to make the result. A launch that fails releases the sessions.

**HTTP.** `/api/play` is mounted only on the play site, under the API's rate limit and `no-store`,
with its own JSON parser (4 kB) in front of the API's. `static.ts` serves `play.html` for `/` and
`/j/*code`, with the play file's `name` in its `<title>` and the description and link preview tags
in its head, filled in at each request by `http/play-page.ts` (whole addresses from `PUBLIC_URL`,
none without it), and `/play-preview.png` with `Cross-Origin-Resource-Policy: cross-origin`;
`/admin` and `/s/*` stay on `index.html`. On the research server `/api/play/*` is an unknown API
path (`not_found`), `/j/*` is no page, `/play.html` and `/play-preview.png` answer 404 however they
are spelt (percent-encoded, another case, dot segments), though the build holds them, and `/` is
today's `index.html`. A refused game or lobby (`play_busy`) carries `Retry-After: 60`.

| error | status | when |
|---|---|---|
| `play_closed` | 503 | play is paused (`why: paused`) or the site is shutting down (`why: restarting`) |
| `play_busy` | 503 | no room for a new game or lobby: `busy` is `site`, `address` or `lobbies` |
| `no_lobby` | 404 | no open lobby has that code (unknown or closed: the same answer) |
| `lobby_full` | 409 | every place of the lobby holds a person |
| `bad_code` | 422 | not 8 symbols of `CODE_ALPHABET` |
| `in_game` | 409 | the visitor's game is still running |
| `removed` | 403 | the creator took this visitor out of the lobby |
| `play_device` | 409 | a phone or tablet cannot play |
| `too_many_requests` | 429 | on a join: too many wrong codes or refused tries from this address in 10 minutes, or 3 wrong ones during a lockout ("Too many tries. Please wait 10 minutes and try again."); joins that work never count |

**Shutdown.** `play.stopAccepting()`: new games, lobbies and joins get `play_closed` (`why:
restarting`), lobbies with no running game get `closed { why: 'restarting' }` at once, and Start
in the others is refused (`start_refused`, `restarting`). The drain lets running games finish
(`DRAIN_SECONDS`; the play site's is 200 in the compose file, for a 185-second game); each lobby
whose game settles gets its `result`, then `closed`. `GET /api/play/place` answers with the result
while HTTP is up. Then the rest of the shutdown as above. A crash is recovered at the next start:
the games are interrupted (`crash`) and the result a browser asks for is rebuilt from the
database, without the names, which only lived in memory.

**Errors.** As on the research server, an uncaught error stops the play site (drain 0); Docker
restarts it. `LobbyRoom` runs every hook and message in a guard that logs and never throws, and
every `PlayService` timer catches and logs its own errors.

**Backups.** None: the play site makes no backups and uploads nothing.

## Choices made where the spec left room

- **Devices never end a session** (decided): the server only reports and logs device problems, so a participant on a phone can open the same link on a computer and go on where they were. Every ended session shows its done screen again.
- **Tokens.** One token per browser in `session_tokens` (hashes only) rather than one column on `sessions`, so that an older tab with its own token is told `taken_over` rather than `no_session`.
- **Prolific ids on return.** When a participant comes back with a different `STUDY_ID` or `SESSION_ID` (a new submission after returning the first), the session keeps the newest.
- **The browser's tab id is required** on every request after the first (`invalid`, "The page did not say which tab it is open in. Please reload the page.").
- **`CreateSessionResponse.deviceProblems`** (in `@river/shared`) tells the start screen what to fix. The client can also compute the same with `deviceProblems(config.device, info)` and check again when the window is resized.
- **Shutdown during a crash** drains nothing: games are stopped at once and recovered as interrupted at the next start.
