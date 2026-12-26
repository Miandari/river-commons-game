# The rooms (`apps/server/src/rooms`)

The queue and game rooms of `@river/server` (SPEC 9 and 10). They run on the Colyseus 0.18 server that `server.ts` sets up (`docs/SERVER.md`). Game state travels as plain JSON messages built from the engine's views (`room.send` and `onMessage`), never as Colyseus Schema state, so each browser gets exactly what its seat may see. The message types and their zod schemas are in `packages/shared/src/protocol/rooms.ts`.

| file | what |
|---|---|
| `index.ts` | `registerRooms(gameServer, deps)`: defines `ROOMS.queue` and `ROOMS.game`, starts the queues, returns `{ drain(seconds) }`. `defineGameRoom(gameServer, deps)` defines the game room alone, with its launcher and registry; the play site uses it with its lobby room instead of the queue (below) |
| `queue/queue.ts` | `Queue`: one study and condition's queue, as plain logic on the time it is given |
| `queue/service.ts` | `QueueService`: every queue in the process, kept in step with the sessions at the waiting step |
| `queue/room.ts` | `QueueRoom`: the waiting browsers' connections |
| `plan.ts` | who plays which seat in a new game |
| `game/launcher.ts` | makes a game room for a group, through a one-time key |
| `game/match.ts` | `Match`: one running game (engine state, seats, inputs, the end) |
| `game/room.ts` | `GameRoom`: the Colyseus side of a match |
| `game/loop.ts` | `FixedLoop`: the 30 Hz loop that never drifts |
| `game/registry.ts` | the running games, for drain and tab takeovers |
| `limits.ts` | `TokenBucket`, for rate limits |

Tests are in `apps/server/test/rooms/`: `queue.test.ts` and `loop.test.ts` on a clock the test moves, the others with the whole server and real `@colyseus/sdk` clients (through `@colyseus/testing`).

## The queue

### Joining

The browser calls `joinOrCreate(ROOMS.queue, { token, tab })` (`JoinOptions`). `onAuth` checks the options with `JoinOptionsSchema` and calls `sessions.forQueue(token, tab)`, which refuses a session that is not at the waiting step, an old tab, or an unknown token. A refused join (in either room) rejects in the browser with code 525 (`AUTH_FAILED`) and the plain message of the session error (for example "The study is now open in another tab or window. Please go on there."); `GET /api/session` then says where the session is. It is thrown as a Colyseus `ServerError`, so the server logs it as one warning line outside production and not at all in production. The queue is chosen from the session's study and condition, never from anything else the browser says. Every queue room instance hands its connections to the one `QueueService`, so it does not matter which instance a browser lands in.

### Members and their order

A queue has one member per session at the waiting step of its study and condition. The order is the session's arrival time (`queue_arrived_at`, set once when the session first reaches waiting), so a refresh, a new tab or a restart keeps the place in line, and `waitedSeconds` counts from the first arrival.

A member is in one of four states:

| state | meaning | shown as |
|---|---|---|
| `waiting` | can be picked for a group (when its browser is connected) | `waiting` |
| `checking` | in a ready check | `checking` |
| `away` | missed a ready check: "Are you still there?" | `away` |
| `launching` | confirmed; its game room is being made | `checking` |

A member whose browser is closed keeps its place and its wait clock, but is never picked for a group. `QueueService` checks the queues against the database once a second: every session at the waiting step is in its queue (also one that reached the step over HTTP and never connected, or one left by a previous run), and a session that moved on elsewhere leaves it (its browser, if connected, gets `seated` or `released`).

### Groups and ready checks

Four times a second each queue moves on, in this order:

1. **Wait limits.** A member past `waiting.maxWaitSeconds` who is `away`, or whose browser has been closed for more than 15 seconds (`ABSENT_GRACE_MS`, so that a refresh at the wrong moment does not end the session), is released: the session ends with outcome `no_group` (reason `timed_out`) and the browser, if connected, gets `released`.
2. **Ready checks whose time is up** (`waiting.readySeconds`) are resolved (below).
3. **Full groups.** While at least `needed` connected `waiting` members are there, the longest-waiting `needed` of them get a ready check. Several groups can be checked at once. A queue is never made for a condition in which every seat is a computer player (`needed` 0: validation refuses such a condition, and the queue service then logs it as unplayable), and the loop returns at once if `needed` is ever below 1.
4. **The shortfall policy**, when the longest-waiting connected `waiting` member has reached the wait limit:
   - `start_smaller`: a ready check for everyone there (fewer than `needed`), which starts if at least `fewest` confirm; with fewer than `fewest` there, those past the limit are released.
   - `fill_bots`: a ready check for everyone there, which starts if at least one confirms; the empty seats get `waiting.fillBot` computer players.
   - `release`: everyone past the limit is released.
5. **Status** to every connected member once a second, and at once when the queue changes.

`needed` is the number of seats people play: `group.size` less the condition's `bots.seats`. `fewest` is `group.min` less the condition's bots (at least 1): `group.min` counts every player of the smaller game.

A ready check sends `ready_check` to each of its members, again whenever someone confirms, and once a second as the seconds go down. It ends:

- **when everyone in it has confirmed**: they are seated at once;
- **when its time is up**: a full check cannot start then (someone did not confirm); a shortfall check starts with those who confirmed if they are enough. Those who confirmed and do not start go back to `waiting` (still first in line by their arrival); those who did not confirm get `missed` and the `away` state, or are released at once if they are past the wait limit;
- **when a member leaves** and too few are left for it to start: everyone in it goes back to `waiting`.

From `away`, `back` puts the member in the queue again (same arrival time) and `leave` ends the session with `no_group`. `leave` works from `waiting` and `checking` too (a participant who chooses to leave is paid for the wait). Every path ends in an outcome: a member is seated, leaves, or is released by the wait limit, whether its browser is open or not.

The session records why it ended with `no_group` (`sessions.endInQueue(sessionId, reason)`, saved as `outcome_reason`): `left` when the participant chose `leave` (from any state, also after a missed ready check), `timed_out` for every wait-limit path, and `released` for any other server reason (none in the queue today). The done screen (`finishFor`) says which: "You chose to leave the waiting room, so the study ends here." for `left`.

### Seating

The group's plan (`plan.ts`): the condition's bots keep their seats, the people take the seats left in the order `peopleSeats` (in `@river/shared`) gives, the punishment leader's seat first when `punishment.who` is `leader`, then the lowest, and who gets which of those seats is random (so a seat, and a leader seat, says nothing about who waited longest). With `fill_bots` the other seats get computer players. So a group smaller than the game (`start_smaller`, `fill_bots`) always has a person on the leader seat; the engine refuses a leader seat the condition gives to a computer player. The launcher makes the game room for the plan (below); each member then gets `seated` with its `GameTicket` and leaves the queue. If the room cannot be made, the error is logged and the members wait on. The browser leaves the queue room and joins the game with `joinById(ticket.roomId, { token, tab })`; `GET /api/session` also gives the ticket (step `game`).

### Connections

A dropped connection may reconnect (the SDK does it by itself) for 20 seconds; the browser also joins again by itself. When the link is opened in another tab (`sessions.events` `takeover`), the old tab's queue connection gets `notice { kind: 'taken_over' }` and is closed with code 4000 (consented); its later joins are refused with `taken_over`. A newer connection for the same session (a reload before the old socket closed) replaces the old one the same way. The notice is what tells the old tab to stop. Colyseus closes a join it refuses in `onAuth` with an error (525) and code 4002 (`WITH_ERROR`), which the SDK logs as "Room connection was closed unexpectedly (4002)"; that is what an old tab saw when it was closed without a notice, joined again by itself and was refused. Colyseus also uses 4002 for a connection over `maxMessagesPerSecond`, a message that fails a validator, and a live connection replaced by a reconnection with its token; none of these is part of a takeover.

## The game room

### Making it

