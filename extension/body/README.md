# extension/body

The body process: window scanning and physics. It runs in an Electron utility process.

This directory has the pure part of the body so far. Nothing here touches Electron or the operating
system, so every file runs and is tested in a plain Node.js process.

| File | Content |
| --- | --- |
| `geometry.ts` | The rectangle types. Positions are screen points, and `y` grows downward. |
| `physics.ts` | The ground as one-way platforms, the fixed-step fall and throw, the snap on release, and the push by a window. |
| `ground.ts` | The range on a window edge, the follow rule, the shake detector, and the jump between windows. |
| `window-seat.ts` | The rules for dropping her on a window edge by hand. |
| `window-rules.ts` | When she may jump up or sit on a video window, and small window helpers. |
| `window-tracker.ts` | The follower of the window she stands on. It works through a host interface, so a test can replace the system. |

The tuned numbers are copied from the original implementation and are not changed here.
The code that reads real windows and the drawing code come in later changes.
