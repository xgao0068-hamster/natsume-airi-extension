# extension/body

The body process: window scanning and physics. It runs in an Electron utility process.

| File | Content |
| --- | --- |
| `geometry.ts` | The rectangle types. Positions are screen points, and `y` grows downward. |
| `physics.ts` | The ground as one-way platforms, the fixed-step fall and throw, the snap on release, and the push by a window. |
| `ground.ts` | The range on a window edge, the follow rule, the shake detector, and the jump between windows. |
| `window-seat.ts` | The rules for dropping her on a window edge by hand. |
| `window-rules.ts` | When she may jump up or sit on a video window, and small window helpers. |
| `window-tracker.ts` | The follower of the window she stands on. It works through a host interface, so a test can replace the system. |
| `windows.swift` | Reads visible WindowServer geometry on the current desktop. |
| `window-scanner.ts` | Polls and supervises the native helper and publishes changed snapshots inside the body process. |
| `character.ts` | The body: held, in the air, or standing on the Dock or a window. It joins the rules above, and turns the changes between two snapshots into the calls of the follower. |
| `process.ts` | Starts the scan loop and the character, and handles the main process port. The build bundles it as `body.mjs`. |

The built `natsume-windows` prints one snapshot when run without arguments. A snapshot is an array
ordered front to back, with the fields `id`, `pid`, `layer`, `x`, `y`, `w` and `h`. The coordinates
are global screen points with the origin at the upper-left corner of the primary display.
The scan includes up to 512 visible windows across all layers. It skips desktop elements and
windows with fully transparent or empty bounds.

The body starts scanning at 5 Hz. `body.configure` sets the rate between 5 and 60 Hz for the scanner,
and `body.stop` returns it to 5 Hz. Each poll sends an empty line and waits for a snapshot or an empty
acknowledgement. A failed or stalled helper is replaced, and `windows` is undefined until a fresh
snapshot arrives. The main process receives heartbeats and fault codes. The geometry stays available
to the body process until the next changed snapshot or a failure.

## The character

`character.ts` does not touch the system. It gets the clock, the timers, and a place to send frames, and the
snapshots. The box of the physics is the stage window, and her figure is the drawn body in it, which the stage
reports. The bottom of the figure is the sole, and the gap below it is the foot gap. The Dock edge is the bottom
of the work area. The numbers of the physics are the ones of `physics.ts`, in points.

- A frame is the top left corner of the window, and whom she stands on. It is sent for each step in the air, and on
  the ground only when something changed. A grab and a release always get one, so the main layer gets its answer.
- A release takes the speed of the pointer, capped in length at 3500 points per second. If the feet are 24 points
  above to 60 points below a top edge that can hold her, she stands there at once. If not, she flies. She lands on
  the first top edge that she crosses going down, or on the Dock. The landing does not bounce.
- The windows are the ones in layer 0 that are at least 40 points on each side. Of those, a window that is at least
  300 points wide can hold her. The left 90 and the right 20 points of its top edge do not, and nor does a top edge
  that leaves no room above it, or that a window in front hides at the height of her figure.
- A fall from a window starts one point below the edge, so she does not land on the same edge in the first step.
- A game: a release, a fall, and the start of the game put her on the Dock edge at once, and no window pushes her.

### What the follower is told

The follower was made for a host that has the pointer and the notices of the system. The body process has the
snapshots only, so the character infers the calls. These are the rules, and the black-box test checks them on a
real machine.

| In the snapshots | The call |
| --- | --- |
| A window changed its place or size in two snapshots in a row (the first one is only remembered). | The pointer was down and dragged. She follows. If it is the window under her, the speed of the window is watched for a shake. If it is another window in front, it may push her. |
| A drag stops changing for 0.2 seconds. | The pointer was up. |
| The window under her changed in one snapshot only and then stayed. | It was moved by something else (the keyboard, a window manager). She falls and says nothing. |
| The window under her is gone, and other windows of its application stay. | It was closed or minimized. She falls, and says the line one time in three. |
| The window under her and all the other windows of its application are gone in the same snapshot. | The application was hidden. She falls and says nothing. |
| The window in front is another one. | The follower looks again, after 0.15 seconds, whether a window in front hides her body. |
| Her own stage window is not in the snapshot. | Her desktop is not in front. She keeps her place, and nothing is recalculated. When the window is back, the follower looks again after 0.6 seconds, and 0.8 seconds more before it lets her fall. |

While she stands on a window the scan runs at 20 Hz, so the first change of a drag is seen early. It runs at 60 Hz
while she is held, in the air, or a drag goes on, and at 5 Hz when she stands on the Dock.

What the geometry cannot tell: a window that is closed, minimized, or hidden by a single-window application all
look the same, so ⌘H on an application with one window makes the line of a closed window. A native full-screen
window and a change of desktop look the same too. The check on the window number of her own window tells them
from a window that is gone.
