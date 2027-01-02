# The stage layer

`extension/stage` is the renderer of the extension. It draws Natsume, the bubble, and tells the main
layer which parts of its window take the mouse. It runs in a sandboxed window with no Node and no file
access. The main layer owns the window, its place, and its size.

## What the page does

1. `main.ts` checks that the Live2D Cubism Core is loaded. If it is not, the page sends
   `stage.fault` (`cubism-core-missing`) and stops. It never sends `stage.ready`.
2. `stage-app.ts` starts the scene. The scene reads the manifest of the standing pose, loads the first direction,
   draws one frame, measures the drawn body, and fits it. Then the page sends `stage.ready`.
3. The rest loads in the background, one after another: the anchors of the poses, the carried pose, the sit pose, and
   then the other directions of the standing pose. Each model gets its texture on the graphics card when it is
   loaded, so the first change of pose does not stop for an upload.

### Messages

| From the main layer | What the stage does |
| --- | --- |
| `facing.set` | Wraps the yaw into one turn and picks the direction. The direction changes with 4 degrees of hysteresis, and the stage cuts to the new one with her eyes shut. |
| `expression.set` | Shows a face of the table in `performance-data.ts`, and `neutral` clears it. It can have a strength (`intensity`), a time (`holdMs`, 8 seconds without one), and `idle`. |
| `action.play` | Plays one action of the table, once. See "The whole character" below. |
| `action.end` | The action of this name ends before its time, with the same hidden change as at its end. It does nothing when another one plays by then. |
| `gaze.set` | Looks to a side for a moment: the eyes first, and the head 120 ms later. With `eyesOnly` the head stays. |
| `perform.stop` | The face and the action ease back to the plain one, and the comic marks go at once. |
| `symbol.show` | One comic mark, with no face. |
| `speech.start`, `speech.stop` | Opens and closes the mouth for the announced time. The mouth does not follow the real voice. The channel has no sound level. |
| `bubble.show`, `bubble.hide` | Shows the text, or hides it. |
| `visibility.set` | Stops drawing while the window is hidden. |
| `walk.set` | Shows her side while her window moves along an edge: `dir`, the frame of the step, the speed, whether the frame is one of the loop (`loop`), and the gait (`pace`). `dir` 0 ends the walk. See "Walking" below. |
| `motion.set` | Shows a pose for what her body does: `held` (with the speed of the pointer), `sitting` (with `board`), `air` (with the speed), `landing`, or `standing`. `impact` is a hit, and `calm` asks for no movement of the stage's own. See below. |
| `seat.hint` | The line of the seat while she is held: `hint` is dashed, `sure` is solid, `off` hides it. The ends and the height are in screen points, so the page keeps the line still while its own window moves. |

| To the main layer | When |
| --- | --- |
| `stage.ready` | After the first direction is loaded, fitted, and drawn. |
| `hit.region` | When the rectangles of the body, or the bubble, change. At most about ten times a second. |
| `drag` | A press on her body, its moves, and its end, in screen points. |
| `menu.open` | A native right click, including Control-click, inside the visible body mask. |
| `body.tap` | A single tap, with its part: head, face, body, skirt, or feet. |
| `chat.open` | A double click on her body. |
| `stage.figure` | The drawn body in window coordinates: after the first fit, and after each resize, when it changed. The body process puts her feet on a window edge by it. With the anchors read, it also has `sit` (the seat line and the soles of the sit pose), `grip` (the point of the carried pose that she is held by), and `stride` (the way of one cycle of her step). `size` is the window size that the stage laid her out in: every place in the message is in it. |
| `stage.fault` | A short code. Never a path, a title, or a text. |

## The whole character

The parameters of the model move her only a little, so an action also has `body` tracks in
`performance-data.ts`: a turn at her waist (`bend`), how far her upper body goes down (`dip`), a slide to the
side, a very small tilt, and a lift or a sink of all of her. `figure-motion.ts` turns them into a transform of
the container that holds all models, and a move of the mesh points. The numbers are written for a frame of 216 by
312 points and grow with the window.

The window is wider than the frame by 140 points on each side at the size 1 (84 at 0.6), so that hair that flies
and a body that tilts are not cut (`shared/stage-frame.ts`). Her size and place, the bubble, the line of the
seat, and the seat under her are those of the frame. The room at the sides takes no click, and her body against
the edge of a screen or on a window is measured by her figure, not by the window.

- Her bones do not give (PRO-1345). Nothing scales her: the head, the torso, the arms, the legs, and the shoes
  keep their shape in every frame, to within one percent. Only the belt band, the cloth, and the hair give.
  `rigid-body.test.ts` holds this for every action, move to music, and flight.
- `bend` turns all that is over her belt as one piece, and `dip` takes it down as one piece. `BELT`, 47 percent of
  her height over her soles, is where the waistband of the art is; the turn comes in over the narrow `BELT_BAND`
  under it, and the skirt takes up a dip down to `HEM`. An arm hangs over the belt, so its whole mesh goes with the
  upper body (`partOfMesh`, `partDeform`); her legs and shoes do not move. `mesh-deform.ts` moves the points just
  before they are drawn and puts them back after, so nothing is rendered to a texture and nothing gets blurry. The
  hit mask and the comic marks use the same move.
- It tilts about the feet while she stands, the seat line while she sits, the grip point while she is carried, and
  her middle while she flies.
