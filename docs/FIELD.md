# The field (`@river/client`: `src/field`, `src/game`, `src/sound`)

Everything drawn with PixiJS 8, the live game screen, practice, the instruction demos, the
waiting-screen picture, the spectator view and the sounds. The flow screens and the admin pages
import only `src/field/index.tsx` and `src/sound/index.tsx` (the contract); this page is how the
inside works.

## Map of the code

```
src/field/
  index.tsx          the contract: GameScreen, PracticeScreen, Demo, OrchardPicture, SpectatorField,
                     prefetchField; each waits for the field's chunk behind a placeholder of its size
  live.ts            the field's chunk: what index.tsx loads with import()
  frame.ts           FieldFrame (what is drawn this frame) and FieldSource (anything that fills one)
  geometry.ts        pure: the ground rectangle, fit and world-to-screen transform, map -> regions,
                     the own player's ring (ringMetrics)
  density.ts         pure: device pixels per CSS pixel to draw at (1 without a GPU)
  item-art.ts        pure: how large each kind of trash is drawn against its touch size
  labels.ts          pure: where letter tags and the word You go (off other characters, on the ground)
  interpolation.ts   pure: snapshot buffer keyed on serverTime, interpolating one player
  palette.ts         field and player colours
  motion.ts          the reduced-motion setting, followed live
  FieldCanvas.tsx    React host for a FieldStage: fits its box, pauses off screen, tries again when
                     the stage cannot be made, cleans up
  load.ts            withRetries and the pauses between tries (RETRY_MS), for the chunk and the stage
  NotLoaded.tsx      what a part of the page says when it could not be loaded, with Reload
  Demo.tsx, OrchardPicture.tsx, SpectatorField.tsx, orchard-scene.ts, field.css
  pixi/
    stage.ts         FieldStage: the Pixi Application, layers, resize, the per-frame update
    bake.ts          drawing into a canvas once and making a texture of it
    ground.ts        the still ground in one texture
    water.ts         the moving water (two tiling layers per river)
    sprites.ts       oranges, trash, character parts, labels, effect shapes
    items.ts         pooled item sprites: grow in, bob, fade out
    players.ts       characters: body, eyes, ring, letter tag, the word You, fades
    effects.ts       pooled bursts, ripples and pulses
src/game/
  GameScreen.tsx     joins the real Colyseus room and hands it to GameView
  GameView.tsx       the live game screen for one seat, given a join function
  connection.ts      GameConnection: messages to NetGame, presses, pings, focus, reconnection
  room.ts            RoomLike, the slice of a Colyseus Room the game uses
  net-game.ts        NetGame: a FieldSource fed by state/self/fx messages
  clock.ts           pure: the server clock from message arrivals, render time, delay
  prediction.ts      pure: OwnPredictor (engine movement, reconciliation, lead)
  item-timeline.ts   pure: when items appear and go when others are drawn in the past
  local-game.ts      LocalGame: a FieldSource that runs the engine in the browser
  LocalPlayView.tsx  a whole game in the browser (practice; the harness's local game)
  PracticeScreen.tsx
  input.ts           keys, key repeat, scroll keys, the press counter
  attention.ts       tab hidden / window focus
  sounds.ts          which sound goes with what
  hud/               model.ts (pure rules), store.ts, HudBar.tsx, HealthBar.tsx (+ health.css), Overlays.tsx,
                     punish.ts (what a key press that reached someone is said as), points.css
  game.css
src/sound/           index.tsx (the contract: sound, MuteToggle), synth.ts (WebAudio voices)
src/net/liveness.ts  a link that goes silent without closing (used by the game, the waiting room and the play site's lobby)
src/play/            the play site's page (play.html, docs/PLAY.md); like the flow screens it uses only
                     src/field/index.tsx and src/sound/index.tsx
dev/                 field.html + field.tsx (harness), field-sim-server.ts, field-fixtures.ts
test/field/          unit tests (no Pixi)
```

## Loading

PixiJS and the game are a chunk of their own (`live.ts`): the participant's first screens load
without it, and the researcher pages are another chunk (`app/Root.tsx`, `React.lazy`), loaded only
on `/admin`. The flow calls `prefetchField()` on every step up to the game, so the chunk is fetched
while the participant reads the consent and the questions before, and the demos, the practice
round and the waiting picture never wait for it. It waits for the first screen's fonts
(`ui/fonts.ts`: one frame, so the text is laid out and its fonts asked for, then
`document.fonts.ready`, for at most 4 s): on a 1.6 Mbit/s link with 150 ms each way the field's
584 kB and Colyseus's 174 kB started with the fonts and shared the link, and headings showed in the
fallback font for about 0.75 s (nothing moved: CLS 0). The components in `index.tsx` wait behind a
placeholder of the field's own size (a soft box; for the game and practice one quiet line), so
nothing on the page moves when it arrives. Once the chunk is here they draw it directly instead of
through `React.lazy`: a lazy component suspends on its first draw even when its module has arrived,
and React then holds the placeholder for about 300 ms, which showed as a blank moment after "Start
the practice round" and after "Start". A chunk that does not load is tried twice more (after 1
and 3 s), then the place says "This part of the page could not be loaded." with "Reload the page"
(the session is on the server, so nothing is lost).

Pixi loads its browser extensions and the renderer it picks with `import()` at the first init.
`stage.ts` imports the extensions (`pixi.js/browser`) and tells Pixi not to import them again
(`skipExtensionImports`), and it names `WebGLRenderer` and `CanvasRenderer` (in `stats()`, which
says which one is drawing), so all their code comes with the field's chunk. Pixi still asks for the
renderer it picks with `import()`, and the bundle answers that with a re-export stub of about 50
bytes (`WebGLRenderer-*.js` or `CanvasRenderer-*.js`), fetched at the first init of the page. That
fetch can fail when the network is away for a moment (it did when the server restarted just as the
waiting room opened, and with the browser offline right after "I agree"): `app.init` then rejects,
and the field stayed blank for good. `FieldCanvas` now tries to make the stage again after 1 and
3 s, as the chunk is tried, each time with a new stage (browsers fetch a module again after a
failed `import()`; checked in Chromium, Firefox and WebKit), and then says "This part of the page
could not be loaded." with "Reload the page" in the field's place (outlined, as the page has its
own main button; likewise the chunk's own Reload is outlined wherever the field sits inside a page,
and filled only for the game and the practice round, which are the whole screen). Nothing is thrown. Once a stage has been made, later ones fetch nothing. If the
label font (IBM Plex Sans 600) cannot be fetched, the labels keep the fallback font. Pixi's WebGPU
renderer is never asked for and stays a chunk that is not downloaded. Colyseus (the SDK, its schema
and msgpackr) is also loaded with `import()` by the waiting room and comes with the game, not with
the first screens.

