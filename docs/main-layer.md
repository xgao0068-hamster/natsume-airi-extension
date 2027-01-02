# The main layer

`extension/main` is the part of the extension that runs inside the main process of the
official AIRI app. It is thin on purpose: the main process is shared, and a slow callback here
slows the official app too.

It does these things: it opens the stage window, passes messages, watches the body process,
listens on the control socket, keeps a client of the official channel, and keeps the size and the
place on the Dock between two runs. It does no physics,
no window scan, and no synchronous file access (`static-rules.test.ts` checks the last one).

## Files

| File | What it holds |
|---|---|
| `index.ts` | The entry that the host loads. It gives `startMainLayer` a dynamic `import('electron')`. |
| `extension-setup.ts` | Registers the cleanup in `ctx.subscriptions`, loads Electron, and starts `MainLayer`. It never throws into the host. |
| `electron-adapter.ts` | The only file that calls Electron. It makes the small interfaces of `ports.ts` and `stage-window.ts` from Electron objects. |
| `main-layer.ts` | `MainLayer`: the wiring in the constructor, the start order, the stage window and its messages, the menu results, the control socket, and the stop. |
| `main-layer-*.ts` | The rest of `MainLayer`, as one chain of classes in which each file extends the one before it (see the next table). |
| `revive.ts`, `stop-notices.ts` | The way back when the layer stopped itself, and the texts of the notifications. |
| `control-socket.ts`, `line-buffer.ts` | The control socket and its line limit. |
| `channel-client.ts` | The client of the official channel. |
| `ask-queue.ts` | The questions of Raycast: one at a time, the others in order, their waits and their failures. |
| `airi-session-guard.ts` | The function that runs in the official main page and fills an empty chat selection. |
| `reactions.ts` | The rules for the reaction to an answer: the face table, the mouth time, the bubble text. Pure functions. |
| `supervisor.ts` | Starts the body process, watches it, restarts it. |
| `process-child.ts` | The same for the voice and the watch processes (`voice-child.ts`, `desk.ts`). |
| `speech.ts`, `desk.ts`, `moved.ts` | Her lines, the watchers, and the names of the parts that `status` tells. |
| `settings.ts` and `../settings/` | The settings: the file `settings.json`, the settings window, and the keys. |
| `../sync/` | The sync of the shared settings between your Macs: git runs in child processes ([settings sync](settings-sync.md)). |
| `director.ts`, `triggers.ts`, `gestures.ts` | What she does and when: the table of triggers, the priority, and the rub and the shake of the pointer. |
| `life/` | What she does with herself: the daily scenes, the watch of the pointer, the nap, the evening sky, the back turn after a throw, petting, fading, and her trips to other places. |
| `mouse-gate.ts`, `drag-tracker.ts`, `geometry.ts` | Click-through, drag, and window places. |
| `body-child.ts` | The handle of the body process: messages, exit, and how it is ended. |
| `placement-store.ts` | Reads and encodes the kept size and Dock place. |
| `screen-size.ts` | The size of each display: the key of a display, and `screen-sizes.json`. |
| `screen-fit.ts` | The largest size for a display, and where the window was asked to be. |
| `scroll-size.ts` | A run of scrolls with ⌥ on her, as sizes. |
| `official-windows.ts` | Hides and restores the official character window. |
| `guard.ts` | Times every callback and logs the ones over 5 ms. The line of a stage message also has its type (`drag.move`, `stage.figure`), never its content. |

The chain, from the bottom. A layer calls only its own methods and the ones of the layers below it.

| File | What it holds |
|---|---|
| `main-layer-types.ts` | `MainLayerDeps`, `StartResult`, and the constants that more than one layer uses. Not a layer. |
| `main-layer-state.ts` | The shared state, whether she is quiet or seen, and the messages to the stage. |
| `main-layer-placement.ts` | The size and the place on the Dock that are kept between two runs. |
| `main-layer-size.ts` | A new size, a scroll on her, and the size of the display that she comes to. |
| `main-layer-life.ts` | The wiring of songs and osu!, the greeting for Raycast, and her trips. |
| `main-layer-reaction.ts` | The reaction to an answer of the chat, and reading it aloud. |
| `main-layer-drag.ts` | Dragging her, the pose for what she does, and the mouse in a game. |
| `main-layer-body.ts` | The frames of the body process, and what it is told about the world. |
| `main-layer-official.ts` | The chat window and the character window of the official app, and the self-check. |
| `main-layer-commands.ts` | The commands, being quiet, and being shown or hidden. |
| `main-layer-parts.ts` | The wiring of her voice, listening, the settings, the desktop watchers, and her menu. |

## Start order

1. Read the kept size and Dock place, and check that the built stage is there. Without it nothing else
   starts: no window, no socket, no client.
2. Open the stage window. It is made hidden. It is shown with `showInactive` after the stage
   says `stage.ready`, so it does not flash and does not take the focus.