- `limitBody` is the one place that holds the limits: a turn of `MAX_BEND` degrees, a dip of `MAX_DIP` of her
  height, and `MAX_RISE` up.
- What an action once said by squashing her, it says by the upper body going down behind the skirt, the head going
  down, the arms, and the knee parameters of the art; what it said by drawing her long, by rising on her toes
  (`lift`) and drawing her upper body up.
- In an idle time the eyes go first and come back first, the head starts 120 ms later, and the body 280 ms.
  Else the head starts first, the body 60 ms later, and the arms 110 ms later. They follow on springs
  (`spring.ts`), so they go a little past the place where they stop. A held action drifts a little, and each
  play differs by up to a tenth in size and speed. An action marked `mirror` also changes left and right.
- The movement of the head and the body is fed to the inputs of the physics of the model (`inertia.ts`), so
  the hair and the ribbon lag behind and go on after she stops.
- Every action except the blinks and the two glances moves her head by 6 points or more, or turns her head or body
  far, at 216 by 312. A test reads this from the table.
- `stage.figure` does not change, so the body process keeps her place, her click area at rest, and her seat.
- `keepInWindow` shrinks a transform that would leave the window. In the air it may also move her up or down.
- When she is picked up, the transform of the running action goes at once.
- With reduced motion it goes three tenths of the way.
- In a pose with the front only she cannot turn, so the two turns have `front` tracks: the head and the
  body go all the way to the side, and she slides.

## The hair

The models turn their long hair with the head as one piece, and their physics only moves the tips a little. So
the points of the hair meshes are moved too, before the bend of the figure. A lock follows the head at its root,
and gives the turn back on the way down, so that from the ears on it goes straight down.

- `hair-field.ts` is the move. It depends only on how deep a point is under the line of the roots along the
  turned head, so meshes that lie on each other move as one and no seam opens. Each lock hangs from its own
  root. The hair behind gives back all of the turn, and the fringe and the locks beside the face only a little,
  so that they do not cross the face. It gives back at most `MAX_GIVE`, and never takes a lock farther than
  `MAX_LEAN` from straight down, so that no triangle is squeezed flat in a strong wind.
- `hair-swing.ts` says which way is down now: a pendulum for the short locks and a slower one for the long ones.
  The hair is left behind when the head moves or the body turns to another direction, swings past once, softly,
  and is still again within about a second (see Soft motion below for the pieces of a lock). In the air it trails behind, and floats up in a fall. The preview page has a button for each of these. With reduced motion
  it only hangs.
- `hair-layer.ts` finds the hair of a model by the names of its meshes (`ArtMeshBackHair…` and
  `ArtMeshFrontHair…`; `HAIR_RULES` has a line for each pose) and measures it when it loads. A mesh with another
  name is left alone, so the headband, the ears, and the ribbons stay with the head.
- The hair hangs from the front only (`hairHangsAt`). In the art of the side directions the hair behind is cut
  out where the body covers it, and pieces of the clothes are painted into the same meshes. The art of the back
  has no body under the hair. So the hair of these directions stays as the model has it.
- `hair-paint.ts` finds the clothes that are painted into the hair meshes of the front: the corners of the skirt, the
  ends of the headband. It reads the textures when the model loads and knows the colors of her: the hair is warm
  brown, and the clothes are pale, blue, or yellow. The hair does not move a point of a patch of cloth. A patch on
  the head stays where the model puts it; a patch below the chin goes with the nearest mesh that is not hair, so
  that the corner of the skirt stays with the skirt. A triangle with no hair in it that joins such a patch to a
  lock is no longer drawn. A pose with
  new art of other colors needs the rule to be looked at again, or art with no clothes in the hair meshes.
- In the 3/4 and side directions (`paintFollowsAt`) the art paints a strip of the skirt, the apron, and the bow
  along their outline into the hair behind. The model moves that hair by other amounts than the clothes, so the strip
  came out as a ragged edge. There each painted point, and each point of its dim rim, goes by as much as the nearest
  point of the clothes. At rest nothing moves, and no triangle is dropped.
- How far the head is turned is read from the face mesh of each frame, not from the parameters. In the models of
  this version, one unit of `ParamAngleZ` turns the head by 1 degree (the front, carried, and sit poses) and by
  0.03 degree (the side views), and one of `ParamBodyAngleZ` by 0.3 degree (0.1 in the back view). In the
  front, carried, and sit poses the lower half of the hair behind turns less than the head: its tips follow only
  12 of 30 degrees. The measure at load finds that.
- A head at rest moves no point. The hit mask follows the hair, and the comic marks follow the head.
- The skirt and the apron do not use this.
- `hair-models.test.ts` checks every pose whose hair hangs, on the points and triangles of its model
  (`src/fixtures/hair/`): at the largest tilt and wind no triangle of the hair turns over or tears. A new pose
  needs its fixture there: the points of its hair, face, headband, and skirt meshes.

## Thrown

`flight.ts` moves her body from the motion state and the speed: the launch, the way up, the top, the way
down, a hit on a side or on the top, and a light or a hard landing. It does not change the physics of the
body process. When she falls, the arms wave, faster with the speed, and the hair and the skirt float up (the
hair by `hair-swing.ts`, see "The hair").
Over 1500 points per second she tumbles and shows one direction after another; `SPIN_SHOWS_DIRECTIONS`
turns the change of direction off, and then she only swings. The tumble is faster for a faster side speed, and
with `eta` it comes to a whole turn just as she lands. A hit on a side throws her away from it and turns her at the belt, and a hit on the
top ducks her, both by the speed into what she hits. A landing takes her upper body down, the harder the landing
the further. A catch in the air takes every offset away
within 100 ms. With `calm` it does nothing. `art` in its frame names the pose that a later picture stands
for: `rise`, `apex`, `fall`, or `land`.

