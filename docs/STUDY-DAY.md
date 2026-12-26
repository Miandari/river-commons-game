# Running a study: a checklist

What to do before, during and after a study, and what to do when something goes wrong. Putting
the server online is in `docs/DEPLOY.md`; the platforms are in `docs/PLATFORMS.md`; the files of
an export are in `docs/DATA.md`.

## Before

**The files** (`docs/CONFIG.md`, `docs/VERSIONS.md`):

- [ ] **Consent.** The approved consent text is in its own file in `config/content/`, and the
  study's `consent:` names it. `npm run validate` warns while a study uses a file with the word
  PLACEHOLDER in it, as `content/consent-example.md` has.
- [ ] **Questions.** The questions before and after are final, with ids that make good column
  names. Read them once in the browser.
- [ ] **Codes or credit link.** Prolific: the five completion codes from the study's page on
  Prolific. SONA: the credit link with `{id}`. Validate warns while the example codes or links are
  still there.
- [ ] **Pay.** `pay.base`, `pay.bonusPerPoint`, `pay.currency` and `pay.waitingNote` say what the
  ethics approval and the platform page say. The pay page of the instructions shows them.
- [ ] **Waiting.** `waiting.maxWaitSeconds` and `onShortfall` suit how many people will arrive at
  once.
- [ ] **Length of a game.** A condition whose game lasts longer than `DRAIN_SECONDS` (360 seconds by
  default) can be cut off by a restart; the server warns at start. Two rounds of 150 seconds last
  325 seconds; a default game 305.
- [ ] `npm run validate` says "No problems found.", and every warning left is one you understand.
- [ ] Each version played once on your own computer (`docs/VERSIONS.md`, "Play it").
- [ ] If any code changed since the last full check: `npm run check:all` passes (`docs/TESTING.md`).

**The server** (`docs/DEPLOY.md`):

- [ ] The server runs the files you checked (steps 12 and 13 of `docs/DEPLOY.md`), and its log at
  start shows no problems and only the warnings you expect.
- [ ] The smoke test passes against it, from your computer:
  `npm run smoke -- --url https://<your domain> --study <study id>` (it only reads, so it is safe at
  any time). With the admin token in `SMOKE_ADMIN_TOKEN` (`docs/DEPLOY.md`, step 10) it also checks
  the uploads and backups. Once, before the first participant, also with `--play`, which plays two
  scripted participants through `local-test` and checks that their game was saved, archived and
  copied to the bucket. Then pause `local-test` in the admin pages.
- [ ] The admin overview's "Server and storage" shows the bucket, uploads that went through, and
  backups.

**The play site**, if it runs on the same machine (`docs/PLAY.md`, `docs/DEPLOY.md`):

- [ ] Nothing needs to change for a study. The research container reads and checks only the
  research files (it runs with `SITE=research`, so its `validate` and its start never read
  `config/play/`), and the play site has its own container, data, CPU cap and memory limit.
- [ ] For a big session you may **Pause play** in the play site's admin pages
  (`https://<play domain>/admin`, with the play site's own admin token) before it starts: new play
  games stop, running ones finish. **Resume play** there after the session.

**A pilot:**

- [ ] Run a small batch on the platform, enough for a few games.
- [ ] Download the export with the private files, and look: `games.csv` (each game `usable`, the
  length you meant), `players.csv` (scores, totals and bonuses), `sessions.csv` (outcomes, how long
  each step took, how long people waited), `answers.csv` and `private/answers_text.csv`.
- [ ] Check the games with the replay checker (see "After"), and load the export with the analysis
  code you will use.
- [ ] Pay the pilot's bonuses the way you will for the study (`docs/PLATFORMS.md`, "Bonuses").

**The platform** (`docs/PLATFORMS.md`): the study link the server printed, desktop only, the
estimated time from the pilot, enough places at once that people find a group.

## During

Open `https://<your domain>/admin` and sign in with the admin token. Every page updates itself
every few seconds, and says when it last did.

**Overview** shows, from the top:

- **Needs a look**: what to see to now: a player away in a running game, a paused study, uploads
  to the bucket that failed, a backup that is late, a server that is shutting down.
- **Games running**: each game's study and condition, its phase and time left, and its seats (a
  player who is away is marked). "Watch" opens the game's page with a live view of the field.
- **People waiting**: each waiting room, with each person's place, state (waiting, in a ready
  check, missed the ready check), when their wait runs out, and whether their browser is
  connected.
- **Studies**: for each study, whether it takes participants, with a Pause or Resume button; how
  many sessions are at each step now; how the ended ones ended (each count links to those
  sessions); its games; and "Download data" and "Download with private files".
- **Server and storage**: whether the server takes participants, its code version, the game
  bundles written, the bucket and its uploads (with the last error if any failed), and the
  backups.

**Games** lists every game, with filters by study, condition and status. A game's page has its
settings, its players with their outcomes, the rows saved, its archive bundle and uploads, and,
while it runs, the live view.

**Sessions** lists every session, newest first, with filters by study, condition, step and outcome.
A session's page shows each step with its time, and each connection: opens, takeovers, the waiting
room, the game. The admin pages never show platform ids. To find a participant who wrote to you,
look up their platform id in the export's `private/id_map.csv` to get the session id, then open
`/admin/sessions/<session id>`.

