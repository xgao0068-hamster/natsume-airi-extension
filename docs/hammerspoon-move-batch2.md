# Batch 2: the status observers (PRO-1251)

This is the checklist for the move of the status observers and their lines from
`hammerspoon/plugins/natsume-desktop/` to the extension. It was copied from the Lua code and its
specs. All `file:line` numbers are those of commit `6d1b8cd`, before this move.

- `[x]` The behaviour is ported, and a test case has it, or it stays where it is as noted. The cases run
  on a development machine, not on the build server.
- **(Mac)** Also check it on the real machine.

Part 1: the common layer, `unlock`, `sitting`, `meal`, `battery`, `net`.
Part 2: `game`, `apps`, `meeting`, `volume`, `screen`, `focus`.

Weather, rain, and translation do not work at this time, so they do not move. Logs, files,
reminders, keys, WeChat, and dictation are later batches.

## Who owns what

The file `moved` names each observer on a line of its own. The extension reads it at start, and
answers the command `moved` with what it really does. Hammerspoon goes by that answer only.

- [x] An item counts only when `moved` also has `voice`, the voice process answered, and the watch
  process runs that observer.
- [x] `unlock` and `meal` move only together: the return and the meal share one path.
- [x] Until Hammerspoon has an answer, it holds its own observer back. Until the extension knows that
  the answer was read (or 10 seconds are over), it holds its line back. So never both.
- [x] The extension is gone, or the watch process failed for good: Hammerspoon takes the observer
  back at its next look. So never neither. **(Mac)**
- [x] Each observer that throws is stopped alone, with one log line that has its name and the name
  of the error.

## Common rules (`gate.lua`, `say.lua`, `lines.lua`)

- [x] No line, and nothing is kept: meeting, do-not-disturb, full screen, hidden, locked, away
  (no input for 5 minutes). A game also gives no line, but keeps it. `gate.lua:95-120`
- [x] Kept and said later: game, WeChat in front, focus study, quiet application, typing, chat card.
  `gate.lua:34-38,44-50`, `say.lua:109-226`
- [x] Wait and ask again while the launcher, a talk key, or a lift is on: at most 60 seconds, then
  drop. `gate.lua:95-120`, `say.lua:109-226`
- [x] While you type (a key in the last 2 seconds) a line waits. Calendar, 10% battery, meeting, and
  end of study do not wait. `gate.lua:76`, `init.lua:171`
- [x] At most `perHour` lines in an hour (3). A "more" application adds 2. Some kinds do not count.
  `gate.lua:12-16,81-125` Both sides count the lines of the other one.
- [x] 6 seconds between two lines that she says by herself. `say.lua:96`
- [x] After a game: 2 seconds, then at most 2 lines, 6 seconds apart; the rest after 30 seconds.
  Calendar and 10% battery first. A line that is over is dropped. A line said later has no action.
  `watch/game.lua:13-15,55-115`
- [x] A line can be changed or switched off (`desktop.lineOverrides`). `lines.lua:9`
- [x] What is said aloud and which Japanese is used is decided by the voice process of batch 1.
  `speak` off: only the bubble.
- [x] The fade of her body (PRO-1241) changes actions only. A reminder is still said.
- [x] The log has the kind of a line and the reason, never its text.

## `unlock` (`watch/unlock.lua`)

- [x] Trigger: unlock of the screen; a wake without an unlock after 5 seconds (a Mac without a
  password); or you rest 60 seconds or more and then move again. `:171-218` **(Mac)**
- [x] First time of the day (the day turns at 04:00): after 1.5 seconds, `……早。` + the first event of
  today, or `今天没排日程，别睡回去。`, + the solar term of today. Wave. Japanese voice when
  `speakGreet` is on. `:12-70`, `lines.lua:163-176`
- [x] Stored: `greetDay`. Once a day, also after a restart. **(Mac)** Lock and unlock two times: one
  greeting only.
