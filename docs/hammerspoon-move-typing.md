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

Part 7 of batch 6 (PRO-1331, PR #99, open) does this with the rest of the voice commands: the skill `add_event` in
`extension/listen/reminders-service.ts`, through `natsume-events.app` (**夏目提醒（AIRI）**). It is not on the base of
this change, and nothing here adds a second one.

Compared with `R` (read at the head `fa38747` of that PR). The same: the name, the description and the
parameters of the skill, the preview line, the default length (`reminders.eventMinutes`), the early alert
(`reminders.eventAlert`), a whole day without a time, the question back when the title or the time is missing,
and the lines for an error, also the one that names where to grant Calendars. Different:

| Hammerspoon | Part 7 |
| --- | --- |
| Reads the calendar again right after it added an event, so the line before it is planned at once. | The watchers of the extension read it every 5 minutes. |
| When macOS lets it write but not read, or refuses, it keeps that state of the calendar, and the settings show it. | Says the line only. The watchers find the state at their next reading. |
| Logs the title, the start, and the calendar. | Logs no title (wanted: no title of an event goes to a log). |
| A length of 0 is used as it is. | A length of 0 takes the default. |

No case is about `add_event` itself. Without the permission for Calendars, a taken `listen` answers with the line;
the microphone cannot be split, so this one command does not stay with Hammerspoon. `off` still refuses
without `calendar`.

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
