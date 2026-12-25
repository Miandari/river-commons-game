# Checks against the 2023 reference

The computer players (`packages/engine/src/bots/`) are ports of the rule-based players in `reference/river_sim.c`. This page compares them, playing in our engine, with that simulation, and reports what they do under the 2024 starvation rule. SPEC 13 asks for both.

## Running the checks again

```sh
npx tsx packages/engine/src/cli/checks.ts        # prints the two big tables below, about 30 s on 12 cores
npm run sim -- --condition points-2023 --bots gggc --set bots.coordinate=true --games 200
```

`checks.ts` compiles the reference if needed (`cc -O2 -o reference/river_sim reference/river_sim.c -lm`) and calls it the way `reference/run_mixes.py` does: 300 games, seed 1, limit 5, speed 8 and the rates in `config/bots/human_rates.csv`. Then it plays our engine for every row of `reference/mixes.csv`.

Our runs use the `points-2023` condition with 200 games per row, from game seed 1000000 to 1000199. They set `bots.coordinate: true`, because river_sim.c always lets the nearest player choose first so that no two players chase the same item. The C simulation's trash interval `I` means a uniform wait of 2I/3 to 4I/3 seconds, so 1.5 gives the 2023 game's 1 to 2 seconds; our runs use the same convention (`--trash-interval` in the CLI). Numbers are means ± standard deviation over games. The deviation is the population one, as numpy's `std` in `run_mixes.py`. "In river" is the mean number of players in a river at any moment.

## 1. The bots against river_sim.c

Re-running river_sim.c reproduces `reference/mixes.csv` exactly, row for row, so the "reference" column is both the published number and our re-run.

Verdicts: the two SPEC 13 rows pass or fail on their range. The other rows say **same** when the difference is within three standard errors, **close** when it is within 5%, and **differs** otherwise.

| mix | types | trash every (s) | reference | ours | difference | verdict | ours, bots not coordinated | in river: reference / ours |
|---|---|---|---|---|---|---|---|---|
| All greedy | gggg | 1.5 | 5.54 ± 0.74 | 5.55 ± 0.75 | +0.01 (0%) | pass (2 to 12) | 5.55 ± 0.75 | 0 / 0 |
| All generous | cccc | 1.5 | 82.8 ± 10.65 | 83.24 ± 11.11 | +0.43 (+1%) | same | 50.81 ± 16.36 | 2.91 / 2.84 |
| Human-like | hhhh | 1.5 | 107.41 ± 17.8 | 105.22 ± 16.33 | -2.2 (-2%) | same | 95.72 ± 16.18 | 0.85 / 0.81 |
| Wait for failure | rrrr | 1.5 | 143.37 ± 3.8 | 143.9 ± 3.67 | +0.53 (0%) | same | 99.39 ± 7.45 | 0.96 / 0.86 |
| One full-time cleaner | gggc | 1.5 | 195.26 ± 4.37 | 193.69 ± 4.64 | -1.58 (-1%) | pass (170 to 215) | 191.4 ± 5.27 | 0.98 / 0.97 |
| Step in early | aaaa | 1.5 | 196.59 ± 3.22 | 195.86 ± 3.11 | -0.74 (0%) | same | 179.09 ± 9.77 | 1.26 / 1.15 |
| 1 full-time cleaners of 4 | gggc | 1.5 | 195.26 ± 4.37 | 193.69 ± 4.64 | -1.58 (-1%) | pass (170 to 215) | 191.4 ± 5.27 | 0.98 / 0.97 |
| 2 full-time cleaners of 4 | ggcc | 1.5 | 198.2 ± 2.82 | 197.69 ± 2.65 | -0.51 (0%) | same | 192.27 ± 4.5 | 1.69 / 1.64 |
| 3 full-time cleaners of 4 | gccc | 1.5 | 196.04 ± 2.98 | 195.69 ± 2.67 | -0.35 (0%) | same | 194.15 ± 3.11 | 2.42 / 2.37 |
| 1 full-time cleaners of 4 | gggc | 1 | 97.63 ± 17.47 | 91.67 ± 17.18 | -5.96 (-6%) | differs | 91.61 ± 17.3 | 0.99 / 0.99 |
| 2 full-time cleaners of 4 | ggcc | 1 | 197.91 ± 2.75 | 197.64 ± 2.72 | -0.28 (0%) | same | 141.13 ± 15.99 | 1.92 / 1.9 |
| 3 full-time cleaners of 4 | gccc | 1 | 195.78 ± 2.87 | 195.05 ± 2.9 | -0.73 (0%) | same | 172.61 ± 10.54 | 2.79 / 2.76 |
| 1 full-time cleaners of 4 | gggc | 0.7 | 6.56 ± 3.32 | 6.05 ± 2.88 | -0.51 (-8%) | same | 6.11 ± 2.89 | 0.99 / 0.99 |
| 2 full-time cleaners of 4 | ggcc | 0.7 | 189.45 ± 6.25 | 187.13 ± 6.88 | -2.32 (-1%) | close | 77.11 ± 20.09 | 1.98 / 1.97 |
| 3 full-time cleaners of 4 | gccc | 0.7 | 195.7 ± 2.81 | 194.98 ± 2.82 | -0.73 (0%) | same | 127.25 ± 16.12 | 2.94 / 2.92 |
| 1 full-time cleaners of 4 | gggc | 0.5 | 1.8 ± 0.72 | 1.97 ± 0.84 | +0.17 (+9%) | same | 1.96 ± 0.84 | 0.99 / 0.99 |
| 2 full-time cleaners of 4 | ggcc | 0.5 | 115.39 ± 15.95 | 109.94 ± 15.32 | -5.45 (-5%) | close | 38.15 ± 12.38 | 1.98 / 1.98 |
| 3 full-time cleaners of 4 | gccc | 0.5 | 193.21 ± 3.85 | 192.42 ± 3.6 | -0.79 (0%) | same | 83.5 ± 18.66 | 2.97 / 2.96 |