Only the server makes game rooms. The launcher stores the plan under a random one-time key and calls `matchMaker.createRoom(ROOMS.game, { launch: key })`; the room's `onCreate` claims the plan (a browser asking the matchmaker for a game room has no key, so its room is never made: "Game rooms are made by the server when a group is ready.") and makes itself private (joined by id only). The room's services come from the room definition's options, which a browser cannot replace. `Match.start` then, in one transaction: saves the game row (`db.games.create`: frozen settings, their hash, the map, the seed and the code version; the seed is the condition's, or a fresh random one), makes the engine state (`createGame` with the plan's seats; people start not connected), and seats every person's session (`sessions.seat`: step `game` with its ticket). The loop starts at once: the countdown does not wait for anyone to join, so being the first to join changes nothing.

### Joining and seats

| options | who | gets |
|---|---|---|
| `{ token, tab }` (`JoinOptions`) | a person: `sessions.forGame(token, tab)` gives the seat; the ticket's room must be this one | its seat |
| `{ adminToken }` (`SpectatorJoinOptions`) | a researcher: compared with `ADMIN_TOKEN` in constant time (a wrong one is refused with `not_admin`, a game that is over with `not_found`). Wrong tokens are counted for all game rooms together (`SpectatorGate`, `game/spectators.ts`): after 5 in a minute every spectator join, the right token too, is refused for the rest of the minute (`too_many_requests`), with one warning logged. Seated people's joins are not affected | no seat |

A seat belongs to its session for the whole game:

- The first connection for a seat is the engine's `join`; a later one after an absence is `reconnect`.
- A dropped connection (anything but a consented leave) is `disconnect`, and Colyseus holds its place for the rest of the game, so the SDK's automatic reconnection brings it back (`reconnect`, after `sessions.isCurrentTab`). A fresh tab or browser with the same link joins again with its token and gets the same seat.
- A consented leave (`room.leave()`) by the page is `leave`.
- A new connection for a seat that is still held (a reload before the old socket closed, a second connection from the same tab) takes the seat: the old one gets `notice { kind: 'taken_over' }` and is closed (code 4000). When the link is opened in another tab, the old tab's connection is closed the same way (or its pending reconnection cancelled), and joins from the old tab are refused with `taken_over`. Either way the old connection is released at once as `disconnect` with `{ code: 4000, reason: 'taken_over' }` (`Match.takeOver`), never as `leave`, and the new connection's join is a `reconnect`: in the same tick when it came first, a moment later when the old one was closed first. So a takeover is logged alike whatever the timing (a `takeover` row in `connections` too). With `avatarWhileAway: hide` the character comes back standing still, as after any absence.
- A phone or tablet never takes a seat from a computer: opening the link on one during the game does not move the session's tab (`docs/SERVER.md`, Tokens and tabs), so the game connection is left alone.
- `visibility { hidden, reason? }` changes are `tab_hidden` and `tab_visible`. The browser reports the game hidden when its tab is hidden or its window loses focus; `reason` (`hidden` or `blur`) says which, and goes into the `tab_hidden` event's `extra` and the connections row's detail (absent when the browser does not say). A new connection counts as visible until it says otherwise (a `tab_visible` with `extra.reason: 'new_connection'` if the seat was hidden).
- A spectator's dropped connection may reconnect for 30 seconds (`SPECTATOR_RECONNECT_SECONDS`), so a researcher's live view survives a brief network drop; on coming back it gets a `state` at once and then every tick as before. A reconnection after the game is over is refused (`not_found`).

Each of these control inputs goes to the engine at the next tick, with `extra` (the close code, the tab id), and each is also a row in `connections` (place `game`).

On every join and reconnection the browser gets `welcome`, then `state` and `self` at once, so it can draw before the next tick.

### The loop

`FixedLoop` runs tick *n* once *n* / `tickRate` seconds have passed since the start (30 Hz by default). A timer that fires late is caught up with extra ticks, so the loop never drifts: in 10 seconds it runs 300 ticks plus or minus 1, also when ticks stall (tested). A long stall is caught up in bursts of at most 10 ticks, with I/O in between. Its timers are Node's (not Colyseus's room clock), and an error in a tick stops that game as interrupted instead of the process.

