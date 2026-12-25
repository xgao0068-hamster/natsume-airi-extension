# Batch 4: reminders, calendar, and the choice card (PRO-1329)

This is the checklist for the move of the due reminders, the lines before a calendar event, the card of
choices under her bubble, and a part of `notice`. It was copied from the Lua code and its specs. All
`file:line` numbers are those of commit `4a35a2e`, before this move. `R` is
`hammerspoon/plugins/natsume-reminders/reminders.lua`, `C` is `natsume-desktop/watch/calendar.lua`, `H` is
`natsume-desktop/choice.lua`, `N` is `natsume-desktop/notice.lua`, `W` is `natsume-desktop/watch/notice.lua`.

- `[x]` The behaviour is ported, and a test case has it, or it stays where it is as noted. The cases run on a
  development machine, not on the build server.
- **(Mac)** Also check it on the real machine.

## Who owns what

The file `moved` has four new items. Hammerspoon goes by the answer of the extension only.

| Item | The extension does | Needs | Hammerspoon keeps |
| --- | --- | --- | --- |
| `choice` | Draws the card under her bubble, for its own lines and for the cards that Hammerspoon asks for. | `voice` | What a picked choice does (study, tea). |
| `reminders` | The due alert: when, the line, the card, later, catch-up, the notification. | `voice`, `choice`, the permission for Reminders | Reading and adding for the chat, voice commands, the launcher, the settings panel, and the overdue word of the morning. |
| `calendar` | The line before an event and its card. | `voice`, `choice`, the permission for Calendars | Reading for the launcher and for the lines that ask it for events; adding events while `listen` is not taken. |
| `notice` | Late at night and still at it; a command that fails again and again. | `voice` | The count of the keys, and everything about the mood of a chat. |

- [x] `reminders` and `calendar` are reported as taken only while the helper of the extension has full access.
  Without it they are not reported, and Hammerspoon goes on as before. **(Mac)**
- [x] While an extension that is there has not answered yet, Hammerspoon holds its own alert back. The extension
  says nothing until the sender has read the list with the item.
- [x] The hold has a limit: after two looks without an answer (a look is every 3 s), Hammerspoon takes the alert
  back, and she counts as not there, so the alert goes as a notification. The next answer gives it back.
- [x] No socket file, or nothing gets through: Hammerspoon has the alert at once, also before its first look.
- [x] The extension is gone, or the permission is taken back: Hammerspoon takes the alert back and looks for
  what fell due meanwhile.

## Exactly once

Both sides keep a list of what is done, by a number that is made from the id and the time (32-bit FNV-1a of
`r:<id>@<due>` or `e:<id>@<start>`). No id and no title is in it.

- [x] Done means: said, sent as a notification, or put away by you.
- [x] What fell due and is not said yet (a game, the chat card, a locked screen) is in the list as waiting.
  Whoever can say it next takes it up, however old it is by then, also after AIRI starts again.
- [x] The extension tells each new entry (`reminded`), and all of them to a new subscriber. Hammerspoon sends
  all of its own when the extension takes an item (`desk-reminded`).
- [x] A new owner also says what fell due in the last 30 minutes and is in no list. It does not look back to
  before its list began, so the first start after this change says nothing old.
- [x] A "later" that still waits is in the list with its time. The new owner arms it, and offers no second
  "later".
- [x] Sleep: the extension compares the time of the clock at each tick (1 a second, which the main layer sends
  anyway), so a timer that stood still during sleep cannot make it late. **(Mac)**
- [x] AIRI starts again: the list is in `desk.json`.

## The permission

The official AIRI app has no usage text and no entitlement for Reminders or Calendars
(`apps/stage-tamagotchi/electron-builder.config.ts`, `build/entitlements.mac.plist`). macOS would refuse a helper
that runs as a child of AIRI, without a prompt. So the build makes the helper an application of its own,
`natsume-events.app`, from the same `reminders.swift`, and the extension starts it with `open`, as
Hammerspoon does with its own. macOS then asks for that application: **夏目提醒（AIRI）**. It is a second
entry besides the 夏目提醒 of Hammerspoon, with a bundle identifier of its own.

| Permission | When it is asked | Without it |
| --- | --- | --- |
| Reminders, full access | 夏目设置 → 时间与提醒 → 提醒事项 →「授权并刷新」. The button asks for both helpers. | Hammerspoon keeps the due alert. |
| Calendars, full access | The same button on the 日历 row. | Hammerspoon keeps the line before an event. |
| Notifications for AIRI | Only when a line must become a notification and Hammerspoon is not there. | No notification in that case. |

- [x] Nothing asks by itself. The extension only reads the state (`auth` without `--request`), at the start and
  then every 5 minutes while the permission is missing.