## A change of direction or pose

One model is on the screen. A change is a cut (`crossfade.ts`): the new model shows and the old one is hidden in
the same frame, while her eyes are shut and her body is down. The stage waits for that 66 ms, or 24 ms while she
is thrown, flies, is caught, lands, or is carried, and it waits longer until her head is inside the limits of the
new pose. The new model starts from what the old one showed last (`handover.ts`). A request that comes meanwhile
takes the place of the one that waits.

## Comic marks

`symbols.ts` has the rules and `symbol-art.ts` the drawings, as paths on a 2D canvas (`#marks`) over her
and under the bubble. `FACE_SYMBOLS` in `shared/performances.ts` lists the marks of each face, or why it
has none. The canvas is no part of the hit region, so a press on a mark goes through.
It is displayed only while it shows a mark, so it is no layer to composite the rest of the time.

- A mark comes when a face newly appears, and goes after 2.2 seconds, however long the face stays. There
  are two at most.
- A flight has marks of its own: speed lines, stars, and dust at her feet. They go sooner.
- A face of an idle time brings none, apart from a small `zzz` for her sleep.
- A bulb comes when a time of thought ends: she begins to speak, or another face follows `thinking`.
- A mark beside the head takes a slot that the bubble does not cover, and follows her head.
- `expression.set` with `symbols: false` brings none. The goodbye before a quiet time uses it.
- They are drawn by the same ticker as she is. While one shows, the stage draws at its moving rate.

For the first 0.8 seconds of a face she does not blink, and an eye that the idle motion closes is opened.

## Weight

`pendulum.ts` has three small motions, and the scene adds them to the figure.

- **Held.** The grip stays under the pointer and her body hangs from it as a pendulum: it lags when the pointer
  sets off and swings two or three times after it stops. The scene takes the speed of the pointer from the drag,
  and a catch in the air starts it with the speed that she had. The window edge limits the angle.
- **On a window.** `motion.jolt` bends her against the change of speed of the window, and gives her knees.
- **On the swing.** When she sits down on the board, and when she leaves it, the seat and she turn by the same
  angle about the point over her on the window edge, at most 5 degrees, and die away in about 1.5 seconds. While she
  sits it moves a little once in a while. It does not move while she is calm, or with reduced motion.

With `calm` she does not hang or lean, and with reduced motion she does so less. While one of the three moves,
the stage draws at its moving rate.

## Life and texture

- **Rhythm.** `tempo.ts` has the speed curves of the actions as data, and which of them each action uses. A move
  starts slowly, goes fast, holds a beat, and comes back softly. The curves move no point of a track, so the cues
  and the turns stay in time. The head arrives first, then the chest, the hips, and the arms. The curtsy is the
  exception (the `lead` curves and `bodyFirst`): her head, chest, and knees leave at once and together, so that it
  shows in the first tenth of a second, before its art is there.
- **Face.** `face-life.ts`: the brows go first, the eyes next, the mouth last, each a little past its place. A blush
  takes about a second. Between two faces there is a short face in between. The eyes jump and then adjust, shut at
  once and open slowly, and a blink comes twice now and then. Reduced motion has none of this order.
- **Breath.** `breath.ts` replaces the breath of the motion of the art, before the physics. The face that shows
  sets how fast and how deep. While she stands, her weight moves to the other foot every 14 to 30 seconds: with
  `ParamWeightShift` on art that has it, else by a small tilt of the body. It does not while she is calm or with
  reduced motion.
- **Contact shadow.** `shadow.ts` and `shadow-view.ts`: a soft ellipse behind her, under her feet or on her seat.
  It is not part of the hit mask. She has none while she is held or in the air.
- **Skirt.** `cloth-swing.ts` has two springs that her motion kicks: the skirt blows out in a fall, goes down on a
  landing, stays behind when she sets off or leans her upper body over, and swings out on a turn. A turn at the belt
  leaves the belt where it is, so the change of that turn kicks the sway by itself (`SKIRT.leanKick`): the hem goes
  the other way, a little late. A kick comes in over `SKIRT.kickMs`, the springs take steps of the same length at
  every refresh rate, and after it passes its rest it comes back once at the most. `cloth-field.ts` puts them on the picture as one smooth move below the waist, of every mesh, so no seam
  can open, whatever is painted where. Her legs stay. The bow lags a little. In the side and back directions the
  long hair swings by the same kind of move, with the pendulum of the hair. A sitting skirt only falls in and
  spreads as she sits down.
- **One skirt, one swing.** The physics of the model swings the skirt too, by the same body angles. While the
  springs above run, the stage leaves `MODEL_SKIRT_SHARE` (none) of what the model wrote to its skirt parameters
  (`writeSkirtShare`), so that the two do not add up; the lift of a fall comes after that and stays. In a quiet
  time, in a game, in the low tier, with the skirt switched off, the model takes its skirt back over
  `SKIRT.handoverMs` while the picture of the springs goes to rest (`createSkirtBlend`), and gives it up the same
  way, so no frame jumps. With reduced motion, and on art that the stage does not swing (the seat and the air), the
  model keeps its own.
