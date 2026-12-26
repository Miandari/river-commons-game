# The play site

The public play site: one link anyone can open to play Clean Up (the studies' orchard game),
either with computer players they choose or with friends who join through a link or a short code.
It is the research server's own code, started a second time on the same machine as a site of its
own, with its own address, config folder, data and admin token, so nothing on it can stop, slow or
change a research session. This page is the spec the builders follow; when the code is built differently, fix this
page.

It assumes `docs/SPEC.md` (the principles hold here too: the server is the only judge, a refresh
or a lost connection brings you back to the same place, someone leaving never changes the game
for the others), `docs/ROOMS.md`, `docs/SERVER.md`, `docs/DATA.md` and `docs/FIELD.md`.

## The main choices

1. **A site of its own, from the same code.** The server gains a second role, `SITE=play`
   (section 5). In production it runs as a second container from the same image, on the same VM,
   next to the research one: its own hostname (`PLAY_DOMAIN`), its own config folder
   (`config/play/`, plus the shared `config/maps/` and `config/bots/`), its own data volume, admin
   token, CPU share and memory limit. The research container runs as today with `SITE=research`
   (the default) and never reads `config/play/`. Why: a play bug, crash, memory leak, deploy,
   broken database or typo in a play file stops at most the play site, never a research game; the
   posted link never names the research hostname; and research data, exports, counts, backups and
   the waiting room never see a play row, because play rows are in another file written by another
   process. It also keeps the code small: inside the play site there is one world, so play games are
   written, ended, recovered, archived, replayed, exported and shown in the admin pages by today's
   code, with no second set of services. Size matters too: a five-minute research game adds about
   2 MB to its database and every backup is a full copy (48 are kept), so a few thousand play games
   in the research database would fill the 30 GB disk through the backups alone. Open question 1
   describes the alternative, one process with two worlds.
2. **One session per person per game.** Each person in a play game gets an ordinary row in the
   play site's `sessions` table, in a built-in study `play` (platform `play`), made when the game
   starts: `waiting`, then `game` when the room seats it, then `done` with `completed`, `dropped`
   or `interrupted`. Why: every invariant of a session holds (one game, one outcome), so `Match`,
   `GameRoom`, the reconnection and takeover rules, recovery after a crash, the replay checker and
   the export work unchanged. A person who plays five games has five sessions, tied together by
   their visitor id (section 4).
3. **Visitors and lobbies are the only new machinery.** `PlayService` keeps the anonymous
   visitors, the lobbies with their codes, the limits and the results. The lobby's connections
   use the pattern of the waiting room: one room type (`lobby`) that hands its connections to the
   service, with the same reconnection window, takeover notice, silence check and error guard. The
   research queue is not reused for friends: it groups strangers by arrival time with a ready
   check, and bending it to explicit membership and a creator's Start would change the research
   waiting room.
4. **Solo is a lobby of one** that starts at once, with every other seat filled by the chosen
   computer players. One path starts every play game.
5. **One engine option, opt-in.** The computer players, `bots.coordinate`, the instruction
   generator (with one new option, section 2), the demo scenes and the practice round already do
   what play needs. One thing did not: with nothing to chase, a computer player heads for the
   middle of the orchard or river, and since nobody ever stops by themselves it shakes back and
   forth across that line several times a second. The play file's kinds set `bot.params.wait:
   edge`, which parks them against the field's edge across that region, where they stand still
   (docs/ENGINE.md). Research bots keep `river_sim.c`'s way: the default is unchanged, byte for
   byte, and an engine test holds it there. Two condition files in `config/play/conditions/` hold
   the play rules.

## 1. Pages and flow

The play pages are a second page of the client build, `play.html` (a second Vite input next to
`index.html`), which only the play site serves (for `/` and `/j/*`), so the research site's
`index.html` and a study's first screens do not change or grow. `play.html` has `index.html`'s
head (`noindex`, the fonts); the play site's server puts the play file's `name` in its `<title>`
and adds the description and the link preview tags ("Link previews" below). `/admin` and `/s/*`
stay on `index.html` on both sites. The play pages follow the flow screens' look (`ui/Page`,
`Title`, `Button`): Newsreader 600 headings, IBM Plex Sans at 16 px or more, one filled pill per
screen and the rest outlined, underlined text for quiet actions. No row of dots: play loops (play
again), so it is not a one-way sequence, and the dots belong to the study flow. Every screen works
at 360 px and full width, light and dark, with the keyboard alone, at 200% zoom and with reduced
motion; the game itself asks for a computer, as in the studies. Words are short plain sentences;
never cooperate, fair, punish or commons (the credit line alone may say what the original game was
made to study, below). Numbers (minutes, players) come from the config. A button that cannot be
used now stays in the tab order with `aria-disabled` and `aria-describedby` pointing at the line
that says why. The server never replaces the value of a field that has focus or text not yet saved
(the name, the creator's Change form).

**The name.** The site is called by the play file's `name`, "Clean Up" as shipped (the name the
research literature uses for the game; "Cleanup" is the older spelling). It comes with every visit
answer (`PublicPlayConfig.name`), and the pages never write it themselves: it is the first page's
heading, the phone page's ("Clean Up needs a keyboard"), and every tab's title, which is the
screen's heading and the name ("Ready to play: Clean Up"; the first page and the phone page are
their heading alone). The screens the play site shares with the studies (the game, the instruction
pages, practice) take it too, through `SiteTitleContext` (`ui/Page.tsx`); the studies keep "The
orchard game". Before a visit has answered, the page's own title stands in, which the server wrote
from the same file.

**Words.** A "game" is only the match itself. The friends' lobby, the people who play together
between games, is a "group": "Make the group", "Leave this group", "Join a group", "Group code",
"Your group is open in another tab". The lobby's headings ("Waiting for friends", "Everyone is
here", "A game is under way") speak of the match and stay. Someone alone with computer players is
in no group: their result says "The four players ate...", not "Your group ate...". The way back to
the landing is "Back to the start", never "the first page", which "Page 1 of 7" could be taken for.
Invite links stay `/j/<code>`.

```
/  landing
 |-- Play with computer players -> How to play (first time only) -> Ready (choose the computer players and the rules)
 |      Ready -> Practice first, How to play
 |      Ready -> Start the game -> Game -> Result -> Play again -> Game | Try other computer players -> Ready
 |-- Play with friends -> Create (Make the group) -> Lobby <-> How to play, Practice round
 |      Lobby -> I am ready (members), Start the game (creator) -> Game -> Result -> Play again together -> Lobby
 |-- a code or invite link typed on the landing -> Lobby
 '-- /j/<code> -> Join a group -> Lobby
```

### Landing (`/`)

| part | words |
|---|---|
| title | the play file's `name`: Clean Up |
| text | Oranges grow in an orchard beside a river. Walk into an orange to eat it and score a point. |
| | Trash floats down the river. Taking it out scores nothing, but when the river holds too much trash, the oranges stop growing. |
| | A game lasts 3 minutes. You move with the arrow keys. |
| buttons | **Play with computer players** (filled), Play with friends (outlined) |
| picture | the field as a game of the default rules starts: as many oranges as they start with (`oranges.initial`, 8), two pieces of trash on the river, and the four characters, labelled as in a game ("You, A" and "B (computer)" to "D (computer)", below); still with reduced motion; hidden from screen readers |
| code | label "Have a code from a friend?", one text field (accessible name "Group code"; it also takes a whole invite link), Join (outlined); "Joining the group" while it asks |
| credit | the play file's `credit` in one quiet line, its link a part of the sentence: "Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and [its code is open](https://github.com/Miandari/river-commons-game)." (the line has the class `play-credit`) |
| after leaving a group that is still open | "You left the group K7RW 3F9M." with the text button "Join it again" |
| after being away too long | "You were away for more than 2 minutes, so you left the group K7RW 3F9M." with "Join it again" |
| after the creator removed you | "The person who made the group K7RW 3F9M took you out of it." |
| after a group closed | "The group K7RW 3F9M closed because nobody started a game for 30 minutes." / "The group K7RW 3F9M closed after 3 hours." / "The group K7RW 3F9M closed because everyone left." / "The group closed because the site was updated. You can make a new one." |
| a group the browser knew is gone, no reason given | "The group K7RW 3F9M is no longer open. The site may have been updated." (the browser keeps the last lobby code in sessionStorage, `river:play:lobby`; after a restart the server has forgotten the lobby) |
| a friends' game rebuilt after a restart | "Last game" and its entries, short (section 5) |
| notice | the notice from the config (section 8), under the rest, in quiet text, with its link "About this project" (https://miandari.dev/#clean-up-game) |

The landing never makes a visitor (section 4): it only reads the config and the visitor's place.
The word "cooperation" is in the credit line only, because it says what the original game was
made to study, not what the visitor's game is about; `npm run validate` lets the credit use it and
warns about it anywhere else.

### Solo: with computer players

**How to play.** The first time (no `river:play:read:<rules>` in localStorage), Play with computer
players opens the instruction pages of the chosen rules, built for solo (section 2), one at a
time, with their live demos and the field picture, as in a study: **Next** (filled), Back
(outlined), "Page 2 of 7", the text button "Skip the rest" on every page but the last, and "Leave
How to play" on every page, which goes back where the pages were opened from (the landing, or
Ready from its How to play) without marking them read. The last page's button is **Go on**.
Finishing or skipping sets the key; a returning browser goes from the landing straight to Ready.
The field picture on the first page is held to 36% of the window's height (its width follows), and
the demos to 24%, so Next is in a 1280 by 720 window on every page, with either rules.

**Ready.** Title "Ready to play". "You play with 3 computer players. After the game you see what
each one did." Then the choice itself, on this screen:

| part | words |
|---|---|
| "Computer players" (a radio group) | one line per group, in the play file's order: People-like, Only eaters, Helpers, Last-minute fixers, Mixed, Surprise me; under the list, in one place, the chosen group's description ("They come and go from the river as often as people did in a 2023 study."; Surprise me: "Three computer players picked at random. You find out after the game.") |
| "Rules" (a radio group) | Points, With health; under the list the chosen rules' description ("Eat oranges to score points. Nobody runs out.") |
| length and keys | "The game lasts 3 minutes. Use the arrow keys or the W, A, S and D keys to move." (with health: "The game lasts up to 3 minutes. It ends early if everyone runs out of health. Use the arrow keys or the W, A, S and D keys to move.") |
| buttons | **Start the game** (filled), Practice first (outlined), then the text buttons "How to play" and "Back to the start" |

The groups are compact one-line choices, two to a row on a wide window. A description changes in
place when the choice changes, and the chosen radio is described by it (`aria-describedby`), so a
screen reader says it with the label; the arrow keys move the choice as in any radio group. Each
description's place, and the length line's, is as tall as the longest it can hold (the others are
in the same cell unseen, drawn from an attribute, so they are neither read out nor found as text),
so nothing below moves when the choice changes. At 1280 by 720, Start is in the window without
scrolling. The first visit has the first group and the first rules chosen; the choice is kept in
the tab (`river:play:choice`), so a refresh keeps it, and a result's "Try other computer players"
comes back to Ready with the group just played chosen. Choosing other rules does not show their
pages first; How to play is beside Start. A tab that had the old Choose screen open goes to Ready.

**Practice.** The existing practice round (`PracticeScreen`), in the browser, alone, under the
chosen rules, for `practice.durationSeconds`. Its own result card's Continue goes back to Ready.
Nothing about it is sent to the server. With nobody else to take trash out, the river soon holds
too much and the oranges stop growing: the practice round says so with the same quiet line as a
game (below), since it is where a newcomer first sees the rule.

**Game.** `POST /api/play/solo` (section 5); the answer is the game ticket and the browser joins
the game as a study participant does (`GameScreen`). The person is always seat 1 (A); the
computer players are B, C and D, labelled "B (computer)" on the field and in the scores
(`bots.disclose`). The field starts with 8 oranges (`oranges.initial` in both play conditions).

**Labels on the field.** The play site draws them its own way (`playLabels` on `GameScreen`,
`PracticeScreen`, `Demo` and `OrchardPicture`, which the studies never set, so their field does
not change; docs/FIELD.md): the person's character has one tag above it, "You, A", instead of
"You" above and the letter below, so there is one label to place; every label is drawn above every
character; and a label that would cover a character or another label on every side is moved along
that side, past its character's corner, or a little further out, until it is free
(`placeLabels(..., further)`, `field/labels.ts`), instead of being drawn faint over a character.
How to play's demos and the landing's picture use the same labels.
The HUD has the quiet text button "Leave the game": in solo it ends the game at once and shows the
result. With health, a person who runs out sees "You ran out of health. You can watch until the
game ends." with the text button "See the results now", which leaves as Leave the game does. The
game's own result card says "The game is over" with the points, and its button reads **See what
each player did**.

**The oranges have stopped growing.** On the play site only (`growthNote` on `GameScreen` and
`PracticeScreen`, which the studies never set), in a game and in the practice round, a quiet line
at the top of the field says so while no orchard can grow an orange: "The oranges have stopped growing. The river holds more than 5 pieces of trash." (the
number from the growth rule; "The river holds too much trash." under a rule without one). It is
worked out in the browser from the trash it sees, with the engine's own limit (`growthStopped`,
`game/hud/model.ts`), only while the game is being played, and it shows once the oranges have been
stopped for a second of game time (`GROWTH_NOTE_HOLD_SECONDS`, `game/hud/store.ts`), so a piece of
trash taken out at once does not make it blink; it goes as soon as they can grow again. It is
read once each time it appears, through the screen's one polite live region, never at every
state. It does not move, so reduced motion changes nothing; being out of health, the server
restarting or a focus veil take its place while they last.

**Result.** Title by what the person did: "You ate 14 oranges" ("You ate 1 orange", "You ate no
oranges"), and with trash taken out "You ate 3 oranges and took out 57 pieces of trash". Text:
"The four players ate 41 oranges and took out 30 pieces of trash in 3 minutes." (the number of
seats in words; "Both players" for two). Or, by how it ended:

| ended | words |
|---|---|
| everyone ran out of health | The game ended after 1 minute 24 seconds, when everyone had run out of health. |
| the person left | You left the game after 40 seconds. This is how it stood. (after running out of health and See the results now: "You ran out of health and left the game after 40 seconds. This is how it stood.") |
| nobody pressed a key for a minute | The game stopped because nobody was playing for a minute. This is how it stood. |
| the server stopped it | The game had to stop early. This is how it stood. |

Then how long the oranges could not grow, when the result says (`growthStoppedSeconds`, section
5): "The oranges stopped growing for about 1 minute 15 seconds, because the river held more than 5
pieces of trash." or "The oranges kept growing the whole game." Then one entry per player, in seat
order (a list named "Players", not a table, so it reads well at 360 px and in a screen reader): the
player's dot (`PlayerDot`), then "A, you" or "B, Helper" and beside it, in a column of its own (under
it in a narrow window), "4 oranges eaten. 22 pieces of trash taken out."; under them, in quiet text,
the kind's sentence on the first player of each kind ("Takes out trash whenever there is some, and
eats when the river is clean."). The entries are compact, so Play again is in a 1280 by 720 window.
With health, a player who ran out has "Ran out of health at 1:24." on their entry, and one line
under the list says it of the rest:
"Nobody else ran out of health.", or when nobody did, "Everyone lasted the whole game." (a game
that ran its time) or "Nobody ran out of health.".
**Play again** (filled: same group and rules, straight into a new game; Surprise me draws again),
Try other computer players (outlined: to Ready), then the text buttons "Play with friends" and
"Back to the start". A refresh shows the same result until the visitor chooses. After a
restart or a crash the result is rebuilt from the database (section 5).

### Friends

**Create.** Title "Play with friends". Text "Make a group, then send your friends the link or the
code." Three radio groups, compact as on Ready:

| group | choices (default first) |
|---|---|
| Players | 4, 3, 2, side by side (help: "Players in the game, you included.") |
| Rules | Points, With health, one line each, with the chosen one's description under them in one place |
| Empty places | "Fill them with computer players", with the group "Which computer players" set in right under it (only while it is chosen): the `friends.fill` presets one line each, three to a row, in Ready's order (the play file's `solo.presets`; the first in `friends.fill`, People-like, stays the default), with the chosen one's description under them; then "Leave them empty" with "The game is smaller, but trash comes just as often." |

**Make the group** (filled), Back (outlined), and the line "Have a code from a friend?" with the
text button "Type it on the start page". When `limits.lobbies` lobbies are open already: "Many
groups are open now. Try again in a few minutes."

**Lobby.** The lobby is the group's home between games. Its parts come in this order, so the
screen's one action (Start or I am ready, with its line) is in a 1280 by 720 window: the title, the
invite box, the players, Start or I am ready and the settings, your name, How to play and Practice
round, the last game, and Leave this group.

| part | words |
|---|---|
| title | "Waiting for friends"; "Everyone is here" when every place has a person; "A game is under way" while the group's game runs, with "It lasts up to 3 minutes. You can play the next game." |
| while it opens | title "Opening the group", "Joining the group K7RW 3F9M." |
| code | a box named "Invite your friends": label "Code", then the code large, in two groups: K7RW 3F9M (no extra letter spacing); its accessible name spells it out ("Code: K 7 R W 3 F 9 M") |
| invite | "Send this link to your friends, or read them the code. They can open play.example.org and type it there." (the site's address as the browser has it, `location.host`: a friend who hears the code has never seen the site). The link as selectable text (`<origin>/j/K7RW3F9M`, built in the browser from `location.origin`), Copy the link (outlined), then "The link is copied." or, where the clipboard is blocked, "Select the link and copy it." |
| players | "Players, 2 of 4" (people of places), or with computer players in the empty places "Players, 1 person and 3 computer players", so the count agrees with the rows. One row per place, in seat order: the player's dot, the letter, the name or "Player B" (in `<bdi>`), "(you)", "ready" or "not ready yet", "(away)", and "starts the games" for the creator. The creator sees the text button "Remove" (named "Remove Sam") on the row of each other person not playing the running game. A computer place: dot, letter, "Computer player: Helper" ("Picked at random" for Surprise me). An empty place (no fill): a hollow dot, the letter and "Empty place" |
| creator | **Start the game** (filled; "Starting the game" while it starts). It seats the creator, the members who are ready and here, and with fill computer players in the rest. A line under it says why it cannot start: "Start needs one more player who is ready, or computer players in the empty places." / "Many games are running, so this one cannot start yet. Try again in a minute." Or, as a note when it can: "Sam is not ready yet. Start leaves out players who are not ready; they can play the next game." "Player B is away." is added for a member away. While a game runs: "You can start the next game when this one is over." |
| ready (members but the creator) | **I am ready** (filled), a toggle (`aria-pressed`); pressed, the line "You are ready. The game starts when Kim presses Start." Pressing it again undoes it |
| others | "Kim starts the game when everyone is ready." (the creator's name, or "Player A"); while a game runs, "Kim starts the next game when this one is over." |
| settings | one line: "4 players. Points. Empty places get computer players: People-like." ("Empty places stay empty.") The creator also has the text button "Change", which opens "Change the settings" in place, the three groups of Create, with "Save the changes" (outlined) and the text button "Keep them as they are"; "The game cannot have fewer players than the 2 people in it now." when some sizes are too small |
| a press that did not reach it | "The connection was lost, so this did not reach the group. Please press it again." |
| removed someone (creator) | "Sam was removed. They cannot join again with the code." with the text button "Let them join again" (the undo) |
| your name | field "Your name", help "Optional. Only the players in this group see it. It is not saved.", Save the name (outlined); "Saved." after |
| while you wait | text buttons "How to play" and "Practice round" |
| last game | after a game: "Last game" and the same entries as the result, shorter (oranges and trash) |
| leave | Leave this group (outlined) |
| the lobby connection lost for more than 1.75 s | the banner "The connection was lost. Trying again." |

Changes are said once in a polite live region: "Sam joined.", "Sam is ready.", "Player C left.",
"Sam was removed.", "Kim now starts the games.", "The settings changed: 3 players." The lobby has
the sound toggle at the top right, as the waiting room does; when a game starts it plays the ready
chime and the tab title becomes "Your game is starting: Clean Up" for 6 seconds.

While waiting, a member can read How to play (the group's rules, built for its options, section 2)
or play a practice round. The lobby connection stays open meanwhile; when the game starts, a seated
member is taken to it from wherever they are (a practice round under way just stops; the game's
5-second countdown gives them the moment). Only members who pressed I am ready are seated, so
nobody is put into a game they are not watching.

**Game.** The creator and the ready members who are here are seated (section 5); the browser joins
the game with the ticket and token from the lobby. Names show in the HUD's list of others and in
the result card's rows ("B, Kim"), from the game's `players` list (the names as they were at
Start), never on the field, where the letters stay (the field's labels are short by design). "Leave
the game" in the HUD takes the person back to the group; their character stays on the field, still,
until the game ends, as when anyone closes the tab. A member who plays under another letter than
their lobby place's reads "You play as B this game." with the countdown. The result card's button
reads **See the results**.

**Result.** As in solo, with the names, and "Your group ate..." ("Everyone left the game after 40
seconds. This is how it stood." when every person left it). **Play again together** (filled) goes
back to the group and marks the member ready; the creator presses Start again. Leave the group
(outlined). While the result is still being made: "The game is over", "Saving the results. This
can take a moment." and Back to the group. Someone who joined during the game sees the result in
the group's "Last game".

**Joining.**

- An invite link `/j/<code>` opens the join page. Title "Join a group". Whoever opens the link has
  seen nothing else, so the page says what the game is first: "A friend asked you to play Clean Up."
  (the play file's `name`), then the landing's three lines (the orchard, the trash, "A game lasts 3
  minutes. You move with the arrow keys."), then "You have the code of a group: K7RW 3F9M." The
  field "Your name" (filled from `river:play:name`, with the lobby's help
  line), **Join the group** (filled), and the text button "Make your own group instead" (to the
  landing). Nothing is sent and no visitor is made until Join is pressed, so a link scanner that
  opens the page joins nothing. The page says nothing about the group (who made it, its settings)
  before joining; the lobby shows that a moment later. A visitor in another group also sees
  "Joining takes you out of the group R2W9 MT4K." A visitor who is already a member of that group
  goes straight to it.
- The landing's field takes a code or a whole invite link: Join, then "Joining the group" while it
  asks, then the lobby.
- The browser replaces `/j/<code>` with `/` once it has joined, so a refresh after leaving does not
  join again. Codes are read without case, spaces or dashes.

Problems show under the field:

| answer | words |
|---|---|
| `bad_code` | A code has 8 characters: the numbers 2 to 9 and the letters F, K, M, R, T, W and Y. |
| `no_lobby` (unknown, closed or expired: the same words, so nobody learns which codes existed) | There is no open group with this code. Check the code, or ask for a new one. |
| `lobby_full` | This group is full. Ask the person who made it to make a new one, or make your own. |
| `in_game` | You are still in a game. You can join this group when it ends. (text button "Back to my game") |
| `removed` | The person who made this group took you out of it. |
| `too_many_requests` | Too many tries. Please wait 10 minutes and try again. |

A name the lobby would leave out is said in the name field before anything is sent: "Another
player in this game has this name. Please choose another one." or "A name cannot be Player and a
letter, or have the word computer in it." (section 4); a name the join sent that the lobby left out
is said the same way in the lobby's name field.

A visitor in another group who joins a new one leaves the old one; the new lobby says "You left
your other group, K7RW 3F9M." with the text button "Go back to it" while it is open and has room.
This is the undo, in place of an "are you sure" box. While a visitor is in a group the pages show
the lobby, so solo and Create are reached only after Leave; a join from an invite link is the only
way from one group to another.

### Other screens

| screen | title | words | buttons |
|---|---|---|---|
| opening | none | "Opening the game." | none |
| busy (no room for a new game) | Lots of games are running | A new game can start as soon as one ends. This usually takes a few minutes. | **Try again**, Practice meanwhile, the text button "Back to the start" |
| busy (the address's limit, section 7) | Many games from your network | A new one can start when one of them ends. This usually takes a few minutes. (`BUSY_WORDS[why].below`, which does not say the title again; the server's message, which stands alone under Make the group, is "Many games are running from your network now. A new one can start when one of them ends.") | **Try again**, Practice meanwhile, the text button "Back to the start" |
| play paused by the owner | Play is closed for now | Please come back later. | Try again (outlined) |
| the server is restarting | The game is being updated | This page goes on by itself in a few minutes. | Try again (outlined) |
| another tab has the game or the group | "The game is open in another tab", "Your group is open in another tab", or, when this tab cannot tell, "Clean Up is open in another tab" (the visit's `other_tab` says `has: 'game' \| 'lobby'`; a tab it was taken from knows what it had) | You opened it again in another tab or window. Please go on there. | Play here instead (outlined, as in the studies) |
| a phone or tablet | Clean Up needs a keyboard (the play file's `name`) | first the way to a computer: "Please open this page on a computer.", or with an invite link "Please open the address below on a computer. Your code is K7RW 3F9M, if you need to type it." (the address has the code), and the address written out; then the landing's picture, its first two sentences, the credit and the notice | **Send yourself the link** (the phone's share sheet) where there is one, else **Copy the link**, under the address; then "The link is copied." or "Select the address above and copy it." |
| a narrow window | Please make the window wider | the studies' words, with the zoom hint, then "The game goes on by itself once the window is wide enough." | the text button "Go back" |
| an error | "The server had a problem" or "Something went wrong" | the error's words | **Try again** |

The two closed screens ask the server again by themselves every 30 seconds, as the paused study
screen does, and Try again asks at once. They ask with a visit made without the visitor token (its
`playClosed` says whether play is still closed), since a visit with the token moves the visitor to
that tab and a forgotten tab would take it from the one in use. While play is closed, or the server
cannot be reached during a restart, the screen stays; Try again then says, in a polite live region
right under the button (where it was pressed, not above the title), "Play is still closed. This
page checks again by itself." or "The game is still being updated. This page goes on by itself."
The line goes while it asks and comes back, so a second press is said again. The closed screens
have no way back to the start: nothing there can be used until play opens, and the page goes on by
itself. Once play is open, a visitor's `place` is asked, and the page goes back to the screen the
person was on (Ready, Create, the join page...); when the closed screen came at the page's opening,
the page opens as usual. It never starts a game by itself, since nobody may be watching the tab.

### Link previews

A link to the play site pasted into a chat or a post shows a preview: the server fills in
`play.html`'s head from the play file at each request (`apps/server/src/http/play-page.ts`), where
the page marks it (`<!-- play-head -->`): `<title>` is `name`; then `<meta name="description">`
with `description` (one sentence: "A short game in your browser: eat oranges in an orchard, and
take trash out of the river so that they keep growing."), `og:type` website, `og:site_name` and
`og:title` (the name), `og:description`, `og:url` (`PUBLIC_URL` and `/`), `og:image`
(`PUBLIC_URL` and `/play-preview.png`, 1200 by 630, with its type, size and a text alternative),
`twitter:card` `summary_large_image`, and Twitter's title and description. The addresses are whole
ones from `PUBLIC_URL`; without it the address and the picture are left out (and `twitter:card` is
`summary`), since the server does not make addresses from the Host header. The page keeps
`noindex, nofollow`: previews show it, search engines do not list it. The research site's
`index.html` does not change.

The picture is `apps/client/public/play-preview.png` (about 55 kB), which the build copies into
`apps/client/dist/`; only the play site serves it (the research host answers 404 for it, however
it is spelt), with `Cross-Origin-Resource-Policy: cross-origin` so other sites may show it. It is a
card made to be read at a feed's size (about 500 pixels wide, where the field alone read as an
empty blue and green box): the play file's `name` in Newsreader 600 at about 100 px and one line
in Plex Sans, "A 3-minute game in your browser" (from the default rules' length), on the quiet
background, beside a close view of the field as a game starts (its whole height: oranges, a little
trash on the river, three characters drawn large, without labels). The bottom left of the card is
left empty, since some feeds lay the site's address over it. Its text alternative
(`og:image:alt`) is "Clean Up, beside an orchard with oranges and a river with trash, seen from
above, with three players in it." with the play file's name.

The card is the page `apps/client/dev/preview.tsx` (the app's own fonts, colours and field, with
`OrchardPicture`'s `labels={false}`), and `scripts/preview-image.mjs` makes the picture from it:
after `npm run build`, `node scripts/preview-image.mjs` starts a play site from the build on a free
port (`--port` to choose one; Vite's dev server takes the next) with a fresh data folder, for the
play file's browser copy (a visit's answer), serves the card with Vite, opens it in Playwright's
Chromium with reduced motion, and saves it with a palette of 256 colours. Run it again, and commit
the picture, after a change to the site's name, the field's drawing, the play conditions' oranges
or the map; `scripts/test/preview.test.mjs` checks its size and name.

## 2. Rules

Two condition files in `config/play/conditions/`, read only by the play site. They are ordinary
conditions, checked by `npm run validate` like every other, and nothing in the research files
changes.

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

- **Points is the default** so that a game lasts its 3 minutes and the river and the orchard can be
  watched. In the engine (`npm run sim`, 100 games each, 3 minutes, the 8 oranges at the start
  included): a player who only eats, with three eaters, sees the group eat 13.5 oranges; with three
  helpers about 124, three last-minute fixers 125, three people-like players 55. With health and
  `hungerBelow: 10`, a lone eater with three people-like players ends with everyone out in 99 of
  100 games, after a median of 53 seconds, which is why Ready says "up to 3 minutes" under health.
- **8 oranges at the start** (`oranges: { initial: 8 }` in both files), so a game's first seconds,
  and the landing's picture of them, show an orchard with oranges in it rather than an empty field
  that fills slowly. The research conditions keep their own (0).
- **3 minutes, one round, the default 5-second countdown.** A game lasts 185 seconds; the play
  site's `DRAIN_SECONDS` is 200 (section 5).
- **The 2023 HUD** (scores of all, trash counts hidden) is kept, so play games stay comparable with
  the 2023 and research games. The result shows the trash counts after the game.
- **`bots.coordinate: true`**, so three helpers do not all chase the same piece of trash.
- **`group: { size: 4, min: 2 }`**: solo games fill all 4 seats; friends games have 2 to 4.
  `group.min` is not used by play (there is no queue); it only keeps the file honest.
**The instruction pages depend on the mode**, so the browser builds them with `buildInstructions`
(pure, in shared) from the rule's settings and map and the play file's `instructions.pages` and
`overrides`, for the mode it is in (`playInstructionOptions(mode, options)`), and builds them again
when a lobby's options change. No pay page, no punishment page. The field page's lines, for 4
players:

| mode | options | the field page says |
|---|---|---|
| solo | `players: { min: 4, max: 4 }`, `computers: 3` | Each game has 4 players: you and 3 others. The others are computer players. Their labels say (computer). |
| friends, with fill | `players: { min: size, max: size }`, `botsMayFill: true` | Each game has 4 players: you and 3 others. If not enough people join, computer players take the empty places. Their labels say (computer). |
| friends, empty places | `players: { min: 2, max: size }` (for 2 players both are 2: "Each game has 2 players: you and 1 other player.") | Each game has 2 to 4 players, including you. |

`computers` is a new optional `InstructionOptions` field: how many of the other players are
computer players ("The others are computer players." when all of them are, else "2 of the others
are computer players."). Research never sets it, so no research page changes (a test compares
every shipped study's pages before and after).

## 3. The play file

`config/play/play.yaml` holds everything about the play site, so the owner can add a group of
computer players, change words or limits without code. This block lists every field at its
default (a builder's docs test should check that, as it does for the study reference):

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

- **The name** (`name`, one line of at most 40 characters) is the first page's heading, every tab's
  title, the phone page's heading and the link preview's title; it comes to the browser with the
  visit answer, so no page writes it. **The description** (`description`, one line of at most 200
  characters) is the one sentence of the link preview and of `<meta name="description">`.
- **The credit** (`credit`, or null for none) is one quiet line on the first page and the phone
  page: `text`, and an optional `link: { text, url }` whose `text` is a part of `text` (there
  once), which becomes the link; `url` is a full `https://` address. It may say "cooperation",
  since it describes what the original game was made to study; nothing else on the play site may.
- **A preset** is `{ id, label, description }` and either `seats` (one kind per seat after the
  person's, in seat order) or `surprise` (each seat gets a kind drawn at random from the list, at
  each game). A friends lobby that fills empty places uses the chosen preset's kinds in order, for
  as many places as are empty (a surprise preset draws for each).
- **A kind** is `{ label, about, bot: { policy, params? }, hungerBelow? }`. `hungerBelow` is added
  to the computer player only under rules with health (the engine refuses it without), so one kind
  works under both rules. Its `label` and `about` are what the result reveals. The shipped kinds
  set `params: { wait: edge }`, so they stand still when there is nothing to chase (main choice
  5); leave it out and they wait as research bots do.
- **Limits.** `perAddress.lobbiesPerHour` counts lobbies made, since making one is cheap.
  `perAddress.codeTries` counts only refused tries (a malformed code or one that names no open
  game), so a busy shared network joining with right codes is never refused. A lobby counts
  toward `lobbies` and `perAddress.lobbies` only once someone has joined its lobby room.
- **On and off.** The play site is a server started with `SITE=play`; it needs
  `config/play/play.yaml` and refuses to start without it ("SITE is play, but there is no
  config/play/play.yaml."). A research server never reads `config/play/`, so a mistake there can
  never stop research. A change needs a restart of the play site, as every config change does. To
  stop new play games at once without a restart (before a big study session, say), pause play in
  the play site's admin pages (section 6); running play games finish. To take the site down, stop
  its container; its games drain first.

`npm run validate` checks the files of the site named by `SITE`: `research` checks today's files,
`play` checks `config/play/` and the maps and rates it uses, and with `SITE` unset (the repo's
`npm run validate` and `npm run check`) both. It prints "Play site: 2 rules, 6 groups." or "Play
site: no config/play/play.yaml." Problems name the file and the field, as for every file:

- every field's type, unknown names (with "Did you mean"), ids (letters, digits, `_`), unique ids;
- `rules[].condition` is a file in `config/play/conditions/` and: `punishment.enabled` is false
  (the key's page and words have no place on the play site), `rounds.count` is 1,
  `starvation.whenOut` is `watch` (`leave` would say "the next part of the study"),
  `bots.disclose` is true (computer players are always labelled on the play site), `bots.seats` is
  empty (the play file decides the computer players), and `group.size` is at least the largest of
  `friends.sizes`;
- every preset has `seats` or `surprise`, not both, and names known kinds; `seats` lists exactly
  `group.size - 1` kinds under every rule (a surprise preset draws that many); `friends.fill`
  names presets; `friends.sizes` are 2 to `group.size`;
- every kind's policy is known and its bot works under every rule (`checkReferences`); a
  `hungerBelow` above a health rule's `maxHealth` is refused; a kind without `hungerBelow` under a
  rule with health is a warning (it may run out early), as for a study's `fillBot`, except for
  `greedy`, which only eats anyway;
- `instructions.pages` names known pages and never `pay` or `punishment`; `overrides` as for
  studies, with the same warnings; the pages are built for every mode (solo, and each size of
  friends with and without fill) under every rule, and each must build;
- `practice` fits every rule (`practiceRules`, section 9);
- `notice.body` is not empty and uses no placeholder but `{keepDays}`; `notice.link.url` is a full
  `https://` address;
- `name` and `description` are one line each (at most 40 and 200 characters); `credit.link.text`
  is in `credit.text` exactly once, and `credit.link.url` is a full `https://` address;
- every limit is a whole number of 1 or more, `allGames` at least `games`;
- a study file with the id `play` is refused ("play is the play site's own name; give the study
  another id"), and so is `platform.kind: play` in a study file;
- warnings, not problems, for the play file's words (name, description, credit, labels,
  descriptions, about, notice) and the built pages: an em dash or a dash between words (" - "), an
  exclamation mark, or the words cooperate, fair, punish or commons (the credit may say
  cooperation).

## 4. Visitors and names

**The visitor.** An anonymous id the browser keeps, made by the first action that succeeds (a
solo game started, a lobby made, a join accepted), not on a visit, so people and crawlers who only
look make no row, and a refused join or a wrong code makes none either. The server gives a token of
32 random bytes; the browser keeps it in localStorage (`river:play:visitor`) and sends it as
`Authorization: Bearer`; the server keeps only its SHA-256 in `play_visitors`, next to a random id
(`v-` and 16 hex digits). With it, the browser's tab id (the studies' `river:tab` in
sessionStorage) goes with every request and join, as in the studies.

What works, and how:

| case | what happens |
|---|---|
| refresh | the page asks for its place (`POST /api/play/visit` with the token and the same tab id) and lands on the same screen: the lobby, the game (same seat, through a game token, below, with the names) or the result |
| a dropped connection | the lobby and game connections reconnect by themselves (the SDK, then a fresh join with the tokens), as the waiting room and the game do. A lobby connection that comes back while its member is seated in the running game gets `started` again |
| a new tab, while the visitor's tab has no open lobby or game connection (closed or crashed) | the new tab takes over by itself |
| a new tab, while the visitor's tab has an open lobby or game connection | the new tab shows "The game is open in another tab" (or "Your group is open in another tab": the visit's `other_tab` says which the other tab has, `has: 'game'` or `'lobby'`) and moves only when Play here instead is pressed (`visit` with `takeOver`). Then the visitor's tab moves to it, the old tab's lobby connection gets `notice { kind: 'taken_over' }` and closes, and the play session's tab moves too (`SessionService.moveTab`), so the game room closes the old tab's game connection with the same notice. Tabs of the same browser also hear it at once through the `storage` event, as study tabs do. Opening the site again to copy the address or read the rules never takes a game away |
| a phone or tablet | gets the device screen; it never takes the tab of a computer that is in a lobby or a game (the studies' `keptTab` rule), and the server refuses it a solo game, a new lobby and a join |
| another browser or a private window | is another visitor |
| the server restarts | lobbies without a running game close at once, lobbies with one after its result (section 5); the visitor token still works |

**The game token.** A play game is joined exactly as a study's game: `joinById(roomId, { token,
tab })` with a session token of that person's play session. It comes in the lobby's `started`
message or the solo answer, and with every later answer that says the visitor is in a game. The
browser keeps it in sessionStorage (`river:play:game:<gameId>`) and sends it back with its next
visit; the server returns it when it still belongs to the session, else issues a new one
(`SessionService.browserToken`, today's private `tokenFor`), so a refresh adds no token row.

**Names.** Optional, typed in a lobby or on the join page, at most one per member.

- Normalised: Unicode NFC, trimmed, runs of spaces made one. Then 1 to 16 characters, counted as
  grapheme clusters (`Intl.Segmenter`). Each code point is a letter or mark of any script (`\p{L}`,
  `\p{M}`), a digit (`\p{N}`), a space, or `'`, `-`, `.`; at most 2 marks follow each letter or
  digit; at least one letter or digit is there; the Hangul fillers U+3164, U+115F, U+1160 and
  U+FFA0, which look empty, are refused, and so are code points that show as nothing
  (Default_Ignorable_Code_Point: the joiner U+034F, variation selectors and the like) and the
  Arabic tatweel U+0640, which only stretches a line. Anything else is refused: "A name can have
  only letters, numbers, spaces, apostrophes, hyphens and full stops, up to 16 characters." An
  empty name clears it.
- Not a copy: a name that looks like another member's (compared without case or marks, with the
  Cyrillic and Greek letters that look Latin made Latin) is refused ("Another player in this group
  has this name. Please choose another one."), and so is one that looks like the page's labels,
  "Player" and one letter of any script, or anything with the word computer in it ("A name cannot
  be Player and a letter, or have the word computer in it."). `nameClash(name, others)` in shared
  says which, so the lobby page can check first. On a join a refused name is left out.
- Shown in a `<bdi>` element everywhere, so a right-to-left name does not reorder the line around
  it.
- Shown only to the members of that lobby: in its lobby view, its `result` messages, and the
  `players` list of the games they play (the browser shows the names; the game room never hears
  one).
- Kept only in the lobby's memory on the server, until the member leaves or the lobby closes, and
  in a running game's `players` list until its result is made; never written to the database, the
  logs, the archive, the export or the admin pages. A restart forgets them. The browser keeps the
  last name typed (`river:play:name`) to fill the field next time; nothing else holds it.
- No word filter: names are seen only by people who were given the code, and the creator can
  remove a member (section 5).

## 5. Server

### The play site

```
one VM, one image, two server containers behind one Caddy (deploy/compose.yaml)
|-- app   SITE=research  https://DOMAIN       reads config/ but not config/play/   volume river_data   as today
'-- play  SITE=play      https://PLAY_DOMAIN  reads config/play/, maps/, bots/     volume play_data    at most half a vCPU, low CPU weight, memory limit
```

`SITE` is a new environment variable, `research` (the default) or `play`. With `SITE=play`,
`server.ts` starts the play site:

- `Catalog.forPlay(configDir, loadedPlay)`: the built-in study `play`, the conditions in
  `config/play/conditions/`, the shared maps and bot rates. No study file is read.
- The database, `DATA_DIR/river.sqlite` in its own volume, opened with the play migrations:
  `Db.open(env.dbFile, PLAY_SITE_MIGRATIONS)`, where `PLAY_SITE_MIGRATIONS` is `{ ...MIGRATIONS,
  play: PLAY_MIGRATIONS }`. `MigrationOwner` gains `play` (300 to 399), an optional list that
  `MIGRATIONS` leaves out, so the research database never gets a play table. Before migrating,
  each site marks a database it opens as its own (SQLite's `application_id`, in the file's header)
  and refuses one the other site marked. A database from before the marks is told by what is in
  it: a play server refuses one with studies, games or sessions of any study but `play` ("This
  database holds research sessions. Give the play site its own DATA_DIR."), and a research server
  one with migrations 300 to 399 or a `play` study ("This database belongs to the play site. Start
  it with SITE=play, or set DATA_DIR to the research data."). The check and the mark are one write
  transaction, so of two servers opening one fresh folder at once the second is refused, and a
  site started on the folder the other one runs on is refused too. Swapped volumes are caught
  before anything is written.
- The services as today: `SessionService`, `GameWriters`, `LiveRegistry`, `Archive`. The play site
  makes no backups and uploads nothing: `BACKUP_MINUTES` defaults to 0 there, and a play server with
  a `GCS_BUCKET` or `BACKUP_MINUTES` above 0 refuses to start ("The play site makes no backups and
  uploads nothing: leave GCS_BUCKET empty and BACKUP_MINUTES at 0 for it."). Play data is not
  research data; the VM's nightly disk snapshot covers it.
- Recovery as today (`recoverInterrupted`), and then every play session still `waiting` (a crash
  between `startUnlinked` and the launch) ends with `endInQueue(id, 'released')`, since the play
  site has no queue to sweep it.
- The rooms: the game room as today (`ROOMS.game`, with its launcher, registry, endings and
  spectator gate) and the lobby room; no queue room. `registerRooms` is split so the play site
  defines the game room without the queue and hands the launcher and the registry to
  `PlayService`.
- `/api/play`, `play.html` for `/` and `/j/*code` (with the play file's name and the link preview
  tags in its head, section 1), the preview picture, and the log line "Play site:
  https://PLAY_DOMAIN/" in place of the study links.

With `SITE=research` the server is today's, with no play code on its paths: `config/play/` is
never read, `/api/play/*` is an unknown API path (today's `not_found`), `/j/*` is not a page, and
`/` serves today's `index.html` and landing.

**Errors.** The play site stops on an uncaught error as the research server does (SERVER.md);
Docker restarts it and recovery stops its running games as interrupted. Research, in its own
process, does not notice. To keep that rare, `LobbyRoom` wraps `onJoin`, `onLeave`, `onDrop` and
`onMessage` in the queue room's guard (log, never throw), and every `PlayService` timer catches and
logs its own errors.

**At shutdown** the play site stops taking new people (`play.stopAccepting()`): new games, lobbies
and joins get `play_closed` with `why: 'restarting'`; lobbies with no running game get `closed {
why: 'restarting' }` at once; lobbies whose game runs refuse Start (`start_refused` with
`restarting`). Running games drain (`DRAIN_SECONDS` 200 covers a 185-second game). Each lobby whose
game settles sends `result` to its members, then `closed { why: 'restarting' }`; `GET
/api/play/place` keeps answering with the result while HTTP is up, for a browser whose lobby
connection was down. Then Colyseus closes, then the writers, archive, checkpoint thread and
database close in today's order. A crash is recovered at the next start.

**The built-in study.** `playStudy(play)` (shared) makes a `Study` with `id: 'play'`, `title:
'Play site'`, `platform: { kind: 'play' }`, `conditions: { assign: 'fixed', list: <the rules'
conditions> }`, every optional step off, no consent, no pay, `device` and `audio` from the play
file. `Catalog.forPlay` builds a catalog with it and the rules' conditions only, so
`catalog.rules('play', conditionId)`, `versionHash('play')` and `syncCatalog` (the `studies` and
`conditions` rows the games refer to) work. The `play` platform adapter has no ids in a link
(`idSource: 'none'`), no code, no redirect and no words; study files cannot use it.

**Three new `SessionService` methods**, used only by the play site:

```ts
/** A session for one person in one game of a study whose people come with no link (play). At waiting, ready to seat. */
startUnlinked(studyId: string, conditionId: string, entry: { tab: string; device: DeviceInfo }): { sessionId: string; token: string };
/** This browser's token: the one it holds if it belongs to the session, else a new one. */
browserToken(sessionId: string, presented: string | null): string;
/** The session is now open in `tab`: a takeover row, and the takeover event for the rooms. */
moveTab(sessionId: string, tab: string): void;
```

`startUnlinked` inserts the session with `participant_id` equal to its own id (play has no
platform id), `platform_ids_json` `{}`, step `waiting`, the visitor's device, and the study
version. Seating (`seat`), the end (`gameEnded`), a stop (`interrupt`) and a launch that failed
(`endInQueue(id, 'released')`) are today's methods.

### PlayService (`apps/server/src/play/`)

Plain logic on the clock it is given (tested like `Queue`), with the play site's deps, the loaded
play file, the guards, the launcher, the game registry and the live registry.

- **Visitors**: `visit`, `place`, tab changes and takeovers (section 4), `play_visitors.seen_at`
  written at most every 10 minutes. A visitor is in at most one place: home, one lobby (solo or
  friends), and at most one running game. A solo game, a new lobby or a join leaves the visitor's
  current lobby (the pages offer only the join from there, with its undo line); while the
  visitor's game is running they answer `in_game`.
- **Lobbies** in memory: `{ id ('l-' and 12 hex digits), mode, code (friends), options, members
  (visitor, name, tab, link, away since, ready, joined at), creator, removed (visitors who may not
  join again), state ('open' | 'starting' | 'playing'), current game (game id, room id, players,
  starter's address), last result, made at, last game at }`. Codes map to lobbies in memory.
- **Starting a game** (solo at once; friends on the creator's `start`):
  1. The guards (section 7) and the state: an open lobby with no game, the creator asking, at
     least 2 people to seat or computer players for the empty places. A refusal tells the lobby
     why (`start_refused`), or answers the solo request with the error.
  2. The seats: the creator, then the members who are ready and present (connected, or away for
     15 seconds or less), in lobby order; the others stay in the lobby for the next game. With
     fill, each person keeps the seat of their lobby place, so their letter and colour stay as the
     lobby showed them, and every other seat up to `size` gets a computer player: the fill preset's
     kinds in order, first to the places after the members (as the lobby view shows them), then to
     the places of members left out. Without fill the people take seats 1, 2, 3..., the game has
     only their seats, and a person whose letter is not their lobby place's is told in `started`
     (`seatNote`: "You play as B this game."). Solo: the person on seat 1, the preset's kinds on 2
     to 4.
  3. For each person `startUnlinked('play', rules.condition, ...)`; a `GamePlan { studyId:
     'play', conditionId, people: [{ sessionId, seat }], bots: [{ seat, bot }] }` where each bot
     is its kind's `bot` plus `hungerBelow` under health rules; then `launcher.launch(plan)`,
     exactly as the queue launches a group. If the launch fails, each session ends with
     `endInQueue(id, 'released')`, the error is logged, and the lobby hears "The game could not
     start. Please try again."
  4. `play_games` and `play_seats` rows (section 6). The game's `players` list (seat, letter, the
     name as it is now, computer or not) is kept with the game. Then `started { game, token, rules,
     players }` to each seated member (solo: the HTTP answer), and every member's ready is cleared.
  5. It waits for the game's `settled` (the `GameRegistry`), then makes the result (`PlayResult`,
     below) from the `games` and `players` rows, the kinds in `play_seats` and the game's names,
     adds the game to `play_daily`, sends `result` to every member connected (friends) and sets the
     lobby back to `open`. A member's place is then the lobby (friends) or the result (solo).
- **Results from the database.** A visit with a game token whose session is done, and whose game
  PlayService no longer knows (a restart, a crash recovered as interrupted), gets a result built
  from `games`, `players`, `play_games` and `play_seats`: letters and kinds, no names. Solo: the
  result screen; friends: home, with the result shown under the landing's "the game is no longer
  open" line.
- **Games nobody plays.** Every 5 seconds PlayService reads each running game's seats
  (`RunningGame.activity()`: connected, the last key press the game took, out of health). An open
  connection alone is not playing, so a socket that never presses a key holds nothing: when no
  person of a play game has pressed a key for 60 seconds (counted from its start), it calls
  `registry.byRoomId(roomId).interrupt('room_closed', 'nobody was playing for a minute')` and sets
  `play_games.ended_early` to `abandoned`. A connected person who ran out of health counts as
  playing: they are watching, with nothing to press for. This uses an existing reason and changes
  nothing for anyone; the result says so. A game counts toward `limits.games` for its first 10
  seconds, and then while a person plays in it (connected, with a key press in the last minute, or
  out of health) and for 20 seconds after; `limits.allGames` counts every play game.
- **Leaving a game** (`POST /api/play/leave-game`, the HUD's "Leave the game"; the browser closes
  its game connection first). Solo: the game stops at once (`interrupt('room_closed', 'the player
  left')`, `ended_early` `left`) and the place is its result. Friends: the game is no longer the
  visitor's (no `in_game`), their place is the lobby, and their seat stays on the field until the
  end, as for anyone who closes the tab; the session ends by today's rule (`dropped` when away for
  more than 15 seconds at the end). When no seated person still holds the game (each left it, or
  left the lobby), it stops at once as a solo game does (`ended_early` `left`), so the lobby can
  start the next one. Whether anyone is connected does not matter, so a dropped connection never
  ends a game.
- **Removing a member** (`remove { seat }` from the creator, for a member not playing the running
  game): the member leaves the lobby; a connected one gets `closed { why: 'removed' }`; their place
  is home with `removed { why: 'by_creator' }`; their visitor id goes on the lobby's `removed` list,
  and their joins answer `removed` until the creator presses "Let them join again" (`allow { id
  }`) or the lobby closes. A new private window is a new visitor and can join again; that is the
  limit of what a code can promise.
- **Closing lobbies**: no game started for `lobbyIdleMinutes`; `lobbyHours` after it was made
  (after its running game ends); the last member gone; a restart (above); and 25 seconds after it
  was made when nobody has joined its lobby room (a lobby made over plain HTTP: it closes without
  a word, its maker's place is home, and it never counted toward the lobby limits). Each member
  connected gets `closed { why }`, and their place is home with the reason (the landing words). A
  member away for 2 minutes is removed, with `removed { why: 'away' }`. The code of a closed lobby
  that someone joined is not given out again for 24 hours (at most 200,000 codes are kept so, the
  oldest going first); a code only its maker saw goes back into use, which out of 2.6 billion codes
  is harmless. Lobbies made and closed are logged as one count a minute.

Lobby timing:

| what | value |
|---|---|
| a dropped lobby connection may reconnect (the SDK) | 20 s, then the browser joins again by itself |
| a member with no lobby connection, and not in the running game, keeps their place, shown "(away)" | 2 minutes, then they are removed (`removed { why: 'away' }`) |
| a member away longer than this at Start is not seated, and their ready is cleared | 15 s |
| the creator leaves or is removed for being away | the role passes to the member who has been in the lobby longest; "Kim now starts the games." |
| the lobby view to each member | on joining and on every change |
| `beat {}` to each member | every 2 s |
| the browser takes the lobby link as silent after (`Liveness`; a view or a beat counts; the waiting room's is 4 s, for a status every second) | 6 s |
| a play game in which no person has pressed a key (from its start) stops as abandoned after | 60 s |
| a new play game counts toward `limits.games` before anyone plays for | 10 s |
| a play game counts toward `limits.games` while a person plays (connected, a key press in the last minute, or out of health), and after for | 20 s |
| a lobby nobody has joined the lobby room of closes after | 25 s |
| a solo lobby with no game is forgotten after | 30 minutes |

Joining a friends lobby: refused when the code is malformed (`bad_code`), unknown or closed
(`no_lobby`), full (`lobby_full`: every place holds a person; computer places do not count), when
the visitor is in a running game (`in_game`), or was removed (`removed`). A name sent with the
join that fails the rule, or copies another member's (section 4), is left out (the browser checks
it first with the same rule and shows the words). A member who refreshes or reconnects keeps their place. A member who leaves and comes back
with the code joins again at the end of the list. Joining during a game is allowed: the newcomer
waits for the next game (if there is a place for them in it). The creator may change the options
between games; `size` cannot go below the members present.

### HTTP (`/api/play`)

Served by the play site under its own `/api` limiter (the play container's `API_RATE_PER_MINUTE`),
`no-store`, JSON bodies of at most 4 kB. Every request carries the tab header. `place`, `again`,
`leave` and `leave-game` need the bearer token; `visit` takes it if the browser has one; `solo`,
`lobbies` and `join` without one make the visitor only when they succeed and return its token; a
refused one answers without a token. An old tab gets `taken_over`, an unknown token `no_session`
(the browser then visits again).

| route | body | answer |
|---|---|---|
| `POST /api/play/visit` | `{ tab, device, takeOver? }`, the token if the browser has one, and `x-river-game-token` if it holds one | `VisitResponse`: the config, the place (`other_tab` when another tab of this visitor has an open lobby or game connection and `takeOver` is not set), `deviceProblems`, and `playClosed`: `paused` or `restarting` while new games, lobbies and joins get `play_closed`, else null |
| `GET /api/play/place` | | `PlayAnswer` (also the result of a game that ended during a drain, or one rebuilt from the database) |
| `POST /api/play/solo` | `{ preset, rules }` | `PlayAnswer` (at `game`); `play_busy`, `play_closed`, `in_game`, `play_device`; `invalid` for a group or rules the file does not have; `server` ("The game could not start. Please try again.") when the launch fails |
| `POST /api/play/again` | `{}` | `PlayAnswer` (solo: a new game with the same group and rules; friends: back to the lobby, marked ready) |
| `POST /api/play/lobbies` | `LobbyOptions` | `PlayAnswer` (at `lobby`); `play_busy`, `play_closed`, `in_game`, `play_device`; `invalid` for options the file does not offer |
| `POST /api/play/join` | `{ code, name? }` | `PlayAnswer` (at `lobby`); `bad_code`, `no_lobby`, `lobby_full`, `in_game`, `removed`, `too_many_requests`, `play_closed`, `play_device` |
| `POST /api/play/leave` | `{}` | `PlayAnswer` (at `home`): leaves the solo or friends lobby; in friends a seat in a running game stays until it ends, as in the studies; in solo a running game stops as with `leave-game` |
| `POST /api/play/leave-game` | `{}` | `PlayAnswer`: solo at `result`, friends at `lobby` |

On the play site, `static.ts` serves `play.html` for `/` and `/j/*code` (and `/play.html`), its
head filled in from the play file and `PUBLIC_URL` by `play-page.ts` at each request, and
`/play-preview.png`; `/s/*` finds no study there.

### The lobby room

`LobbyRoom` is the queue room's twin: the browser joins with `joinOrCreate(ROOMS.lobby, { token,
tab })` (the visitor token; `JoinOptionsSchema`), `onAuth` calls `play.forLobby(token, tab)` (the
visitor must be in a friends lobby, in this tab), and the lobby comes from the visitor, never
from anything the browser says. It hands each connection to `PlayService` as a `LobbyLink { tab,
send, close(notice?) }`, allows a reconnection for 20 s, checks the tab again on a reconnection,
closes a taken-over tab with `notice { kind: 'taken_over' }` and code 4000, and lets Colyseus
close a connection over 20 messages a second. Every hook runs in the queue room's guard. On each
attach (a join or a reconnection) the member gets the lobby view and, when seated in the running
game, `started` again. Each message is checked with its zod schema and a token bucket per
connection: `name` 1 a second (burst 3), `options` 2 a second, `ready` 2 a second, `start`,
`remove` and `allow` 1 a second; anything else, malformed or too fast, is dropped without closing
the connection. The browser keeps the lobby connection open during the game, so it hears `result`.

| browser to lobby | payload | who |
|---|---|---|
| `name` | `{ name: string }` (at most 64 characters before normalising) | any member |
| `ready` | `{ ready: boolean }` | any member but the creator |
| `options` | `LobbyOptions` | the creator, between games |
| `start` | `{}` | the creator |
| `remove` | `{ seat: number }` | the creator, for a member not playing the running game |
| `allow` | `{ id: string }` (from `LobbyView.removed`) | the creator |

| lobby to browser | payload | when |
|---|---|---|
| `lobby` | `LobbyView` | on joining, on any change |
| `beat` | `{}` | every 2 s |
| `started` | `{ game: GameTicket; token: string; rules: string; players: PlayGamePlayer[]; seatNote?: string }` | to each member seated in a new game, and again on attach while seated; `seatNote` when their letter is not their lobby place's |
| `start_refused` | `{ why: 'busy' \| 'closed' \| 'too_few' \| 'failed' \| 'restarting'; message: string }` | to everyone, after a Start that could not start |
| `result` | `{ result: PlayResult }` | to every member connected, when a game is over |
| `notice` | `{ kind: 'taken_over' }` | before the close, when another tab took over |
| `closed` | `{ why: 'idle' \| 'expired' \| 'empty' \| 'restarting' \| 'removed'; message: string }` | before the close, when the lobby closes or this member was removed |

### Protocol (`packages/shared/src/protocol/play.ts`)

```ts
// in protocol/rooms.ts, ROOMS gains one name:
export const ROOMS = { game: 'game', queue: 'queue', lobby: 'lobby' } as const;

export const PLAY_PATHS = { visit: '/api/play/visit', place: '/api/play/place', solo: '/api/play/solo', again: '/api/play/again',
  lobbies: '/api/play/lobbies', join: '/api/play/join', leave: '/api/play/leave', leaveGame: '/api/play/leave-game' } as const;
export const GAME_TOKEN_HEADER = 'x-river-game-token';

interface VisitRequest { tab: string; device: DeviceInfo; takeOver?: boolean }
interface VisitResponse { token: string | null; config: PublicPlayConfig; place: PlayPlace; deviceProblems: DeviceProblem[]; playClosed: PausedWhy | null }
/** The answer to every action: the visitor token (as presented, or new on a first action that succeeded) and where the visitor is now. */
interface PlayAnswer { token: string; place: PlayPlace }

type LobbyClosedWhy = 'idle' | 'expired' | 'empty' | 'restarting';
type RemovedWhy = 'away' | 'by_creator';
type PlayPlace =
  | { at: 'home'; left?: { code: string }; closed?: { code: string; why: LobbyClosedWhy }; removed?: { code: string; why: RemovedWhy };
      lastResult?: PlayResult }                                         // a friends game rebuilt from the database
  | { at: 'other_tab'; has: 'lobby' | 'game' }                         // another tab has the visitor's lobby or game open
  | { at: 'lobby'; code: string }                                       // join ROOMS.lobby with the visitor token
  | { at: 'game'; game: GameTicket; token: string; rules: string; mode: 'solo' | 'friends'; players: PlayGamePlayer[]; seatNote?: string }
  | { at: 'result'; result: PlayResult; again: { preset: string; rules: string } };   // solo only

/** A seat of a running game, as it was at Start. Which kind a computer player is, is told only in the result. */
interface PlayGamePlayer { seat: number; letter: string; name: string | null; computer: boolean }

interface LobbyOptions { size: number; rules: string; fill: string | null }   // fill: a preset id of friends.fill, or null

interface LobbyView {
  code: string; options: LobbyOptions; state: 'open' | 'starting' | 'playing';
  places: LobbyPlace[];          // one per seat of the next game, in seat order (the running game's are in `players`)
  you: number;                   // the seat this member would take
  creator: number;               // the seat of the member who starts the games
  canStart: boolean; startNote: string | null;
  last: PlayResult | null;
  leftOther?: { code: string };  // the lobby this visitor left to join this one, while it is open with room
  removed?: { id: string; label: string }[];   // the creator only: who may not join again ("Sam", "Player C")
}
type LobbyPlace =
  | { seat: number; letter: string; kind: 'person'; name: string | null; away: boolean; ready: boolean }
  | { seat: number; letter: string; kind: 'computer'; label: string }
  | { seat: number; letter: string; kind: 'empty' };

interface PlayResult {
  gameId: string; mode: 'solo' | 'friends'; rules: string;
  endReason: 'time' | 'all_out' | 'interrupted' | 'abandoned' | 'left'; secondsPlayed: number;
  you: number | null;            // the seat of the browser it is sent to
  players: { seat: number; letter: string; name: string | null; computer: { label: string; about: string } | null;
             eaten: number; cleaned: number; score: number; outAt: number | null }[];
  totals: { eaten: number; cleaned: number };
  growthStoppedSeconds?: number | null;   // about how long the oranges could not grow (null once pruned)
}

interface PublicPlayConfig {
  name: string;                                                     // play.yaml name: the heading of the first page and every tab's title
  credit: { text: string; link: { text: string; url: string } | null } | null;   // link.text is a part of text
  notice: { title: string; body: string[]; link: { text: string; url: string } | null };   // {keepDays} filled in
  rules: { id: string; label: string; description: string; seats: number; minutes: number;
           condition: { settings: Settings; map: MapDef };     // browserSettings
           practice: { durationSeconds: number; settings: Settings; seats: SeatSpec[] } }[];
  instructions: { pages: PageId[]; overrides: Partial<Record<PageId, PageOverride>> };   // the browser builds the pages per mode (section 2)
  presets: { id: string; label: string; description: string }[];   // which kinds are in them is told after the game
  friends: { sizes: number[]; fill: { id: string; label: string; description: string }[] };
  device: { desktopOnly: true; minWidth: number };
  audio: { enabled: boolean };
}
```

Zod schemas for everything a browser sends (`VisitRequestSchema`, `SoloRequestSchema`,
`LobbyOptionsSchema`, `JoinRequestSchema`, `LOBBY_CLIENT_SCHEMAS`, `parseLobbyMessage`). New error
codes in `apiError` with their status and words: `play_closed` 503 (with today's `why:
PausedWhy`), `play_busy` 503 (with `busy: 'site' | 'address' | 'lobbies'` and `Retry-After: 60`;
`busy`, not `why`, because the research client reads `why` as `PausedWhy`),
`no_lobby` 404, `lobby_full` 409, `bad_code` 422, `in_game` 409,
`removed` 403, `play_device` 409 (a device that cannot play). Also in shared: `normalizeCode`
(which also takes a whole invite link), `formatCode` ("K7RW 3F9M"), `spellCode` ("K 7 R W 3 F 9
M"), `CODE_ALPHABET`, `normalizeName` with its problem, `playStudy`, `publicPlayConfig`,
`practiceRules`, `playInstructionOptions(mode, options)`.

### As built

Where the code differs from the text above, or settles what it left open:

- **`busy`** carries the reason of `play_busy` (above), and every `play_busy` has `Retry-After: 60`.
- **A visit with an unknown token** answers `token: null` and `home`, so the browser forgets it;
  the other routes answer `no_session` ("This page lost track of your game. Please reload the
  page."). `taken_over` says "The game is open in another tab or window. Please go on there."
- **The device** a visit sends is kept in memory for its tab (at most 20,000 tabs), since a visit
  makes no visitor: the tab's first action is refused as `play_device` from a phone or tablet, and
  its session's device row is that device.
- **Start's address**: a friends' Start comes over the lobby connection, so it is counted against
  the address that made the lobby (`limits.perAddress.games` and `startsPerHour`).
- **The wrong-code lockout** lasts a minute from the wrong code that took the count over 100 in a
  minute (each later one extends it), and refuses only addresses and visitors with 3 or more wrong
  codes in the last 10 minutes, so a friend who mistyped once still gets in.
- **How long the oranges could not grow** (`PlayResult.growthStoppedSeconds`) is the number of
  orange spawns the growth rule skipped (`spawn_skipped` with `growth_rule` in the game's events)
  times the middle of the spawn interval, at most the seconds played; null once the game's full
  record is pruned. `GameSummary` and research data do not change.
- **The research host** answers 404 for `/play.html` and `/play-preview.png` (however they are
  spelt), so its hostname never shows the play pages.
- **Lobby views**: the creator is always seat 1 (`creator: 1`), shown `ready: true`; the members
  follow in the order they joined. A computer place of a surprise group is labelled "Picked at
  random". `startNote` names members by name or "Player C".
- **Words from the server** are in `@river/shared` (`play/words.ts`): `START_REFUSED_WORDS` (and
  `START_REFUSED_ADDRESS`), `BUSY_WORDS`, `PLAY_CLOSED_WORDS`, `TOO_MANY_TRIES`,
  `lobbyClosedMessage`, `removedMessage`, `leftMessage`, `goneMessage`, `NAME_PROBLEM`; a lobby is
  a "group" in all of them (`removedMessage('by_creator')` is also what a removed member's
  connection is told). `ERROR_MESSAGES.play_device` names no site ("This game needs a keyboard.").
  The browser
  builds the pages for a way of playing with `playPages(condition, config.instructions, mode, {
  size, fill })`.
- **The docs test** for the play file's blocks (this page's and `docs/CONFIG.md`'s) is in
  `packages/shared/test/play.test.ts`; `scripts/test/docs.test.mjs` reads only `config/conditions`,
  `maps` and `studies` blocks.

## 6. Data

Play games are saved and replayable like research games, in the play site's database, which has
every research table (the same migrations) and the play tables below. Nothing personal is kept: no
names, no addresses (the limits count addresses in memory only and the play code never logs one),
no platform ids; the session's device row is the studies' (window size, phone or not, pointer).

| table (migrations 300 to 399, `src/db/migrations/play.ts`, applied only by the play site) | columns |
|---|---|
| `play_visitors` | `id` (`v-` and 16 hex digits), `token_hash` (unique), `created_at`, `seen_at` |
| `play_games` | `game_id` (references `games`), `mode` (`solo`, `friends`), `rules`, `preset` (solo), `fill` (friends), `lobby_id` (the lobby's random id, never its code, so games of one lobby can be grouped), `people`, `computers`, `ended_early` (`abandoned`, `left` or null), `pruned_at` |
| `play_seats` | `game_id`, `seat`, `visitor_id` (a person; null once the visitor row is gone), `kind` (a computer player's kind id); primary key `game_id, seat` |
| `play_daily` | `day` (UTC date), `games`, `solo`, `friends`, `people`, `computers`, `abandoned`, `left`: kept for good, so counts outlive pruning |

The `games`, `players` (with each computer player's full `bot_json`), `sessions`, `events`,
`positions`, `connections`, `archives` rows are today's, under study `play`; games are numbered
`play-0001`, and bundles go to `DATA_DIR/archive/` in the play volume. `play_games` and
`play_seats` are written right after the launch, outside `Match.start`'s transaction (which stays
as it is); a crash between the two leaves a game without them, which the admin pages show as "mode
unknown".

**How long.** Every hour (and at start) the play site prunes the full record of each play game that
ended more than `data.keepDays` days ago, and of the oldest games beyond the newest
`data.keepGames`: its `events`, `positions` and `connections` rows, its sessions' `steps` and
`session_tokens`, its bundle folder and `archives` row; then it sets `play_games.pruned_at`. Rows
are deleted in batches of at most 2,000, each batch its own transaction, at most 10 batches a
second, so the game loop waits only a few milliseconds at a time (`apps/server/test/play/prune.test.ts`
checks the batch size; nothing measures a batch's time). The `games`, `players`, `sessions`, `play_games` and `play_seats` rows stay, about 3 to 4
kB a game (the `games` row alone holds about 1.5 kB of settings and map), so ids never repeat (game
ids count the study's games) and the counts stay right. At a steady 1,000 games a day the kept rows
grow by about 1.3 GB a year; the admin page shows the database's size, and the free-disk guard
stops new games long before the disk fills. If it ever grows too large, export the play data and
give the play site a fresh volume. At about 1.2 MB a game (database and bundle), 3,000 full games
take about 3.6 GB. SQLite reuses the freed pages, so the file stays near its largest size rather
than shrinking. Visitors not seen for `keepDays` are deleted and their `play_seats.visitor_id` set
to null. The replay checker skips pruned games with a `note:`. A game with no `play_games` row
("mode unknown") keeps its full record: the replay checker and the archive know a pruned game only
by `play_games.pruned_at`.

**Out of research by construction.** The play rows are in the play site's database, in its own
volume, written by its own process. Research exports, counts, the balanced assignment, the waiting
room, backups and uploads are the research server's and never see them, and the research database
gets no play table and no play condition. Play data is exported on its own: the play site's admin
"Download" for study `play`, or the CLI in the play container (`npm run export -- --data <play
DATA_DIR> --study play --out <folder>`), which writes the usual files for study `play` plus
`play_games.csv` and `play_seats.csv` (only when those tables exist, so a research export is
unchanged; visitor ids are random and only tie together the games of one browser). It has no
`private/` folder, since study `play` has no platform ids and pays nobody; the CLI's closing lines
about platform ids and bonus files are left out for it. The export runs in the
play process, so on a big database it can slow play games while it runs, never research; for a big
one, use the CLI on a copy of the database. `npm run replay -w @river/server -- --data <play
DATA_DIR>` checks play games.

**The admin pages.** The play site has today's admin pages at `https://PLAY_DOMAIN/admin`, with its
own admin token (`PLAY_ADMIN_TOKEN` in `deploy/.env`), so a leaked token opens one site only. They
show study `play` like any study: its overview card (without the study link and platform lines,
which `play` does not have), games, sessions, the live view with the spectator view (letters
only), and Download. **Pause play** and **Resume play** are the study card's Pause and Resume: new
games, lobbies and joins get `play_closed`, running games finish. The overview gains one card,
"Play site" (`AdminOverview.play`, null on the research site), from `GET /api/admin/play`: running
games against `limits.games` and `limits.allGames`, lobbies open, the guard that refuses new games
now (if any) with the loop delay and free disk, games refused as busy today by reason, games today
and in the last 7 and 30 days by mode, rules and preset, abandoned and left games (`play_daily`,
`play_games`), visitors with a game today, and the data kept (days, games with their full record,
games kept as rows only, the database and bundle sizes, the oldest game). No admin page shows a
name or an open lobby's code. The research admin pages do not change.

## 7. Public safety and capacity

| risk | what holds it |
|---|---|
| play taking research's CPU | the play container may use at most half a vCPU (`cpus: 0.5`) and has a quarter of research's CPU weight (`cpu_shares: 256`), so when both are busy research gets the CPU first. Inside play: `limits.games` (10) games with a person in them, `limits.allGames` (15) in all, and no new play game while the play site's event-loop delay p99 over the last 10 s (`monitorEventLoopDelay`) is above `loopDelayMs`, which happens when the VM is busy too. Running play games always finish |
| play taking research's memory | its own container limit (768 MB, heap 576 MB); past it Docker restarts the play site alone |
| a play crash, deploy or broken play file | stops or restarts only the play container; the research server never reads play files or the play database |
| play filling the disk | the full records are pruned by `keepDays` and `keepGames`; no new play game while free disk space is under `limits.minFreeMegabytes` (5000, which leaves research its backups' 2.5 times the database for a research database up to about 2 GB); the play site makes no backups |
| play slowing research writes | another process, file, WAL and checkpoint thread: a lock or a long commit in one never holds the other |
| games nobody plays | a play game in which no person has pressed a key for 60 s stops as abandoned, so an idle socket holds a game for a minute at most; a game counts toward `limits.games` for its first 10 s and while a person plays in it (and 20 s after), so idle sockets from a few addresses cannot fill it, and `allGames` bounds the rest |
| one address using it all | per address (`addressKey`, IPv6 by /64; generous, since a class or a lab shares one): 3 play games running (counted by the address that started each), 8 lobbies open and 20 made an hour, 60 games started an hour, 10 wrong codes and 200 refused code tries in 10 minutes (IPv6 wrong codes also counted by /56; joins that work never count), 100 new visitors an hour. A refused start says "Many games are running from your network", not "Too many tries". A visitor is in one place at a time |
| guessing codes | 8 characters from 15 (2 to 9, F K M R T W Y), so about 2.6 billion codes, drawn with `crypto.randomInt`, unique among open lobbies and, once someone joined one, not given out again for 24 hours (at most 200,000 kept). Besides each address's limit: when more than 100 wrong codes a minute come from all addresses together, then for the rest of that minute joins by code from every address and visitor with 3 or more wrong codes in the last 10 minutes are refused without looking at the code (one warning logged). Joins from everyone else are checked as usual, so friends with the right code, and a friend who mistyped once, still get in. With 500 lobbies open, a guess finds one with a chance of about 1 in 5 million; a hit only lets a stranger into a lobby where everyone sees them, and the creator can remove them |
| codes living on | a code works only while its lobby is open: 30 minutes without a game, 3 hours at most, or until everyone leaves |
| link scanners | an invite link opens the join page, which joins nothing until Join is pressed |
| big or many messages | the play site's own HTTP gate (8 kB matchmaking bodies, its own per-address count); 4 kB bodies on `/api/play`; zod schemas; names at most 64 characters in and 16 out; per-connection token buckets in the lobby; Colyseus's 20 messages a second; the game room's existing limits |
| too many lobbies | `limits.lobbies` (500) open at once, counting only lobbies someone has joined the lobby room of; one made over plain HTTP closes after 25 s and holds nothing, and `perAddress.lobbiesPerHour` bounds making them; a new one past the limit gets `play_busy` with `busy: 'lobbies'` |
| lobby churn | making and leaving lobbies over and over: only codes someone joined are retired (at most 200,000), and the log gets one count a minute, so memory and the log stay small |
| what the posted hostname tells | `/api/health` answers only `{ ok, accepting }` without the admin token; the code version and the disk are for the admin token (both sites) |
| the spectator lockout | the spectator gate counts wrong admin tokens for the whole process (5 a minute), and any visitor knows a room id, so anyone can keep the live view of the play admin pages locked a minute at a time. Accepted for now: the play admin's other pages work, research is another process, and the fix (short spectator tickets from the admin API) is larger (open question 14) |
| busy screen | calm words and Try again; no automatic start (a game must not begin in an unattended tab); a practice round meanwhile |
| owner wants everything for research | Pause play in the play site's admin pages, one press, no restart. With the CPU cap it is a choice for big sessions, not a must (`docs/STUDY-DAY.md`) |
| strangers in research games | the posted link names only `PLAY_DOMAIN`. The research hostname is not posted, but it is no secret (certificate logs list every hostname with a certificate, and the public repo shows the link formats), so `DEPLOY.md` says to keep only the studies in use in the server's `config/studies/`, keep `local-test` paused outside testing, and keep real study files (completion codes, credit links) out of the public repo. Checking Prolific's `STUDY_ID` against the real study is a research change (open question 2) |

Measure `loopDelayMs` and the CPU cap with the load test (section 9) and on the VM; 40 ms and half
a vCPU are guesses.

## 8. The notice

Short, neutral and editable in `config/play/play.yaml` (`notice`), shown on the landing page under
the buttons, in quiet text, with an optional link: "About this project"
(https://miandari.dev/#clean-up-game) as shipped. The default text in section 3 is a draft: it
says what is recorded, that the browser keeps a random id, that names are not saved, for how long
games are kept (`{keepDays}`), and that they are not used for research (open question 3). The owner
decides the final words, and should check with their institution whether anything more is needed
before posting the link. The notice is part of `PublicPlayConfig`, so changing it needs a restart
of the play site and no code.

## 9. Parts, changes and tests

Engine: one opt-in option, `params.wait` (main choice 5). The order: shared first (its types are the contract), then server and client
side by side, then the end-to-end suites and the deploy files. Research behaviour must not change:
every existing test and suite passes unchanged, and the research screens' a11y screenshots are the
same.

**Shared** (`packages/shared`): `src/play/` (the play file schema and checks, `playStudy`,
`publicPlayConfig`, `playInstructionOptions`, codes, names), `src/protocol/play.ts`, the `play`
platform adapter (`idSource: 'none'`), `ROOMS.lobby`, the new error codes, `InstructionOptions.computers`,
`practiceRules({ durationSeconds, bots }, settings)` taken out of `practiceSettings` (which then
calls it, with the same result), `loadPlay(configDir)` in `node.ts` (reads `config/play/`), the play
files in `validateAll` by site (its line in the report), the reserved study id. Tests: every field
and default of the play file, each refusal and warning above in plain words, the shipped files pass
with no warnings; `publicPlayConfig` holds no kinds, seeds, bot seats or condition names; codes
(only the 15 symbols, length 8, normalising, whole invite links, formatting, spelling, refusing
look-alikes such as O, 0, 1, I, S) and names (scripts, marks up to 2 after a letter and no more,
Hangul fillers, a name of marks only, emoji, control and direction characters refused, 16 grapheme
clusters after normalising); every message schema refuses extra fields and wrong types;
`practiceRules` gives today's practice settings for every shipped study; the play pages for every
mode (solo never says "join" or "2 to 4"; friends with and without fill as in section 2) have no
forbidden words; every shipped study's pages are the same as before `computers` was added.

**Server** (`apps/server`): `SITE` in `env.ts` (with the bucket and backup refusals), `src/play/`
(`PlayService`, `LobbyRoom`, the routes, the guards, pruning, the site facts), the three
`SessionService` methods, `Catalog.forPlay`, the `play` migration owner and `PLAY_MIGRATIONS`
applied only by the play site, the two database checks, `registerRooms` split so the game room can
be defined without the queue, recovery's release of waiting play sessions, the play site in
`server.ts` (start, recovery, drain, close, the log line), `/api/play` in `app.ts` and `play.html`
for `/` and `/j/*code` in `static.ts` (play site only), `AdminOverview.play` and `GET /api/admin/play`,
the export's two play files when their tables exist, the replay checker's skip of pruned games, the
validate CLI line. Tests (with real SDK clients as in `test/rooms/`, a clock where a limit must
hold):

- a solo game to its end: sessions `done` with `completed`, the game in the play database (study
  `play`, three computer players with their `bot_json`, `play_games`, `play_seats`), the result
  with each kind's label, the replay check passes;
- friends: create, join by code from a second client (with a name, and with a bad name left out),
  names, options, ready and not ready, Start seating only the ready members, with and without
  fill, a smaller game, the result to both, play again together, a third client joining during the
  game and seated in the next, remove (closed, `removed` on a new join) and let join again;
- refresh (a new connection with the same tokens) in the lobby and in the game, with the game's
  `players` and names in the place; a member whose lobby socket is down across Start gets
  `started` when it comes back and reaches the seat; a dropped connection coming back;
- a new tab: takes over by itself when the old tab has no connection; with one, `other_tab` until
  `takeOver`, then the old connections get the notice;
- the creator leaving and being away (the role passes); a member away for 2 minutes removed with
  `away`; the last member leaving (closed); idle and expired lobbies; full, unknown, closed,
  malformed and removed codes; the wrong-code lockout (101 wrong codes from many addresses in a
  minute, then a right code from a clean address joins, and a guessing address is refused whatever
  it sends); a refused join makes no visitor; each per-address limit with its words; each guard
  (games counting only games with a person, all games, loop delay faked, disk faked, paused,
  draining) with its words;
- games nobody plays: no key press for 60 s stops the game as abandoned, with the result saying
  so, also with a connection open; a person back after 50 s who plays keeps it running, and so
  does a connected person out of health; a game counts toward `limits.games` for its first 10 s
  and 20 s after the last person playing went; leave-game in solo stops the game at once (`left`);
  in friends it frees the visitor while the seat runs on to the end, and stops the game when no
  seated person holds it;
- a restart with lobbies open and a friends game running: lobbies without a game closed at once,
  Start refused in the other, both members get the result, then `closed` with `restarting`; `place`
  answers with the result during the drain; a SIGKILL mid play game: recovered as interrupted,
  waiting play sessions released, the result rebuilt from the database without names;
- pruning by days and by `keepGames` (rows gone, ids not reused, counts kept, visitors removed), in
  batches of at most 2,000 rows;
- isolation: a research server (`SITE=research`) starts with `config/play/` present, also with a
  broken play file, has no play table and no play condition row, answers `not_found` on
  `/api/play` and serves today's `index.html` on `/`; a play server refuses a `GCS_BUCKET` and
  `BACKUP_MINUTES` above 0; each server refuses the other's database; a play server starts with no
  study files;
- a throwing `PlayService` timer and a throwing lobby hook are logged and the play site stays up.

**Client** (`apps/client`): `play.html` and `src/play/` as the second entry of the build (`PlayApp`
with its own two routes, `/` and `/j/:code`, a `PlayController` that holds the visitor token and
the place as `SessionController` holds the session, `net/lobby.ts` like `net/queue.ts` with
`Liveness`, the screens of section 1, the pages built per mode with `buildInstructions`);
`GameScreenProps.config` and
`PracticeScreenProps.config` narrowed to the fields they read (`Pick<PublicStudyConfig, 'condition'
| 'audio'>`, plus `'practice'`), and three optional `GameScreen` props: `continueLabel`, `names`
(from the game's `players`, shown in `<bdi>` in the HUD's list and the result card) and `leave`
(the HUD's "Leave the game"); the play site's own optional props, which the studies never set:
`growthNote` (`GameScreen`, `PracticeScreen`), `playLabels` (`GameScreen`, `PracticeScreen`,
`Demo`, `OrchardPicture`, and `InstructionPages` for its demos) and `OrchardPicture`'s `labels`;
`InstructionsScreen`'s pages and demos taken out into an `InstructionPages` component that both
use; the admin's "Play site" card. Tests: the controller's
place changes for every answer and error; each screen's words, focus and live-region lines; code
entry (codes and whole links); the join page sends nothing until Join; the lobby view (letters,
colours, fill, away, ready, creator, Remove and its undo); no field value replaced by the server
while it has focus or unsaved text; the result entries (points and health, interrupted, abandoned,
left); returning players skip the pages; no play code is in `index.html`'s chunks, and the research
entry's first chunk is the same size as before (FIELD.md's table gets a row).

**End to end** (`tests/e2e`, ports of their own as each suite has; the play suites run a
`SITE=play` server with a test `config/play/`): the play suite, `tests/e2e/play`: `solo.spec.ts`
(a whole game against each group to the reveal, the first-time pages and Skip the rest, practice,
the choice on Ready itself: two radio groups, one description each that changes in its place,
Start whole in a 1280 by 720 window, the choice kept on a refresh; health rules, play again, Try
other computer players, leaving a game, a refresh and a second tab), `friends.spec.ts` (three
browsers: Make the group, copy the link, the join page by link and a join by code into "Group
code", names, ready, start, the game with names in the HUD, a refresh mid-game keeping the names,
result, play again together; a refresh and a new tab in the lobby and in a game; the creator
leaving; joining during a game; wrong, unknown, full, removed and closed codes), `limits.spec.ts`
(the busy screens, too many groups, play paused), `restart.spec.ts`, `isolation.spec.ts` (a
research server beside it) and `site.spec.ts` (the shipped play file's name, credit and its link,
the notice's link and 8 oranges at the start; `play.html`'s preview tags, whole addresses, the
picture there and noindex kept, and none of them on the research page; the growth cue in a game
with Only eaters, said once in the polite live region, still with reduced motion, and never in a
study). a11y: each play screen state (landing with each line and the credit, phone, narrow, a page
with a demo, Ready with its choice of computer players and rules and Start in a 1280 by 720
window, the game with the growth cue (said once), the solo result with points, with health and
left, create, the join page (also from someone in another group), the lobby as creator, member,
ready, full, playing and refused, the friends result, each join problem, busy for the site and for
an address, closed, restarting, other tab, and the lobby with the longest names in several scripts
at 900 px and 200% zoom) at the four sizes, light and dark, keyboard only, reduced motion; its word
rules let only the credit line say "cooperation". browsers: the solo flow (Ready's choice, Start in
a 1280 by 720 window) and a game with friends in Chromium, Firefox and WebKit. load: `npm run load -- --play <n>` starts a play site beside the research
server and runs n solo play games through `/api/play` while the research rooms run; the research
targets must hold with play at its cap, and the report gives the play site's event-loop delay (to
set `loopDelayMs`); it does not measure pruning, which a short run never reaches. smoke: a new flag, `--play-site` (`--play` keeps
its meaning): `npm run smoke -- --url https://PLAY_DOMAIN --play-site` checks health, the landing,
`POST /api/play/visit` (which gives the name the landing's title must have), the link preview tags
(whole addresses on `PLAY_DOMAIN`, and the picture they name), the headers (the
Content-Security-Policy names `PLAY_DOMAIN`), assets, the certificate and the WebSocket, and with the admin token the Play site card's facts; with
`--play-site --solo` also one scripted solo game, saved in the play database. The docs test learns
`# config/play/play.yaml` and `# config/play/conditions/<id>.yaml` blocks.

**Config, docs, deploy**: `config/play/play.yaml` and the two condition files; `deploy/compose.yaml`
gets a `play` service (the same image, `SITE=play`, `PUBLIC_URL` `https://${PLAY_DOMAIN}`,
`ADMIN_TOKEN` from `PLAY_ADMIN_TOKEN`, `DRAIN_SECONDS` 200, `stop_grace_period` 260 s, `cpus: 0.5`,
`cpu_shares: 256`, `mem_limit` 768m with a 576 MB heap, the volume `play_data`, `config/`
read-only), started only when the play site is wanted (a compose profile); `deploy/Caddyfile` gets a
site block for `PLAY_DOMAIN` to `play:2567` with the same limits and headers; `.env.example` gets
`PLAY_DOMAIN` and `PLAY_ADMIN_TOKEN`. Without them, compose and Caddy run as today. Docs:
`docs/CONFIG.md` (the play folder), `SERVER.md` (`SITE`), `ROOMS.md` (the lobby room, and that play
stops a game nobody plays), `DATA.md` (play data), `TESTING.md` (the play suites, `--play-site`),
`DEPLOY.md` (the DNS record for `PLAY_DOMAIN`, starting the play service, the link to post, the disk
and the cap, checking with `--play-site`, keeping only the studies in use and real study files out
of the public repo), `STUDY-DAY.md` (pausing play is optional; do not download play data during a
session), and `README.md`.

## 10. Not in this version

Playing with strangers (a play queue: the research queue in the play site would fit), accounts,
chat, a lobby that outlives a restart, leaderboards, playing on a phone (touch controls), LLM
computer players, health or punishment variants beyond the two rules, making your own group seat
by seat, and a page for search engines (link previews are in, section 1; the page stays
`noindex`).

## Open questions

Each with the default the builders use until the owner decides.

1. **One process or a second container?** Default: a second container on the same VM (this
   page). The alternative is a second world inside the research server: its own folder with every
   path in its env derived from it (`dbFile` too, or the play download reads research data), its
   own services and game room name, a startup that keeps play failures from stopping research,
   guards with a breaker, routing by hostname for the CSP and the matchmaker's origin, its own
   matchmaking bucket, and one admin page with both. It is more work, and a play crash then stops
   research games.
2. **Which address is posted?** Default: `PLAY_DOMAIN`, a hostname of its own (such as
   `play.<your domain>`), never the research one. Should Prolific links be refused when their
   `STUDY_ID` is not the study's (`platform.studyId`)? A research change; default: not done here.
3. **Is play data research data?** Default: no. The notice says "They are not used for research.",
   games keep their full record 30 days and bundles are kept to check the site. To analyse it, ask
   your ethics board first (public, anonymous, possibly minors), then change the notice.
4. **Players who know the game.** Default: nothing changes in the studies. Worth adding "Have you
   played Clean Up or the orchard game before?" to future studies, and not posting the link where
   you recruit.
5. **Phones.** Default: the keyboard page with the landing's first two sentences, the credit, the
   notice and a way to send the link on. Touch controls could come next.
6. **Remove a member.** Default: in this version, creator only, with "Let them join again" as the
   undo.
7. **Capacity.** Default: 10 games with people, 15 in all, 3 per address, abandoned games stop
   after a minute. A class of 30 on one network can then play 3 friends games at once (12 people).
   Measure on the VM before raising; set a Google Cloud budget alert.
8. **Research first, by itself?** Default: the play container's CPU cap and weight and its own
   loop-delay guard; no rule across the two processes, since the play site cannot see research
   games. Pause play stays a one-press choice.
9. **How friends start.** Default: ready toggles. The other choice is a 10-second countdown in
   the lobby that the creator can stop.
10. **The first solo game.** Decided: landing, the pages once with Skip the rest, then Ready with
    the first group and Points, where the groups and the rules are chosen (there is no Choose
    screen any more).
11. **Search engines and link previews.** Decided for previews: a description and a preview
    picture (section 1). The pages stay `noindex`; whether `/` may be indexed is still open.
12. **Deploys close lobbies.** Default: accepted. Deploy the play site at quiet hours; a lobby with
    a game gets its result first, and the others see the "may have been updated" line.
13. **Making your own group seat by seat.** Default: not in this version; the presets with Mixed
    and Surprise me cover the kinds.
14. **The spectator lockout.** Default: accepted (section 7). The other choice: the play admin's
    live view joins with a short-lived ticket from the admin API, checked in the game room.
15. **Names that copy.** Default: refused (section 4): another member's name, "Player" and a
    letter, and the word computer. The other choice is to allow them, as before.
16. **Who counts as playing.** Default: a key press in the last minute, or out of health while
    connected (watching). A person who stands still for a whole minute without pressing a key
    loses the game as abandoned.
17. **An emptier first minute.** Decided: the play conditions start with 8 oranges
    (`oranges.initial`, section 2). `hud.cleaned: all`, which would show who takes out trash during
    the game, is not changed.
