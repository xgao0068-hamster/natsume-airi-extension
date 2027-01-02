# extension/stage

The renderer layer: the Live2D stage, the bubble, and the hit region. It has no Node access and no
file access. It talks to the main layer only through `window.natsume`, which `preload.cjs` gives it,
and every message is checked against the schemas of `extension/shared/messages.ts` in both directions.

See [docs/stage-layer.md](../../docs/stage-layer.md) for how it works. This file lists what is here.

| Path | Content |
| --- | --- |
| `index.html`, `stage.css` | The page. A strict content security policy, the canvas, and the bubble. |
| `preload.cjs` | The two functions the page gets. It must stay plain CommonJS, because the sandbox cannot load a module. |
| `models/natsume/<pose>/` | One suite of models for each pose. A suite has a folder for each direction and a `multi-angle-switch.json` that lists them. |
| `src/main.ts` | The entry. It checks the Live2D Cubism Core and then loads the rest of the stage. |
| `src/stage-app.ts` | Wires the scene, the bubble, the hit region, and the pointer to the messages. |
| `src/stage-scene.ts` | The scene, `StageScene`: its start and end, the frame, and what the page tells it. It is one class in layers; each row below extends the one above it, and `stage-scene.ts` extends the last. With these layers it is the only part that needs WebGL. |
| `src/stage-types.ts` | The types, constants, and small helpers that more than one of these files uses. |
| `src/stage-state.ts` | The state that more than one layer reads or writes, and how often she draws. |
| `src/stage-placement.ts` | Where the models stand, and where the poses and her head are. |
| `src/stage-model-hooks.ts` | What hooks each model into the frame: the bend, the hair, the cloth, the drawn features, and the light. |
| `src/stage-figure.ts` | The motion of the whole character, her shadow, the springs of the skirt and the hair, and the comic marks. |
| `src/stage-mask.ts` | The hit mask from the drawn meshes, and how fast they move. |
| `src/stage-turn.ts` | The turn between directions and the change of pose. |
| `src/stage-loading.ts` | The preload and the release of the models, and their textures on the graphics card. |
| `src/release.ts` | What is released when it is off the screen for a while: the one rule and its table. |
| `src/bubble.ts` | The bubble on the page. |
| `src/model-texture.ts`, `src/model-texture-resource.ts` | The textures of the models as bitmaps: decoded away from the thread that draws, closed after their upload, and decoded again when the card lost them. Where that fails they load as images. The second file is the Pixi resource. |
| `src/multi-angle.ts`, `src/body-turn.ts` | The directions of a suite: which one owns a yaw and the 4 degree hysteresis. |
| `src/pose.ts`, `src/pose-anchors.ts` | The registry of the poses (standing, carried, sit, and the three of the air), and the anchors of the art: the seat line, the grip point, and where each pose is placed. |
| `src/gesture.ts` | The gestures: when their pose shows, how their parts move, what stays within a limit, and what plays instead where the pose cannot show. |
| `src/pose-motion.ts` | What the body adds to a pose: the sway of a held body, and the make-do air and landing. |
| `src/seat-hint.ts`, `src/seat-hint-view.ts` | The line of the seat and the board under her: the places (tested) and the page (on the black-box list). |
| `src/seat-motion.ts` | The leaves, the stars, and the glow of the seat, moved in the frames of the stage. |
| `src/placement.ts`, `src/model-fit.ts` | Where her feet stand in the window, and the generic fit that is the fallback. |
| `src/hit-mask.ts` | The mask of her body and its reduction to a short list of rectangles. |
| `src/bubble-layout.ts`, `src/bubble-text.ts` | The place of the bubble, and how long it stays and how a long text scrolls. |
| `src/performance-data.ts`, `src/performer.ts` | The faces and actions as a table of parameter values, and how they are played over the model. |
| `src/figure-motion.ts` | The motion of the whole character: the turn at the waist, the dip of the upper body, the slide, the tilt, their limits, and the edges of the window. Her bones do not give. |
| `src/mesh-deform.ts` | Moves the mesh points while they are drawn, an arm and a leg each their own way, and keeps the points as drawn for the hit mask. |
| `src/outline-gate.ts` | Whether the hit mask has to be filled again. |
| `src/motion-speed.ts` | How fast her points move on the screen, so that what is slow is drawn at the rest rate. |
| `src/hair-field.ts`, `src/hair-swing.ts`, `src/hair-layer.ts` | How the loose hair hangs: the move of the points of the hair, the pendulum that says which way is down now, and the meshes and turns of each model. |
| `src/hair-paint.ts` | The clothes that are painted into the hair meshes, which stay with the clothes. |
| `src/hair-preview.ts` | The poses of the offline preview that show the hair. |
| `src/spring.ts`, `src/inertia.ts` | The springs that the head, the body, and the arms follow on, and what of their movement the physics of the hair and the skirt gets. |
| `src/crossfade.ts` | The cut from one direction or pose to another: when it comes, and how she dips and aligns over it. |
| `src/handover.ts` | Into and out of a gesture: the new model starts at the angles that the old one showed last. |
| `src/flight.ts` | What her body does when she is thrown. |
| `src/air-pose.ts` | The art of a throw: which of the three poses shows, what is written to it, how she keeps her place at a change of model, and when they are in use. |
| `src/pendulum.ts` | How she hangs while held, keeps her balance on a moving window, and swings on the seat under a window. |
| `src/symbols.ts`, `src/symbol-art.ts`, `src/symbol-view.ts` | The comic marks beside her head: the rules, the drawings, and their canvas. |
| `preview/` | The offline preview, for development. The build does not copy it. |
| `src/mouth.ts` | The mouth while she speaks. |
| `src/frame-rate.ts` | How often the stage draws: the pace, and the refreshes of the display that it draws in. |
| `src/frame-loop.ts` | Which refreshes are asked for: every one while something moves, a timer from frame to frame at rest. |
| `src/frame-stats.ts` | The counts and times of the parts of a frame, for the preview and the account of the stage. |
| `src/stage-ledger.ts` | The account of a few seconds of the stage, for the `stage-stats` question of the control socket. |
| `src/groove.ts` | The moves to a song and to a play: each lands on the beats that the watch process hears, and there is none without them. |
| `src/tempo.ts` | The speed curves of the actions, as data. |
| `src/face-life.ts` | The order of the parts of a face, the face in between, the blush, and the eyes. |
| `src/breath.ts` | How she breathes in each state, and how her weight moves. |
| `src/shadow.ts`, `src/shadow-view.ts` | The contact shadow: the rules (tested) and the page (on the black-box list). |
| `src/cloth-swing.ts`, `src/cloth-field.ts` | The springs of the skirt, and the move of the picture that shows them. |
| `src/soft.ts`, `src/follow.ts`, `src/softness.ts` | The soft pieces of the hair and the clothes, the rows of springs that they are made of, and every number to tune. |
| `src/mesh-refine.ts` | The points that the large triangles of the hair and the skirt get when a model loads. |
| `src/speed-lines.ts` | The short lines of a throw, a spin, and a sneeze. |
| `src/light.ts` | The faint color of the evening and the night. |
| `src/material-light.ts`, `src/material-light-view.ts` | The light that slides over her hair, the glint of her bow, the rim of the skirt, and the light from behind: the rules and the drawing (tested on a fake WebGL; how it looks is on the black-box list). |
| `src/governor.ts` | The rates on the battery and on a slow machine. |
| `src/texture-events.ts` | The switches of the offline preview for these. |
| `src/resolution.ts` | How sharp the canvas is: it follows the ratio of the screen, and is twice as fine as it, up to 4. |
| `src/pointer.ts` | The drag message for a pointer event, with the time of the event. |
| `src/bridge.ts`, `src/geometry.ts` | The checked bridge and rectangle helpers. |