- **Soft motion.** `soft.ts`, with the rows of springs of `follow.ts`. Each lock is four pieces from its root to its
  tip, each later and wider than the one above, and the left, middle, and right of the head are not in step. The
  hem has five places, so a wave runs along it, and the frill, the apron, the bow, the cuffs, and the headband each
  come late by their own spring. In gusts the air moves the tips and the hem a little. A click on her head presses
  the hair there down, and picking her up draws the hair and the skirt down. `softness.ts` has every number. The
  governor drops the air on the battery, and the pieces too in its low tier.
- **Light on hair and cloth.** `material-light.ts` and `material-light-view.ts`. A mesh with light is drawn once,
  by a shader that gives its color as the library does and adds the light: a soft band that slides over the hair
  against the turn of her head, a glint on the gold bow while she turns, a faint rim at the sides of the blue
  skirt, and a warm light from behind in the tips of the long hair, with the color of the hour. A mesh is picked by
  its name and a texel by its color, so it needs no mask of one texture. A dark texel gets light by its own
  brightness and nothing is blurred, so lines stay as sharp. There is no second draw and the order of drawing
  stays, so what is over a mesh covers its light, the bangs cover the drawn features of her face, and the hair
  under them too. Meshes of one kind of light still go into one batch; a bow at rest has no glint and is drawn by
  the library. A clipped mesh gets none, and neither do the white apron and its frills, which have no room to get
  brighter. The points of clothes that are painted into the hair of a 3/4 or side direction, which follow the
  clothes (PRO-1272), take no light: the light of a mesh is worked out from its points as they are drawn, and the
  vertex shader is told which of them are clothes. It is off while she is calm, on the battery, in game mode, and
  as the first step of a slow machine. With reduced motion it does not move. The renderer gets its WebGL context at the first draw of a model, so the
  shader is built there, and anew after the context was lost. Where it cannot be built, every draw is left to the
  library, she is drawn without the light, and the fault report gives the log of the compiler.
- **Inner points.** A mesh of the hair or the skirt that has large triangles in its middle would fold flat where
  its neighbors bend. `mesh-refine.ts` cuts the long edges once when the model loads, and the core model gives out
  the new points. At rest the picture is the same.
- **Speed lines.** `speed-lines.ts`: behind her in a fast throw, beside her waist in a spin, and from her mouth as
  a sneeze comes out. They last a few frames. A surprise face that is a reaction shakes her once, hard and short.
- **Light of the hour.** `light.ts`: the models are multiplied by a faint warm color in the evening and a faint
  cool one late at night.
- None of the motion of these runs while she is calm or with reduced motion. The light of the hour stays.

## Walking

`walk-view.ts`. While she walks the side model of that direction shows, whatever the body yaw and the actions ask
for.

- **The turn.** From the front she turns to her side through the three-quarter direction of that side, and back the
  same way. Each direction shows for 120 ms, and each change is a cut with her eyes shut over it. The turn is over before the first step. A walk that she ends herself stands on
  its side a moment before she turns back; one that is cut short turns back at once. A turn to the other side goes
  through the front. A lift, a throw, or a seat ends the turn at once, and so does an action that answers you.
  When the three-quarter model is late or did not load, the front changes to the side in one cut with her eyes
  shut.
- **The models of the turn.** After the first frame the two three-quarter directions and the two sides load before
  the other poses, and only then does the stage tell the body her step, so her window does not set off while the
  front still shows. The three-quarter ones stay on the graphics card: two 2048 by 2048 RGBA textures, 32 MiB,
  or about 43 MiB with mipmaps. A side gives up its texture after 60 seconds off the screen, and is uploaded again
  as the walk starts. See "What stays on the graphics card".
- **The step.** The frame (`ParamWalkPhase`) comes from the body with each move of the window, and the stage does
  not go on with it by itself: the planted foot goes back in the art by 400 canvas pixels in a cycle, and the window
  goes forward by as much. `loop` in the same message sets `ParamWalkLoop`: the way with two equal steps, from the
  middle of the first cycle to the middle of the last. Art without this parameter walks as before. A cut walk keeps
  its frame and its way until the side is off the screen.
- **The upper body.** After the turn her weight moves to the side that she walks to. She leans that way in 300 ms:
  a turn of her upper body at the belt (`figure-motion.ts`), and a little of `ParamBodyAngleZ`. The head comes
  about 52 canvas pixels forward, and rocks about 13 to each side of that once on each step, so the two steps of a
  cycle are the same. On the sides her body is low where a foot comes down and high where she stands on one, and
  her head follows a little later. A hurry makes all of it larger, sleep smaller (`pace` in the message). With
  reduced motion only the steps move. The side models have no parameters for the arms, so her folded hands go with
  her body. The hit mask, the shadow, and the comic marks follow the bend, and so does the bubble.

So only her window moves her feet: the bend leaves what is near them. The hair and the skirt feel the move of the body and the way of the
window. After a walk that she ended she wobbles a little. A move to a song (`groove.ts`) waits until the turn and the
wobble are over, so the two never add up. The side models have no drawn features (`drawn-face-layer.ts` needs the
meshes of the front face), so none of them shows while she walks.

## The offline preview