Each tick:

1. The inputs that arrived since the last tick, in arrival order, then `botInputs(state)` (asked exactly once, right before the step), then `step()`.
2. The step's events and positions go to the game's writer (`deps.writers`), which writes them at least once a second, on the game's own turn of the writers' timer (so no tick waits for every game's rows at once). The game's rows of the connections table go the same way.
3. To everyone (people and spectators): `state`, the `publicView` with `serverTime`. To each connected person: `self` (`privateView` for its seat) and, if any, `fx` (`eventsVisibleTo` for its seat, then `fxEvents`). To spectators: `fx` as a researcher sees it (`eventsVisibleTo(…, null)`), never `self`. One tick's messages reach each socket as one write (`batchMessages`). Followers of `LiveGame.spectate` get the same snapshot.
4. With `starvation.whenOut: leave`, a person who ran out of health is moved on now (as at the end, below) and gets `out { next }`; the game goes on for the others. The browser shows that the person ran out of health and goes on to `next`.
5. Once a second, the live registry (with the game's `tick`).

### Checks on what browsers send

Every message is checked with `parseGameMessage`; anything malformed, of an unknown type, or from a connection that does not hold the seat is dropped without closing the connection. A press must carry a `seq` above the last one taken from the seat (a repeated or older one is dropped). Presses (`dir`, `punish`) are limited to `MAX_PRESSES_PER_SECOND` (20) per seat in a token bucket (a burst of 20, refilled at 20 a second); pings to 5 a second, visibility changes to 10. A person can only press for their own seat: the seat comes from the session, and a payload with any other field is malformed. Colyseus closes a connection that sends more than 100 messages in a second. The counts of dropped messages are saved per seat at the end (`connections` kind `dropped_messages`).

### The end

When the engine ends the game (time up, or everyone out): the writer is closed, `db.games.finish(gameId, summarize(state))` saves the results, and each person not moved on yet is: `sessions.gameEnded(sessionId, result)`, where `result` is `dropped` for anyone still away for more than 15 seconds at the end (`DROPPED_AFTER_AWAY_SECONDS`) and `completed` otherwise. A person who never connected counts as away since the game started. Each connected person gets `end { reason, next }`, `next` being the step the session is now at. A write that fails at the end (a full disk, a lock held by another process) is never given up: the writer keeps the rows a failed final write left and the flush timer tries them again until they are written; the game row, and each person's move on, are tried again every second (`Match.tryEnd`) while the room is open; a person's `next` stays null meanwhile, so nobody is sent `end` with a step their session is not at. If the room closes first, the game service keeps trying in the background (`PendingEndings`, `game/endings.ts`), so the sessions move on once writes work again without a restart (and anything still left is put right by the next start's recovery). Then, once every row is written, `deps.archive.gameEnded(gameId)` (its errors are logged); the game leaves the live registry, and the room closes once no person is connected and none may still reconnect (a seat whose connection dropped and has not come back or been cancelled), or after 15 seconds (`LINGER_AFTER_END_MS`) at the latest. A connection that drops after the end may reconnect too while the room is open. A dropped connection that reconnects while the room is still open gets `end`; one that comes later finds the room gone (code 522 or 524) and learns the next step from `GET /api/session`.

Nothing a person does changes the game for the others: leaving, dropping, dying or being first to join only changes that person's connection state, and a game everyone has left runs to its end and is saved.

### Interrupted

A game the server stops before its end (the drain ran out, an error in a tick, the room closed): the writer is closed, `db.games.interrupt(gameId, now, summarize(state), reason)` keeps what was played and why (`games.interrupt_reason`: `drain`, `tick_error`, `room_closed`; `crash` is recovery's), each person not moved on yet gets `sessions.interrupt(sessionId)` (outcome `interrupted`, shown as the study's `onInterrupted`), everyone connected gets `notice { kind: 'interrupted' }`, the archive hook is called and the room closes.

## Shutdown: `drain(seconds)`

1. The queues form no new groups; ready checks under way end without a game (their members go back to `waiting`). Wait limits still end sessions.
2. Games being made are waited for.
3. Running games may finish for up to `seconds` (`DRAIN_SECONDS`); `drain` returns as soon as all have ended.
4. Any game still running is interrupted (above).
5. The queues stop. People in the queue stay at the waiting step and rejoin when their browser reconnects after the restart; their arrival times are kept, so their wait limit runs on.

The rest of the shutdown (closing Colyseus, flushing every writer, the database) is `server.ts`'s. The queues also stop if Colyseus closes without a drain (a server that could not start listening).

## Messages

Browser to queue room (no payload; the browser sends `{}`):

| type | when |
|---|---|
| `ready` | confirms the ready check it is in |
| `back` | after `missed`: back into the queue |
| `leave` | leaves the queue for good: outcome `no_group` |

Queue room to browser:

| type | payload | when |
|---|---|---|
| `status` | `QueueStatus { here, needed, smallest, waitedSeconds, maxWaitSeconds, state }` | on joining, once a second, and when the queue changes. `here` counts connected members who are not away |
| `ready_check` | `ReadyCheck { secondsLeft, players, confirmed, youConfirmed }` | when a check starts, when someone confirms, once a second during it, and on joining during it |
| `missed` | `{}` | the check ended without this browser's confirmation; also on joining while away |
| `seated` | `GameTicket { roomId, gameId, seat }` | the game is ready: join it |
| `released` | `{ outcome }` | the session ended in the queue; ask `GET /api/session` for the done screen (its `finish.reason` says why) |
| `notice` | `QueueNotice { kind: 'taken_over' }` | another tab took over (or a newer connection replaced this one); the connection is closed right after with code 4000, and the browser should not join again |

Browser to game room:

| type | payload | checks |
|---|---|---|
| `dir` | `{ seq, dir }` | schema, seq above the last taken, 20 a second |
| `punish` | `{ seq }` | as `dir` |
| `ping` | `{ t, rtt? }` | schema, 5 a second; `rtt`, the browser's last measured round trip, is logged (one ping in 5 seconds per seat) |
| `visibility` | `{ hidden, reason? }` (`reason`: `hidden` or `blur`) | schema, 10 a second; only changes count |

Game room to browser:

| type | payload | when |
|---|---|---|
| `welcome` | `GameWelcome { gameId, seat, letter, tickRate, settingsHash }` | on joining and on every reconnection (not to spectators) |
| `state` | `GameSnapshot` (`publicView` + `serverTime`) | every tick, to everyone; at once on joining |
| `self` | `PrivateView` | every tick to each connected person; at once on joining |
| `fx` | `{ events: FxEvent[] }` | a tick with effects this seat may know about |
| `pong` | `{ t, serverTime, tick }` | answer to `ping` |
| `out` | `GameOut { next }` | `starvation.whenOut: leave` and this person ran out of health; the game goes on for the others |
| `end` | `GameEnd { reason, next }` | the game is over for this person (also after `out`, if still connected) |
| `notice` | `{ kind: 'taken_over' }` or `{ kind: 'interrupted' }` | this connection ends: another tab took the seat, or the server stopped the game |

`notice { kind: 'server_restarting' }` is in the protocol but not sent: a drain lets games finish instead.

## The lobby room (the play site)

On the play site (`SITE=play`, `docs/PLAY.md`) there is no queue: friends meet in a lobby, and the
game room is the same as above. `LobbyRoom` (`src/play/lobby-room.ts`, `ROOMS.lobby`) is the queue
room's twin. The browser joins with `joinOrCreate(ROOMS.lobby, { token, tab })` (`JoinOptions`,
with the visitor token); `onAuth` calls `play.forLobby(token, tab)`, which refuses an unknown
visitor (`no_session`), an old tab (`taken_over`) and a visitor in no friends' lobby (`no_lobby`).
The lobby comes from the visitor, never from anything the browser says. Every instance hands its
connections to the one `PlayService` as `LobbyLink { tab, send, close(notice?) }`.

- A dropped connection may reconnect for 20 seconds (`LOBBY_RECONNECT_SECONDS`); the tab is checked
  again on a reconnection. The browser also joins again by itself.
- On each attach (a join or a reconnection) the member gets the lobby view and, when seated in the
  running game, `started` again. A newer connection for the same member closes the older one with
  `notice { kind: 'taken_over' }` and code 4000, as does a takeover by another tab.
- Every message is checked with its schema (`LOBBY_CLIENT_SCHEMAS`) and a token bucket per
  connection and type: `name` 1 a second (a burst of 3), `options` and `ready` 2, `start`,
  `remove` and `allow` 1. Anything malformed, unknown, not allowed or too fast is dropped without
  closing the connection. Colyseus closes a connection over 20 messages a second.
- Every hook and message handler runs in a guard that logs an error and never throws.

| browser to lobby | payload | who |
|---|---|---|
| `name` | `{ name }` (64 characters at most before normalising; one that fails `normalizeName` is dropped) | any member |
| `ready` | `{ ready }` | any member but the creator |
| `options` | `LobbyOptions` | the creator, between games; `size` never below the members present |
| `start` | `{}` | the creator |
| `remove` | `{ seat }` (the seat in the view) | the creator, for a member not playing the running game |
| `allow` | `{ id }` (from `LobbyView.removed`) | the creator |

| lobby to browser | payload | when |
|---|---|---|
| `lobby` | `LobbyView` | on joining and on every change |
| `beat` | `{}` | every 2 seconds |
| `started` | `{ game, token, rules, players, seatNote? }` | to each member seated in a new game, and again on attach while seated; `seatNote` ("You play as B this game.") when their letter is not their lobby place's |
| `start_refused` | `{ why, message }` (`busy`, `closed`, `too_few`, `failed`, `restarting`) | to everyone, after a Start that could not start |
| `result` | `{ result }` (`PlayResult`, `you` set for each) | to every member connected, when a game is over |
| `notice` | `{ kind: 'taken_over' }` | before the close, when another tab took over |
| `closed` | `{ why, message }` (`idle`, `expired`, `empty`, `restarting`, `removed`) | before the close, when the lobby closes or this member was removed |

**Games nobody plays.** Every 5 seconds the play site reads the seats of its running games
(`RunningGame.activity()`: whether a connection holds each person's seat, the server time of the
last key press the game took from it, and whether the person is out of health). An open
connection alone is not playing. A play game in which no person has pressed a key for 60 seconds
(counted from its start) is stopped with `interrupt('room_closed', 'nobody was playing for a
minute')` and `play_games.ended_early` `abandoned`; a connected person who ran out of health
counts as playing, since they are watching. This uses an existing reason and changes nothing for
anyone. A game counts toward the play site's `limits.games` for its first 10 seconds, and then
while a person plays in it and for 20 seconds after. In a solo game, "Leave the game" stops it at
once the same way (`ended_early` `left`); in a friends' game the seat plays on to the end, as when
anyone closes the tab, until no seated person holds the game any more, which stops it at once
too. The research rooms never stop a game for this: a research game everyone left runs to its
end, and `activity()` is read only by the play site.

**Lobbies that count.** A lobby counts toward `limits.lobbies` and `perAddress.lobbies` only once
someone has joined its lobby room; one nobody joins closes after 25 seconds without a word, and
its code is not retired. Codes are retired for 24 hours only when someone besides the maker
joined (at most 200,000 kept).

## The `connections` table

| place | kinds |
|---|---|
| `queue` | `connect`, `reconnect`, `disconnect` (dropped, may reconnect), `close` (code in `detail`), `ready_check`, `ready`, `missed`, `back`, `leave` (chose to leave), `released` (`detail.why`: `left`, `wait_limit`, `wait_limit_away`, `wait_limit_closed`, `missed_after_wait_limit`; the first is reason `left`, the others `timed_out`), `seated`, `takeover` |
| `game` | `connect` (first, with `awaySeconds` since the game started), `reconnect`, `disconnect` (`reason: taken_over` when a newer connection took the seat), `leave`, `takeover`, `tab_hidden`, `tab_visible`, `ping`, `dropped_messages`. Written through the game's writer, with its events, while the game runs (up to a second after their `at`) |

## Timing

| what | value | where |
|---|---|---|
| queue update | every 250 ms | `queue/service.ts` |
| queue status | every 1000 ms, and on changes | `STATUS_EVERY_MS` |
| queue against the waiting sessions | every 1000 ms | `queue/service.ts` |
| live registry | every 1000 ms (queues), every second of game time and on connection changes (games) | |
| grace for a closed browser past the wait limit | 15 s | `ABSENT_GRACE_MS` |
| queue reconnection window | 20 s | `queue/room.ts` |
| game reconnection window | the rest of the game | `game/room.ts` |
| spectator reconnection window | 30 s | `SPECTATOR_RECONNECT_SECONDS` |
| game loop | `tickRate` (30 Hz), at most 10 catch-up ticks per wake | `game/loop.ts` |
| away before `dropped` | more than 15 s at the end | `DROPPED_AFTER_AWAY_SECONDS` |
| game room open after the end | until no person is connected or may still reconnect, at most 15 s | `LINGER_AFTER_END_MS` |
| presses, pings, visibility | 20, 5 and 10 a second per seat | `game/match.ts` |
| messages before Colyseus closes a connection | 100 a second (game), 20 (queue, lobby) | |
| lobby reconnection window (play site) | 20 s | `play/lobby-room.ts` |
| lobby beat, member removed when away, seated only if away at most | 2 s, 2 minutes, 15 s | `PLAY_TIMING` in `play/service.ts` |
| play game stopped when nobody is connected, counted as played after the last person left | 60 s, 20 s | `PLAY_TIMING` |

## Choices made where the spec left room

- **Closed browsers in the queue** keep their place but are never picked; past the wait limit they are released after a 15-second grace. Pausing a study does not stop its queues: people already waiting can still be seated.
- **The confirmed ones go back to the front** by keeping their arrival time, which puts them ahead of everyone who came later. Someone who comes `back` after a miss also keeps theirs.
- **A failed full check does not start a smaller game**, even under `start_smaller`: that policy applies only once the longest-waiting person reaches the wait limit.
- **Seats are shuffled among the people of a group**, so seat numbers, letters and a leader seat do not follow arrival order.
- **`group.min` counts the condition's bots.** With `with-bots` (size 4, min 3, a bot on seat 4) a smaller game has at least 2 people. In such a smaller game seat numbers may have a gap (1, 2 and 4), and letters go A, B, C over the seats there are.
- **The punishment leader is always a person** (decided). The leader's seat is filled first, and the engine refuses a `leaderSeat` that the condition's own bots hold. Because letters follow the seats a game has, a smaller game with an empty seat below the leader's would show the leader with an earlier letter than the instructions name ("Player C can press Space"); `checkStudyConditions` refuses such a study with `start_smaller` (for example `with-bots` with `leaderSeat: 3`) and says what to change.
- **`whenOut: leave`** sends the new `out` message and moves the session on at once; `end` follows at the end if the browser is still connected. The browser handles `out`: it says the person ran out of health and goes on to `next`.
- **Spectators** join with `{ adminToken }` (new `SpectatorJoinOptions`); they get `state` and researcher `fx` (with who did what), no `welcome` and no `self`, and may reconnect for 30 seconds after a drop. The map and settings for drawing come from the admin API.
- **A takeover in the waiting room** sends `notice { kind: 'taken_over' }` before the close (code 4000), as the game room does, so the old tab stops instead of joining again.
- **`ping.rtt`** (new, optional): the browser's last measured round trip, logged with the connection.
