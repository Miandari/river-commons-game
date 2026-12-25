# Recruitment platforms

Where participants come from and where they go at the end. A study's `platform:` block says which
platform it uses (`docs/CONFIG.md`, "The platform block"). There are four: Prolific, SONA, any
other site that sends an id in the link (`generic`), and the lab, where a researcher types the id.

What every platform has in common:

- **The study link** is `https://<your domain>/s/<study id>`, followed by the participant's ids.
  The server prints each study's link when it starts (`Study link for pilot-prolific: ...`), with
  the platform's placeholders in it, ready to paste into the platform.
- **The id is required.** A link without the id, with a placeholder the platform did not fill in,
  or with an id that does not look right (`idPattern`) gets a plain page that says what is wrong
  and asks the person to open the study again from the platform. Nothing is recorded for it.
- **One session per person.** The platform and the participant id are the key. The same person
  opening the link again, on any browser or device, comes back to where they were. After the end
  they see the same done screen and code again.
- **The participant id is kept in one place only**: the `sessions` table of the database, and the
  export's `private/id_map.csv`. Everything else uses our own ids (`docs/DATA.md`).
- **Every session ends with an outcome**, and the done screen says what happened in plain words.
  Nothing redirects by itself: the done screen has a button back to the platform.

| outcome | when | the done screen says |
|---|---|---|
| `completed` | finished the questions after the game (or the game, without them) | "You have finished the study." |
| `no_group` | no group formed before the wait limit, or the person chose to leave the waiting room (paid for the wait) | "Not enough players joined in time, so the game could not start." or "You chose to leave the waiting room, so the study ends here.", then the study's `pay.waitingNote` |
| `dropped` | away from the game for more than 15 seconds when it ended | "The game ended while you were away." |
| `failed_quiz` | the last quiz try still had a wrong answer | "Some quiz answers were still not right on the last try, so the study ends here." |
| `declined` | chose "I do not agree" on the consent page | "Nothing more will be recorded." |
| `interrupted` | the server had to stop the game (a crash, or a restart that could not wait) | "The game stopped because of a problem on our side. It was not caused by anything you did." It gets the code of the study's `onInterrupted` (default `completed`) |

People who dropped still earned their points: the bonus file lists everyone seated in a game,
whatever their outcome. A device problem never ends a session: a phone, a tablet or a narrow window
gets a page that says what to change, and the person can widen the window or open the same link
on a computer and go on.

## Prolific

```yaml
platform:
  kind: prolific
  completion:
    completed: { code: C1ABCD }
    no_group: { code: C2ABCD }
    dropped: { code: C3ABCD }
    failed_quiz: { code: C4ABCD }
    declined: { code: C5ABCD }
```

**Setting up the study on Prolific:**

1. **The study URL.** Choose "I'll use URL parameters" and give the link the server prints:

   ```
   https://<your domain>/s/<study id>?PROLIFIC_PID={{%PROLIFIC_PID%}}&STUDY_ID={{%STUDY_ID%}}&SESSION_ID={{%SESSION_ID%}}
   ```

   All three ids are needed, each 24 letters or digits. `SESSION_ID` is the submission's id, which
   the bonus file uses.
2. **Completion codes.** Make one code on Prolific for each of the five outcomes `completed`,
   `no_group`, `dropped`, `failed_quiz` and `declined`, and put each in the study file. Choose what
   Prolific should do with each (approve, or ask for a return); see "Which outcome to pay" below.
   Validate warns while the file still has the example codes (`C1RIVER` and the others).
3. **The way back.** The done screen shows the code and a button "Back to Prolific", which opens
   `https://app.prolific.com/submissions/complete?cc=<code>`, so Prolific records the code without
   anyone typing it. A participant who closes the tab first can open the study link again from
   Prolific and gets the same done screen and code.
4. **Devices.** Set the study to desktop only in Prolific's device settings. The game checks too:
   with `device.desktopOnly` (the default) a phone or tablet is asked to use a computer, and a window
   narrower than `device.minWidth` (900) is asked to widen. Neither ends the session.
5. **Time.** Before the game come the consent, the questions, the instructions, the quiz and a
   practice round (`practice.durationSeconds`, 60 by default). Then the wait, up to
   `waiting.maxWaitSeconds` (8 minutes by default) plus the ready check, the game (5 minutes by
   default) and the questions after. Pilot it, and set Prolific's estimated time from the pilot.
6. **Places.** Groups form only from people who wait at the same time, so publish enough places at
   once that most people find a group within the wait limit.

**Which outcome to pay.** Every outcome has its own code, so you can tell them apart in Prolific:

| outcome | what happened | usual choice |
|---|---|---|
| `completed` | took part fully | approve; pay the bonus |
| `no_group` | waited and no group formed, or chose to leave the waiting room | approve: they were told they are paid for the wait (`pay.waitingNote`) |
| `dropped` | was seated but away at the end (lost the connection, closed the tab) | your decision; they get their bonus for the points they scored |
| `failed_quiz` | did not pass the quiz | your decision, as your ethics approval says |
| `declined` | did not consent | ask them to return the study |
| `interrupted` | the game stopped on our side | shown as `onInterrupted`, `completed` by default, so they are paid as if they had completed |

**Bonuses.** Bonuses are paid from the export (`docs/DATA.md`, "private/"):

1. Download the export with the private files (the admin overview, "Download with private files"),
   or on the server `npm run export -- --study <id> --out <new folder>`.