`npm run preview:stage` serves the stage page on the loopback address without AIRI, with buttons for
every face, action, pose, and direction, a light and a dark ground, and three sizes. Under the stage is a small
desktop of three displays with a few windows: 「丢起来」 runs the body process on it, with her place and her trail,
and a drag with the mouse in the stage picks her up there. 「日常」 plays each scene of her own, one by one.
「自己换地方」 runs her trips there: it draws her places, where she goes next, and why. 「走路」 walks her left and
right, a click on the small desktop walks her there, and the stage can follow her window over fixed marks, to see
whether the planted foot slips; she can also walk on the spot without end, and at a quarter of the speed, to look
at her steps. 「笑脸对照墙」 (or `/?wall`, `?wall=2`, `?wall=3` in the address) puts every face that
smiles side by side, each in a stage at the size of the window (`preview/wall.ts`). 「质感」 turns the shadow,
the order of the face, the rhythm, the breath, the skirt, the light of the hour, the speed lines, the soft pieces,
the air, the soft touch, and each light on her hair and cloth off and on, to record the two next to each other. It reads the
Cubism Core from the installed official app (`--app`) and keeps it in memory. It is not part of the build.

## A pose, its directions, and the hit region

A pose is one suite: `models/natsume/<pose>/multi-angle-switch.json` lists six directions, and each has its
own model. All directions have the same canvas, so they share one scale and one place, and a turn does not
move her. The first run measures the drawn area of the front, and puts the feet on the bottom edge of the
window, because the main layer treats the bottom edge as the ground. The body takes 82 percent of the
height. The rest, above her head, is for the bubble.

One loop (`frame-loop.ts`) advances and draws the visible models, and `frame-rate.ts` picks the refreshes of
the display that are drawn: a rate is the rate of the display divided by a whole number, so the frames are
evenly apart. While something moves, the loop sees every refresh. While she only breathes, it sleeps on a timer
from one frame to the next, so the browser does not work at the rate of the display for 30 pictures a second.
It then sees one refresh for each frame, and every five seconds a row of 17, to read the rate of the display,
which changes when her window goes to another screen. A message that starts something ends the sleep, so its
first frame comes at the next refresh. Hidden, or covered so that the page is hidden, nothing is asked for.

Drawing at once when a sleep ends, and sleeping longer, were tried: on the Mac the timer then came 8 to 23 ms
late, the frames of the rest pace fell to 23 a second and were not evenly apart, so the loop does neither.

| State | 60 Hz | 120 Hz | 144 Hz |
| --- | --- | --- | --- |
| Something moves: an action or face of a reaction, speech, a swing or a lean, a mark, a walk, a change of pose. Hair, a skirt, and a small move of the idle time count only while a point of her moves by a pixel of the screen in a frame | 60 | 60 | 72 |
| Thrown | 60 | 120 | 144 |
| She only breathes (the slow motion of the art, a blink, the move of her weight, and a look that is held, are part of that), or what moves is slow | 30 | 30 | 28.8 |

What is slow is measured, not guessed from the springs (`motion-speed.ts`): every fourth point of the meshes is
followed on the screen, in pixels of the screen, not of the canvas. Under 45 pixels a second for 300 ms, the
full rate is no longer asked for; over 60 pixels a second, one pixel in a frame of 60, it is at once. Her eyes
and mouth are measured apart. The hair, the skirt, and the soft pieces go by the rest of her, so a blink does not
hold them at the full rate; a small move of the idle time goes by both.

A bend also serves one more frame while her body goes less than a pixel of the screen in two frames, at either
rate: the moves of the last bend are added to the new places of the points (`createBendMemory` in
`mesh-deform.ts`), and the hair, the skirt, and the bend of the figure are not worked out. No frame after such a
one does. The meshes themselves are new in every frame.

`governor.ts` lowers these rates:

| When | Only breathes | Moves | Thrown | Skirt and speed lines |
| --- | --- | --- | --- | --- |
| On the charger, or no battery | 30 | 60 | 144 | yes |
| On the battery | 20 | 60 | 60 | yes |
| Battery at 20 % or less, or frames that take over 12 ms for 3 seconds | 20 | 30 | 60 | no |

It goes back up from heavy frames after 20 seconds of frames under 7 ms. The charge comes from the battery API of
the page.

What a frame costs can be read in two ways. Both give the share of one core, as Activity Monitor does.

| Command | What it measures |
| --- | --- |
| `npm run measure:cpu` | The installed app, as it runs now: the renderer process that draws her, the graphics process, and the main process, over 30 seconds. It reads `ps` and changes nothing. An installed version that cannot say which process is hers is measured too: then the busiest renderer is taken for hers. In the last 10 seconds it also asks for the account of the stage (`stage-stats`): the time at each pace and why it was not the rest pace, the frames a second, the time of each part of a frame, how fast her points went on the screen and which meshes were the fastest, the frames of the rest pace that came late and how late its timers were, and the messages from the main layer by type. |
| `npm run measure:stage` | The stage page alone in Electron, in two parts of 15 seconds: she only breathes, and her usual time, with the director of the main layer, a scripted pointer near her, a small scene, blinks, and a turn (`scripts/lib/usual-time.ts`). Each part prints the share of the processor and the account of the stage over the same seconds. It ends within 50 seconds. `-- --repo <directory>` measures the stage of another checkout, to compare; one without the account gives the share only. It needs the installed app for the Cubism Core. |