Production build, before and after (raw / gzipped, kB):

| chunk | before | after |
|---|---|---|
| entry (`index-*.js`, loaded on every page) | 958 / 290 | 439 / 136 |
| field (`live-*.js`: PixiJS, the game, renderers) | in the entry, and Pixi's own chunks (191 / 53 with WebGL, 280 / 81 with the canvas renderer) fetched at the first init | 577 / 165 |
| Colyseus (`client-*.js`) | in the entry | 173 / 54 |
| admin (`admin-*.js`, `/admin` only) | in the entry | 50 / 15 |
| entry CSS | 37 / 7 | 22 / 5 (admin 11 / 3 and field 4 / 1 come with their chunks) |
| play page entry (`play-*.js`, `play.html`, the play site only; built on its own, see below) | none | 487 / 152, CSS 28 / 6 |

The play site's page (`play.html`, `src/play/main.tsx`) is a second Vite build into the same
`dist/` (`npm run build` runs `vite build && vite build --mode play`; the second adds its files and
keeps the first's). Built apart, the two pages share no chunk: with both as inputs of one build,
the bundler moved everything they have in common into a chunk that both load, and the studies'
first download grew from 455 to 483 kB (raw) for code only the play page uses (the instruction
builder and its demo recorder). The two sites never share a browser cache, so nothing is lost by
building them apart. `test/play/entries.test.ts` checks that nothing the studies' entry imports
reaches `src/play/`. With the play site in, the studies' entry is 455.6 / 143.0 kB (455.3 / 142.9
before: the shared `screens/InstructionPages.tsx` and `net/api.ts`'s `requestJson`), and the
field's chunk 594.2 / 172.7 kB (593.6 / 172.5 before: the HUD's names and "Leave the game"). On
26 December, after the play site's growth note, out line and seat note, the field's chunk is
596.8 / 173.7 kB and the studies' entry 456.4 / 143.3 kB (it holds none of that code; the
difference came with `@river/shared`). After the play site's name, credit, starting oranges and
the held growth note (later on 26 December), the field's chunk is 597.0 / 173.7 kB in the studies'
build (597.8 / 174.1 kB in the play page's) and the studies' entry 458.1 / 143.9 kB, again from
`@river/shared` (the play file's new fields, their defaults and checks), not from play code. The
play page loads the field's chunk after its fonts too: its first page shows the orchard picture.

## The renderer

Every picture of the field is a **FieldStage** fed by a **FieldSource**. Once per display frame the
stage calls `source.fill(now, frame)`, which writes the players (positions, facing, alive, on the
field, away, computer, frozen) and the items into a reused `FieldFrame`, and `source.takeEffects`.
Four sources exist: `NetGame` (live game and spectator), `LocalGame` (practice, demos, harness),
`OrchardScene` (the waiting-screen picture). The stage never knows where a frame came from.

- **Fit and sharpness.** `FieldCanvas` measures its box with a ResizeObserver and sizes the canvas to
  the largest rectangle with the field's proportions (`fittedSize`). The view is the ground (the
  cells grown to hold every player circle and the own player's ring at the bounds) plus a small
  margin for its shadow (`FIELD_MARGINS`); labels stay on the ground. The game screens put the field
  at the top of the space under the HUD (`align="top"`); cards, the focus veil and the quiet line are
  `FieldCanvas` children, laid over the field itself. The demo, the waiting picture and the
  spectator view sit in boxes that take their height from `aspect-ratio` (the demo's also from a
  `max-height`); there the `FieldCanvas` fills its box absolutely (`field.css`). With `height: 100%`
  instead, WebKit took the percentage against such a height as indefinite, so the field took its
  canvas's height: in Safari the demo canvas was drawn about twice too large and covered Back and
  Next. Out of flow, the canvas's pixel size also never holds its box or a grid track open, so the
  spectator field shrinks with its column when the admin window narrows.
  Pixi renders at `devicePixelRatio` (capped at 2.5) with `autoDensity`, except without a GPU
  (`density.ts`): with Pixi's canvas renderer, or WebGL whose renderer name says it is software
  (SwiftShader, llvmpipe, softpipe, WARP, the basic render driver), the field is drawn at density 1.
  The name is the plain `RENDERER` where it names the GPU (Firefox), and is read through
  `WEBGL_debug_renderer_info` only where the plain one names the browser (Chromium and WebKit say
  `WebKit WebGL`): Firefox warns in the console that the extension is deprecated, and asking for it
  there failed the browser suite's console check. Without a GPU every device pixel is the CPU's
  work: with WebGL off, 4x CPU throttling and DPR 2 the practice round ran at 16.8 frames a second
  and the game at 15.0 (about 106 long tasks in 7 s, script only 2.5 to 5% of the main thread), and
  at density 1 at 59.1 and 58.4 with none. The stage decides once Pixi has chosen its renderer and resizes it to
  that density before the first frame; `stats()` gives the renderer, its name, whether it is
  software and the density. Headless Chromium draws with SwiftShader, so its screenshots are at
  density 1 too. Every texture is drawn with Canvas 2D at device pixels and marked with that
  resolution, so it shows 1:1. After a resize the sprites scale at once and the textures are
  redrawn when resizing pauses (160 ms).
- **Layers**, bottom to top: the ground (one baked texture: grass with soft canopy shadows at the
  field's edges, sandy banks, worn grass elsewhere, the river bed, reeds, fences and rocks), the water
  (two `TilingSprite`s per river with soft light streaks, drifting downstream at different speeds),
  items, ripples and bursts, characters, letter tags, pulses, and the word You on top (so the own
  character is always findable).
- **Labels** (`labels.ts`). Each frame, You is placed first (above the own character, below it at
  the top edge), then each letter (below its character; the own letter keeps clear of You). A label
  takes the first side, in order below, above, right, left, that covers no character and no label
  placed before it and stays on the ground. One moved aside goes back once its first side has been
  free for 20 frames, so labels do not flicker; a character that jumps (a new round, a demo starting
  over) starts afresh. Only when every side covers someone is a label drawn at 60%. Labels are
  0.82 units high (about 20 CSS px on a laptop-sized field), within 16 and 24 px.
- **The play site's labels** (`playLabels` on `GameScreen`, `PracticeScreen`, `Demo`,
  `OrchardPicture` and `FieldCanvas`, then `StageOptions.playLabels` and `PlayerLayer`; the studies
  never set it, so their field is as it was). The own character has one tag, "You, A" (bold, as
  You), above it first (`ONE_TAG_SIDES`: above, below, right, left), in the top layer, and no
  letter tag; one label to place where two crowded each other. And `placeLabels(..., further)`:
  when every side covers something, each side is tried again moved along it, past the character's
  corner (by half the label's length along that side and the character's radius), either way, then
  out by the label's height, straight and either way along (`NUDGES`); the first free place wins,
  the least covered one when none is, and a moved label keeps its place, as a moved side does,
  until its first free place has been free for 20 frames. While a side is free it places labels
  exactly as the studies' labels do.
- **Hot path.** Items and effects are pooled; per-frame code reuses objects and arrays (no closures,
  no string building; labels are baked once per text). With 4 players and 56 items at 1920 x 1080
  and density 2 the stage's own work is 0.05 to 0.14 ms a frame (worst 0.4 ms), frames are a steady
  16.7 ms and there are no long tasks (Chromium with GPU). Pixi asks for WebGL with
  `failIfMajorPerformanceCaveat`, meant to fall back to its canvas renderer where WebGL would only
  be emulated in software. That works only where the browser flags its software WebGL: headless
  Chromium's SwiftShader (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device ...))`) passes the
  strict check, so Pixi runs WebGL in software there, at 15 to 20 frames a second (frame p50 57 ms)
  with about 600 long tasks a minute (the net suite's software-GL run, `NET_SOFTWARE_GL=1`), which
  is why the renderer's name is now checked as well (Fit and sharpness, above).
- **Cleanup.** The stage destroys its textures, layers and the Application on unmount; a stage whose
  async init finishes after unmount destroys itself. `onStage` hears `null` when the stage goes, and
  `stats()` on a destroyed stage gives zeros. Drawing pauses when the canvas is off screen
  (IntersectionObserver) or `playing` is false. A frame drawn once and left on screen (a still
  picture, a paused stage after a resize) shows new items fully grown.
- **Reduced motion.** No water drift, no bobbing, no blinking, no grow-in or flying particles: items
  fade in, a pop is a brief fading ring, a character that goes out fades without shrinking. The
  waiting picture becomes a still. Movement of the characters themselves is kept (it is the game).
- **Dark pages.** The field keeps its colours (it is a picture) and is dimmed to 86% brightness on a
  dark page so it does not glare. Everything outside the canvas uses the tokens.

## The look, and why

- **Ground.** Soft sage grass (`#a3c78c`) with faint blade strokes, a few patches of light, and the
  shade of trees just beyond the field: canopies centred on or past the field's outer edges (never
  in the middle, where a dark patch would read as a place that matters), each a soft shape with a
  broken leafy rim and small gaps of light, laid on the grass at 9%. Sand (`#ead9ad`) with grain
  and small pebbles, damp sand around the water, clumps of upright reeds (a few with cattail heads)
  every one to two units along the shore, a fringe of grass tufts where the orchard meets other
  ground, and land that is neither orchard nor near water drawn as paler worn grass (the path
  between two orchards). Calm water (`#6fb0c4`): shallows at the banks, deeper toward the middle, a
  thin foam line, slow streaks. Fences are thin walls (0.75 or less); thicker walls are boulders: an
  uneven rounded stone filling the wall (a long wall becomes a row of them, so what is drawn is what
  blocks) with a darker underside, a contact shadow, a short crack or two, grass at its foot, and
  sometimes a small loose stone beside it.
- **Items.** Oranges are round with a radial shine, pores, a stem and a small leaf, a firm rim and
  contact shadow (so they stand off the grass also where their lightness is the grass's, as in
  greyscale); they grow in with a little overshoot. Trash is a bottle, a can or a bag (by item id),
  each with a round wet shadow and a faint ring, lying at its own angle (from its id, within 45
  degrees either way), bobbing and turning slowly. The bag is a thin, see-through pale blue-grey bag
  with two loop handles and straight creases, and no dark outline: on the field a dark outline marks
  a character, and the bag must never pass for the ivory player. Item size follows `sizes.orange`
  and `sizes.trash` (by the larger side of each). Trash is drawn at least as large as what can be
  touched (`item-art.ts`): a piece is taken when a player's circle overlaps its touch rectangle, and
  the drawings were smaller than that (measured from the baked textures at 1280 x 800: bottle 1.00
  x 0.38, can 0.76 x 0.48, bag 0.76 x 0.76 units against a touch size of 1 x 1), so on a laptop
  they read as specks and were taken before the player seemed to reach them. Each drawing is now
  scaled up as a whole (bottle 1.2, can 1.45, bag 1.4: 1.15 x 0.48, 1.15 x 0.76 and 1.05 x 1.05
  measured), so the box it covers is at least as wide or as tall as the touch rectangle at every
  angle it lies at, and its wet patch is as wide as the touch size. Oranges are drawn 1.15 across
  against a touch size of 1.5 (the round fruit inside the square), as before.
- **Characters.** Round bodies with a soft highlight, a thin light inner rim and a firm dark outline
  (at least 2 CSS px), and two eyes that ease toward the way they are going and blink now and then.
  The rim and outline together separate every body from grass, sand and water in every kind of
  colour vision: a body whose colour matches the ground (cornflower on deep water and lilac on grass
  in tritanopia and greyscale) still has a dark line and a light line around it. A letter tag for
  each; for the own character a white ring and the word You. The ring is a white line (2 CSS px
  or more) with a thin dark edge on each side, held off the body by a band of the ground
  (`RING_GAP`, 0.18 units, about 4 px on a laptop), so it stays clear of the near-white body and
  the two never read as one white blob. Away players are drawn faint with
  "B (away)"; disclosed computer players read "B (computer)"; a frozen player has a pale dashed
  halo; a player who is out fades away.
- **Effects.** An eaten orange pops in a small burst of orange and leaf flecks thrown away from the
  eater, with a soft ring; cleaned trash leaves two flat ripples; a key press that reaches someone is
  a pale pulse on the target (and on the presser when this viewer may know who it was), and is said
  in words over the field (HUD, below). In the instruction demo of the punish key a faint dashed
  circle around the presser (`frame.reach`, drawn under the characters at the key's `range`) shows
  how far it reaches.

**Player colours** (seat order): cornflower `#7488f0`, ivory `#f8f7f2`, charcoal `#2f2b36`,
violet `#6646a8`, lilac `#c9b8f5`; seats past five repeat them and keep their letters. The rules:
easy to tell apart for colour-blind players, clear on grass and on water, never like an orange, no
red, green and fuchsia side by side. All five are cool or neutral, so the only warm, saturated
things on the field are the oranges, which helps the eye find them. Every pair differs in lightness
as well as hue (cornflower L 66, ivory 98, charcoal 30, violet 48, lilac 82 in OKLab), because under
protanopia and deuteranopia the cool hues collapse toward blue and only lightness and the blue to
yellow axis remain. The candidates were scored with a script (Machado 2009 simulation, severity 1,
OKLab distance x 100): the worst pair among the first four is 17.8 under normal vision and the three
simulations and 16.8 in greyscale; the fifth (lilac) brings them to 15.8 and 16.0. Distance from the
orange is at least 24 under normal vision and the three simulations for the first four (16 for
lilac). In greyscale cornflower and lilac come close to the orange in lightness (10 and 6), where
the leaf, the outline and the eyes still tell them apart. Screenshots
under all three simulations and greyscale were checked by eye. The letters carry identity whatever
the colours do, and match the HUD's list.

Against the ground, two colours come close in tritanopia and greyscale: cornflower on deep water
(OKLab distance 3.2 and 2.2) and lilac on grass (4.2 and 1.4). The colours were kept and the
outline and inner rim do that work, because colour alone cannot: in greyscale the ground spans
lightness 66 to 88, and five colours at least 15 apart need the whole ladder from 30 to 98, so any
shift that clears the ground by 10 brings a pair under 15. A search over cornflower and lilac
(OKLCH lightness, chroma and hue, keeping every pair at 15.5 or more in all five views) found at
most 3 points to gain against the ground in the worst view, by moving cornflower toward violet.

## Live game: interpolation and prediction

`GameConnection` joins with `colyseus().joinById(ticket.roomId, { token, tab })`, wires the room's
messages into a `NetGame`, and owns reconnection (below). `NetGame` turns messages into frames.

**Others, about 100 ms in the past.** Each `state` (GameSnapshot) goes into a `SnapshotBuffer`
keyed on `serverTime`. `ServerClock` keeps `serverTime - arrival` for the last 2.5 s; the largest is
the least delayed message, which gives the server time as the freshest message would show it, and
the 90th percentile of how late the others were is the jitter. Others are drawn at
`serverNow - delay`, with `delay = clamp(jitter + snapshot gap + 10 ms, 100, 300)`: 100 ms on a
steady network, more on a jittery one so the two snapshots around the drawing time have usually
arrived. The render clock only moves forward, at the local pace give or take 10% while it catches
up, and jumps only when more than 500 ms off. Between two snapshots a player is interpolated; past
the newest it is carried on by up to 1.5 gaps; a move too long to be walking (a new round, coming
back to the field) is shown as the old place, then the new.

**Items** appear as soon as a snapshot has them. One the server removed stays until the drawing time
reaches that snapshot, so another player is seen to reach the orange before it goes; one the own
player took goes at once (`ItemTimeline`). The pop or ripple plays when the item leaves the frame.
Items appear and go only on the server's word, never on a predicted touch.

**The own player, predicted.** `OwnPredictor` runs the engine's own `predictTick` (the same
`applyPress` and `movePlayer` as `step()`) every tick. It holds the server's last word
(`self.me` at `me.tick`, `lastSeq`, `frozenTicks`, health, plus the round and phase of the
snapshot that came with that `self`) and the presses not yet applied (`seq > lastSeq`), each with
the tick at which it was predicted. On every word it restarts from `me` and replays, tick by tick
up to the predicted tick, the unapplied presses at their ticks (presses the server has not applied
by `me.tick` go into `me.tick + 1`). Countdown, the end of play, freezes and being out are respected
tick by tick. The drawn position is interpolated between the last two predicted ticks; after a
correction the difference between where it was drawn and where it now is goes into a blend that
fades with a 30 ms time constant (gone in about 100 ms); a difference over 1.5 units snaps.

- **Which word.** A `self` belongs to the round of the snapshot just before it (the server sends
  `state` then `self` each tick), so a new round's snapshot never pairs with the old round's `self`.
  A word older than the one held (same round, earlier tick) is ignored: it can only be late.
- **Dropped connections.** At the drop, the unacknowledged presses that cannot have reached the
  server are given up and the held `self` is replayed once without them (`giveUpLost`). A press is
  given up when the held `self` is about a tick 3 or more past the one the press was predicted for
  (presses land within two ticks of it nearly always, so the server had not got it: the link had
  gone quiet that way first); when it was made less than half a round trip ago (it was still on its
  way, and a cut loses it); and when it was made longer ago than its answer usually takes (the
  median round trip of the last pongs and half a tick: it was lost before the drop). Before, such a
  press kept steering the own character for the whole outage while the server moved it on in its
  last direction, and the first `self` after it moved the character by 5 to 49 units (net suite,
  browser-recovery). A press in between most likely got there and its answer was lost; it stays.
  Ages are in real time: the predicted ticks run up to 10% slow or fast while they are steered, and
  counted in them a press made 402 ms before the drop, with a 351 ms round trip on a busy machine,
  was 11 ticks old, inside the 11.03-tick window; it was kept and the reconnection snapped the
  character 37 units. Within about a tick of one round trip nothing the page has tells a press that
  never got there from one whose answer was lost in the cut, so a link that goes quiet only that
  long before it drops can still end in such a jump; the net test therefore keeps the link quiet
  for 800 ms, twice the proxy's longest round trip, and the unit tests cover the edge with exact
  timings. The drop itself then moves the character back by what the lost press did, once: 3 to 4
  units, whether the link was quiet for 400 or 800 ms, as each `self` meanwhile replays the press
  from its own tick. From then until the first `self` on the new connection, the held `self` is not
  replayed from: it does not know about presses the server applied but did not answer, and
  replaying from it drew the player for a few frames where it would have been without them.
  Meanwhile the prediction goes on from what it has, and the first new `self` corrects it once.
- **Running out of health.** With the own health shown, the prediction knows the tick in which it
  runs out (the engine takes the loss on each full second of play, after movement) and stops the
  player there instead of walking on. When the server says the player is out, the own character
  stays where the server stopped it and fades from there; after a round too it stays where the round
  ended it, not where the delayed snapshots still show it walking.

**How far ahead.** The prediction runs `lead` ticks ahead of the newest tick the server has shown
(estimated from the clock). Until the first key press it follows the pongs: the server's clock when
it got a ping, less this browser's estimate of the server's clock when it sent it, is exactly how
many ticks ahead a press made now lands, whatever the delays each way. The lead is the median of
the last five pongs, each against the clock as it is known now (it sharpens as snapshots come in).
Pings go out on joining, after 350 and 800 ms, then every 2 s. From the first press on, the
acknowledged presses set it: the first `self` that covers a press has `me.tick` equal to the tick
that applied it, and the lead moves a share of the difference each time (a half, a third, then a
quarter). The lead is counted from the browser's estimate of the server's clock, which moves when
a less delayed message comes or the best one leaves its window; where a press lands does not move
with it, so the lead moves the other way by as much (`shiftLead`). Without that, a lead worked out
in the first second, while the page was busy drawing the field for the first time and messages
were handled late, was several ticks off once the estimate settled, and the first turns of play
landed 3 to 6 ticks away from where they were drawn (jumps of 1.9 to 2.7 units as play began, in 5
of 14 measured page runs; the case is `test/field/net-game.test.ts`). The predicted tick advances
at real-time pace, nudged up to 10% faster or slower toward its target, and jumps when more than 3
ticks off. A key press first brings the prediction up to the current moment, so it lands on the
tick it was made in.

**Checked against the engine** (`test/field/reconcile.test.ts`, `prediction.test.ts`): a server
running the engine sends views through a network with 150 ms +- 50 ms each way (order kept). Over
1,500 ticks of random presses on the walled map, 87% of frames are exact, 90% within 0.38 units and
98% within 0.75 of where the server put the player at the predicted tick, and none is off by 1.2;
once the presses are acknowledged the prediction equals the server's position to 1e-9 on every tick
(no drift). With three bots walking about and blocking, 90% of frames are within 0.4 units. Other
tests: a turn whose answer is cut off by a dropped connection never draws the player off the
server's path (each jump lands on the server's word); with timers that fire on coarse 4 ms steps
the messages stay in order; the first press, from the pongs alone, is off by 0.5 units at the median
(the press's own delay of +-50 ms; the round-trip formula used before gave twice that); running out
of health stops the player exactly where the server does.

**In the browser** through the harness's simulated network (`motion.mjs` style recordings of every
frame against the simulated server's own player): at 150 ms +- 50 ms with cuts, the own player moves
at 8.0 units a second at the median (p10 7.7, p90 8.2), stays within 0.08 units of the server's
path at the median and 0.54 at p98 away from cuts, with no correction away from cuts and none
after the first seconds; at 20 ms there is no correction at all. After a cut there is one
correction onto the server's word, as big as how differently the player went meanwhile (during a
cut the others stand still on screen and the prediction stops at them).

**Against the real server** through a TCP proxy that adds 150 ms +- 50 ms (`tests/e2e/net`,
browser-net), the uplink has more jitter than the harness's simulated network, and that changes
the picture away from cuts: there are 57 to 121 corrections a minute (about one per turn), of 0.27
to 1.07 units, all blended. The server applies a press on the tick it arrives, and that tick lands
around the predicted one: on it 31% of the time, one tick off 49%, two ticks 14%, three or four 3%.
A turn that lands n ticks from the predicted one puts the player n times one tick of movement
(0.27 units) off the predicted path, which is the size of the corrections measured. This is
inherent to applying input on arrival, not a fault of the prediction.

The test judges the page away from disturbances: its own drops, the planned cuts and stalls, and
stretches when the server or the proxies did not run on time. On a busy machine the server once
fell 0.7 s behind its own schedule, and the proxies (which run in the test's own process) held
states for 0.8 s, so for over a second no snapshot could reach the page; that says nothing about
the page. `net/metrics.ts` finds the server's stalls from the send time it stamps on every state
(`serverStalls`: a state more than 100 ms behind its tick's due time), and the test finds its own
with a 10 ms timer (`net/stall-watch.ts`, 100 ms or more late). Both are in the report. How the
server keeps its pace under load is the load test's to check.

Jumps of the own player while another player is within 3 units are counted on their own
(`snappedNearOthers`), not with the jumps the test judges. Players block each other, and the
others are drawn about 100 ms in the past while the own player is predicted in the present, so
whether one stops the other is only known when the server says. In two runs where the two pages'
random walks met, all six jumps away from the planned trouble came within 2 units of the other
player, with the server on time and normal trips.

## Input, focus and reconnection

- Arrow keys and WASD, and the punish key (`punishment.key`, a KeyboardEvent code) when punishment is
  on. While the field is live, those keys and Space and Page Up/Down do not scroll the page; key
  repeat is ignored; keys with Ctrl, Alt or Meta are left to the browser.
- `seq` grows by one per press and never goes back. After the SDK reconnects it simply continues;
  after a fresh join (a new tab, or a join after the SDK gave up) presses wait for the first `self`
  and continue above its `lastSeq` (up to 4 presses are held meanwhile).
- Losing window focus or hiding the tab during the countdown or play shows "Click here to keep
  playing" and sends `visibility { hidden: true, reason }`, `reason` being `hidden` when the tab is
  hidden and `blur` when only the window lost focus; `{ hidden: false }` when both are back. Only a
  change of `hidden` is sent (the window losing focus and then the tab being hidden is one message);
  after a reconnection it is said again, with the reason as it is then. The practice round waits
  while the window is away.
- Ping on joining, after 350 and 800 ms, then every 2 s, each with the last round trip measured
  (`rtt`, for the server's connection log). The SDK's automatic reconnection is used first, set up
  the same way for the game and the waiting room (`RECONNECTION` in `game/room.ts`): `minUptime` 0,
  so a drop in the first seconds is retried too (the waiting room did not, and its page joined again
  after a pause with the lost banner); waits that stop growing at 1 s instead of 5 s; and 58 tries,
  so the SDK keeps trying about as long as before (about a minute). With the SDK's own waits (0.2,
  0.4, 0.8, 1.6, 3.2, then 5 s) the game came back 2.8 to 3.3 s after the network did; now 1.5 to
  1.7 s (3.5 s outage through 150 ms +- 50 ms, 6 runs). While the connection is down presses are
  dropped (they could only arrive late) and unacknowledged presses are forgotten. If the SDK gives
  up (`onLeave` without consent), the screen joins again with the token every 0.5 to 8 s for two
  minutes, then offers "Try again". Matchmaking codes 522 and 524 mean the room is gone (the game
  ended while away, or the server stopped and started again): the screen calls `checkSession()`, the
  flow asks `GET /api/session` at once, and the screen it lands on says what happened (after a crash
  and restart, the done screen with "The game had to stop", about 1.5 s after the server is back).
  The room closing with code 4000 and no `end` or notice before it is the same: the room is gone
  (the server closed it while the results were still being saved). If the session still says
  'game', the screen says "The game has ended" with "Saving the results. This can take a moment."
  and no button (Continue could only ask the same again: before, it did, and the page went round in
  a loop), and asks again every 3 s; the flow moves on as soon as the session does. Likewise when the
  field says the game is over and no `end` has come within 5 s (the server can take seconds to save
  the end when writes fail): the card says "Saving the results. This can take a moment." and the
  session is asked every 3 s; an `end` that comes meanwhile shows the result as usual. Asking about
  the same game leaves the game screen as it is (the controller keeps the screen object when the
  session is at the same game, so the screen is not given new settings and does not join again).
  Without `checkSession` (the dev harness) a gone room says "The game has ended" at once, with a
  Continue that calls `onEnd({ reason: 'time', next: 'post' })`.
- **A link that goes silent.** A laptop that sleeps, or Wi-Fi that passes nothing, can leave the
  socket open with nothing coming through: the server drops the browser after 6 to 9 s, but the
  page heard nothing (Chrome finds out after about 45 s, Firefox after up to about 10 minutes), so
  the waiting page went on saying "1 of 2 players are here" while the queue had stopped counting it,
  and the game froze with no Reconnecting card. `net/liveness.ts` notes when each message comes. The
  game room sends `state` every tick in the countdown, play and breaks (nothing once the game is
  over), so nothing for 2 s while live means the link is gone; the waiting room sends `status` every
  second, so 4 s. Then the screen says so (the game's Reconnecting card after its usual 600 ms; the
  waiting room's banner at once) and the socket is closed with `CloseCode.MAY_TRY_RECONNECT`
  (4010), which makes the SDK report the drop and reconnect at once, as it does when the browser
  goes offline (0.18 SDK: `WebSocketTransport.close` calls the close handler itself for that code;
  `room.leave(false)` closes with no code and waits for the close handshake, which a silent link
  cannot finish). The server takes 4010 as a drop, so the seat or the place in the queue is kept for
  the reconnection. The check runs every 500 ms; a check that comes more than a second late (the
  computer slept, the tab was frozen), the page being shown again and the browser going online all
  wait 1 s before judging, so messages the browser held are handled first. A message that comes
  after the screen said it was reconnecting, with no drop from the SDK, puts it back to live.
  The SDK's reconnection can itself get stuck: an attempt whose socket opened while the link was
  still silent waits for an answer for good (seen with a socket made silent through a Playwright
  route: the page stayed on "Reconnecting" after the link came back). Its attempts that cannot
  connect fail at once and are tried again within a second, so one attempt that has gone on for
  6 s (`reconnection.retryCount` not moving) is given up, and the screen joins again with the
  session token, which gets the same seat or place (as when the SDK gives up). A fresh join that
  has no answer in 10 s is given up and tried again (and left if it answers later). Through that
  route, a game whose socket and every new one were silent for 5 s showed the Reconnecting card
  about 3 s in and was back about 5 s after the link was. A join the server refuses (code 525: an old tab,
  or the session moved on from the game) shows nothing over the field and calls `onRefused()` at
  once; the flow asks `GET /api/session`, and the screen it lands on says what happened (the
  takeover screen, the done screen, or the questions after the game with "The game is over.").
- Continue on a result (the game's, the practice round's, and the one after running out of health
  with `whenOut: leave`) can be pressed only 1 s after the card appears, then takes focus; until
  then the button is disabled, a control that had the focus (the sound toggle) loses it, and
  Space, Enter, the arrows, Page Up/Down and the punish key are held. Before, Space pressed as play ended (in a punishment condition, often) clicked Continue on
  its keyup and the participant never saw the result; preventing the keydown does not reliably stop
  a button's activation on keyup, so the button is not focused and not enabled instead.
- Continue on the result goes on once: the button is disabled and busy until the flow's
  `GET /api/session` has settled (it is enabled again only if the screen is still there). Before,
  each click started that request again and the newest answer always won, so a page clicked every
  50 ms on a slow link stayed on the game and reached the rate limit for its address. An `end`
  that comes again after a reconnection shows the same result and does nothing more.
- `GameView` makes one `GameConnection` per run of its effect and listens to that one only: closing
  it (when the screen goes, or when React's StrictMode runs the effect twice in dev) says `closed`,
  which must not reach the next connection, and each new connection starts the screen at `joining`.
  So "Joining the game" shows after 600 ms of joining in dev and in production alike.
- Notices: `server_restarting` shows a quiet line while the connection comes back; `taken_over` and
  `interrupted` end the connection and go to `onNotice`.

## HUD

`hud/model.ts` derives what may show from the settings and the private view, and checks both: a
field shows only if the view has it and the hud setting allows it (tested with forged views). Time
left (only with `hud.timer`; the countdown and the break always count down), round n of m (only
with more rounds), your letter and colour, your points (`hud.scores` own or all), health (starvation
and `hud.ownHealth`; under 10 the label says "Health: low" and the fill turns the accent colour, no
red and no flashing), trash removed (`hud.cleaned`), the others by letter and colour with exactly what
`hud` lets this seat see, and the punish key's state ("Space ready", "Space in 3 s") when this seat
may use it and is not out. Players' colours outside the canvas (the HUD, the result, the admin pages) are
`ui/PlayerDot`: a 16 px ball drawn like the characters, with a soft highlight, the darker side, a
thin light rim inside a firm outline (dark on a light page, light on a dark one) and a little
shadow, so the near-white seat reads as a filled colour and not as an empty circle. The others' list is headed "Others' points" (or health, or trash removed) with one
number each, beside the rest; when every other player (two or more) is a disclosed computer player
it is headed "Computer players' points" and the chips leave out "(computer)", which each chip's
accessible name still says (with health and three "(computer)" chips the bar took two rows at
1280 px, and pushed the field down by about 55 px); when each has several values it reads in words ("B 2 points, health
30, 0 removed") on a row of its own, so the sound and end buttons never wrap. The sound toggle says
what a press does ("Turn sound off"), as on the flow screens, and has the same size and centre line
as the end button. The HUD store re-renders only when something shown changes. Over the field: the
countdown, the break, the result with one Continue button (`onEnd`), the focus veil, plain messages
about the connection, and a quiet line inside the field's top edge when you are out or cannot move,
or a key press reached someone. The countdown is a compact line at the field's top edge ("Starting
in 3", a rule, then the keys), not a card in its middle: at 1280 x 800 the card covered about 31%
of the field's width and 46% of the orchard's height, and a player starting under it (about one in
seven) was a faint ghost behind it. Cards and the quiet line are opaque (`--paper`); the oranges and
labels showed through the result before.

- **Out of health** says "You ran out of health. You can watch until the game ends." or, before the
  last of several rounds that revive everyone (`reviveEachRound`, `whenOut: watch`), "You ran out
  of health. You play again in the next round." (they came back in round 2 to a character that
  stood still and starved; it is kept to two short sentences so it fits on a small field at 200%
  zoom). With `whenOut: leave`, "You ran out of health."
- **A key press that reached someone** (`hud/punish.ts`), from the `fx` the server sends this seat
  (`punishment.reveal` decides what it holds), for 3 s, and while the freeze it brought lasts. The
  key is named as in a sentence ("the space bar", "the X key"), and the rule itself never: the
  player it reached reads "A pressed the space bar. You lost 3 points." (or "Someone pressed..."
  with reveal none; "You cannot move for 3 seconds." with a freeze, the count going down with the
  HUD's in the same line, so the two never take turns); the presser "You pressed the space bar. B
  lost 3 points. It cost you 1 point."; with reveal everyone the others "A pressed the space bar
  near B." A player's own news is not pushed aside by others'. The live region says it once, with
  the seconds of the press. When the press changed this player's points, "−3" (or "−1") floats
  beside "Your points" for 1.2 s (just a fade with reduced motion; hidden from screen readers, as
  the line says it). The practice round says the same, from the engine's events filtered as the
  server would (`eventsVisibleTo`). Before, the only cue was a pale ring for 650 ms, while the
  instructions promise that the player it affects is told who pressed.
- **The result.** With several rounds and no carry-over the score in play is the round's, but the
  total is what is paid: "You scored 6 points in all: 2 and 4.", and the rows are headed "Points in
  round 2". "Everyone ran out of health." is "You ran out of health." in a game of one (a practice
  round alone). Disclosed computer players read "B (computer)" in the result's rows and the HUD's
  chips (visible text and accessible name), as on the field (`isBot` in the public view, which is
  true only with `bots.disclose`).
- **The play site** gives `GameScreen` six optional props that studies leave out, so a study's
  game is as before. `names` (seat to name, from the game's `players`) puts each person's name
  after their letter in the HUD's list of others and the result card's rows, in a `<bdi>` so a
  right-to-left name does not reorder the line; in a chip it is cut at 9em with an ellipsis, the
  whole name in its title and its accessible name ("Player B, Kim: 3 points"). The field keeps the
  letters (its labels are short by design). `continueLabel` is the result card's button ("See what
  each player did", "See the results"). `leave` adds "Leave the game" to the end of the bar, as
  underlined text beside the sound toggle; a press closes the room's connection first and then
  calls it, once. `outLeave` (with `leave`) puts a button with its words at the end of the
  out-of-health line ("You ran out of health. You can watch until the game ends. See the results
  now"), alone with computer players, where leaving shows the result at once; the line lets clicks
  through to the field and only its button takes them. `growthNote` says in the quiet line, while
  the game is in play and no orchard can grow an orange because of the trash in the rivers that
  feed it (`hud/model.ts` `growthStopped`, the engine's own count and `growthLimit`): "The oranges
  have stopped growing. The river holds more than 5 pieces of trash." (the number from
  `oranges.growth.maxTrash`; "too much trash" for the linear rule; never with `always`). It is the
  quietest line: being out, a key press that reached someone and a freeze come first. It shows
  once the oranges have been stopped for a second of game time (`GROWTH_NOTE_HOLD_SECONDS` in
  `hud/store.ts`), so trash at the limit for a moment does not make it blink, and goes as soon as
  they can grow. The live region says it each time it comes back, never at every state; it has
  no motion, so reduced motion changes nothing. `PracticeScreenProps.growthNote` does the same in
  the practice round (the play site's, where nobody else takes trash out). `playLabels` is the
  play site's labels (Layers, above). `startNote` goes on the countdown's line after the keys,
  in the text colour, and in the live region ("You play as B this game.", a friends' game where a
  member plays under another letter than their lobby place's). `GameScreenProps.config` is
  `Pick<PublicStudyConfig, 'condition' | 'audio'>` and `PracticeScreenProps.config` adds
  `'practice'`, so the play page passes its rules without a study config.
`HealthBar` is shared with the instruction demos. Labels in the bar, the quiet line and the footer
are 16 px, like everything else (they were 14 and 15).

The game and practice screens are a `main` landmark with one visually hidden `h1` ("The game",
"Practice round"), which takes focus when the screen starts (the button that started it has gone),
and the tab's title names the screen ("The game: The orchard game"; the flow screens' `Title` does
the same; on the play site the site is the play file's name, "The game: Clean Up", from
`SiteTitleContext`). The cards and the quiet line are not live regions themselves: each is put on the page
with its words, and screen readers often skip a region inserted with its text. Each screen keeps
one `role="status"` line mounted the whole time and puts in it what the card or line now shown
says, once: the break as "Round 1 is over. You have 3 points." without the seconds that tick on the
card (it was read again every second), "You cannot move for a few seconds." without the count. The
result's Continue, which takes focus, is described by the result's title and words instead, and the
result uses the dark pill of the flow screens (the accent fill is for Start on the ready check). A
card never leaves the field: on a short field (a laptop at 200% zoom is 640 x 400 CSS pixels) it is
tighter and scrolls within itself, so Continue can be seen and clicked and the practice footer is
not covered.

## Sound

`sound` synthesises seven small voices with WebAudio: eat (a soft rising pluck), clean (a low
bloop with a little splash), tick, go (two bell notes), ready (a gentle three-note chime), out (two
soft falling notes), end (three soft notes). Sine and triangle tones, gentle attacks, a low-pass on
each voice, master volume 0.6. The audio context is made on the first user gesture anywhere on the
page (or on `unlock()`); the mute choice is kept in `localStorage` (`river.sound.muted`). With
`configure({ enabled: false })` nothing is made and nothing plays, and `MuteToggle` renders nothing.

A sound plays only while the context runs. Game sounds that come while it does not are dropped,
since they make sense only at that moment. The two announcements wait: `play('ready', { lateMs })`
plays once the context runs, if that is within `lateMs` (the waiting screen gives the ready check's
seconds, the play site the 6 seconds its tab title shows "Your game is starting"). A context that a
gesture asked to start and that is still suspended 3 seconds later (`STUCK_MS`) counts as stuck:
the next gesture closes it and makes a new one, at most 3 times a page. Firefox shows why: when it
cannot start its audio output, the context stays suspended and `resume()` never settles. Once, on a
busy machine, no sound played on a page after a reload, in the cross-browser flow test.

## Demos and the waiting picture

`Demo` plays a `DemoScene` with `createDemoGame` and `demoInputs` in a `LocalGame`, loops after
`loopTicks`, draws `scene.map`, rings `scene.you`, lights key caps (in the accent colour) for the
shown seat's presses from the timeline (You, or the presser in a scene without You), and shows that
player's health with the game's own `HealthBar` when the scene uses health, so "Health: low" looks
the same in the instructions and in the game. The punish key's scene draws its reach around the
presser, and when the condition's press changes points (`effect.points` or `cost.points`) it shows
"Points in this example" for both players under it, with "−3" and "−1" floating beside them after
the press: before, the key cap lit, two pale rings flashed and B walked on, so the picture said
that nothing happens. Each demo says what it shows as its text alternative
(by `scene.shows`, for example "An example: your character walks into an orange and eats it."), and
"Pause the example" under it stops it (it would otherwise move for as long as the page is open;
WCAG 2.2.2). `OrchardPicture` is a quiet scene of its own (a few oranges grow in and later go, a
little trash comes and goes) at 20 frames a second, still with reduced motion. On the waiting
screen it has no players. The play site's first page and keyboard page pass `players: 4`: four
characters stand still in it (they blink), yours in the orchard with its ring and its one tag "You,
A" (`playLabels`), one computer player in the river and two in the orchard, labelled "B
(computer)" and so on, and nothing grows within a few cells of them or their labels; the text
alternative names them. `labels={false}` leaves the labels out (the link preview card,
`apps/client/dev/preview.tsx`; docs/PLAY.md, "Link previews"). On a phone or
tablet `pixi/stage.ts` takes Pixi's accessibility system out before any stage is made: it put an
empty off-screen button into the page ("select to enable accessibility for this content"), and
nothing on the field is made accessible through it (studies never draw a field there).

## Dev harness

```
npx tsx apps/client/dev/field-fixtures.ts        # writes dev/field-fixtures.json from config/
cd apps/client && npx vite --port 5174 --strictPort --bypass-lock
open http://localhost:5174/dev/field.html
```

`you=<seat>` (local mode) puts you on another seat, for example `you=2` for the near-white one.

Modes (`?mode=`): `local` (you and computer players, the same LocalPlayView as practice), `practice`,
`demos` (every demo scene of the condition), `picture`, `net` (the live GameView through
`dev/field-sim-server.ts`: the engine as server, 150 ms +- 50 ms delay, connection cuts of 1 to 4 s
about every 35 s, a third of them outlasting the SDK so the browser joins again; `net=good` for 20 ms),
`spectator`. Parameters: `condition` (any id in the fixtures, including `starvation-2024@two-orchards`
and `@inner-walls`), `seed`, `players`, `initial` (items at the start), `disclose=1`, `countdown`,
`set=path:value,...` (any setting), `chrome=0`. `window.fieldHarness` exposes the stage (stats, last
frame), the log (lines stamped with `performance.now()` in seconds) and, in net mode, the simulated
server (`sim.cut(ms, long)`, `sim.state`) and the game (`net.stats(performance.now())`: lead, delay,
jitter, predicted and server tick). The simulated network keeps each direction in order with one
queue and one timer (`DelayQueue`), as a WebSocket does; it runs in the page, so while the page
loads its timers are late too, which makes the first pings look slower than a real server's.

## Not done or worth knowing

- Tested against the engine in the page, and run against the real server (four Chromium pages
  through the whole Prolific flow, with a refresh mid-game and tab takeovers).
- A dropped connection is never invisible: once it is back the own player is corrected once, by as
  much as it went differently meanwhile (during a cut others stand still on screen, so the
  prediction stops at them while the server's players move on).
- If the own player eats an orange in the last few hundredths of a second before running out, the
  prediction has already stopped it; it moves on, with a correction, when the server's word comes.
- Frame timing was measured in Chromium only.