- [x] The log says `events-access` with the kind and the state.
- [ ] **(Mac)** A build after a change of `reminders.swift` or of the Swift compiler has a new ad-hoc
  signature, and macOS may ask again.

## Reminders (`R`)

- [x] Read every 5 minutes, and before a line that waited. `R:42-60,805-830`
- [x] Due today and with a time: armed. A whole day or no date: nothing. `R:734-760`
- [x] Changed or done in the app: the armed one goes. A read that fails keeps what is armed. `R:245-293,734-760`
- [x] `到点了：{name}`, spoken as before (also with 「主动的话也念出来」 off), not counted for the hour, with
  the reaction `success`. Muted: the bubble only. `R:556-690`
- [x] Card `完成` / `稍后` / `收起` for 60 seconds, not later than 30 minutes after the time. `R:466-477`
- [x] `完成`: the item is marked done once, with the time of the card, so that a moved or repeated item is not
  touched. It failed: `没标上，等会儿自己点一下吧。`; in a meeting or do-not-disturb that line is a
  notification. `R:479-501,714-726` **(Mac)**
- [x] `稍后`: once, after 10 minutes, after a fresh read. `收起`, no click, and a card that a new line pushed
  away: nothing more, and the item in the app is not touched. `R:502-527`
- [x] Locked, or away for 5 minutes: said when you are back (8 seconds after an unlock), after a fresh read,
  words only. One is left: with the card. More: `{first} 等 {n} 件`, no card. `R:532-554,766-803`
- [x] A game, WeChat in front, a quiet application, typing, the chat card: held, and said later, words only.
  Not said after 30 minutes: a notification; a game that still runs: after the game instead. `R:600-684`
- [x] A study timer, a meeting, do-not-disturb, hidden, full screen, anything else: a notification at once.
  `R:648-690`
- [x] The notification goes through Hammerspoon (`hs.notify`, a click opens the Reminders app) while it
  listens, else through AIRI.
- [x] 「到点提醒」 off (`reminders.alert`): nothing is armed, nothing waits.
- Stays in Hammerspoon: `add`, `addEvent`, the voice skills (while `listen` is not taken: the extension adds by
  voice itself then, `hammerspoon-move-typing.md`), the list for the chat, the launcher, the panel.

## Calendar (`C`)

- [x] Read with the reminders, and fresh before the line is said. `C:152-200`
- [x] An event with a time, not declined: `eventLead` minutes before, once for each id and start. Already inside
  that time (a wake, a start) and 1 minute or more to go: at once. `C:152-180`, `lines.lua:157,180-193`
- [x] `还有 {n} 分钟：{name}。`, with `⌘空格 回车就能进会议。` when it has a link. Started already:
  `{name} 已经开始了。` Not counted for the hour; typing does not hold it. `lines.lua:180-193`
- [x] Card `入会` / `稍后` / `略过`. `入会` only for a link of a known meeting service over http or https, and
  only on your click, checked again then. `稍后`: once, 5 minutes, only before the start. No button after
  10 minutes into the event. The card stays 60 seconds at most. `C:18-99`
- [x] A game: held until the event ends. `C:101-145`
- [x] The log has no title, no link, and no host.
- Stays in Hammerspoon: its own reading for the launcher and the greeting. The summary after osu! does not hear
  of an event that the extension held (`osu.lua`); the extension says it itself after the game.

## The choice card (`H`, `choice.html`)

- [x] The look of `choice.html`: the colours and the 2 px line of the design tokens, square, 13 px, one row that
  wraps at 420 px, dark and light. **(Mac)**
- [x] Under her bubble, beside her body, on the side of the middle of the screen; inside the window. `H:92-109`
- [x] One ticket for each card: one click, once. A late click does nothing. `H:250-270`
- [x] 1 to 4 choices, each with an id of small letters, digits, `_` and `-`. `H:111-131`
- [x] It goes: after its time, by a new line of hers, by a new card, a game, do-not-disturb, a lock, full
  screen, a lift, hidden, a change of the screens. It does not open in these states. `H:134-240`
- [x] The bubble stays as long as the card.
- [x] A click does not take the focus: the stage window is a panel that cannot be the key window, and the press
  comes through the input panel. So the rules for giving the focus back (`clicktap.lua`) are not needed here.
  **(Mac)** Type in TextEdit, click a choice, type on.
- [x] A point between two choices, more than 2 points from both, picks none. `choice.html`
- Changed: with the body in the extension, the card of Hammerspoon never showed (`thin-shell.lua` has no frame
  of her window, so `H:place` returned). With `choice` taken, the cards of the study timer and the tea show
  again. **(Mac)**
- Changed: on a Space that is not hers the card is where she is, on every Space.

## Notice (`N`, `W`)