- [x] Later: away `backAfter` minutes (10) or more: `回来了。`, an hour or more `去了一个多小时。`.
  Wave. `:138-148`
- [x] Away 10 minutes or more and an event with a place (not online) ended in that time:
  `回来了。{日程}顺利吗？`. The line goes into the chat record. `:152-168`
- [x] Away 30 minutes or more in a meal time: `回来了。吃的什么？` (see `meal`).
- [x] Not said: greet or return switched off, or any reason of the common rules.
- Not ported: the weather in the greeting and the first cold or heat of the year (the weather does
  not move).
- Stays in Hammerspoon: the second bubble of the morning (`followUp`, the overdue reminder, the days
  together; `:71-136`). It starts when the extension says that it greeted. Also `unlockedQuiet`
  and `wake` for `screen.lua` and the choice card.

## `sitting` (`watch/sitting.lua`)

- [x] Use counts while the screen is open and you rest less than 5 minutes. `:61-66`
- [x] After `sitMinutes` (50): wait for another application in front, or 30 seconds without input.
  `坐了 {分钟} 分钟了。站起来走两步。` Stretch. `:21-34,68-72`
- [x] Not said this time: try again after 5 minutes. `:24`
- [x] The first time of an afternoon (14:30–16:30): `……泡了红茶。站起来，过来喝。` with the tray.
  Stored: `teaDay`. `:27,31`
- [x] A tap on her head within 10 minutes doubles the time for the day. Stored: `sitDouble`. `:75-81`
- [x] The tea of the menu and "move your wrist" of osu! start the time anew. `:101-103,126`
- [x] Bedtime: after `bedtime` (00:30) until 05:00, you use the Mac (input in the last 60 seconds):
  `……都 {时间} 了。` + today's tally + the first upcoming event within 20 hours + `早点休息吧。`
  Say `今天` or `明天` by local date. Omit the event if the calendar is no longer current.
  Once a night (stored: `bedDay`, the night turns at noon). Waits 30 seconds when busy; said after a
  game with the time of that moment. `:36-59`
- [x] WeChat in front late at night does not stop the bedtime line (`desktop.wechatNight`).
- Kept as it is: `retext` makes the text again before it is said, so the line
  `……都 {时间} 了。还在聊？` is never heard in the Lua code either. `:49-52`
- Changed: the running time at the desk is not stored by Hammerspoon, so it starts anew at the
  switch.
- Stays in Hammerspoon: the tea of the menu and its card (`:90-119`). `touch.lua` hears from the
  extension whether she just told you to stand up.

## `meal` (`watch/meal.lua`)

- [x] Lunch `lunch` (11:30-13:30), dinner `dinner` (empty: off). Once a day each (stored:
  `meal.lunch`, `meal.dinner`, the day turns at 04:00).
- [x] Back from 30 minutes or more, from 30 minutes after the start to an hour after the end:
  `回来了。吃的什么？` in place of the word for the return. `:37-49`
- [x] No break of 20 minutes or more in the meal time: in the 90 minutes after it, at a rest of 30
  seconds or another application, `……午饭呢？` / `……晚饭呢？` with the tray. Not said: again after 5
  minutes. `:51-86`
- [x] For 30 minutes after the question, a tap on her head gets the word about food. A break of 5
  minutes ends that. `:25,52`
- [x] The line goes into the chat record. `:28-34`
- Changed: a click on the bubble does not open the chat card (the thin shell has no such click,
  also before this move).

## `battery` (`watch/battery.lua`)

- [x] Down over 20% and over 10% without power: `电量 20%。去插电。` / `10% 了，再不插就关机了。` Akimbo.
  10% does not count for the cap. `:19-23`
- [x] Power comes: `……接上了。` Red at 20% or less, else green; a second time within a minute: only
  words. `:15-18`