### Acceptance (SPEC 13)

- Four greedy bots: **5.55** oranges (accept 2 to 12, reference 5.54). Pass.
- Three greedy bots and one cleaner: **193.69** (accept 170 to 215, reference 195.26). Pass.

Both also hold without coordination, which is how bots play in real games (5.55 and 191.4). `packages/engine/test/sim.test.ts` checks both ranges on 30 games each.

### Where the C simulation and the game differ

The C simulation is a sketch of the 2023 rules. The game follows the 2023 Unity code more closely, so some rules differ by design:

| | river_sim.c | our engine |
|---|---|---|
| Time step | 0.02 s | 1/30 s |
| Steering | every 0.02 s it moves along the larger gap to its target, and stops on it | a key press at each decision (5 a second); the player keeps going until the next press or a wall, as in Pac-Man, so it overshoots and can never stand still |
| Pickup | trash whose centre is within 1.2 of the player's, oranges within 1.4 | the item's rectangle overlaps the player's circle: trash within 1.2 straight on and about 1.41 on the diagonal, oranges 1.45 and about 1.76 |
| Players | pass through each other | block each other and never push |
| Two items on one cell | possible | never (`spawn.avoidOverlap`) |
| Countdown | none | 5 s with everyone still, then 300 s of play as in the C simulation |
| "In the river" | y > 4.5 | inside a river's drawn water, which is y ≥ 5.5 on the 2023 field |
| Where an idle cleaner waits | y = 8 | the river's middle line, y = 10 |

Most rows agree within a couple of oranges, because these differences push in both directions and are small. Two rows are further off: one cleaner with trash every second (gggc at 1 s, -6%) and two cleaners with trash every half second (ggcc at 0.5 s, -5%). In both, the cleaners can only just keep up with the trash, so the oranges depend steeply on how fast they clean. To find the cause, we changed one rule at a time (300 games each from seed 1, coordinated, unless marked):

| change | gggc, trash every 1 s | ggcc, trash every 0.5 s |
|---|---|---|
| our engine as shipped | 92.32 ± 17.44 | 110.87 ± 15.6 |
| items may share a cell (`--set spawn.avoidOverlap=false`) | 93.75 ± 17.12 | 110.66 ± 15.24 |
| players pass through each other (`--set movement.playersBlock=false`) | 91.54 ± 16.19 | 110.99 ± 15.48 |
| a 0.02 s step (`--set tickRate=50`) | 90.86 ± 17.28 | 109.54 ± 15.24 |
| all three together | 93.62 ± 17.36 | 112.74 ± 15.91 |
| bots decide every tick instead of 5 times a second (200 games) | 132.09 ± 15.81 | 157.13 ± 11.59 |
| river_sim.c as published | 97.63 ± 17.47 | 115.39 ± 15.95 |
| river_sim.c with held keys (below) | 90.18 ± 17.24 | 103.49 ± 15.47 |

