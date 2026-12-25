# The rest of what she notices: typing, the question to the model, an event by voice (PRO-1340)

This is the checklist for three things that the retire table of PRO-1332 listed as stopping with Hammerspoon,
and for the brightness gesture. All `file:line` numbers are those of commit `25a6c50`. `N` is
`natsume-desktop/notice.lua`, `W` is `natsume-desktop/watch/notice.lua`, `R` is
`natsume-reminders/reminders.lua`, and `S` is `natsume-desktop/watch/screen.lua`.

- `[x]` The behaviour is in the code, with its test. The cases run on a development machine, not on the build
  server.
- **(Mac)** Also check it on the real machine.

## Who owns what

| Item | The extension does | Needs | Hammerspoon keeps |
| --- | --- | --- | --- |
| `typing` (new) | Counts the keys, and tells whether the typing looks stuck. | `voice`, `notice`, "Input Monitoring" | The line for a rough day, which reads the mood of a chat. |
| `notice` | As before, and now the question to the model after a click. | `voice` | The mood of a chat. |

- [x] `typing` counts as taken only after the helper said that it may listen. Without the permission
  Hammerspoon goes on counting and sends "looks stuck" as before. **(Mac)**
- [x] While `typing` is taken, Hammerspoon starts no tap, and sends no "looks stuck". The extension tells it
  (`state`, `stuck`), so the line for a rough day still reads it. **(Mac)**
- [x] The helper gave up, or the extension is gone: Hammerspoon counts again.

## Typing rhythm (`N:101-126`, `W:100-130`)

- [x] Only counts: each second how many keys went down, and how many of them delete (the keys 51 and 117).
  A held key counts once, a key with ⌘ or ⌃ does not count. `natsume-keys` drops the key code where it reads
  it. No key, no letter, and no name of an application leaves it. **(Mac)**
- [x] What you press in a game does not count.
- [x] Stuck: at least 120 keys in 10 minutes, the part that deletes at least 0.2 and twice your usual one, and
  at least 4 minutes in which a quarter deletes. `N:127-145`
- [x] Your usual part follows you, as before. About a quarter of an hour of deleting much without a break is
  then your usual, and no longer counts as stuck.
- [x] It says nothing by itself. It makes the late line come after half the time and changes its words, and
  one fail less is enough for the line about errors.
- [x] `desktop.noticeTyping` or `desktop.notice` off: no key is counted. The row is now in the settings window
  also without Hammerspoon.
- [x] The log has only that it changed. The counts are in memory only, so they start anew with AIRI.
- **Not heard now:** the line `……还卡着？歇五分钟，喝口茶。` and the caring line of the next day need the mood
  of what you typed in a chat (`chat.said`). The chat card left this repository, so nothing sends it, and
  Hammerspoon does not say these lines either. They would need the extension to read your own chat messages,
  which it does not do. The rule stays in Hammerspoon.

## The question to the model (`N:95-100`, `W:110-131`)

- [x] A click on her within 10 seconds of `……一直报错？` brings the chat of AIRI to the front and puts the
  question into its box. It is **not sent**. **(Mac)** Both the floating and the separate chat window.
- [x] The question has the number of fails and the exit code. **Changed** It no longer has the first word of
  the command: no name of a program goes to a model.
- [x] Words of yours in the box stay. Then, and when the box does not take the text or the chat does not open,
  the question goes to the clipboard and she says so in a bubble.
- [x] The floating chat can fold its box away (the message feed starts so). The click opens it first, with the
  button of the chat, and it stays open. A box that does not open counts as not there. **(Mac)**
- [x] The watch process puts the text on the clipboard (`/usr/bin/pbcopy`, the message `desk.copy`). The main
  layer touches nothing that you copy (`main/static-rules.test.ts`). **(Mac)** The Chinese text pastes whole.
- [x] The question is not logged.
- [x] It works without Hammerspoon. Also while Hammerspoon runs, the extension does it: `natsume-ask`, which
  did it before, is not in this repository.

## An event by voice (`R:337-390`)

