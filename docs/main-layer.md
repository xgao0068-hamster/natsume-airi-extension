# The main layer

`extension/main` is the part of the extension that runs inside the main process of the
official AIRI app. It is thin on purpose: the main process is shared, and a slow callback here
slows the official app too.

It does five things: it opens the stage window, passes messages, watches the body process,
listens on the control socket, and keeps a client of the official channel. It does no physics,
no window scan, and no synchronous file access (`static-rules.test.ts` checks the last one).

## Files

| File | What it holds |
|---|---|
| `index.ts` | The entry that the host loads. It gives `startMainLayer` a dynamic `import('electron')`. |
| `extension-setup.ts` | Registers the cleanup in `ctx.subscriptions`, loads Electron, and starts `MainLayer`. It never throws into the host. |
| `electron-adapter.ts` | The only file that calls Electron. It makes the small interfaces of `ports.ts` and `stage-window.ts` from Electron objects. |
| `main-layer.ts` | The start order, the commands, the stage messages, and the stop. |
| `body-owner.ts` | Reads the "who is the body" file. |
| `control-socket.ts`, `line-buffer.ts` | The control socket and its line limit. |
| `channel-client.ts` | The client of the official channel. |
| `reactions.ts` | The rules for the reaction to an answer: the face table, the mouth time, the bubble text. Pure functions. |
| `supervisor.ts` | Starts the body process, watches it, restarts it. |
| `mouse-gate.ts`, `drag-tracker.ts`, `geometry.ts` | Click-through, drag, and window places. |
| `official-windows.ts` | Hides and restores the official character window. |
| `guard.ts` | Times every callback and logs the ones over 5 ms. |

## Start order

1. Read `~/Library/Application Support/natsume/body-owner`. Only the word `extension` goes on.
   A missing file means `hammerspoon`. Anything else, or a file that cannot be read, also stops
   here. One log line says why. Nothing else starts: no window, no socket, no client.
2. Open the stage window. It is made hidden. It is shown with `showInactive` after the stage
   says `stage.ready`, so it does not flash and does not take the focus.
3. Hide the official character window, only after the own window is shown. The host may load
   the extension before it shows its main window, so the hide is tried again, once a second, ten
   times.
4. Start the body process if `body.mjs` exists, the client of the official channel, and the
   control socket.

Every way to stop shows the official character window again before it closes anything else:
the host stopping or reloading the extension (the cleanup in `ctx.subscriptions`), the app
quitting, a closed window, three failures of the body process, and three crashes of the renderer
in a row.

## The control socket

Path: `~/Library/Application Support/natsume/natsume.sock`, mode `0600`. One JSON object per line.
The commands are `show`, `hide`, `size`, `home`, `say`, `react`, and `quiet`; the shapes are in
`extension/shared/messages.ts`. A line over 16 KB is dropped while it arrives. Each line gets one
answer line: `{"v":1,"ok":true}` or `{"v":1,"ok":false,"reason":"invalid"}`
(`invalid`, `bad-json`, or `too-large`).

The log has the type of a command, or the field path and the reason of a rejection. It never has
the text of a `say` command.

## The official channel

The client connects to `ws://127.0.0.1:6121/ws`. The port is the one of the `SERVER_CHANNEL_PORT`
variable when the official app has it. The token comes from `server-channel-config.json` in the
user data folder of the official app, and it is read again for each connection.

Only three types go up: `module:authenticate`, `extension:module:announce`, and the heartbeat.
There is no `context:update` and no tool declaration. The server does not ping its clients; it
answers their pings and drops a peer that is silent for too long. So the client sends a ping every
15 seconds, and connects again when the server sends nothing for 45 seconds. Of an assistant message, only the
first 2000 characters of the text are read, and a message of another role is skipped.

The client reads three events: `output:gen-ai:chat:message`, `output:gen-ai:chat:tool-call`, and the
loss of the connection. The `complete` event has the same text as the message before it, so it is not read.
Of a tool call only the fact is passed on, never its name or arguments.

## The reaction

`reactions.ts` holds the rules, as pure functions. The text itself goes only to the stage; the log has
its length, whether it was a repeat, and the name of the face.

| Event | What the stage gets |
| --- | --- |
| An answer | `expression.set` when the words point to one face, then `bubble.show` (the first 200 characters, with an ellipsis), then `speech.start` for an estimated time. A `speech.stop` follows at the end of that time. |
| The same text again within 3 seconds | Nothing. |
| A tool call | One `bubble.show` with a fixed short text, at most once in 8 seconds. No face. |
| The channel drops | `speech.stop`. No bubble and no error. The state is cleared, so the first answer after the reconnect is shown. |
| `quiet` on | `speech.stop` and `bubble.hide`. While quiet, nothing from the channel is shown. |

The face table is `FACE_RULES`. It matches only clear words, and text that points to two faces, or to none,
has no face: no `expression.set` is sent and the stage goes back to the plain face by itself. A face is not
changed again within 6 seconds, and the same face is not set again while the stage still holds it.
The mouth is an estimate from the number of characters. It starts when the answer arrives, and it does not
claim to match the voice.

## Opening the official chat

A double click on her body asks the main layer for the official chat window. The adapter marks a window
as the chat page by its route (`#/chat`). If exactly one such window exists, it is shown. If there is none,
or more than one, nothing is guessed and the bubble tells the user to open the chat once from the entry
of the official window. The window that the hider hid is never taken.

## The body process

A failure is an exit, or no message for 1 second (3 seconds before the first message). After a
failure the child is killed and started again. Three failures in a row disable the extension. A
child that stays up for 10 seconds clears the count. The body process should therefore send a
heartbeat at least every 250 ms.

A call to the child that gets no answer in 500 ms is dropped and logged.

## Coordinates

The stage reports the pointer in screen points. A `body.frame` position is taken as the top left
corner of the window. The window size is 360 x 520 points at scale 1.