- [x] Read with `pmset` every 30 seconds and at a change of the power source.
- [x] A Mac without a battery says nothing.
- Not ported: the system notification (`:5-8`). It was sent only while she hid at a screen edge, which
  the thin shell never reports, so it does not come with the extension body before this move either.

## `net` (`watch/net.lua`)

- [x] The link changes: after 5 seconds, ask a light page (`captive.apple.com`). `:13-23`
- [x] No answer: `网断了。` once. Then an answer: `网好了。` once. Netdown / netup, each at most once a
  minute. `:27-36`
- [x] A drop that is over within 5 seconds does not count.
- [x] No request during a game; looked at again after it. `:28,40`
- [x] No name of a network is read. **(Mac)** Turn Wi-Fi off and on.
- Changed: the link is looked at every 5 seconds (`net.isOnline`), not by a callback.
- Stays in Hammerspoon: headphones and external screens (`:44-77`).

## Part 2

The sensors are one small Swift program, `natsume-sense` (`extension/watch/sense.swift`). The watch process
runs it once for each source that a taken observer reads: the application in front, camera and microphone,
the output volume, the appearance. It reports raw facts; the rules are in TypeScript. The focus file is
watched by the watch process itself. A sensor that cannot be kept running gives its observers back to
Hammerspoon.

Hammerspoon hears the states that the extension owns (the event `state`) and sets its own flags and bus
events from them, so what has not moved yet asks the same questions as before. For each state there is one
source: Hammerspoon does not also read it, and the extension does not take its own state back.

### `game` (`watch/game.lua`, `gate.lua:19-33`)

- [x] A game in front (osu!, or an application of the games category): no line, no action, no sound,
  no request; other lines are kept. **(Mac)**
- [x] Tells the other plugins (`desktop.game`), which stop walking and reminders. `gaming()` and
  `switches().game` answer as before. **(Mac)**
- Stays in Hammerspoon: its own kept lines and the word after osu! (`osu.lua`).

### `apps` (`watch/apps.lua`, `gate.lua:67-76`)

- [x] `quiet`: no walking, lines are kept; calendar, Claude wait, and end of study are still said.
- [x] `more`: the cap of the hour is 2 higher.
- [x] The list of recent applications for the panel. No name in a log or to a model. It stays in
  Hammerspoon; the extension gets the identifiers of the table only, and writes none of them.

### `meeting` (`watch/meeting.lua`)

- [x] A camera in use, or the microphone in use (not by herself) with a meeting application open;
  3 seconds in and out. `:13-61,97-105` **(Mac)**
- [x] In: bow, `……我先躲开。`, hide. Out: `开完了？`. Only "in use" is read; nothing is opened. `:62-96`
  **(Mac)**
- [x] Hammerspoon hears the state: reminders, dictation, and passphrases ask `desktop.meeting()`.
  The voice gate and the WeChat count of the meeting work as before.
- [x] Other lines during a meeting are dropped, not said later.
- [x] You hid her: she is left as she is. You call her out during the meeting: no line at the end.
- Changed: while the extension has the meeting, the thin shell answers "not visible" for the whole
  meeting, also when hiding is switched off or you called her out.
- Stays in Hammerspoon: that it holds the microphone itself (talk key, always listening) is sent to the
  extension as `micSelf`. The word about WeChat after a meeting is a bubble of its own after `开完了？`.
- Changed: the self test `test.camera(on)` asks the extension (`desk-event` `meeting-test-on` / `-off`).

### `volume` (`watch/volume.lua`)

- [x] One second after the last change: louder or lower by level (under 34, under 67, else), or
  unmute. At most once a minute, action only. `:7-37` **(Mac)**

### `screen` (`watch/screen.lua`)

- [x] Theme change and the unlock without a line: dim or bright, once a minute each, action only.
  `:40-45` **(Mac)**
- Not moved: reading the brightness uses a private interface. `:29` Each side counts its own minute, so
  a change of the appearance and of the brightness within one minute can give two gestures.

### `focus` (`watch/focus.lua`)