- [x] Late: after midnight until 05:00, at it for `noticeLate` hours without a break of 10 minutes; half of that
  while the typing looks stuck. Once a night (`lateNight`, the night turns at noon). Not after a bedtime line
  in the last 90 minutes or a sit line in the last 20. `N:16-50`, `W:40-58`
- [x] Errors: the same terminal fails `noticeErrors` times in 10 minutes (`fail.log` of `zsh-hook.zsh`):
  `……一直报错？点我一下，帮你问问。` Commands that fail by design, exit 127 and Ctrl-C do not count. Not
  again for that terminal for 30 minutes, for any terminal for 15. `N:53-98`, `W:132-155`
- [x] A click on her within 10 seconds of that line puts a question into the chat of AIRI, and does not send
  it (`hammerspoon-move-typing.md`). **(Mac)**
- [x] The count of the keys is the item `typing` (`hammerspoon-move-typing.md`). While it is not taken,
  Hammerspoon counts, and sends only whether the typing looks stuck.
- Stays in Hammerspoon: the mood of a chat, the caring line of the next day, and the line for a rough day
  (`W:60-98`, `N:128-203`). No plugin sends `chat.said` any more, so they are not heard now.

## Privacy

- The extension reads the titles of reminders and events, shows them, and speaks them as before. They are not
  logged and not sent to a model. A line in Japanese for them is the fixed one of the voice table.
- The command socket carries: the cards of Hammerspoon (ids and button words), the numbers of the lists, and
  the text of a notification. All of it stays on this Mac.
- `fail.log`: the first word of a command and its exit code. The watch process keeps them. The question to the
  model has only the number of fails and the exit code.

## The Lua cases and their TypeScript cases

No Lua case was removed or changed in what it checks: Hammerspoon still does all of this while the extension
has not taken it over. Four specs now clear the done list at the start of each scenario, and four specs got
cases for "the extension has it, so nothing starts here". The numbers are the order of the cases in the spec
at `4a35a2e`.

Names of the TypeScript files: `rem` = `watch/observers/reminders.test.ts`, `cal` = `watch/observers/calendar.test.ts`,
`ntc` = `watch/observers/notice.test.ts`, `ag` = `watch/agenda.test.ts`, `ch` = `main/choice.test.ts`,
`lay` = `stage/src/choice-layout.test.ts`, `ml` = `main/main-layer.test.ts`, `dk` = `main/desk.test.ts`.

### `todo_reply_spec.lua`

| Lua | TypeScript, or why it stays |
|---|---|
| 1 line and card | rem "is said once, with done, later, and put away" |
| 2 past 30 minutes, words only | rem "is said after a sleep over its time" |
| 3, 4 done runs `complete` | rem "\"done\" marks it one time"; ag "keeps only the entries that can be used" (no id) |
| 5, 7 the fail line | rem "\"done\" that fails is answered with one fixed line" |
| 6 fail in a meeting or do-not-disturb | rem "sends a notification for a failed \"done\"" |
| 8 fail while you type | rem "answers a failed \"done\" at once while you type" |
| 9 later, ten minutes, no second "later" | rem "\"later\" says it again after ten minutes" |
| 10 done in the app during "later" | rem "does not say a \"later\" one that was done" |
| 11 moved, "later" again | rem "offers \"later\" again when the time of the reminder was changed" |
| 12 alert off drops "later" | rem "that you put off is dropped when the alert is switched off" |
| 13, 14 put away, or no click | rem "\"put away\" and no click change nothing" |
| 15 a new line takes the card | ml "a new line takes the card away"; ch "closes a card of a watcher" |
| 16, 37 meeting, do-not-disturb, study timer | rem "is a notification at once in a meeting" |
| 17 lines of the hour used up | rem "is said also when the lines of this hour are used up" |
| 18 said aloud whatever `speak` is | rem "is said once" (`voiced`) |
| 19, 50 held by the chat card | rem "is said after the chat card is closed" |
| 20 hiding at the edge of a window | stays: she has no such state here. rem "carries the notification that takes its place" covers a window that cannot show the line |
| 21 hidden, full screen | rem "is a notification at once" |
| 22, 41, 42, 43 held during a game, words only, with card | rem "is held during a game" |
| 23 done or moved during a game | rem "is not said after a game when it was done" |
| 24 read fails or access is lost before the replay | rem "says what waited as it was when the fresh read fails"; "drops what waited when the access was taken back" |
| 25, 29 several as one line | rem "says several that waited as one line" |
| 26, 30 all gone | rem "says nothing when all that waited are gone" |
| 27, 45 one that waited, newest state | rem "is said when the screen is unlocked" |
| 28 one of several left | rem "says several that waited as one line" (second half) |
| 31, 32 read fails, access taken back | rem, as for 24 |
| 33 the read hangs | rem "says what waited after a few seconds when the read hangs" |
| 34 one counted once | rem "counts one reminder once" |
| 35, 36 a merged line that is held | rem "that waited in one line with others is looked at again" |
| 38, 47 a game longer than 30 minutes | rem "after a game of more than 30 minutes is said once". Here a game is one flag, so both cases are this one |
| 39 done before the hold ends | rem "makes no notification when it was done before the hold ended" |
| 40 said in time, no notification | rem "is said after the chat card is closed" |
| 44 "later" during a game | rem "that you put off is held in the same way" |
| 46 several after a lock, words only | rem "says several that waited as one line" |
| 48 a game ends around the end of the hold | rem "is said once when a game ends right around the end of the hold" |
| 49 chat card with a game in between | rem "that the chat card holds becomes a notification" |
| 51, 54, 55 without the desktop plugin | stays: paths of Hammerspoon only |
| 52, 53 the helper does not start or compile | stays for Hammerspoon. Here it is built with the app (`scripts/lib/build.test.ts`); a start that fails is the error `launch` |
| 56 no title or id in the log | rem "writes no title and no id into the log" |

