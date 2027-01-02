# extension/body

The body process: window scanning and physics. It runs in an Electron utility process.

| File | Content |
| --- | --- |
| `geometry.ts` | The rectangle types. Positions are screen points, and `y` grows downward. |
| `physics.ts` | The ground as one-way platforms, the fixed-step fall and throw, the snap on release, and the push by a window. |
| `screens.ts` | The sides, the top, and the floor at a place of her on several displays. |
| `slide.ts` | The slide after a landing, with the small hops of a fast one. |
| `ease.ts` | The short move to a new place, so that she does not jump there. |
| `ground.ts` | The range on a window edge, the follow rule, the shake detector, and the jump between windows. |
| `window-seat.ts` | The rules for dropping her on a window edge by hand. |
| `window-rules.ts` | Which window covers her, and small window helpers. |
| `hop.ts` | The jumps that she makes by herself: the speed to leave the ground with, and one jump or two. |
| `window-tracker.ts` | The follower of the window she stands on. It works through a host interface, so a test can replace the system. |
| `windows.swift` | Reads visible WindowServer geometry on the current desktop. |
| `window-scanner.ts` | Polls and supervises the native helper and publishes changed snapshots inside the body process. |
| `app-open.ts` | The rule that tells which application Raycast opened. |
| `app-watch.ts` | Runs `natsume-windows --apps` and feeds that rule with its events and the window list. |
| `character.ts` | The body: held, in the air, or standing on the Dock or a window. It joins the rules above and the parts below. |
| `character-sit.ts` | Sitting on a window that she was put on by hand: the seat, its line, and the rules of the board. |
| `character-trip.ts` | Going somewhere by herself: the jumps and the walk. |
| `character-watch.ts` | Turns the changes between two snapshots into the calls of the follower. |
| `character-layout.ts` | The layout of the character from what the world says. |
| `character-types.ts` | The types of the character, and the state that its parts share. |
| `character-constants.ts` | The numbers of the character. |
| `process.ts` | Starts the scan loop and the character, and handles the main process port. The build bundles it as `body.mjs`. |

The built `natsume-windows` prints one snapshot when run without arguments. A snapshot is an array
ordered front to back, with the fields `id`, `pid`, `layer`, `x`, `y`, `w` and `h`. The coordinates
are global screen points with the origin at the upper-left corner of the primary display.
The scan includes up to 512 visible windows across all layers. It skips desktop elements and
windows with fully transparent or empty bounds.
With `--stream <pid of the parent>` it answers each empty line with an empty line, or, after a change, with
`{"closed":[…],"down":…,"windows":[…]}`: `down` says whether the left button is down, and `closed` names the
windows of the last list that the system does not know any more.

The body starts scanning at 5 Hz. `body.configure` sets the rate between 5 and 60 Hz for the scanner,
and `body.stop` returns it to 5 Hz. Each poll sends an empty line and waits for a snapshot or an empty
acknowledgement. A failure clears the published windows immediately. A replacement must answer twice
before the body uses its latest snapshot. The second answer can confirm unchanged geometry.
Retries start at 200 ms and double up to 5 seconds. Only valid replies spanning at least one second
on the same helper (measured with a monotonic clock) reset the delay. This keeps short-lived helpers
from restarting rapidly while allowing docking to resume before the delay resets.
The main process receives heartbeats and fault codes. The geometry stays available to the body
process until the next changed snapshot or a failure.

## The character

The character does not touch the system. `character.ts` gets the clock, the timers, and a place to send frames, and the
snapshots. The box of the physics is the stage window, and her figure is the drawn body in it, which the stage
reports. The bottom of the figure is the sole, and the gap below it is the foot gap. The floor is the screen bottom in full screen and the work-area bottom on an ordinary desktop. The numbers of the physics are the ones of `physics.ts`, in points.

- A frame is the middle of her soles (of the seat line when she sits), and whom she stands on. The main layer places
  the window by it. It is sent for each step in the air, and on
  the ground only when something changed. A grab and a release always get one, so the main layer gets its answer.