Every file with logic has a test next to it. `stage-scene.ts` and its layers, `stage-app.ts`, `bubble.ts`, `symbol-view.ts`, `shadow-view.ts`, and `model-texture-resource.ts` have none,
because they need a browser, WebGL, and the Cubism Core. They are on the black-box list.

## Poses

One pose is one suite of models, and the suite holds the directions. A gesture is a pose that an action shows: to add
one, put its suite in `models/natsume/<name>/` (or the folder that `suite` of its row names) and add one row to `GESTURES` in `shared/performances.ts`. A pose that
a state of the body shows also needs a line in `poseOfMotion` (`src/pose.ts`) and its anchors.

The standing pose has six directions. The carried pose (`carry`), the sit pose (`sit`), the poses of the air
(`toss_up`, `fall_flail`, `land_cushion`), and the gestures (`wave`,
`chin`, `hips`, `giggle`, `shush`, `readPaper`, `holdTea`, `bigStretch`, `curtsy`, and the cute poses `cheeks`,
`rubEye`, `crouch`, `cheer`) have the front only. Their
files are the runtime files of the art (the model, the moc, the texture, the physics, the display info, the
expressions, and the motions). The layered source files and the check scripts are not in this repository.
`models/natsume/pose-anchors.json` has the seat surface of the sit pose, the grip point of the carried pose, and the
middle of the body in the poses that a throw goes through, in the pixels of the canvas that all poses share. It also
says how far down the head of the squat is (`crouch.head_drop_px`): its feet are where the standing feet are.