### `remind_choice_spec.lua` and `calendar_study_spec.lua`

| Lua | TypeScript, or why it stays |
|---|---|
| 1 join, later, skip | cal "comes ten minutes before, one time" |
| 2, 3 no or unknown link | cal "has no \"join\" without a link"; ag "is one of a meeting service", "is no other one" |
| 4 join opens once | cal "opens the link at a click on \"join\" only" |
| 5 newest link | cal "checks the newest link at the click" |
| 6 later | cal "\"later\" says it once more after five minutes" |
| 7 started by then | cal "says that it started" |
| 8 deleted after "later" | cal "forgets a \"later\" one that was deleted" |
| 9 skip | cal "does not come back after \"skip\"" |
| 10, 11, 16 already started, long after, after a game | cal "has no \"later\" once the event started" |
| 12, 14 the card ends | cal (`ttlMs`); ch "goes when its time is over" |
| 13 "later" after the start | cal "takes a \"later\" after the start as \"skip\"" |
| 15 chat card open, link removed; study 2 | cal "is said with the newest state after the chat card was open" |
| 17 a new line takes the card | ml "a new line takes the card away" |
| 18 line switched off | cal "is not said, and not counted as said" |
| 19 log | cal "writes no title, link, or host into the log" |
| study 1 | stays: the study timer is not part of this move |

### `choice_spec.lua`

| Lua | TypeScript, or why it stays |
|---|---|
| 1–5 place of the card | lay "the place of the card of choices" |
| 6–13 show, click, expiry, replaced, unknown id, bubble | ch "the card under her bubble"; ml "shows the card of the sender" |
| 14, 15 bad items | ch "are one to four"; fixture `control-lines.json` |
| 16, 17 log | `main/choice.ts` writes no log; ml checks that no word of a button is logged |
| 18, 19, 46–51, 61 blocked | ch "does not open, does not take a click"; ml "refuses a card while she is quiet or hidden" |
| 20–44 event tap, focus given back, overlapping windows | not needed: the card is inside her own window, which never takes focus |
| 45 the button under a point | lay "the button that a click picks" |
| 52, 53 follows her, size before the page reports it | **(Mac)** the page measures and places the card itself |
| 54, 55 Spaces | stays with the window of the stage, as for her |
| 56, 57 a line with choices, said or not | dk "puts the card under a line that was shown", "sends a notification for a line" |
| 58–60 a new line or a new card | ch "gives the place to a new card"; ml "a new line takes the card away" |
| 62–64 the Hammerspoon `say` and its test entry | stays: paths of Hammerspoon |
| 65, 66 screens change | ml "takes the card away when the screens change" |

### `notice_spec.lua`, `offline_notify_spec.lua`, `refresh_spec.lua`, `reminders_spec.lua`

| Lua | TypeScript, or why it stays |
|---|---|
| notice 1–4 | ntc "a run of work" |
| notice 5–9 | ntc "a command that fails again and again" |
| notice 10–15 the question to the model, typing | moved later: `hammerspoon-move-typing.md` |
| notice 16–19, 23 mood, care | stays: it reads a chat |
| notice 20–22, 24, 25 | ntc "the lines of what she notices"; `watch/system.test.ts` |
| offline 1–9 | stays: what Hammerspoon does while the extension does not run. The extension has dk "sends a notification for a line" |
| refresh, reminders 4 (reads, access, failed refresh) | rem "the permission", "is said from the list of before"; cal "does not read the calendar during a game" |
| reminders 1–3 add an event from the chat | stays: not part of this move |
| reminders 5 a game comes back before the replay | rem "is held during a game" |