The offline preview shows the same parts live, under 「性能」. They are off otherwise.

The hit mask is filled from the meshes of those frames, up to four times a second, and once a second while
nothing swings and she only breathes. It also refreshes when the visible pose changes. It takes the points as the draw bent them, so no point is bent
a second time. Each of these looks fills the mask only when a point has moved by more than 1.5 points since the
last fill, a mesh came or went, or five seconds have passed (`outline-gate.ts`). It is a little larger than the
drawn pixels and never smaller. It is reduced to at most 63 rectangles for the main layer, and the bubble takes the last one. The
page tests a press against the finer mask, so a press next to her does not start a drag.

## Taps

The stage waits for the system double-click interval before reporting a single tap. A
second press recognized as part of a double click cancels it, even if the second release
comes after the interval. A hold or drag never commits a tap. When a bubble is already
shown, a tap on it or the body just dismisses it.

For a body tap, the stage checks the point against the body mask and compares its height
with the chin anchor transformed by the currently drawn pose's fit and head offset. This
uses the art coordinates for both standing and sitting. Without a chin anchor there is
no tap reaction. The parts below and above the chin are split by shares of the height (`tap-zones.ts`).

## The carried pose and the sit pose

Two more suites, `models/natsume/carry/` and `models/natsume/sit/`, each with the front direction only. The art is in
the same canvas as the standing pose (2048 by 2800), and `models/natsume/pose-anchors.json` has its numbers in
canvas pixels: the seat surface of the sit pose, the grip point of the carried pose, and how far the head of each
pose is from the standing head. `pose-anchors.ts` turns them into window points.

- A pose is placed with the fit of the standing pose, moved by its head offset, so the head and the face stay
  where they are when the pose changes. A change of pose is the cut of the direction change: the
  face does not jump and nothing flashes.
- Held: the carried pose shows. The main layer picks her face, and ends it when she is let go. The body sways
  with the speed of the pointer (`ParamBodyAngleX`, `Z`, full at 1800 points per second, and only half of it in
  the tilt), so the hair and the skirt lag behind by the physics of the model. The arms and the legs are in the art.
  The press point is not where she is held: the main layer glides the window so that the grip point (the back of the
  collar) is under the pointer.
- Sitting: the sit pose shows. The body process puts the seat line on the top edge of the window. When she sits
  on the board below the top edge, the stage also draws a swing under her (see below).
- The yaw is kept while she is held or sits. The carried pose and the sit pose have the front only, and she turns
  again when she stands.
- If a pose does not load, she stays in the pose that she has, and the stage reports `pose-preload-failed` or
  `pose-failed`. The anchors are read after the first frame. Without them the poses show at the standing place, and
  the body process does not offer a seat.

### The line of the seat and the swing

`seat.hint` comes from the body process while she is held. The page draws it behind her: a faint dashed line of
2 pixels for `hint`, and for `sure` the board of the swing at 45% strength, without a rim. It comes in with 120 ms
and goes with 60 ms. It is placed again in each frame from the position of the stage window, because the window
moves with the pointer and the seat does not. When she is let go, the swing takes the place of the board: it does
not drop, and it comes up to full strength in 120 ms.

The swing is drawn with SVG (`swingShapes` in `seat-hint.ts`): two twisted ropes from the top of the stage window,
a wooden board with a lit top and a dark front on the seat line, knots, and a soft shadow. It is all behind her and
takes no mouse. It drops from above in 250 ms with a small bounce, swings with her (see "Weight"), and fades when she
leaves. With reduced motion it only fades.

The leaves, the stars, and the glow of the moon move by script, in the frames that the stage draws (`seat-motion.ts`),
so they cost no frame of their own. They hold while she is calm, in game mode, hidden, or with reduced motion, and go
on from there. No CSS animation of the page runs without end: it would have the whole window composited at every
refresh of the display (`page-frames.test.ts`).

### The gestures

`models/natsume/wave/`, `chin/`, `hips/`, `giggle/`, `shush/`, `readPaper/`, `holdTea/`, and `bigStretch/` are suites
with the front only, on the canvas of the standing pose, with the head and the feet at the same places. So they need
no anchors, and a change to one does not move her. The wave and the chin on the hand are the art with the repaired
arms and the older face for now.

- A gesture is an action with the name of its pose (`GESTURES` in `shared/performances.ts`): the main layer picks it
  like any other action, from the trigger table, her scenes (`main/life/scenes.ts`), and petting. A new one is its suite and one row there.
- The pose shows while the action runs, and only while she stands and faces the front (`gesture.ts`). Elsewhere she
  does the head and the face of the action only, or the older action of its `fallback` plays in its place. A change of the body, another action, a turn, or a stop ends it, so she can be
  picked up at any time. The change into it and back out of it takes 150 ms, or less in a throw.
- While both models of that change show, they stand at the same angles (`handover.ts`): each model has an idle
  motion of its own, at its own time, and the art of a gesture limits its head. The standing head comes into the
  limits first, which takes 200 ms at most. The model on top takes the head, the body, the breath, the eyes, the
  bangs, and the simulated clothes of the one below, and goes back to its own in 400 ms. Each model runs its own
  physics, so the same angles alone do not give the same hair.