2. `private/prolific_bonus.csv` has one line per person with a bonus, `<submission id>,<amount>`,
   no header: the game's total times `pay.bonusPerPoint` of the study version they started on,
   rounded to a cent. People with 0 are left out. `private/bonus_detail.csv` has the same lines
   with the session, the game and when it ended.
3. Each export lists every game so far. For the second batch, export with
   `--games-ended-after <the time of the last batch>` (an ISO time such as `2027-01-15T18:00:00Z`),
   or filter `bonus_detail.csv` by `game_ended_at`.
4. Check the lines against `players.csv` (`total`, `bonus`), then paste them into Prolific's bulk
   bonus payment for the study. The file gives the submission id (the link's `SESSION_ID`) on each
   line. If Prolific's form asks for participant ids instead, take `participant_id` from
   `private/id_map.csv`, matched by `session_id` in `bonus_detail.csv`.

**Returned and timed-out submissions.** Prolific keeps the person's `PROLIFIC_PID` across
submissions, and the game keys the session on it. A person who returns the study and takes it again
comes back to their old session, where they left off (a finished one shows its done screen and code
again), and the session keeps the newest `STUDY_ID` and `SESSION_ID`. A submission that timed out on
Prolific still has a session here, which carries on if the person comes back; its outcome and code
say how far they got. Prolific's ids are kept only in the `sessions` table and the export's
`private/` files.

## SONA

```yaml
platform:
  kind: sona
  creditUrl: "https://example.sona-systems.com/webstudy_credit.aspx?experiment_id=123&credit_token=abc123&survey_code={id}"
```

**Setting up the study in SONA** (an online external study):

1. **The study URL.** Give SONA the link the server prints:

   ```
   https://<your domain>/s/<study id>?id=%SURVEY_CODE%
   ```

   SONA puts each participant's survey code where `%SURVEY_CODE%` is. The parameter is `id` unless
   the study sets `idParam`.
2. **The credit link.** SONA's study page shows a link that grants the credit (the client-side
   completion URL), ending in `survey_code=XXXX`. Copy it into `creditUrl` and put `{id}` in place of `XXXX`.
   Validate refuses a credit link without `{id}`, and warns while the address is still the example.
3. **Who gets credit.** By default everyone does, whatever the outcome, so that stopping never costs
   a participant their credit (`creditFor` lists the outcomes; the default is all five). An outcome
   left out of `creditFor` ends on our done screen with "No credit is recorded for this. If you have
   a question, please contact the researcher." and no button.
4. **The way back.** The done screen's button, "Back to SONA", opens the credit link with the
   participant's survey code, and SONA records the credit then. A participant who closes the tab
   first can open the study again from SONA and gets the same done screen and button. If neither
   happens, grant the credit in SONA by hand; the outcome is in the admin pages and the export.
5. **Pay.** `pay.base` can be words, such as "1 course credit", with no bonus. Set `waitingNote`
   to something like "You receive your credit whether or not a group forms."

Other fields: `idPattern` (default `[A-Za-z0-9_-]{1,64}`) and `name`, what participants call the
system (default `SONA`; for example `the Psychology Research Pool`), used on the button and on the
page for a wrong link.

## Any other site (generic)

For a recruitment site that sends an id in the link and takes everyone back to one address:

```yaml
platform:
  kind: generic
  idParam: pid
  redirect: "https://example.org/done?pid={id}&outcome={outcome}"
  name: the panel
```

- The study link is `https://<your domain>/s/<study id>?pid=<participant id>`.
- At the end, the button goes to `redirect`, with `{id}` and `{outcome}` filled in (`completed`,
  `no_group`, `dropped`, `failed_quiz` or `declined`; `interrupted` shows as `onInterrupted`).
  The button says "Back to the panel" with a `name`, or "Continue" without.
- `idPattern` defaults to `[A-Za-z0-9_.-]{1,64}`.

## In the lab

```yaml
platform:
  kind: lab
  idLabel: Participant ID
```

- The study link is `https://<your domain>/s/<study id>`, with no ids. Its first page, "Start a
  session", is for the researcher: type the participant's id (letters, digits, `-` and `_`, up to 40
  by default) and press Start. To bring a participant back after a closed tab, type the same id.
- At the end the done screen says "Please let the researcher know that you have finished." There is
  no code and no button.
- `idParam` (default `participant`) is the name the id is kept under; `idPattern` (default
  `[A-Za-z0-9_-]{1,40}`) what it must look like.
- **Many computers, one address.** Lab computers often reach the server through one public address.
  Each address may make `API_RATE_PER_MINUTE` requests a minute (600 by default, enough for about
  100 computers); raise it for more (`docs/DEPLOY.md`, the settings).
- **A lab server without Caddy.** The server believes `X-Forwarded-For` only from the proxies
  `TRUST_PROXY` names (by default one on the same machine or a private network, as Caddy is in the
  compose file). A lab server that participants reach directly, with no proxy in front, should set
  `TRUST_PROXY=loopback` (or `false`), so no machine on the network can pose as another address
  (`docs/SERVER.md`, "Environment").
- With everyone in one room, a longer wait suits: `config/studies/lab.yaml` waits 15 minutes
  before it starts a smaller group.

## Adding a platform

A platform is one adapter file in `packages/shared/src/platforms/` (how to read the ids from the
link, where each outcome goes, and what the done screen says) and one line in its `index.ts`. Its
settings then become a `kind` of the study file's `platform:` block. See `types.ts` there.
