# The stage layer

`extension/stage` is the renderer of the extension. It draws Natsume, the bubble, and tells the main
layer which parts of its window take the mouse. It runs in a sandboxed window with no Node and no file
access. The main layer owns the window, its place, and its size.

## What the page does

1. `main.ts` checks that the Live2D Cubism Core is loaded. If it is not, the page sends
   `stage.fault` (`cubism-core-missing`) and stops. It never sends `stage.ready`.
2. `stage-app.ts` starts the scene. The scene reads the manifest of the pose, loads the first direction,
   draws one frame, measures the drawn body, and fits it. Then the page sends `stage.ready`.
3. The other directions of the pose load in the background, one after another.

### Messages

| From the main layer | What the stage does |
| --- | --- |
| `facing.set` | Wraps the yaw into one turn and picks the direction. The direction changes with 4 degrees of hysteresis, and the new one fades in over 90 ms above the old one. |
| `expression.set` | Matches the name against the key in the file name of each expression (`smile`, `sad`, `angry`, `surprised`, `shy`, `sleepy`), and `neutral` clears it. The face goes back to neutral after 8 seconds. A direction that does not have the face keeps its plain face. |
| `speech.start`, `speech.stop` | Opens and closes the mouth for the announced time. The mouth does not follow the real voice. The channel has no sound level. |
| `bubble.show`, `bubble.hide` | Shows the text, or hides it. |
| `visibility.set` | Stops drawing while the window is hidden. |

| To the main layer | When |
| --- | --- |
| `stage.ready` | After the first direction is loaded, fitted, and drawn. |
| `hit.region` | When the rectangles of the body, or the bubble, change. At most about ten times a second. |
| `drag` | A press on her body, its moves, and its end, in screen points. |
| `chat.open` | A double click on her body. |
| `stage.fault` | A short code. Never a path, a title, or a text. |

## A pose, its directions, and the hit region

A pose is one suite: `models/natsume/<pose>/multi-angle-switch.json` lists six directions, and each has its
own model. All directions have the same canvas, so they share one scale and one place, and a turn does not
move her. The first run measures the drawn area of the front, and puts the feet on the bottom edge of the
window, because the main layer treats the bottom edge as the ground. The body takes 82 percent of the
height. The rest, above her head, is for the bubble.

The hit mask is filled from the triangles of the meshes that are drawn now, 10 times a second. It follows
the breath, the turn of the head, and the expression. It is a little larger than the drawn pixels and never
smaller. It is reduced to at most 63 rectangles for the main layer, and the bubble takes the last one. The
page tests a press against the finer mask, so a press next to her does not start a drag.

## The bubble

The window has a fixed size, so the bubble stays inside it, and inside the part of it that is on the screen.
It never covers the face. It takes the first place where the whole text fits: above the head, beside the head
toward the middle of the screen, beside the head on the other side, and below the head over the body. A text
that fits nowhere takes the largest place and scrolls at an even speed within the time it stays. It stays
2.5 seconds for a short line, and about 130 ms for each character more than that.

The look follows the design tokens: square corners, no shadow, a 2 px line, 14/20 type, 8/12 padding, 120 ms
in and 60 ms out. With reduced motion, nothing moves, and a long text turns pages.

## The page security

The page has a strict content security policy: its own files only, no inline script, no inline style, and
no connection. `wasm-unsafe-eval` is for the WebAssembly of the Cubism Core. Pixi is told to build its shader
code without `eval`. The page can send the messages of `stageOutboundSchema` and nothing else.