**Pausing.** "Pause" on a study turns away new participants: they see "Not open right now", and the
page goes on by itself when you resume. Everyone already in goes on, and people waiting can still
be put into games. Pause on the platform too, so that nobody new is sent.

**Changing a file during a study** needs a restart: see `docs/CONFIG.md`, "Changing files during a
study", and `docs/DEPLOY.md`, step 13. Restart only when no game is running.

**The play site during a session.** Leave it as it is, or paused if you paused it. Do not download
play data (its admin "Download", or the export CLI in the play container) while a session runs: the
export works in the play process and reads its whole database, which takes CPU the machine shares
with the research server. Download it after the session.

## After

- [ ] Close the study on the platform, then pause it in the admin pages.
- [ ] Wait until the overview shows nobody under way in the study (people waiting are released by
  the wait limit; games end by themselves).
- [ ] **Export.** "Download with private files" on the overview gives
  `river-<study>-<YYYYMMDD-HHMM>-private.tar.gz`. Keep its `private/` folder apart: it has the
  platform ids, the bonus lists and every free-text answer as typed. The rest can be shared. The
  export can also be made on a machine with the database:
  `npm run export -- --study <study id> --out <new folder> --data <folder with river.sqlite>`.
- [ ] **Pay.** Approve submissions by their codes and pay bonuses from `private/prolific_bonus.csv`
  (`docs/PLATFORMS.md`). Check the lines against `players.csv` first.
- [ ] **Read the export's warnings.** `export.json` lists any game the server stopped whose results
  could not be worked out, with its sessions, so nobody goes unpaid unseen.
- [ ] **Check the games.** The replay checker plays every stored game again from its settings, seed
  and key presses, and checks that it gives exactly the stored events, positions and results. On a
  copy of the database (a backup from the bucket, unzipped into a folder as `river.sqlite`):

  ```sh
  npm run replay -- --data <folder with river.sqlite>
  ```

  Each game gets a line, `ok` or `FAIL` with what differs; the last line counts them. It runs
  from a checkout of this repository, not on the server (`docs/DATA.md`, "Checking a game").
- [ ] **Analyse.** The export's `games.csv`, `players.csv` and `events_<study>.csv.gz` have the
  columns of the 2023 data, so `river-commons/analysis/common.py` reads them:

  ```python
  import sys
  from pathlib import Path
  sys.path.insert(0, str(Path.home() / "Work/river-commons/analysis"))
  import common

  common.CLEAN = Path("<the export folder>")
  G, gs = common.games("<study id>")
  ```

  `common.games(..., full_length=True)` keeps only games with more than 290 seconds of play, as the
  2023 analysis did, so leave it out for shorter games. For games with several rounds, and what
  every column means, see `docs/DATA.md`.
- [ ] Keep the export, and the bucket's archives and backups, as your data plan says. The bucket's
  `backups/` are full copies of the database, platform ids included.

## When something goes wrong

| what you see | what it means | what to do |
|---|---|---|
| A participant writes that the page says "The server cannot be reached" | their connection, or the server, is down for the moment | The page tries again by itself and loses nothing. If it lasts, check the server (`docs/DEPLOY.md`, step 16). |
| A participant waits a long time | not enough people at once | The wait ends by itself at `waiting.maxWaitSeconds`, with a game or the `no_group` code. They can also leave, which pays the wait. Publish more places at once. |
| A participant says they got no code, or the wrong one | | Find their session (their platform id in `private/id_map.csv`, then `/admin/sessions/<id>`). Its outcome says which code they were shown; they can open the study link again to see their done screen. |
| A SONA participant got no credit | they closed the page before pressing "Back to SONA" | Grant the credit in SONA by hand; their outcome is in the admin pages. |
| "In game ..., A is away" on the overview | a player lost their connection or closed the tab | Nothing: the game goes on for the others, and the player can come back with the same link. Away for more than 15 seconds at the end gives `dropped`. |
| A game was stopped (`interrupted`) | the server crashed, or a restart could not wait for it | Its players got the `onInterrupted` code. At the next start the server works out the results from the stored rows; the export names any game it could not. |
| The overview says the last backup is late | backups failed, or were skipped because the data disk has less free space than about 2.5 times the database | The server's log says which ("Skipped the database backup: ..."), and `https://<your domain>/api/health` shows the free space (`disk.low` is true under twice the database). Make room: `docs/DEPLOY.md`, step 16, "the disk is nearly full". |
| Uploads to the bucket fail | | Each file waits and is tried again for as long as it takes. The last error is on the overview; `docs/DEPLOY.md`, step 16, lists the usual causes. |
| A mistake in a study file | | Pause on the platform and in the admin pages, fix the file, `npm run validate`, restart when no game runs, resume (`docs/CONFIG.md`, "Changing files during a study"). |
| The server will not start | a problem in the files or the settings | The log says what, in plain words: `docker compose logs app`. |
| You need to stop everything now | | Pause on the platform and in the admin pages. Running games finish; stopping the server lets them finish for up to `DRAIN_SECONDS` first. |
| The database must go back to a backup | | `docs/DEPLOY.md`, step 14, with the server stopped. |
