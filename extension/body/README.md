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
| `process.ts` | Starts the scan loop and handles the main process port. The build bundles it as `body.mjs`. |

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
