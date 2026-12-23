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
| `facing.set` | Wraps the yaw into one turn and picks the direction. The direction changes with 4 degrees of hysteresis, and the new one fades in over 90 ms above the old one. |
| `expression.set` | Matches the name against the key in the file name of each expression (`smile`, `sad`, `angry`, `surprised`, `shy`, `sleepy`), and `neutral` clears it. The face goes back to neutral after 8 seconds. A direction that does not have the face keeps its plain face. |
| `speech.start`, `speech.stop` | Opens and closes the mouth for the announced time. The mouth does not follow the real voice. The channel has no sound level. |
| `bubble.show`, `bubble.hide` | Shows the text, or hides it. |
| `visibility.set` | Stops drawing while the window is hidden. |
| `motion.set` | Shows a pose for what her body does: `held` (with the speed of the pointer), `sitting` (with `board`), `air` (with the speed), `landing`, or `standing`. See below. |
| `seat.hint` | The line of the seat while she is held: `hint` is dashed, `sure` is solid, `off` hides it. The ends and the height are in screen points, so the page keeps the line still while its own window moves. |

| To the main layer | When |
| --- | --- |
| `stage.ready` | After the first direction is loaded, fitted, and drawn. |
| `hit.region` | When the rectangles of the body, or the bubble, change. At most about ten times a second. |
| `drag` | A press on her body, its moves, and its end, in screen points. |
| `menu.open` | A native right click, including Control-click, inside the visible body mask. |
| `body.tap` | A single tap on the head or body. |
| `chat.open` | A double click on her body. |
| `stage.figure` | The drawn body in window coordinates: after the first fit, and after each resize, when it changed. The body process puts her feet on a window edge by it. With the anchors read, it also has `sit` (the seat line and the soles of the sit pose) and `grip` (the point of the carried pose that she is held by). |
| `stage.fault` | A short code. Never a path, a title, or a text. |

## A pose, its directions, and the hit region

A pose is one suite: `models/natsume/<pose>/multi-angle-switch.json` lists six directions, and each has its
own model. All directions have the same canvas, so they share one scale and one place, and a turn does not
move her. The first run measures the drawn area of the front, and puts the feet on the bottom edge of the
window, because the main layer treats the bottom edge as the ground. The body takes 82 percent of the
height. The rest, above her head, is for the bubble.

One ticker advances and draws the visible models. While standing or sitting at rest, it draws at 24 frames
per second. Speech, expression transitions, and active pose movement can draw at 60 frames per second.
The hit mask is filled from the meshes of those frames, up to 10 times a second during movement and
five times a second at rest. It also refreshes when the visible pose changes. It is a little larger than the drawn pixels and never
smaller. It is reduced to at most 63 rectangles for the main layer, and the bubble takes the last one. The
page tests a press against the finer mask, so a press next to her does not start a drag.

## Taps

The stage waits for the system double-click interval before reporting a single tap. A
second press recognized as part of a double click cancels it, even if the second release
comes after the interval. A hold or drag never commits a tap. When a bubble is already
shown, a tap on it or the body just dismisses it.

For a body tap, the stage checks the point against the body mask and compares its height
with the chin anchor transformed by the currently drawn pose's fit and head offset. This
uses the art coordinates for both standing and sitting. Without a chin anchor there is
no tap reaction.

## The carried pose and the sit pose

Two more suites, `models/natsume/carry/` and `models/natsume/sit/`, each with the front direction only. The art is in
the same canvas as the standing pose (2048 by 2800), and `models/natsume/pose-anchors.json` has its numbers in
canvas pixels: the seat surface of the sit pose, the grip point of the carried pose, and how far the head of each
pose is from the standing head. `pose-anchors.ts` turns them into window points.

- A pose is placed with the fit of the standing pose, moved by its head offset, so the head and the face stay
  where they are when the pose changes. A change of pose is the crossfade of the direction change (90 ms, the
  old model stays solid below until the new one is solid): the face does not jump and nothing flashes.
- Held: the carried pose shows. Her face is surprised, and goes back to plain when she is let go. The body sways
  with the speed of the pointer (`ParamBodyAngleX`, `Z`, full at 1800 points per second, and only half of it in
  the tilt), so the hair and the skirt lag behind by the physics of the model. The arms and the legs are in the art.
  The press point is not where she is held: the main layer glides the window so that the grip point (the back of the
  collar) is under the pointer.
- Sitting: the sit pose shows. The body process puts the seat line on the top edge of the window. When she sits
  on the board below the top edge, the stage also draws a board under her (170 ms to open, from the middle).
- The yaw is kept while she is held or sits. The carried pose and the sit pose have the front only, and she turns
  again when she stands.
- If a pose does not load, she stays in the pose that she has, and the stage reports `pose-preload-failed` or
  `pose-failed`. The anchors are read after the first frame. Without them the poses show at the standing place, and
  the body process does not offer a seat.

### The line of the seat and the board

`seat.hint` comes from the body process while she is held. The page draws a line of 2 pixels at the edge, as wide
as the board: dashed for `hint`, solid for `sure`. It comes in with 120 ms and goes with 60 ms, and it takes the
accent color of the design tokens, with the color of the ground around it so it is read on any window. The
line is placed again in each frame from the position of the stage window, because the window moves with
the pointer and the line does not. The board has the colors of the line and a thickness of 6 pixels, and it opens in
170 ms. With reduced motion nothing moves: the board is there at once.

### What the poses cost

The art of each of the two poses is one 4096 by 4096 texture of 10 MB (PNG) and a 10 MB `moc3`. The
poses are loaded at the start and stay, so a change of pose does not wait. A texture of 4096 by 4096 is about 64 MB
(RGBA, no mipmaps) on the graphics card, so the two poses add about 128 MB there, and the two moc files add about 20 MB
in the renderer. These numbers are estimates from the sizes. The real figures, from the activity monitor of the
renderer before and after, are on the black-box list.

## The make-do poses

The art has no pose for being in the air or landing yet. `pose-motion.ts` makes them with the parameters that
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