- The wave plays the ten linear tracks in `wave.motion3.json` once in 3.4 seconds. The lift, elbow, wrist and
  fingers keep their full reach across plays. Reduced motion and an interrupted gesture can still bring them
  closer to rest. `HAND_PARAMETERS` lists both hands from her point of view. With the chin on the hand the head turns
  no farther than 15 degrees to a side, 12 up or down, and 10 of tilt: beyond it the collar opens.
- The hands of PRO-1258 move their parameter once in the time of the action (`curves`), with a rest at both ends.
  Their limits keep out what breaks in the art: 6 degrees of the head with the hand at the mouth, 12 to a side and of
  tilt with the paper, 10, 10, and 8 in the stretch, and 6, 8, and 6 with the cup.
- The cup and the hand of the giggle reach her mouth even in a smaller play. They still move less with reduced
  motion and come back to rest before a change of gesture. The hand shakes only while it covers her mouth.
  She blows before the sip, closes her lips against the rim, then lowers the cup as the steam returns.
  The steam is off while she only changes out of the pose, because the model starts with it on.
- Where they come: a giggle takes turns after praise, a thing done, and a pat on the head; a finger to her lips for
  the quiet of her menu and for a mute; the paper for the calendar, the list, and a scene beside your work; tea for
  the tea reminder and a scene of the afternoon; the stretch for a long sitting, a long time alone, and a wake.
  Do-not-disturb and a meeting hide her at once, so they have none.
- The curtsy (`models/natsume/curtsy/`, PRO-1263) is the pose of the actions `curtsy` and `curtsyLight`, which have
  a body of their own (`knees` of its row in `GESTURES`). The action starts at once. The art goes with it only when
  its model is there at that moment and she stands at the front and does not walk; else she curtsies with her body,
  and the art does not come later in that run. `ParamCurtsy` goes with how far her knees give, so her hands and her
  body are on one time line: down in 0.45 s, held 0.25 s, up in 0.5 s. At the bottom it is 0.85, or 0.3 in the light
  form (`CURTSY_REACH`). The art (PRO-1278) also dips her body, by 56 px of its canvas at 1, with her front foot on
  the ground. So her upper body goes down 0.085 of her height, or 0.05 in the light form. Without the art she goes
  that much less low. The head turns no
  farther than 8 degrees either way.
- A suite loads when the gesture is wanted, but the curtsy: that one loads after the standing directions and stays,
  so that no call waits for it. The pose and the time of the action start together when the model is
  there; after 1.5 seconds it is given up. The last gesture is released when it was off the screen for 60 seconds,
  and an older one as soon as it is off the screen or another one loads.

### What stays on the graphics card

The stage alone takes a texture off the card. The automatic collection of Pixi is off
(`textureGC.mode = GC_MODES.MANUAL`), so nothing is taken because it was not drawn for a while. `release.ts` has
the one rule and this table. The time runs from when the thing was last on the screen or asked for.

| What | Off the screen for | What goes |
| --- | --- | --- |
| A gesture | 60 s for the newest one; the others at once, and all of them while another loads | Its model |
| The three poses of the air | 30 s, all together | Their models |
| Her sides and her back, the carried pose, the sit pose | 60 s | The textures; the model stays, and they are uploaded again before it shows |
| Her front, her three-quarter directions, the curtsy | For as long as the stage | Nothing |

### What the poses cost

Each 2048 by 2048 RGBA texture takes 16 MiB before mipmaps, about 21.3 MiB with a full mip chain.
The carried and seated poses keep one each. Curtsy keeps two. Other gestures load on demand and keep at most
one idle gesture for up to 60 seconds. The three poses used in flight load on pickup and expire after 30 seconds
out of use. The carried and seated poses are in memory for as long as the stage, and on the card as the table
above says. The stage requests 160 MiB from Cubism. The buffer backing the Core's vertex counts measured
256 MiB at stage readiness with both sets of textures. This is the buffer capacity, separate from GPU memory.

The texture comparison below predates the seam padding and the reduced standing front. It used the same
geometry for both sets, with one headless Chrome run per set at 384 by 312 and device pixel ratio 2.
The table shows the whole GPU process as reported by `footprint` in MB, including browser overhead.
The same run played all 13 gestures in sequence, sat down, picked her up, then used the high throw.

| Sample | 4096 px | 2048 px |
| --- | ---: | ---: |
| Stage ready | 518 | 350 |
| After 10 seconds of preloading | 1234 | 424 |
| After the gestures | 1407 | 470 |
| Sitting | 1409 | 471 |
| Held | 1669 | 536 |
| After the throw | 1720 | 569 |
| Two minutes later | 852 | 350 |

Across the 12 gestures loaded on demand, the median first load took 292.5 ms with the original textures and
214.5 ms with the smaller ones. This measures entry to completion of `loadGesture`, including upload and
frame waits. Curtsy loads in the background and is excluded.

Idle frame time averaged 6.718 ms with the originals and 6.725 ms with the smaller atlases. Each set had
13 seven-second samples (2,732 frames) from the stage frame meter after preloading. The first comparison
and the repeated runs in reverse order differed in direction, with both sets drawing about 30 frames per second.

### The cute poses

`cheeks`, `rubEye`, `crouchWatch` (the folder `crouch/`), and `cheer` (PRO-1351) are gestures with `cute` in their
row of `GESTURES`. The stage does not play the motion files of the art: the `curves` of each row are the moves that
the wiring note of the art describes, on the `Param` of that pose. When each comes, and how often, is in
`main/life/cute.ts`.