3. Hide the official character window at once, without a wait for `stage.ready` (see "The official
   windows").
4. Start the body process if `body.mjs` exists, the client of the official channel, and the
   control socket.

Every way to stop shows the official character window again before it closes anything else:
the host stopping or reloading the extension (the cleanup in `ctx.subscriptions`), the app
quitting, a closed window, three failures of the body process, and three crashes of the renderer
in a row.

## When she stops by herself

The last three of that list, a window that cannot be made, and a start that fails close the whole layer,
the control socket too. `revive.ts` then listens on `natsume-wake.sock` (mode 0600). It is the
control socket code with one command that does something: `show` starts a new layer, with all failure
counts at zero, and shows her. Raycast `show` tries that socket when nothing
answers on `natsume.sock`. `natsume.sock` itself stays gone, so nothing takes a stopped layer for a running one.

A system notification says how to bring her back, once for each stop. A closed window makes none, because
you may have closed it, but `show` still brings her back. A stop from the host or the quit of the app makes
none and leaves no socket.

The voice, listen, and watch processes stop for good after three failures in a row. Each then makes one
notification that says what is missing. She stays.

## The official windows

From the moment the own window is made, the official character is not to be seen. The layer looks every
500 ms, at each `show` event of a window of the app, and when a window gets the address of a new page,
and hides the official window again. This goes on as long as the extension runs, because the host may
show its main window late or a second time. It also goes on while she is hidden by a command or a quiet
reason, from the start too.

The layer sets the opacity of the window to 0, also before the window is shown, and calls `hide()`. Nothing more is done to stop the drawing of the
page. The oldest supported version of AIRI is 0.17.3: on macOS, its hidden page was measured at 0 frames a second
after `hide()`. On 0.16.2 such a page may go on drawing at the rate of the screen, and no log line says so. The
page is not paused, so its chat, voice, and sync go on.

The other official windows that are not on the screen (onboarding, inlay, controls menu, beat sync) get
frames. They draw nothing and take little time, so they are left as they are.

The character window is the official main window. It is known by its address alone: a local page
`…/renderer/index.html` with `synced-leader=true`. Only the main window of AIRI 0.16.2 and 0.17.3 has this.
The folder before it is not compared, because after an update of the pages alone the official app loads
them from its user data. The route is not compared, because the full screen mode changes it. A window that
was known once is kept until it is closed. Without such a page no window is hidden, and the self-check
reports the official main page. A window that was never shown, as with `--start-hidden`, gets its opacity
back at the stop and is not shown.

A crash or a failed load of the own page opens a new window. After a page that was ready, the official
window stays hidden while one new page loads. A page that fails before it is ready (a crash, a fault, or
no `stage.ready` within 5 seconds) gives the official window back at once, and it stays until a page is
ready.

## The selected chat of the main window

The official main window (`synced-leader=true`) takes the channel input and answers in its own selected
chat. In AIRI 0.16.2, the restore of the account after a start can leave that selection empty. The question is
then dropped with no answer and no error. The layer puts a small guard into that page, and again after a
reload.

The guard acts only when the session store is ready, there is a current character, and the selection has
stayed empty for one second. It calls the official `ensureCurrentSession()` and writes the id only if the
selection is still empty and the character is the same. It looks once when it is installed, and then at changes
of the selection and character stores and after `activateCurrentUser`. A call that gives nothing or fails is
tried three more times. A store that is not ready is looked at again for up to a minute. The guard does not
touch other windows or a selection that is there, and it makes no session of its own.

The log has one line, `session-guard`, with a fixed reason: `installed`, or `no-app`, `no-store`, `no-method`
when a later version of the official app changed what the guard reads. Everything else goes on in that case.
The guard is removed when the layer stops.

## The control socket

Path: `~/Library/Application Support/natsume/natsume.sock`, mode `0600`. One JSON object per line.
The commands are `show`, `hide`, `size`, `home`, `say`, `react`, `act`, `quiet`, `speak`, `status`, `airi-state`, `size-state`, `falls`,
`places`, `roam`, `walk`, `facing`, `open-chat`, `open-settings`, `setting-set`, `stage-process`,
`stage-stats`, and `used` (a command of Raycast tells its fixed name, and it is only counted); the shapes are in `extension/shared/messages.ts`. A line over 16 KB is dropped while it arrives. Each line gets one
answer line: `{"v":1,"ok":true}`, or `{"v":1,"ok":false,"reason":"invalid"}` for a line that is
not taken (`invalid`, `bad-json`, or `too-large`). The reason `not-ready` means that the command was
taken, but the stage page is not ready yet, so nothing shows. A `say`, or a `speak` with a length, is answered
with `hidden` or `quiet` when she is hidden or quiet, and nothing is shown. The sender must not speak the line then.
A `show` that is taken while do-not-disturb or a meeting still hides her is answered `{"v":1,"ok":true,"blocked":"dnd"}`
(or `"meeting"`): she comes out when it ends.

At most 32 connections are open at once (`LIMITS.controlConnections`). One more gets
`{"v":1,"ok":false,"reason":"too-many"}` and is closed. Its line is not run, so the sender can send it again.

`ask` is the one command with a long answer: `{"v":1,"type":"ask","protocol":1,"text":...,"opened":true}`.
`text` is the question, as the owner typed it in Raycast. `opened` (optional) says that the sender just opened the
app. The connection stays open, without the idle timeout, and gets one line for each event until the extension
closes it:

| Line | Meaning |
| --- | --- |
| `{"v":1,"ask":"queued","ahead":n}` | `n` questions are before this one. Sent at once, and again with 0 when it is its turn. |
| `{"v":1,"ask":"waiting-ready"}` | The channel or the chat of the app is not ready yet. The question did not reach anybody. |
| `{"v":1,"ask":"sent"}` | The question goes to AIRI now. From here it counts as sent, and it is not sent again. |
| `{"v":1,"ask":"update","text":...}` | All of the answer so far. |
| `{"v":1,"ask":"done","text":...,"confirmed":true}` | The end. `confirmed` is false when no end of the turn was seen. |
| `{"v":1,"ask":"failed","code":...,"afterSend":false}` | The end. The codes are `ASK_FAILURES` in `extension/shared/ask.ts`. |

To take a question back, the sender closes the connection. Only one `ask` is taken on a connection. The refusals
are `{"v":1,"ok":false,"reason":...}` with `version` (the `protocol` differs; the answer has `"protocol"` of the
extension), `busy` (8 questions wait), or one of the reasons above. The questions and answers are not logged.

`act` does one thing from the list in `extension/shared/performances.ts`: a trigger (`success`), a face
(`face.smug`), an action (`action.nod`), or one of the reactions to music and osu! (`music.start`, `osu.pass`).
Another name is refused. `react` is the older command: it takes the
name of a face.

`speak` moves the mouth for `durationMs`; 0 stops a mouth that `speak` started, and leaves the mouth of an
answer alone. The one that started last wins.

`facing` turns her by hand, for a test or a picture: `{"v":1,"type":"facing","degrees":90}`. `degrees` is from
-360 to 360, as in `facing.set`: 0 is the front, 45 and 90 turn to the right, -45 and -90 to the left, and 180 is
the back. The direction stays for 30 seconds, and a new `facing` starts that time again. In that time she starts no
scene, no nap, and no watch of the pointer. Then she faces the front and is on her own again. A walk or a trip that
begins, your drag, a throw, a seat, quiet, and hiding end it at once. It answers `ok: false` with `hidden` or
`quiet`, with `held`, `air`, `sitting`, or `moving` (a walk or a trip of her own) when she cannot be turned now, and
with `not-ready` while her page loads.

`open-chat` brings the official chat window to the front, as a double click on her does.

`open-settings` opens the settings window. `setting-set` changes values in the file of the settings, which is in
the folder of the shared settings.

`status` changes nothing and answers what runs now and whether she talks:
`{"v":1,"ok":true,"folder":...,"parts":[...],"speaking":false,"dictating":false}`.
`folder` is the version folder that this copy of the extension runs from, and `parts` are the parts of her work
that run now (`moved.ts`). `dictating` is left out while listening does not run. The release commands ask it to
wait while she talks, and to see that the new version is the one that answers.

`swap` says that the version is about to be changed: `{"v":1,"type":"swap"}`. For the next 10 seconds a stop of
the extension leaves the official character window hidden and does not touch the chat window, and the next
version takes that hidden window over. Without it, a stop brings the window back as always.

`airi-state` changes nothing and answers `{"v":1,"ok":true,"state":...}` with one word: `idle`, `answering`,
`no-model`, `no-session`, or `unknown`. The layer reads it from the stores of the official main page
(`airi-chat-state.ts`). Only the word leaves the page, and it is not logged.

`size-state` changes nothing and answers `{"v":1,"ok":true,"scale":...,"max":...}`, her size of now: a scroll and another
display change it too. Raycast asks it before "bigger" and "smaller".

`stage-process` changes nothing and answers `{"v":1,"ok":true,"pid":...}`, the process id of the stage page, or
`not-ready` when there is none. Both answers also have `"processes":[{"pid":...,"name":"natsume-body"}]`, the
background processes of the extension, because `ps` does not show their names. `npm run measure:cpu` asks it,
to read the right renderer process and to name the others ([measuring](measure.md)).

`stage-stats` changes nothing that she shows. The stage counts for 10 seconds, and then the answer is
`{"v":1,"ok":true,"stats":{...}}`, or `not-ready` when her page is not ready, another count runs, or no answer
comes. The account (`StageStats` in `extension/shared/messages.ts`) has numbers and names of the code and of
the model only: the paces and why, the parts of a frame, the speeds of her points on the screen, the ids of the
fastest meshes, and the message types from the main layer with their counts. It has no
window title, application name, text, or place of the pointer. `npm run measure:cpu` prints it.

`falls` changes nothing and answers `{"v":1,"ok":true,"falls":[{"at":...,"reason":...}]}` with the latest 20
reasons why she left a window, the oldest first. An entry has only the time in UTC and a code of `FALL_REASONS`
(`extension/shared/messages.ts`): no window title, application name, or number. The list is in memory only.
`windows-lost` is a restart of the window scanner, and `game` a game.

`places` changes nothing and answers `{"v":1,"ok":true,"places":[...],"stay":false,"last":{"why":...,"result":...}}`:
the places that she was put at (see "Her places and her trips"), whether she stays today, and why the last trip of
her own began and how it ended. `last` is absent before the first trip.

`roam` sends her to another place now, without the wait and the count of the hour. It answers `ok: false` with
`not-ready` when she does not leave: there is no place to go to, or something keeps her (quiet, a full screen, a
talk, your hand, or the menu item to stay).

`walk` walks her along the edge that she stands on: `by` points to a side (positive to the right), or `x`, a place
on the screen. Without both she goes 300 points to the right. It answers like `roam`, also while she sits.

A tap on her head, a window that closed, and one that shook her off show a bubble of hers.

The log has the type of a command, or the field path and the reason of a rejection. It never has
the text of a `say` command.

## The official channel

The client connects to `ws://127.0.0.1:6121/ws`. The port is the one of the `SERVER_CHANNEL_PORT`
variable when the official app has it. The token comes from `server-channel-config.json` in the
user data folder of the official app, and it is read again for each connection.

Only five types go up: `module:authenticate`, `extension:module:announce`, the heartbeat, `context:update`,
and `input:text`. There is no tool declaration. The extension never speaks into the chat for you: `input:text`
carries only the text that the owner pressed send on in Raycast, unchanged and with nothing added, and only
`ask-queue.ts` asks for it (tests check the source). The server does not ping its clients; it
answers their pings and drops a peer that is silent for too long. So the client sends a ping every
15 seconds, and connects again when the server sends nothing for 45 seconds. For the reaction, only the first
2000 characters of the text of an assistant message are read, and a message of another role is skipped. While a
question of Raycast waits, frames of up to 2,000,000 characters are read for its answer.

`context:update` asks for replies in Chinese, so the character card does not have to change. It carries
one fixed text (`REPLY_LANGUAGE_RULE`) and nothing of the chat, the screen, or you, and it goes up only
while the setting `reply.chinese` is on (on by default). In the official app (v0.16.2 and v0.17.3):

- Any module that the channel knows may send it. The app keeps one copy for each sender (`replace-self`)
  and adds it under `[Context]` after your latest message in each request. The chat history does not keep it.
- The copy is for the whole app, so a new chat and another character still have it. Clearing the messages
  of a chat, a restart of the app, and a reload of its main page drop it without a word. So it goes up
  again with each ping.
- The app has no way to take it back but to drop the sender that leaves. So when the setting goes off, the
  client closes the connection and connects again at once.
- The character card is the system prompt, and this text comes with your message. Which of the two the
  model follows is the model's choice: check it on a Mac.

The reaction reads three events: `output:gen-ai:chat:message`, `output:gen-ai:chat:tool-call`, and the
loss of the connection. The `complete` event has the same text as the message before it, so the reaction does not
read it. Of a tool call only the fact is passed on, never its name or arguments.

A question of Raycast (`ask-queue.ts`):

- It asks for a `required` delivery. The official server gives `input:text` to one registered consumer of the group
  `chat-ingestion`, and drops it without a word when there is none. With `required` it refuses at once, and the
  question goes again after a second, for at most 30 s. A refused question did not reach anyone.
- The channel says nothing when the chat cannot answer or when the turn fails, so the state of the official chat
  is asked (`airi-chat-state.ts`): before the send, and every 3 s while no answer is here.
- The answer is `output:gen-ai:chat:message`, and `complete` ends it. A frame belongs to the question only when its
  parent id is the id of our event or, without a parent id, its input echoes the question.

## The reaction

`reactions.ts` holds the rules, as pure functions. The text itself goes only to the stage; the log has
its length, whether it was a repeat, and the name of the face.
Inline code and fenced examples stay in the bubble and count toward timing, but their words and
punctuation do not choose a face or trigger a wait.

| Event | What the stage gets |
| --- | --- |
| An answer | `expression.set` when the words point to one face, then `bubble.show` (the first 200 characters, with an ellipsis), then `speech.start` for an estimated time. A `speech.stop` follows at the end of that time. |
| A long answer (40 characters or more) | Up to two more faces, each when its sentence is spoken, at least 2.5 seconds apart. |
| An answer that ends with a question | A thinking face after the last word. |
| The same text again within 3 seconds | Nothing. |
| A tool call | One `bubble.show` with a fixed short text, at most once in 8 seconds, with a thinking face. |
| The channel drops | `speech.stop`. No bubble and no error. The state is cleared, so the first answer after the reconnect is shown. |
| `quiet` on | `speech.stop` and `bubble.hide`. While quiet, nothing from the channel is shown. |

The face table is `FACE_RULES`. It matches only clear words, and text that points to two faces, or to none,
has no face: no `expression.set` is sent and the stage goes back to the plain face by itself. A face is not
changed again within 6 seconds, and the same face is not set again while the stage still holds it.
The mouth is an estimate from the number of characters. It starts when the answer arrives, and it does not
claim to match the voice.

## Opening the official chat

A pair of taps on her body, or the chat item in her menu, asks the main layer for the official chat window. A quick press keeps the body in
place so the collar does not move out of the way before the next tap. The official app (v0.16.2) has
two chat windows with a route of their own, `#/chat` and the floating one, `#/chat-floating`. Its full-screen
chat mode is inside the character window and has no window of its own.

The extension asks the character page for the state of its chat button. It invokes that button to create the
ordinary chat or unfold a folded floating chat, then selects the window matching that mode. If the character
page is absent, it chooses the only chat window, the focused one, the only visible one, or the one focused last.
When it cannot identify or show the chat window, the bubble tells the user to open the chat from the official window.

The window is restored if it is minimized, taken from its parent window (the floating chat is a child of the
character window while it has no focus), shown, and given focus. The extension checks visibility and focus
after the host window events settle. On macOS the parent's delayed hide event can hide the floating chat
again, so the extension allows time for that event and retries if needed. Once the floating window is focused,
the extension places the cursor in its visible chat editor.

## Pointer input on macOS

When the body process is present, the stage window stays click-through. The native helper `natsume-input` has a nonactivating panel that receives
pointer events over the stage, using the stage bounds and mouse gate. It joins the stage on all Spaces,
including native full-screen Spaces, and cannot become key. It forwards button down, drag, and button up from that panel only, with the system
double-click interval. It sends a right-button release or a Control-click as a right click.
The stage checks the body mask and bubble before it asks for a menu, reports a single tap, or
sends the existing drag and chat messages. The panel process exits if its body process exits.

When either quiet source reports a game, or osu! is in front, the mouse gate passes all clicks through
and stops reporting pointer positions. The main layer cancels a hold without throwing her, dismisses an
open menu and ignores pending input. This also applies to a replacement stage. Hit testing resumes
one second after all three signals clear.

The main layer allows a menu on the standing or sitting body. It sends the click's screen
point, the size, and the menu quiet state to the input helper. The helper tracks an AppKit
menu on its own run loop while the AIRI main process, renderer, and body heartbeat continue.
The helper cancels tracking when the input panel is hidden or replaced. The main layer
accepts a choice only for the current request and window, and logs the action type.
Size, home, quiet, and hide use the same command handler as the control socket. The
menu's chat item uses the same chat path as a double click, which can activate AIRI.

The panel receives taps without activating AIRI. AppKit owns keyboard input while its
menu tracks, and the previous app receives normal keyboard input again after dismissal.

A head tap picks one of five lines in order. A body tap has no line. Quiet reasons suppress both tap reactions.

## What she does

`triggers.ts` has a row for each thing that happens, with two or more faces and actions. The director picks one
at random, never the one of the time before. What her body does comes first, then your hand, then the desktop,
then the idle time: a higher one stops a lower one, and while she is held or in the air only her body counts.

- A tap has a part: head, face, body, skirt, or feet (`life/petting.ts`). Taps within 6 seconds of each other
  count as one row, across the parts: shy at first, from the third enjoying it, from the fifth embarrassed.
  A part never shows the same reaction twice in a row.
- A pointer that goes to and fro over her head, with no button down, is a rub.
- From the motion of the body: lifted (another row for the third time within a minute), shaken, the rise and the
  long fall, a hit on a side or on the top of the screen, a light or a hard landing, sitting down, and a window
  that is gone under her or shook her off.
- A release at 400 points per second or more is a throw. After she lands from it she reacts once: smug or
  relieved after a light landing, puffed or angry after a hard one (a fall of 1600 points per second or more), and
  dizzy or protesting at the third throw within 20 seconds. Picking her up again drops the reaction.
- The movement of her body in the air and on the landing is the stage's (`flight.ts`). The director picks only
  the face, the comic mark, and the reaction.
- In the idle time she blinks and looks toward the pointer now and then. Everything else is in `life/`.
- While she is quiet, hidden, in a game, or in do-not-disturb, she does nothing.

## Her own life

- A scene (`life/scenes.ts`) is a chain of faces and actions with pauses, 5 to 10 seconds long. One comes
  every 2 to 4 minutes by default. `motion.activity` changes that interval to 6 to 12 minutes for quiet
  or 90 to 180 seconds for lively. Switching reuses the original start and random draw, including during
  the 30-second retry after an unsuccessful pick. `life/selector.ts` picks it by weight: the part of the day, her energy (0 to 100; it
  falls while she stands, faster late at night, and rises while she sits), how long nobody has been with her,
  a cooldown of its own, and none of the last four. While she sits only the scenes that keep her front come.
- Someone is with her when your hand is on her, a talk goes on, she speaks or her words are shown, or a
  reaction to the desktop plays in full. A faded reaction does not count. For 3 minutes after that the quiet
  scenes of her own (`solo`: a thought, fighting sleep, tidying, a stretch, a daydream, her feet) weigh half
  and the others one and a half. From then to 20 minutes her own ones grow to twice and the others fall to half.
- A reaction interrupts a scene. It goes on when that takes at most 3 seconds, and else it is dropped.
- Four cute poses (`life/cute.ts`, which has every number): she cups her cheeks in an idle scene (45 minutes
  apart, 3 a day); rubs her eyes at the first greeting or wake of a morning, in a scene of the night, and at your
  bedtime (40 minutes, 4 a day); squats and looks at you (40 minutes, 4 a day); and cheers a focus block that is done
  and an osu! play that you pass (10 minutes, 12 a day). A pose that comes too soon gives way to its older action,
  or its scene waits. None comes while she is quiet or in a meeting.
- The squat: after 90 seconds without input, and before 5 minutes, she takes a chance of 0.3, once in such a
  stretch. It stays for 12 seconds. She stands up as you give input (the idle seconds are read at each tick while she
  squats), and for a tap, a reaction, a quiet time, a turn, or a trip.
- A pointer within 400 points that stays for half a second gets her eyes, then her head. If it stays more
  than 90 points to one side for 2.5 seconds, she turns 45 degrees. To change sides she faces front and blinks first.
  She waits 30 seconds before turning to a side she just left. If the pointer settles there during that wait,
  within 50 points of the center line on the side she faces, or within 90 points on the opposite side, she
  blinks and faces front while she keeps watching, but she holds her pose at 51–90 points on the side she faces.
  She also blinks before turning back when the pointer leaves. A pointer that moves fast gets only her eyes.
- After 5 minutes of system idle time she naps on her feet. When you are back she starts awake, in full four
  times a day and then only with a lift of her head. A greeting at the unlock is a part of this. When she does
  not get to stand in time, the wake does not count and the greeting plays by itself.
- After the landing reaction she pauses, puffs her cheeks and turns 45 degrees away from the pointer.
  She glances back with just her eyes, faces front and puts her hands on her hips without shifting her weight.
  The scene lasts 6.55 seconds. A pat on the head or another pickup interrupts it.
- When the window under her closes, she looks down before she falls, and up at where it was after.
- From 17 to 19, after 10 minutes with nobody with her, she looks at the sky with her back to you, once a day.
- A desktop event of the same kind within 3 hours is full the first time, then a nod or a glance twice, then
  only her eyes (`life/fading.ts`). Your hand and the answers of a talk do not fade.
- With a full-screen window on her display she does all of this and moves to a song as without one. She only
  does not go anywhere by herself (below), so that she does not cross the picture.

The pointer and the idle seconds are used when they are read. They are not kept and not logged. The counts
of the day are in memory only, so they start over with AIRI.

## Her places and her trips

She remembers where you put her and goes there by herself. `life/spots.ts` holds the places, `life/roam.ts` the
rules, and `life/roaming.ts` the trips.

**Places.** A put is a drag that you end slower than a throw. It counts the display, the Dock edge or a top edge,
how far from the left of the work area, stand or sit, and the part of the day. Puts within 150 points are one
place. Three puts make it a place of hers. When you take her away twice from a place that she went to by herself,
she leaves it alone until you put her there three times again. The menu item 「忘掉记住的位子」 drops all of them.

**Why and when.** Quiet activity skips autonomous trips, but she still yields and goes when asked.
A trip already sent to the body can finish. She goes only to places of hers. With none, she only goes down to the Dock edge from a window.

| Why | Where |
|---|---|
| Her energy is under 30. | A place where she sits. She stays until the energy is 80. |
| She has been at one place for 20 to 35 minutes (15 to 26 when lively). | Another place of hers. |
| The part of the day changes. | The place that you put her at most then. |
| You leave (5 minutes of idle time). | A place to nap, on her feet first. |
| The window that she is on comes to the front, and nobody touches her for 3 seconds. | Another place of hers, else the Dock edge. |

While you used the computer all of the last five minutes she goes at most twice an hour, else six times, and at
least 4 minutes apart. After you put her down she stays 10 minutes, and after a touch or a talk one minute. Being
in the way ignores these. She does not go in quiet (a meeting, a game, do not disturb, the menu item), in a full
screen, or when the menu item 「待在这里别动」 is on, which lasts until midnight.

**The walk.** A way of 60 to 700 points along the edge that she stands on (the Dock edge, or the top edge of a
window) is walked. For another edge she walks first when that helps: to the end of a window before she goes down,
and toward the goal when no jump reaches it from where she is. `walk.ts` has the rules of the step. The stage says
how far one cycle of it goes at her size, and the body moves her window by the same way, so the planted foot stays
on its place. A walk is a whole number of cycles, so it ends within half a cycle of the place. About one cycle
goes in a second, faster in a hurry and slower when she is sleepy. A walk counts as a trip.

The art has two ways of the step: one that starts and ends with both feet together, and a loop with two equal
steps. They are the same in the middle of a cycle only, so the body names the loop from the middle of the first
cycle to the middle of the last, with the frame of the step (`walk.ts`).

While a song plays or osu! is in front she takes no walk: the `walk` command is refused, and a trip goes by jumps
(`body.go` with `noWalk`). A walk that already runs when a song begins goes to its end, and she does not move to
the song while she is on a trip.

On the way she may stop once to look round. At the end of a window she looks down, and then stays, sits, walks a
little back, or jumps down. When her energy drops under 30 on the way, she sits down where she is on a window, and
stops on the Dock edge. Your hand, a click, quiet, a full screen, a game, and a window that moves, closes, or comes
in front of the way stop her at once.

**The jump.** The main layer sends `body.go` with a place; the body process picks the top edge or the seat within
150 points of it and finds the jumps (`extension/body/hop.ts`). One jump goes at most 500 points to a side and 350
up; else she rests once on the way, and else she does not go. A short way on the same edge that is not walked is
one or two small hops. She does not go to the window in front, to a display with a full-screen window, or to
a place within 200 points of the pointer, which is looked at again as she crouches or sets out. `body.trip` tells
the crouch before each jump, the walk and its stops, and how the trip ended, with a code of `TRIP_REASONS`. Your hand, a throw, a closed window, a
game, and a call home end a trip. After she landed by herself, clicks go through her until the pointer has been on
her and left.

The log has one line for a trip, with why and the result, and no number of a place.

To see what this costs, run AIRI on the same Mac with the build before and with this one, leave it alone for
10 minutes, and compare the average `%CPU` of the AIRI main process and of the renderer of the stage, for
example with `top -stats pid,command,cpu`. The main layer adds a read of the pointer five times a second and
of the idle seconds once a second.

## The body process

A failure is an exit, or no message for 1 second (3 seconds before the first message). After a
failure the child is ended and a new one is started. The child is ended with `SIGKILL` to its own process
id (`body-child.ts`), which returns at once. The `kill` of an Electron utility process is not used: it waits
on the calling thread until the child has exited, up to 2 seconds on macOS, and the official app stands still
for that time when the child is stopped or hangs. Three failures in a row disable the extension. A
child that stays up for 10 seconds clears the count. The body process should therefore send a
heartbeat at least every 250 ms.

A call to the child that gets no answer in 500 ms is dropped and logged.

## Coordinates

The stage reports the pointer in screen points. Her place goes between the processes as one point of the screen,
the middle of her soles: `x`, `y` of a `body.frame`, and `feetX`, `feetY` of the messages to the body process. A
sitting frame names the middle of the seat line instead. Only the main layer knows where the window goes: from that
point and its own size of now (`windowAt` in `geometry.ts`). So a new size keeps her feet, and a message of the size
before says the same place. The soles are 2 points above the bottom of the window at every size. The window size is
640 x 520 points at scale 1: a frame of 360 x 520 in the middle, which is what the home place means, and 140 points
on each side.

## Where she lives, and what is kept

The stage uses an Electron panel that joins all Spaces, including another app's native full-screen
Space. It is shown without activation and does not change the AIRI process type or Dock icon.
The nonactivating input panel joins the same Spaces. Its context menu opens at the click position
on the current display.

`stage.figure` gives her body at the size 1, with her feet at the origin. The main layer puts it into the window of
the size of now, so an outline that was measured in a window of another size is as good as a new one.

The main layer sends the body process `body.world` with the main work area (`workArea`), all work
areas on multiple displays (`workAreas`), the full display rectangles (`displayBounds`), and how often each
display draws (`displayRates`).
It also sends the size of the stage (`windowWidth`, `windowHeight`), her feet (`feetX`, `feetY`),
the WindowServer ID (`ownWindowId`), the drawn figure (`figure`), and the seat line and soles
(`sit`). The stage measures the figure and sit pose and sends them as `stage.figure`; the first
message can arrive before the sit pose is loaded. The main layer sends the world when the figure
becomes known, when its contents other than her place change, and to each new body
process. The body process sends no frame before it has a world.

The body uses the bottom of each full-screen display as the floor and the work-area bottom on
ordinary displays. On a Space switch, a seat that remains out of view after confirmation releases
her straight to the floor below.

When you put her on a window near the top of the screen, the seat line is never higher than the one of a window at
the top of the work area: she sits on the board there.

`body.grab` and `body.release` carry her feet, because the pointer alone does not say where she is.

The main layer sends `body.home` when she is shown again after `hide`, when a meeting or
do-not-disturb ends, and after a wake, an unlock, or a change of screens. She goes to the Dock edge
and keeps her horizontal place.

When the page of the stage dies, or cannot draw, the window is destroyed and a new one is made. If she was
standing, it opens at the same place. If she was held, sitting, or in the air, it opens on the Dock edge
straight below, and `body.home` with that place goes to the body process at once, and again when the new
page is ready. So the body process does not go on holding or seating her, and the window and the body agree.

### Quiet

`quiet` carries a reason, and the layer keeps the set of reasons that are on. `on: false` with a
reason takes that reason out. Without a reason it clears the set.

- A meeting or do-not-disturb: she is hidden.
- The menu's quiet item adds or removes its own reason and keeps her visible. A `quiet on` without a reason, as
  Raycast sends it, is the same switch. An `off` without a reason ends it with all the others.
- A game: she stays in sight and is told with `body.game`. In a game she goes straight to the Dock
  edge when she is let go or when she falls, and no window pushes her.
- Under any reason, `say` and `react` show nothing, and the lines of a closed or shaking window are not said.

### Held by the collar, and the seat

A press that stays down for 120 ms or moves at least 4 points makes `held`, and the stage shows the carried pose. She is held by the collar, not by the place
that was pressed: `stage.figure` carries the grip point of the carried pose, and the drag glides the window in
140 ms until that point is under the pointer. After that the window keeps the distance. Without a grip point
(the stage has not read the anchors) the window keeps the distance of the grab.

While she is held, each move of the pointer goes to the body process as `body.drag` (the pointer and her feet,
at most every 16 ms), and the speed of the pointer goes to the stage as `held` (at most every
33 ms), which makes the body sway. The body process looks for a window to sit on and answers with `body.hint`: the
main layer passes it to the stage as `seat.hint`, the line of the seat. A line that arrives after the drag ended is
dropped, and `off` is always passed.

The `end` of a drag has `sway`, the speed of the swing of her body about the pointer. It is added to the speed of
the pointer in `body.release` (`withSway` in `drag-tracker.ts`): a swing against a moving pointer takes no speed
away, and a swing under a still pointer does not get to the speed of a throw.

A frame with `jolt` (the window under her changed its speed) is passed on as `motion.jolt`, and an `air` frame
passes `eta` (the seconds to the landing) in its `motion.set`. The command `home` does not move the window itself
when the body process has its world: the frames of the body move her there in a short time. `body.world` carries the seat line and the soles of the sit pose (`sit`) from
the stage. The grip point is not part of it.

A frame with `sitting` makes `motion.set` with `sitting` (and `board` when she sits below the top edge of the
window). The state goes back to `standing` or `landing` by the rules below, so a seat that ends in a fall, a game,
a restart, or a call home shows the standing pose.

### The pose and the lines

A `body.frame` in the air makes a `motion.set` with the speed (at most one in 33 ms). The first frame on
the ground after the air makes `landing` when it has the event `landed`, and `standing` when it has
not. A frame with `impact` (she hit the ground, a side, or the top) puts the same `impact` on its
`motion.set`: a hit in the air is not held back by the 33 ms limit, and a landing hit makes `landing`.
While she is quiet, hidden, in a game, or in do-not-disturb, `motion.set` has `calm`, and the stage adds no
movement of its own to the flight. When quiet turns while she sits or stands, the `motion.set` of that state is
sent again, so the stage hears of it at once.
The lines `……掉下来了。` (a closed window) and `……喂。` (a shaking window)
come from the events `say-close` and `say-shake`; the body process picks the one time in three.

### What is kept

`~/Library/Application Support/natsume/feet.json` keeps the size and the last place she stood on the Dock, for
example `{"v":1,"scale":1,"footX":1260,"footY":900}`. `footX` and `footY` are the middle of her soles. A new size
changes neither. The local file stores no display identifier, window number, or position on a window.

Without this file the layer reads `placement.json` of an earlier version, which has the left edge and the vertical
center of her frame (`dockX`, `dockY`), and writes its place to `feet.json` once. It does not change
`placement.json`, so an earlier version that is installed again starts at the place that it kept.

At startup `footX` and `footY` select the display, including when displays are stacked: of those that have `footX`,
the one whose work area ends nearest to `footY`. Without `footY`, or with no such display, the main display wins a
tie. It then clamps the frame horizontally to the chosen work area and places her on its Dock edge. Without `footX`
she starts at home.

The layer writes the file one second after the last change and flushes pending changes when it stops.
It ignores missing, invalid, or oversized files (over 1 KB). Writes are asynchronous with mode `0600`.

`~/Library/Application Support/natsume/places.json` holds the places of her trips, at most 30, and until when she
stays. A place is the number of the display from the left, `floor` or `window`, a distance from the left of the
work area, stand or sit, counts, and the time of the last change. It has no window number, window title, or
application name. A file that is missing, longer than 16 KB, or wrong has no places. It is written with the mode
`0600`. Deleting it makes her forget.

## The watchers

The status observers of Hammerspoon (`unlock`, `sitting`, `meal`, `battery`, `net`, `game`, `apps`,
`meeting`, `volume`, `screen`, `focus`, `music`, `osu`, `shell`, `claude`, `files`, `osuday`, `study`, `tally`) run in a utility process of their own (`extension/watch/`, built as `watch.mjs`), and need her voice. It is supervised apart from the body and the voice: after three failures in a row the watchers
stop. `desk.ts` gives it what only the main process can read (idle time, lock, sleep, power,
the state of her window, and whether you are recorded), shows the lines that it picks, and passes on the
commands `desk-config`, `desk-spent`, and `desk-event` of the control socket. The log has the kind of a
line and the reason, never its text. The tag `hammerspoon-last` has the tables of the behaviour that was moved
(`docs/hammerspoon-move-*.md`).

`shell` and `claude` follow the logs that the two hooks in `extension/hooks/` write (`log-tail.ts`). `files` follows
`~/Downloads`, the desktop, and the folder of the screenshots (`folders.ts`), and reads the words of a
screenshot with `natsume-ocr` (`extension/watch/ocr.swift`). It is listed as running only after the folders
were listed. All three go by the notifications of the file system.

`osuday`, `study`, and `tally` write the data files of Hammerspoon where they are, in the same format
(`records.ts`): `osu-history.json` and `focus.json`. What else they keep (how far the log of osu! was read, the
focus round, the time at the Mac) is in a file of the watch process.

A line that asks for a click carries a number (`claim` in `desk.say`). For 8 seconds a single click on her goes
back to the watch process as `desk.click` and is not petting. A newer such line takes its place.

For `music` and `osu` the process only says what happens (`desk.music`, `desk.osu`). What she does with it,
and when she may, is in `main/life/accompany.ts`: during a play of osu! it is the one thing that goes on
although a game keeps her quiet. The stage draws the moves that go on for long (`stage/src/groove.ts`) at
its rest rate.

The observers that need macOS notifications get them from `natsume-sense` (`extension/watch/sense.swift`),
which the watch process starts once for each source. The system "now playing" is read by `nowplaying.js`
with one `osascript` that stays while a music application runs, and each line that it says goes to the music
watcher at once: nothing is asked. A screen lock and a game in front end it. A player that stopped has 3 seconds
to sound again before it counts as a pause. `natsume-sense --audio` says which applications put out sound
and which use the microphone, from the CoreAudio list of processes (macOS 14.2 or newer; before that it says
nothing). A helper counts as the application whose bundle it is in. It listens to `IsRunning` and the device
lists of each process, not to `IsRunningInput` and `IsRunningOutput`, which macOS 27 changes without a
notification. NetEase puts out sound only while it also holds its "is playing" power assertion, looked at
every 2 seconds.

A meeting is a camera in use (`natsume-sense --meeting`), or a meeting application or a browser that uses the
microphone (`observers/meeting.ts` has the list), for 3 seconds either way. A WeChat call is WeChat using the
microphone. Before macOS 14.2 only a camera makes a meeting, and no call is known. `extension.log` names the category
of an application that begins to use the microphone (`desk-mic-app`), and the identifier of one that is in
no list (`desk-mic-unknown`). The log of osu! is read by `osu-log.ts`. The beat of the sound comes from
`natsume-beats` (`beats.swift`, `beats.ts`, `beat-tracker.ts`, `beat-side.ts`): the layer asks for it with `desk.beats` while a
song plays or osu! is in front, and hands it to the stage as `groove.beat`. A new listener starts after one
second of steady demand. Beat delivery stops immediately when demand ends. For three seconds the same
listener can resume. After that it finishes starting and stops capture before another can run.
The synced `motion.followBeat` switch defaults to on. When settings own the choice, the desk waits for
valid settings or confirmed absence before checking permission or starting capture. An explicit opt-out
stops capture without the grace period, cancels pending beat actions and suppresses osu! nods.
A browser or Bilibili that you picked (`motion.followApps`, none by default; the list is `shared/follow-apps.ts`)
counts as a song only by its beat. While one of them runs, the music watcher follows "now playing"; while it
plays, `natsume-beats` listens without telling the layer (`beats.audition`), and `watch/browser-beat.ts` says
when the beat has held for 8 seconds, and when it is gone. A meeting, a hidden window, or `motion.followBeat`
off ends this. No title of such an application is read.
With no beat the stage draws no
move of `groove.set`. A watcher can also ask the layer to hide or silence her
(`desk.quiet`: meeting, do-not-disturb, game). The layer keeps those reasons apart from the ones of the
`quiet` command, so one does not clear the other, and drops them when the watch process is gone.

The items `clock`, `menu`, `keys`, `wechat`, `window`, `output`, and `touch` run there too. The clock and the
menu bar menu are drawn by `natsume-bar` (`bar.swift`), the four key combinations are heard by `natsume-keys`
(`keys.swift`; after the line `talk on` it also reports the right ⌥ key for listening, which nothing sends yet),
and the default output device is asked through `natsume-out-probe`. The item `typing` runs a second
`natsume-keys`, told `count on`: it says each second how many keys went down and how many delete, never which
(the checklist is `docs/hammerspoon-move-typing.md` of the tag `hammerspoon-last`). The click on the line about repeated errors sends
`desk.question` to the main layer, which puts it into the chat box of AIRI without sending it. A sender can give
a menu as `desk-menu`.

With the items `menu-own` and `settings`, the main layer builds the menu itself (`main/own-menu.ts`,
`menu-items.ts`) from `context-menu.json` and the settings, and carries out a pick there. What only a sender
can do is taken from its `desk-menu` while one runs. `morning` is a
watcher of its own (`observers/morning.ts`): the second line after the greeting.

## Her voice

The voice runs in a utility process of its own (`extension/voice/`, built as `voice.mjs`). It is supervised apart from the body process
(`voice-child.ts`): after three failures in a row only the sound is off. The main layer starts no program
and does no network request for these lines; `speech.ts` shows the bubble, sends the line, and moves the
mouth. The one request of the main layer is the Japanese of an answer of the chat (see below).

The voice process makes the Japanese of a line (`ja.ts`), takes the sound from the cache or makes it with
Fish Audio or the local GPT-SoVITS, and plays it with `natsume-play`. It reads the key from the login
keychain with `/usr/bin/security`; the key stays in memory and goes only into the request. `net.fetch`
follows the proxy settings of the system.

With `app-open`, the body process runs `natsume-windows --apps` and applies the rule of `app-open.ts` to
its events and to the window list. It runs for the greeting below too, also without `app-open`.

One exception to the rule that the extension sends no app name to a model: the line that she says for an
application that Raycast opened has the name in it. When the cache has no sound for that line, its Japanese
goes to the voice service (Fish Audio), as with Hammerspoon. Only the sentence that is spoken goes there,
with nothing else. The name is not logged and goes nowhere else.

### Reading an answer aloud

With her voice here, an answer of the official chat is also said in Japanese (`chat-reading.ts`). The bubble
shows the Chinese answer at once. A Chinese answer goes to DeepSeek, which gives one or two spoken Japanese
sentences. The request holds the answer, without code and links, and a fixed instruction about the tone. A
Japanese answer is not sent: one or two of its sentences are said. A result without kana, or with a simplified
character, is not synthesized. A failure is not tried again. A sound that would start more than 16 seconds
after the answer is dropped. When the sound starts and no other bubble came, the bubble of the answer is shown
again for as long as the sound.

Nothing is sent and nothing is said with the switch `voice.readChat` off, muted, a recording, a meeting,
do-not-disturb, a game, when she is hidden, or when the official voice is on or cannot be read. A new answer, a
tool call, a recording, or an official chat that answers again stops the reading. Her mouth moves with the
sound, and not with the guess from the characters. The log holds only `chat-reading result=…`.

## When you call Raycast

The body process tells that the panel of Raycast came (`body.panel`, with its middle), by the same rule that
says whether it is on the screen. `raycast-greet.ts` decides what she does: a curtsy and a greeting, only a
nod within 20 seconds of the call before, a light curtsy with no words while she is muted or in a
meeting, and nothing while she is quiet, hidden, in a game, held, or in the air. A panel that is there already when
the watch begins is not a call. The lines and the times are in `shared/greetings.ts`. The switch is in her
menu, is on at first, and is kept in `raycast-greet.json` beside her other files.

Without her voice there is the curtsy only. The
sounds of all greetings are made when the voice process starts. A sound that is not there within 400 ms is
left out that time.

The panel is seen at the next look at the window list, which is up to 200 ms after it came. When AIRI has the
accessibility permission already, the helper also listens for the notifications of Raycast's windows, and
the body looks at the list at once. The permission is never asked for. The log line `raycast-watch`
says which of the two is in use (`observing`).

The knees, the lean, and the bow of the curtsy are the motion of her body (`curtsy` and `curtsyLight` in
`performance-data.ts`). Her hands with the corners of her skirt are art, the pose `curtsy` of the stage (see
[stage-layer.md](stage-layer.md)). Without it she curtsies with her body only.

## Her size

A scroll on her with ⌥ held changes her size around her feet. The native input panel sends it as
`body.scroll`. The range is the one of 「变大」 and 「变小」 in the menu bar, 0.5 to 2 times. A size of the
settings outside it is not pulled back. Nothing changes while she is held or in the air, and a walk ends.

A scroll without ⌥ is not sent. The system gives a scroll to one window only, so the panel lets the mouse
through until the scrolls stop, and the ones after the first reach what is behind her.

Each display has a size of its own in `screen-sizes.json`, mode 600. `feet.json` keeps
the size of the display that she is on. She takes the size of a display once she rests on it.

Her window is never taller than the work area of the display that has her feet: the largest size is that
height divided by 520. A scroll, the menu, Raycast, and the slider stop there. The files keep the size that
was chosen, and `scale` in the main layer is the one that is shown, so a taller display gives the chosen one
back. A choice at the top does not lower a larger size that was kept. `size-state` answers `max` too.

The system pushes a window down whose top would pass the menu bar, as when she sits high. A new size goes
around the place that the main layer asked for (`screen-fit.ts`), not around the bottom edge of the pushed
window.