- A release takes the speed of the pointer, capped in length at 3500 points per second. If she is put down
  gently (250 points per second or slower) and the feet are 24 points above to 60 points below a top edge that can
  hold her, she stands there at once. If not, she flies. She lands on the first top edge that she crosses going
  down, or on the Dock. A landing with a sideways speed slides on and brakes (`slide.ts`): a little over 80 points
  at 1000 points per second, about 260 at 3000, and a very fast one makes one or two small hops first. A slide that
  is still fast at the end of a window edge takes her off it, and a slow one stops there.
- In the air the gravity is the same up and down, and the sideways air drag grows with the speed. A side of the
  screen and the top of the screen throw her back by the speed of the hit. The top is hit when the top of the stage
  window is at the top of the work area, so the room above her head, where her bubble is, stays on the screen. Against a side she slides down with a
  little friction, and a slow hit on the top does not hold her there.
- The numbers that set how heavy she feels are the sets in `FEELS` (`physics.ts`). `FEEL` names the set in use.
- A frame has `impact` (`land`, `wall`, or `ceiling`, with the velocity before the hit) when she hit something.
- The windows are the ones in layer 0 that are at least 40 points on each side. Of those, a window that is at least
  300 points wide can hold her. The left 90 and the right 20 points of its top edge do not, and nor does a top edge
  that leaves no room above it, or that a window in front hides at the height of her figure.
- A fall from a window starts one point below the edge, so she does not land on the same edge in the first step.
- A game: a release, a fall, and the start of the game put her on the Dock edge, and no window pushes her.

### Drawn smoothly, and without jumps

These are on when `body.world` has `displayRates`.

- The physics keeps its steps of 1/60 second. A frame is drawn between two steps by the time that is left, at the
  rate of the display that she is on, so each frame moves her by about as much as the time that passed. The rate
  comes from a timer: the process has no display sync.
- A change of place that is no flight (a drop to a near edge, back to the Dock, another floor) takes 80 to 150 ms.
- In the air a frame has `eta`, the seconds to the landing.
- On a window that moves, a frame has `jolt`, the change of the speed of the window. A very fast change to the side
  makes her take half a step back. A window that closes under her gives her its speed.

### Displays and a lost window list

- `body.world` supplies each display's work area and full bounds. A visible window that matches the
  full bounds identifies a full-screen display. Each display is evaluated independently. The pointer
  selects the display during a drag and on release.
- A throw goes on to the next display where that one is beside her at her height. Only an outer edge of the desktop,
  and the part of an edge with no display beside it, is a wall. The floor and the top are those of the display that
  the middle of her is over, so a higher floor beside her lifts her up onto it.
- Standing on the floor keeps the same horizontal position on a Space switch. Entering and leaving
  full screen moves the floor between the screen bottom and the work-area bottom. When her display is
  disconnected, she goes to the main one.
- A full-screen window can be sat on, on the board below its top edge, when she is put there by hand. A throw
  never lands on its top edge. The toolbar that the window slides out does not hide the edge.
- When the scanner fails, she forgets the windows and goes from a window to the Dock edge (from the board only
  when no new list came after 0.8 seconds). She stands and sits on a window again only after the new scanner confirmed a
  fresh list with a second reply.

### On the board

The board is under her on a full-screen window and on a window at the top of the screen. There only these take her
off, and each must hold for 0.8 seconds without a break (`watchBoard`). A window that is gone is judged as
under her when she stands (below).


| What | Reason |
| --- | --- |
| A full-screen window has another size than when she sat. | `left-full-screen` |
| One window in front covers at least half of the area of hers. | `covered` |
| The window list is lost. | `windows-lost` |

Lifting her and a game take her off at once. A menu, a notice, a player control bar, a small window, a shake, a drag
of another window, and a moment of wrong geometry do not. A window at the top that is moved takes her along, and one
that becomes narrower than the board keeps her at its middle.

Every time she leaves a window, the frame has `fell` with a code, and the main layer keeps the latest 20 for the
`falls` command.

### Sitting

The main layer tells the body process the pointer and the stage window while she is held (`body.drag`). With
the seat line and the soles of the sit pose in the world (`sit`), the character looks for a seat with
`window-seat.ts` and tells the line with `body.hint`.

- The rules and their numbers are the ones of `window-seat.ts`. Its sizes are for a figure with 105 points from the
  head to the seat. Here the figure is as high as the stage says, so every size is multiplied by `k`: the height
  from the top of the figure to the seat line, over 105. For the figure of the 360 by 520 window, that is about 3.