- They play by the same clock each time, with no variation of their size or speed. Their actions have a face only.
- The limits keep the head of the model still where the art turns or holds it: no turn at all with the hands on her
  face, no tilt and no sway of the body in the squat, and a shut mouth in the cheer.
- Where one cannot show (she sits or faces aside), with reduced motion, and where its model did not load, its older
  action plays: `tiltLeft`, `yawning`, `tiltRight`, and `hop`. Nothing plays when the load takes more than 1.5 s.
- The squat stands on the standing feet with no shift. Its head is lower by `head_drop_px` of `pose-anchors.json`,
  and the face, the comic marks, the hair lines, the taps, and the figure that the page reports go by that. The bend
  of the body is measured on a standing one, so the squat has none, and no spring of the skirt.
- Her upper body goes down by 0.07 of her height, instead of 0.03, on the way to and from the squat (`sink`).
- They load as they are wanted, and are released like the other gestures. Nothing of them stays loaded.

## Faces and actions

Both are data tables in `performance-data.ts`. A face is a value for some channels; an action is a track of
keys for some channels, which starts and ends at 0. A channel stands for one or two parameters of the model.
A value is relative: 0 is the default of the parameter, 1 its maximum, and -1 its minimum. The eye opening is
multiplied, so a blink still shows on a face. The art files are not changed, and the expression files of the art
are no longer applied.

`performer.ts` fades a face in and out, plays the action, and keeps what is left of an action that another one
stops, so nothing jumps. The scene writes the result where the library updates the breath: after the motion
of the model was saved and before the physics, so the hair and the skirt follow, and nothing adds up from frame
to frame. A direction that lacks a parameter gets what is near it (`FALLBACKS`): a smiling eye closes the eye a
little, and a blush on the back tips the head. While she speaks, the channels of the mouth are left to
`mouth.ts`, and the head and the body move a little. With reduced motion an action is smaller and does not turn
her. What happens and which face or action follows is decided in the main layer (see `main-layer.md`).

`npm run preview:acts` is a development tool that shows the faces, actions, and triggers one by one in the
running app. She does nothing while she is hidden or quiet.

### How far she smiles

`shared/smile.ts` gives every face that smiles one of three tiers, with the most that each tier does with the
corners and the opening of the mouth, the lids, the blush, and the tilt of the head. The faces and the smiles of
the actions are made from these numbers, so a change there changes the look.

| Tier | Faces | Look |
| --- | --- | --- |
| `daily` | `smile` | Her mouth shut and turned up by half, her eyes a little, almost no blush, no comic mark. |
| `happy` | `bliss`, `smug`, `mischief`, `wink`, `expectant`, `relieved` | A little more; the mouth may open a little. |
| `delighted` | the cat faces that smile, `tongueOut`, `starEyes`, `heartEyes` | With their drawn features, small and in thin lines. The comic flower is for these only. |

Her smirk (`smug`, `mischief`, and the hand on her hip) lifts one corner much higher than the other, up to a
number of its own (`SMIRK_SIDE_CAP`).

A smile comes and goes more slowly than another face, and goes past nothing (`SOFT_SMILE` in `face-life.ts`,
and `acting()` for the smiles of an action). Most candidates of the trigger and petting tables are the daily
smile. The delighted ones are fewer, and the main layer gives them 4 seconds at most.

## The make-do poses

The art has no pose for being in the air or landing yet. `flight.ts` moves the whole of her (see "Thrown"),
and `pose-motion.ts` adds what stays when she is calm. It makes them with the parameters that
every direction has. The values are added on top of what the motion and the physics wrote, so the breath and
the sway stay: the tilt of the body to the side (`ParamBodyAngleZ`, `X`), the lean (`ParamBodyLean`), the swing of
the arms (`ParamArmLSwing`, `ParamArmRSwing`), and the bust (`ParamBustY`). The skirt and the hair follow by the
physics of the model. The parameters that a model does not have are skipped (the library gives an index beyond the
count for an unknown id, and the code checks it).

- In the air: the body tilts into the flight by the sideways speed (full at 1800 points per second), and
  the arms rise with the fall. It is the standing pose.
- Landing: one dip of 150 ms (down and back up), and then she stands. The body does not bounce.

A value of 1 adds the distance from the middle of the range of the parameter to its maximum, and -1 the
distance to its minimum. The signs of each motion are in one table (`SIGN`), so the black-box test, which
judges the look, changes a sign in one place. With the system setting for reduced motion, the pose is a
quarter as large.

## The bubble

The window has a fixed size, so the bubble stays inside it, and inside the part of it that is on the screen.
The standing chin anchor helps keep the face clear across poses. The bubble takes the first place where the whole text fits: above the head, beside the head
toward the middle of the screen, beside the head on the other side, and below the head over the body. A text
that fits nowhere takes the largest place and scrolls at an even speed within the time it stays. It stays
2.5 seconds for a short line, and about 130 ms for each character more than that.

The look follows the design tokens: square corners, no shadow, a 2 px line, 14/20 type, 8/12 padding, 120 ms
in and 60 ms out. With reduced motion, nothing moves, and a long text turns pages.

## The page security

The page has a strict content security policy: its own files only, no inline script, no inline style, and
no connection. `wasm-unsafe-eval` is for the WebAssembly of the Cubism Core. Pixi is told to build its shader
code without `eval`. The page can send the messages of `stageOutboundSchema` and nothing else.
