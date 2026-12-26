# The orchard game (River commons)

A real-time online game for small groups, built for behavioural experiments on how groups keep a
shared resource going. Oranges grow in an orchard while the river beside it stays clean. Eating
oranges scores points; taking trash out of the river scores nothing, but if nobody does, the oranges
stop growing. The research brief is kept outside this repo.

Participants come from Prolific, SONA, another site or the lab. Each goes through consent, a few
questions, instructions with live examples, a quiz, a practice round and a waiting room, plays one
game with others (the server runs it 30 times a second and decides everything), answers questions
after, and gets a completion code. Every rule, the field, the questions and the flow are set in
files in `config/`, so a new version of the game needs no code. Participants see "The orchard
game"; they never see the words River commons.

## Quick start

You need Node 22 (`nvm use` picks it from `.nvmrc`) and git.

```sh
npm install
npm run dev
```

This starts the game server on port 2567 and the browser app on port 5173, and prints an admin
token. Then open the test study in two browser windows, each with other made-up Prolific ids of 24
letters or digits (the `local-test` study has two seats and a 30-second game):

```
http://localhost:5173/s/local-test?PROLIFIC_PID=aaaaaaaaaaaaaaaaaaaaaaa1&STUDY_ID=bbbbbbbbbbbbbbbbbbbbbbbb&SESSION_ID=ccccccccccccccccccccccc1
http://localhost:5173/s/local-test?PROLIFIC_PID=aaaaaaaaaaaaaaaaaaaaaaa2&STUDY_ID=bbbbbbbbbbbbbbbbbbbbbbbb&SESSION_ID=ccccccccccccccccccccccc2
```

The admin pages are at `http://localhost:5173/admin`; sign in with the token the terminal printed
("Admin token for this run: ..."). The data goes to `data/` in the repository (git ignores it); set
`DATA_DIR` to put it elsewhere, for example `DATA_DIR=$(mktemp -d) npm run dev` for a fresh, empty
one each time. Stop with Ctrl-C.

To run the production build as the server will online:

```sh
npm run build
NODE_ENV=production PORT=2567 DATA_DIR=$(mktemp -d) CONFIG_DIR=config CLIENT_DIR=apps/client/dist \
  ADMIN_TOKEN=$(openssl rand -hex 24) node --enable-source-maps apps/server/dist/index.js
```

It prints the study links (on port 2567 now) and the admin address. Putting it online is in
`docs/DEPLOY.md`.

## The play site

The same code also runs a public play site, called Clean Up (the name the research literature
uses for this game): one link anyone can open to play for fun, with computer players they choose,
or with friends who join a group with an invite link or a short code, with computer players in the
empty places if they like. There is no consent form, no
questions and no completion code, and nothing personal is kept. It is a second server started with
`SITE=play`, with its own address, data and admin token, so it never touches a study. Its files
are in `config/play/`; `docs/PLAY.md` describes it, and `docs/DEPLOY.md` puts it online, beside
the studies or alone, with a domain of your own or without one.

To try it on your own computer, from the build:

```sh
npm run build
SITE=play NODE_ENV=production PORT=2567 PUBLIC_URL=http://localhost:2567 DATA_DIR=$(mktemp -d) \
  CONFIG_DIR=config CLIENT_DIR=apps/client/dist ADMIN_TOKEN=$(openssl rand -hex 24) \
  node --enable-source-maps apps/server/dist/index.js
```

Then open `http://localhost:2567/` (it needs a window at least 900 pixels wide and a keyboard).
Its name, the credit line on its first page and its link preview are in `config/play/play.yaml`;
the preview picture, `apps/client/public/play-preview.png`, is made by
`node scripts/preview-image.mjs` after a build (`docs/PLAY.md`, "Link previews").

## Where to read

For researchers:

| doc | what |
|---|---|
| `docs/VERSIONS.md` | how to make a new version of the game, with seven worked examples, and how to check one |
| `docs/CONFIG.md` | every field of the condition, map and study files, with defaults, recipes and limits |
| `docs/PLATFORMS.md` | Prolific, SONA, other sites and the lab: links, codes, credit, bonuses |
| `docs/STUDY-DAY.md` | a checklist for before, during and after a study, and what to do when something goes wrong |
| `docs/DATA.md` | what is recorded, every file and column of an export, and the replay checker |
| `docs/DEPLOY.md` | putting the studies, the play site or both on a Google Cloud machine, updating it, backups |
| `docs/CHECKS.md` | the computer players against the 2023 simulation, and a starvation report |

For developers:

| doc | what |
|---|---|
| `docs/SPEC.md` | the build spec everything follows |
| `docs/TESTING.md` | which checks to run after which change |
| `docs/ENGINE.md` | the rules engine |
| `packages/shared/README.md` | study files, questions, platforms, instructions and the protocol |
| `docs/SERVER.md` | the server: services, tables, HTTP API, start and shutdown |
| `docs/ROOMS.md` | the waiting room and game rooms |
| `docs/FIELD.md` | the game field in the browser |
| `docs/PLAY.md` | the play site: its pages, rules, computer players, limits and data |

## The repository

```
config/            the study files: conditions/, maps/, studies/, content/ (consent), bots/, play/
packages/engine    @river/engine  the rules: settings, maps, the game, computer players, the simulator
packages/shared    @river/shared  study files, questions, platforms, instructions and quiz, protocol
apps/server        @river/server  Express and Colyseus, SQLite, export, replay checker, admin API
apps/client        @river/client  the browser app: React screens, the PixiJS field, admin pages
tests/e2e          @river/e2e     Playwright suites (flows, net, browsers, a11y), load and smoke tests
deploy/            Docker Compose, Caddy and settings for one Google Cloud machine (studies, play site)
scripts/           check.mjs, which runs the checks below, and preview-image.mjs (the play site's link preview)
reference/         river_sim.c, the 2023 simulation, and its results
docs/              the docs above
```

This repository is public, and the studies in `config/studies/` are examples. Keep real study files,
with their completion codes and credit links, in a private folder of their own, never in the
repository (`docs/DEPLOY.md`, "Real study files stay private").

## Commands

| command | what |
|---|---|
| `npm run dev` | the server and the browser app, reloading on changes |
| `npm run validate` | check every file in `config/`, as the server does at start |
| `npm run sim -- --condition <id> --bots gggc` | play many games with computer players (`docs/VERSIONS.md`) |
| `npm run build` | build the browser app and the server bundle |
| `npm run export -- --study <id> --out <folder>` | an export of a study's data (`docs/DATA.md`) |
| `npm run replay -- --data <folder>` | replay every stored game and check it against the database |
| `npm run check` | type-check, `validate` and every unit test: about a minute |
| `npm run check:look` | build, then the accessibility and three-browser suites: about 17 minutes |
| `npm run check:all` | everything but the load test, then the replay of every game the suites played: about 30 minutes |
| `npm run smoke` | a fresh server from the build, played by two scripted participants |
| `npm run load` | 50 four-player games at once on one server: about 7 minutes, on a quiet machine |

Each check prints where its logs and screenshots went. `docs/TESTING.md` says which to run after
which change. The browser suites need Playwright's browsers once:
`npx playwright install chromium firefox webkit`.