- The usable area of the screen is the work area. A window as large as it is is an ordinary window, and a window
  at the top of the ordinary desktop (less than 105 times `k` below the top of the work area) gives the board below its top edge.
  The edge of a window with less room above it than the sit pose needs is not offered either.
- The line is dashed until the pointer has stayed 0.15 seconds. The pointer that stays sends nothing, so the character
  looks again when the wait is over. It is as wide as the board, cut to the part of the edge that no window in front
  hides, and it goes away when the seat is lost.
- A release with a solid line puts her on the window: the seat line of the pose is on the top edge, or on the board.
  The frame has `sitting`. A release without a solid line is as before: she stands on a top edge that is near, or she
  flies. A throw that lands on an edge makes her stand. Nothing sits in a game, or without the sit pose in the world.
- On the top edge she follows the window, falls when it is closed, moved by something else, shaken, or when it hides
  her, with the rules of the table below. The board has its own rules (above). The whole board must be inside the top edge, and the head must be in the work area when the
  window comes up: a new size alone does not take her off, even with her head behind the menu bar. She can be lifted
  again from the seat.

### Going somewhere by herself

`body.go` names a display, a distance across it, the Dock edge or a top edge, and stand or sit. The character picks
the place within 150 points of it, asks `hop.ts` for the jumps, crouches, and flies them with the same steps as a
throw. An arc is aimed so that the slide after the landing ends at the place; a jump into a seat has no slide. In
her own jump only the edge that she aims at takes her, and her head may go 16 points above the top of the screen,
so that a seat near the top can be reached. She does not fall and leaves no reason behind: whatever takes her off
(your hand, a game, a window that goes or moves) ends the trip with a code of `TRIP_REASONS`. Every `body.go` gets
one end.

Its frames have `own`, so the main layer draws no reaction to them. When the window under her comes to the front
and stays there for 3 seconds, the body sends `body.in-the-way`.

A way along the edge that she stands on is walked, not hopped (`walk.ts`), when `body.world` has `stride`, the way
of one cycle of her step, and `body.go` has no `noWalk`. The window and the frame of the step go out in one
`body.frame`, in `walk`, with whether the frame is one of the loop with two equal steps and how she goes. A walk ends at once, where she is, when the window under her moves or closes, a window in front hides the rest of the way, or
anything above takes her off. `body.go-stop` with `sit` sits her down where she is, on a top edge with a seat.

### What the follower is told

The follower was made for a host that has the pointer and the notices of the system. The body process has the
snapshots and the state of the left button (`CGEventSource.buttonState`, which needs no permission), so the
character makes the calls from them. These are the rules, and the black-box test checks them on a real machine.

| In the snapshots | The call |
| --- | --- |
| Her window, or the front one, changes its place or size while the button is down. | A drag. She follows from the first change. If it is her window, its speed is watched for a shake. If it is another window, it may push her. |
| The button is up, and the dragged window has not moved for `DRAG_SETTLE_SECONDS`. | The drag is over. What the system does to the window right after the release, such as a snap to an edge, is part of the drag. |
| Her window changes while the button is up, outside a drag. | It was moved by something else (the keyboard, a window manager). She falls and says nothing. On a seat by hand she keeps the seat. |
| The window under her left the list, and the system does not know it any more (`closed` in the line). | `closed`: she looks down for `LOOK_DOWN_SECONDS`, falls, and says the line one time in three. |
| It left the list, is still known, and the input helper said that its application is hidden. | `app-hidden`: the same, without the line. |
| It left the list otherwise (another desktop, minimized, put away by its application). | One wait of 0.8 seconds. If it is not back: to the floor when a Space switch was reported (`space-change`), else she looks down and falls (`window-gone`). No line. |
| The window in front is another one. | The follower looks again, after 0.15 seconds, whether a window in front hides her body. |
| The native input helper reports a Space switch. | The follower checks the seat after 0.6 seconds, whether something covers her there. |

While she stands on a window the scan runs at 20 Hz, so the first change of a drag is seen early. It runs at 60 Hz
while she is held, in the air, or a drag goes on, and at 5 Hz when she stands on the Dock.

Closed and hidden are asked of the system: the scanner asks `CGWindowListCreateDescriptionFromArray` for the
windows that left the list, and the input helper, which has a run loop, reports when an application is hidden.