Part 7 of batch 6 (PRO-1331) does this with the rest of the voice commands: the skill `add_event` in
`extension/listen/reminders-service.ts`, through `natsume-events.app` (**夏目提醒（AIRI）**). The same as `R`: the
name, the description and the parameters of the skill, the preview line, the default length
(`reminders.eventMinutes`), the early alert (`reminders.eventAlert`), a whole day without a time, the question
back when the title or the time is missing, and the lines for an error.

- [x] After it added an event, the calendar is read at once, so the line before it is planned at once. The listen
  process says `listen.calendar`, the main layer says `desk.calendar` to the watch process. **(Mac)**
- [x] When macOS lets it write but not read, she says that the event is in the calendar; when it refuses, she
  says where to grant it. Both times the watch process reads the state of the permission (it asks for nothing),
  logs it, and gives `calendar` back to Hammerspoon. **(Mac)**
- [x] **Changed** The line for a refused calendar names System Settings, not the button of the old panel, and the
  page of the calendars opens. When macOS never asked about `natsume-events.app`, that page does not list it, so
  the extension asks then. **(Mac)**
- [x] The settings window has the two rows (how long, the early alert) also without Hammerspoon.
- [x] A length of 0 is used as it is. The default is only for a length that is no number.
- [x] Cases: the three about `add_event` in `reminders_spec.lua` (the skill, a question back, the lines) are in
  `listen/reminders-service.test.ts`, with the calendar that may only be written, the refusal, and the length 0.
  The read after it: `watch/observers/calendar.test.ts`, and `main/main-layer.test.ts` "has the watch process
  look at the calendar after a command of yours added to it".
- **Changed** The log has no title, no start, and no calendar: no title of an event goes to a log.
- While `calendar` is with Hammerspoon, it finds the new event at its own next reading, within 5 minutes.
- A taken `listen` answers a refusal with the line: the microphone cannot be split, so this one command does not
  stay with Hammerspoon. `off` still refuses without `calendar`.

## The brightness gesture (`S:17-35`): **Not ported**

- `S` reads `hs.brightness.get()` each 5 seconds, and only when the first reading at the start gives a number.
- Hammerspoon reads it with `DisplayServicesGetBrightness(CGMainDisplayID())`, a **private** interface of macOS
  (`extensions/brightness/libbrightness.m`). There is no public interface for it on Apple silicon.
- So it works with a built-in screen as the main one. With a monitor of another maker as the main one the
  reading is expected to fail, and then there is no gesture today either. **Not verified:** on a Mac with an
  external screen only, `hs -c 'return hs.brightness.get()'` tells (`nil`: it never triggers there).
- The extension does not use private interfaces for this, so the gesture stops with Hammerspoon. A change of
  the appearance and the unlock still give it (`screen`).

## Cases of the Lua specs

`notice_spec.lua`, by the number of the case in the file. The Lua cases stay.

| Lua case | TypeScript case |
| --- | --- |
| 10 the question has the first word and the exit code | `watch/observers/notice.test.ts` "asks the model with the number of fails and the exit code, and with no name of a command" |
| 11 usual typing is not stuck | `watch/observers/typing.test.ts` "does not call usual typing stuck" |
| 12 typing and deleting for long | the same file, "calls it stuck when you type and delete for minutes" |
| 13 too few keys, or only a minute or two | "takes no few keys, and no deleting of only a minute or two" |
| 14 the threshold follows your usual part | "asks more of somebody who always deletes much" |
| 15 long pauses, old minutes | "counts a long pause, not a walk away, and drops old minutes" |
| 16–19, 23 mood, care, rough day | Stays in Hammerspoon (see above). |

New cases: `typing.test.ts` (the watcher), `notice.test.ts` (the click and the copy), `main/main-layer.test.ts` "the question
of a click", `main/airi-chat.test.ts`, `main/desk.test.ts`, `main/moved.test.ts`, `handover_spec.lua` (two).

## Privacy and permissions

- "Input Monitoring" for AIRI, the same as for `keys` and listening. Nothing asks for it. **(Mac)**
- The clipboard is written only after your click, and only when the question could not go into the box. It is
  never read.