- [x] The same file `~/Library/Caches/zhimo-natsume/focus`: `on` means do-not-disturb. `:9-33` **(Mac)**
- [x] Hammerspoon hears the state: `switches()` keeps working.

## Without Hammerspoon

What no taken observer sees comes from Hammerspoon. Without Hammerspoon, the extension sees full screen
(from the body process), its own quiet reasons, and what its observers see, and it has no calendar events.

## Cases of the Lua specs

The cases of the Lua specs that are about part 2, one row each. `T` is `extension/watch/senses.test.ts`,
`G` is `extension/watch/gate.test.ts` (part 1).

| Lua case | TypeScript case |
| --- | --- |
| `apps_spec`: quiet in front, out, and back | T: holds her lines in a quiet application, lets them go outside it, and holds them again |
| `apps_spec`: the activate callback still sees the old application | None: `sense.swift` takes the application of the notification and looks again after 0.5 seconds. **(Mac)** |
| `apps_spec`: the quiet application quits | T: the first row of this table (the sensor reports what is in front after it). The notification itself is in `sense.swift`. **(Mac)** |
| `apps_spec`: all events are lost, the next question looks again | None: Hammerspoon does not ask anymore. A helper that ends is started again, and one that cannot be kept running gives the observer back (`process.test.ts`). |
| `sysact_spec`: one kind once a minute, two kinds apart | T: dims with the dark appearance and blinks with the light one, each once a minute |
| `sysact_spec`: not in a meeting, full screen, quiet application, game, busy, locked; typing and a full cap are fine | T: "a gesture without a line" (all its cases) |
| `sysact_spec`: the volume gesture by direction and level, unmute | T: picks a gesture by the direction and by the volume you stopped at |
| `sysact_spec`: the steps of the brightness | None: the brightness stays in Hammerspoon, and so does this case. |
| `sysact_spec`: after an unlock without a line, dark and light appearance, switched off | T: shades her eyes after an unlock at which she says nothing; dims with the dark appearance… |
| `sysact_spec`: which unlock is one without a line | T: shades her eyes after an unlock…; does not shade her eyes at the greeting of the morning |
| `natsume-desktop_spec`: which application is a game | T: is osu!, or an application that says that it is a game |
| `natsume-desktop_spec`: a game in full screen is a "game" | G: gives "game" and not "full screen" for a game, so that the line is kept |
| `natsume-desktop_spec`: the three modes of an application, a wrong one is normal | T: takes the settings of Hammerspoon at once; does not take a name that every object has for a mode. A wrong mode is not sent: `handover_spec`, last case. |
| `natsume-desktop_spec`: only some kinds in a quiet application, "more" adds 2 | G: in a quiet app says only the calendar, Claude, and the end of study; a "more" app raises the cap by 2 |

The Lua specs themselves stay: Hammerspoon keeps that code for the case that nothing is taken.
`handover_spec.lua`, `thin-shell_spec.lua`, and `control_spec.lua` have the new cases for the switch.

## Privacy and permissions

- The observers of part 1 read: idle time and lock state (Electron `powerMonitor`), `pmset -g batt`,
  whether there is a link, that another application came to the front (not which), and the six
  stored dates of Hammerspoon (`defaults read org.hammerspoon.Hammerspoon`, read only).
- The observers of part 2 read: the bundle identifier and category of the application in front, whether a
  camera or the default microphone is in use, which of the listed meeting applications runs (only while
  the microphone is in use), volume and mute of the default output, and the appearance. The helper passes
  identifiers to the watch process only. They are not logged, kept, or sent to a model.
- No observer opens a camera or a microphone. Reading "in use" from Hammerspoon showed no prompt. That it
  shows none from a helper that AIRI starts is **not verified**. **(Mac)**
- The kept state is `~/Library/Application Support/natsume/desk.json`. The store of Hammerspoon is
  not written by the extension. Hammerspoon writes each new date itself, so it can take over again.