Stacking, blocking and the time step each move the result by 1 to 2 oranges. The way the bots steer moves it by 40 or more: the same bots deciding every tick get 132 and 157. river_sim.c sits between the two, because its players choose a target 5 times a second but re-aim every 0.02 s and stop on the spot. A copy of river_sim.c whose players hold the direction chosen at each decision, as our bots must, gets 90.2 and 103.5. That is at or below ours. The other mixes barely move:

| mix | trash every (s) | river_sim.c | with held keys |
|---|---|---|---|
| gggg | 1.5 | 5.54 | 5.54 |
| gggc | 1.5 | 195.26 | 193.49 |
| cccc | 1.5 | 82.80 | 82.01 |
| rrrr | 1.5 | 143.37 | 143.09 |
| aaaa | 1.5 | 196.59 | 196.21 |
| hhhh | 1.5 | 107.41 | 106.45 |
| gggc | 1.0 | 97.63 | 90.18 |
| ggcc | 0.7 | 189.45 | 188.08 |
| gggc | 0.7 | 6.56 | 5.76 |
| ggcc | 0.5 | 115.39 | 103.49 |

So these two gaps come from the control rule, a known difference between the C simulation and the game, and not from a bug in the port or the engine. The held-keys copy changes only the movement (a scratch file, not kept):

```diff
--- reference/river_sim.c
+++ river_keys.c
-        int cleaning[8] = {0}, nt = 0, no = 0, steps = (int)(300 / DT + .5);
+        int cleaning[8] = {0}, kx[8] = {0}, ky[8] = {0}, nt = 0, no = 0, steps = (int)(300 / DT + .5);
@@ after the targets are chosen, still inside "if (s % 10 == 0)"
+                for (int i = 0; i < n; i++) { double dx = tx[i] - x[i], dy = ty[i] - y[i];
+                    if (fabs(dx) < .25 && fabs(dy) < .25) continue;           /* arrived: press nothing, keep going */
+                    if (fabs(dx) >= fabs(dy)) { kx[i] = dx > 0 ? 1 : -1; ky[i] = 0; } else { kx[i] = 0; ky[i] = dy > 0 ? 1 : -1; } }
@@ the movement step
-                double dx = tx[i] - x[i], dy = ty[i] - y[i], m = speed * DT;
-                if (fabs(dx) >= fabs(dy)) x[i] += dx > 0 ? fmin(dx, m) : -fmin(-dx, m); else y[i] += dy > 0 ? fmin(dy, m) : -fmin(-dy, m);
+                double m = speed * DT;
+                x[i] = fmin(28.45, fmax(-27.45, x[i] + kx[i] * m)); y[i] = fmin(14.45, fmax(-14.45, y[i] + ky[i] * m));
```

The smaller differences:

- **ggcc at 0.7 s and at 0.5 s** ("close") show the same steering effect, at a smaller size.
- **People in the river** is lower in ours for rrrr (0.86 against 0.96), aaaa (1.15 against 1.26) and hhhh (0.81 against 0.85). That comes from the measure, not from the play. Counted with river_sim.c's y > 4.5, ours become 0.99, 1.32 and 0.86, with gggc at 0.98 against 0.98 and cccc at 3.12 against 2.91 (100 games). These policies walk in and out of the river often, and every trip crosses the extra unit of bank.
- **Where idle cleaners wait.** river_sim.c sends a cleaner with nothing to clean to y = 8. We send it to the middle line of the nearest river, a rule that works on any map. Waiting at y = 8 instead changes the result by less than one orange in every mix but cccc, where it gives 89.66 instead of 83.73 (reference 82.80, 300 games). So the middle line is also the closer port.
- **Coordination.** Without it (`bots.coordinate: false`, the game's default), bots that want the same kind of item all head for the nearest one. When several bots do the same job, that costs a lot: cccc gets 50.8 instead of 83.2, rrrr 99.4 instead of 143.9, ggcc at 1 s 141 instead of 198. Mixes with a single cleaner hardly change.

### What the port had to fix in the bot runner

The runner (`src/bots/run.ts`) turns decisions into key presses. Four problems showed up only once the ported policies played full games. Each now has a test in `test/bots.test.ts`.

1. **Two bots could block each other for the rest of a game.** In 1 of 30 wait_for_failure games, two bots touching head-on stopped for good and the group ate 26 oranges instead of about 140. The lower bot had claimed the last orange, but the upper bot sat just in front of it. The old side-step chose its direction from the walls alone and pushed straight into the other bot. The upper bot had arrived, so it never side-stepped and kept leaning on the lower one. Now a stuck bot side-steps only in a direction in which it can really move: it tests the move with the engine's own `movePlayer`, against the positions everyone sees. A bot that has arrived but is leaned on moves too. Four wait_for_failure bots got 140.1 ± 21.5 oranges in 30 games before the fix, and 143.9 ± 3.7 in the 200 games above after it (reference 143.37 ± 3.80). The test for being stuck also changed: from "exactly the same position" to "moved less than half a tick's step since the last decision", because a blocked move can creep by rounding noise.
2. **`hungerBelow` sent hungry bots to an empty orchard.** When the river is too dirty for oranges to grow, there is nothing to eat. A hungry cleaner then stood in the orchard while the river stayed dirty and everyone starved. Now hunger takes over only while there is an orange on the field; otherwise the bot goes on with its policy. Before the change, human-like bots with hungerBelow 20 ate 10.6 oranges and died at a median of 42 s; now they eat 16.5 and die at 51 s.
3. **Inner walls.** Steering straight cannot find the gaps in `inner-walls`'s fence. In 40 games, three greedy bots and a cleaner got 80 ± 87 oranges (in many of them the cleaner never reached the river), and four human-like bots got 23. With walls on the map, bots now follow a shortest path over the cells, found by a breadth-first search from the target (`src/bots/navigate.ts`). Without walls, nothing changes. Searching thousands of games on all three maps for bots that stay put for 10 s or more then found four traps. Each is fixed and tested: swinging in and out of the dead end under a rock, waiting under the fence for a turn that never comes, being pinned against the edge of the field, and a wait point inside a rock. The last search, over 4,800 games of six mixes on the three maps, coordinated and not, found only the jam below, plus bots that were rightly waiting or hovering where they should be.
4. **A queued turn that never comes.** A bot with no direction and a queued turn into a wall was never counted as stuck. Now it is.

**Jams in the fence gaps, fixed in the engine.** In a few games on `inner-walls`, bots that were not coordinated crowded into one gap of the fence and stood there for the rest of the game. The cause was movement, not the runner: the turn test's 0.75 box let a turn into a gap count as free while the player's circle (radius 0.7) still caught the corner of the fence and stopped dead, with nothing queued. People would meet the same snag. In Unity the physics let a circle slide off such a corner, so the engine now does too (`docs/ENGINE.md`, "Corners"). Counting games in which some bot stays inside a 1 x 1 box for 10 s or more while it should be playing, over 400 uncoordinated games each of cccc and rrrr from seeds 1 and 7 (1,600 games): 3 games without the slide (all rrrr, each a bot pinned inside a gap for 13 to 20 s), none with it. Over 400 games each of hhhh, gggc and aaaa, and coordinated cccc, there were none either. The only bots that stayed put were coordinated wait_for_failure bots in the first 10 s of a game, waiting on the orchard's middle line for an orange no other bot had claimed, which is what they should do. So no back-off memory was needed in the runner.

### Other maps

Bots not coordinated, `points-2023` rules, 200 games each:

| map | gggg | gggc | cccc | hhhh |
|---|---|---|---|---|
| open-field | 5.55 ± 0.75 | 191.4 ± 5.27 | 50.81 ± 16.36 | 95.72 ± 16.18 |
| inner-walls | 5.55 ± 0.75 | 189.29 ± 6.31 | 41.01 ± 14.33 | 79 ± 17.33 |
| two-orchards | 11.42 ± 1.91 | 195.25 ± 3.28 | 50.42 ± 14.8 | 139.24 ± 16.24 |

On `two-orchards`, each orchard stops only when its own river holds more than 5 pieces of trash, so four greedy bots eat about twice as much before both stop.

## 2. Starvation report

This is a report, not a pass or fail. `starvation-2024` is the 2023 game plus the 2024 rule: health 30, minus 1 a second, an orange resets it, and a player at 0 is out. Each row is 200 groups of four bots. Bots are not coordinated unless the row says so, as in the game. "Share died" counts players; "median time of death" is over the players who died.

| mix | hunger below | coordinated | oranges | deaths per game | share died | median time of death (s) | groups where all died |
|---|---|---|---|---|---|---|---|
| people, spring 2024 | | | | | 71% | 75 | 25 of 63 (40%) |
| 4 human_like |  |  | 23.86 ± 14.49 | 4 | 100% | 59 | 200 of 200 (100%) |
| 4 human_like | 5 |  | 24.31 ± 15.51 | 4 | 100% | 61 | 200 of 200 (100%) |
| 4 human_like | 10 |  | 22.2 ± 14.23 | 4 | 100% | 62 | 200 of 200 (100%) |
| 4 human_like | 15 |  | 20.09 ± 12.58 | 4 | 100% | 58 | 200 of 200 (100%) |
| 4 human_like | 20 |  | 16.48 ± 10.38 | 4 | 100% | 51 | 200 of 200 (100%) |
| 4 human_like |  | yes | 28.98 ± 19.64 | 3.99 | 100% | 62 | 198 of 200 (99%) |
| 4 human_like | 15 | yes | 23.93 ± 14.75 | 4 | 100% | 61 | 200 of 200 (100%) |
| 4 greedy |  |  | 5.55 ± 0.75 | 4 | 100% | 36 | 200 of 200 (100%) |
| 3 greedy + 1 cleaner |  |  | 21.96 ± 2.32 | 4 | 100% | 62 | 200 of 200 (100%) |
| 3 greedy + 1 cleaner | 10 |  | 48.35 ± 37.9 | 3.88 | 97% | 80 | 191 of 200 (96%) |
| 4 cleaner |  |  | 1.65 ± 1.8 | 4 | 100% | 30 | 200 of 200 (100%) |
| 4 cleaner | 10 |  | 96.57 ± 10.99 | 0.05 | 1% | 184.5 | 0 of 200 (0%) |
| 4 wait_for_failure | 10 |  | 90.17 ± 10.94 | 2.46 | 62% | 67 | 4 of 200 (2%) |
| 4 step_in_early | 10 |  | 183.56 ± 7.63 | 0.1 | 3% | 151 | 0 of 200 (0%) |

What it tells us:

- **The rule is harsh for every 2023 way of playing.** Without a hunger rule, every mix dies out. Greedy groups die at a median of 36 s, because the oranges stop after about 9 s. Full-time cleaners die at 30 s, because they never eat. Human-like bots, which go to the river and leave it at the 2023 rates, die at a median of 59 s.
- **Human-like bots die faster and more often than people did**: 100% of players and every group, against 71% and 40% of groups; half dead by 59 s against 75 s. A hunger rule does not save them. With hungerBelow 5 to 20, all still die, at a median of 51 to 62 s. Their trouble is a river that nobody keeps clean, so there is nothing to eat, and going to eat when hungry does not fix that. Coordination changes little: 99% of groups still die out.
- **What keeps groups alive is cleaning and eating when hungry.** Four cleaners with hungerBelow 10 lose 1% of players, and four step_in_early bots with hungerBelow 10 lose 3%. Four wait_for_failure bots with hungerBelow 10 come closest to people: 62% die, half by 67 s. But almost none of those groups die to the last player (2% against 40%).
- So people in spring 2024 played differently from the 2023 rates that human_like copies. They cleaned enough to keep many groups going, but unevenly: 40% of groups died to the last player, which none of these bot mixes produce together with a 71% death share.

What it does not tell us:

- human_like is fitted to 2023 games without starvation. Its chances of going to the river depend only on whether the oranges have stopped and how many others are in the river, never on health (except through `hungerBelow`). So it cannot show how people adapt to hunger, and its numbers here are not a prediction for people.
- The bots see the whole field without error, react 5 times a second, never leave and are always four. The 2024 groups were people, with their own mistakes, distractions and departures.
- The spring 2024 numbers are given as reported (71%, 75 s, 25 of 63). We did not recompute them from the data for this page.

## 3. Speed

On this machine (12 cores), a 5-minute game with four bots takes about 16 ms on one thread. On 11 worker threads the CLI plays about 345 games a second once the workers have started, which takes about a second. So a 200-game mix takes 1 to 2 seconds, and both big tables above take about 30 s.

## 4. What the engine review changed

The tables were last made after the engine review fixes. Those changed the open-field and two-orchards results not at all, to the last digit. The corner slide changed the inner-walls row of "Other maps" in section 1 (it was 189.34, 40.64 and 77.1 for gggc, cccc and hhhh). In the starvation report, nobody loses health any more on the tick that ends a round by time, so one wait_for_failure bot that used to die at exactly t = 300 now lives (2.47 deaths per game became 2.46).

Later, with `whenOut: leave`, a player who ran out of health is no longer brought back in the next round (`revivesEachRound`), and a game whose round ends with nobody left ends there. No shipped condition and no table above uses `whenOut: leave`, so nothing above changed.