The three poses of the air have no motion of their own: the stage writes their parameters while a throw runs
(`src/air-pose.ts`). Their models load as she is picked up and are released a while after she is back on her feet.
Where they are not loaded as she leaves the hand, the whole flight uses the standing art and the body of `flight.ts`.
A model loads in steps with a frame between them, so that loading does not stop her while she is held.

The same anchor file stores the two painted edges of each visible upper sleeve. After changing a mesh or texture
in standing, sit, carry or toss_up, run `npx tsx scripts/sleeve-anchors.mjs <path of live2dcubismcore.min.js>`
from the repository root. Keep the Core outside the repository. A side without a complete section stays untouched.

The tests of the hair read the meshes of a model from `src/fixtures/hair/<pose>.bin.gz`. Make the file again when
the model of a pose changes, with a copy of the Cubism Core:
`npx tsx scripts/hair-fixture.ts <pose> <path of live2dcubismcore.min.js>`.

## Runtime textures and budgets

Keep the 4096 px originals in a separate art tree alongside the corresponding `.model3.json` and
`.moc3` files. Match the relative paths in the runtime tree. Use Node, Python with Pillow and NumPy,
and an external copy of the Cubism Core. From the repository root run

```sh
python3 scripts/half-textures.py <art-tree> extension/stage/models/natsume <path-to-live2dcubismcore.min.js>
python3 scripts/half-textures-spec.py
```

Only the referenced PNGs are written. Regenerate them when the UVs change. `texture-edges.cjs` reads
the mesh outlines from the Core. Before filtering, the converter fills four source texels outside mesh
edges with the nearest covered RGBA, splitting narrow gaps at the midpoint. An edge in transparent
art stays transparent. For cuts inside overlapping meshes, it backs the lower piece with the upper
piece at matching canvas pixels. This requires opposing alpha steps and agreement on the canvas
offset to within a quarter texel at every vertex. Check the result at maximum scale after each export.

The converter filters premultiplied colors and alpha with Lanczos and extends RGB under transparent
pixels. The original folder names (including `.4096`) stay as referenced by the manifests and fixtures.
UVs in the fixtures use 12 fractional bits regardless of texture dimensions.

Run `npx vitest run extension/stage/src/{model-budget,texture-seams}.test.ts` after importing art. The limits in
`src/fixtures/model-budget.json` allow 5% growth (rounded up) in vertex counts per model and approximately 5% in mesh counts. The reduced standing front has 19,928 vertices and a limit of 20,925.
Each atlas is capped at 2048 by 2048. Explain any budget increase in the PR.

## The Cubism Core

The Core is not in this repository. The page loads it from `../vendor/live2dcubismcore.min.js`, which the
install script copies from the installed official app. Without it the page sends `stage.fault` and does not
send `stage.ready`, so the main layer keeps the official character window.

The page needs the dependencies of `package.json`. `npm install` applies `patches/` to `pixi-live2d-display`
(the colors of a mesh, the canvas origin, and fewer buffer uploads) with `patch-package`.
