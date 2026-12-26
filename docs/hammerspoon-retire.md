# Retire Hammerspoon (PRO-1332, second part)

A switch stops Hammerspoon when the extension has taken everything over, and one command brings it back.
Nothing runs the switch by itself. No file and no setting is deleted.

Run it on the Mac that has Natsume, in a checkout with its dependencies installed:

```sh
npx tsx scripts/hammerspoon.ts check   # what still keeps Hammerspoon in use; changes nothing
npx tsx scripts/hammerspoon.ts off     # retire it
npx tsx scripts/hammerspoon.ts on      # the way back
```

## What `off` checks

It refuses, and changes nothing, while one of these is not true. It lists all that are not.

- `~/Library/Application Support/natsume/body-owner` says `extension`.
- `launcher-owner` in the same folder says `raycast`.
- AIRI runs, and the extension answers `moved-status` over its socket with every item: all of `MOVED_ITEMS`
  (`extension/main/moved.ts`) and `listen`. The file `moved` is not read: only the answer counts.
- Hammerspoon runs. Its "launch at login" can be turned off only from inside.

Both `check` and the preflight for `off` use the read-only snapshot. Only Hammerspoon's original `moved`
request confirms the handoff to the desktop watchers and listening process. If the extension rejects the new
query, upgrade it and restart AIRI before trying again. The script never falls back to `moved`.

The extension reports an item only when it can do it: `reminders` and `calendar` need their permission, `voice`
needs its process, and `listen` needs the helpers, the models, the microphone, and Input Monitoring. `keys` and
`typing` need "Input Monitoring" for AIRI (`typing` also `notice`); nothing asks for it, so grant it in System
Settings, and `off` says so while one of the two is missing.

## What `off` does

1. It writes `hammerspoon-off` in the folder above, with the old value of "launch at login".
2. It turns off "launch at login" of Hammerspoon.
3. It quits Hammerspoon.

While the file is there, `hammerspoon/init.lua` starts no plugin (`core/retired.lua`), also when somebody opens
Hammerspoon by hand. If disabling launch at login or quitting fails on the first `off`, the script tries to
restore the previous state. It reports a rollback only after verification. Retry `off` after a rollback.
If recovery is still pending, finish it with `on` first. A repeated `off` with an existing retirement marker
keeps that marker and its original value on failure.

## The way back

`on` renames `hammerspoon-off` to `hammerspoon-restore` in the same folder. This lets Hammerspoon start
normally and keeps the original launch-at-login value. The script starts Hammerspoon or reloads an inert
instance. It removes the recovery record only after the core is running and the preference reads back as
recorded. A setting that was off stays off. If startup or restoration fails, run `on` again. A running core
does not need another reload. Neither AIRI nor the extension is required.

For manual recovery, note the recorded value first, move the retirement marker aside if present, start
or reload Hammerspoon and restore the recorded preference. Keep the recovery record until verified.

The extension goes on as `moved` says, so after `on` Hammerspoon is the thin shell again, as before `off`.

## Check on the Mac after `off`

- Hammerspoon does not run, also after a new login.
- Her right-click menu opens "设置…", and Raycast opens "夏目设置".
- Her head is in the menu bar, and each item of its menu does something.
- A greeting, a bedtime line, and the line before an event come. A focus round ends with a card of three buttons.
- "Out loud" is as it was.

## What stops with Hammerspoon

These are not moved. "In use" is by the default of the setting; the owner knows whether it is used.

| What | Without Hammerspoon | In use today |
| --- | --- | --- |
| In the menu of the menu bar: "stay at the edge", "in front / on the desktop", "quit", and `gesture:` items of your own | Not in the menu. The rest of the menu stays (`hammerspoon-move-own-menu.md`). | If you use them |
| The line for a rough day and the caring line of the next day (`desktop.noticeChat`) | Not said. Nothing has sent what you type in a chat since the chat card left this repository, so Hammerspoon does not say them now either. | No |
| Brightness gesture | Gone. Not moved: reading the brightness needs a private interface of macOS (`hammerspoon-move-typing.md`). | With a built-in screen as the main one, and `desktop.screen` |
| Plugin manager, focus grid, motion preview, radial-menu editor of the old panel | Gone. The records of the focus rounds stay in `focus.json`. | If you use them |
| Editing the voice shortcuts and application aliases in tables | Edit `voice-vocabulary.json`: the button "语音词表" of the settings window opens it. | If you use it |
| The buttons that ask for Calendar and Reminders permission (old panel) | `off` requires both permissions. When you ask by voice to add an event, check today's reminders, or add a reminder, the extension requests the relevant permission if macOS has never asked. After a refusal it opens the corresponding page in System Settings. Repeat the command after granting access. | When permission is missing |
| The small `listen` service that tells the other plugins that you talk | Gone with what asked it. The extension says this itself: see "What part 7 of batch 6 does". | With Hammerspoon only |
| An event from the chat | Gone already: the chat card is not in this repository. | No |
| `studyQuick`, the test entry that makes the rest and "ten more" short | Gone. | Tests only |

The weather, rain, translation, timers, and alarms are not in this table: they stopped when Raycast took ⌘Space.

## What was moved for this

| What | Where |
| --- | --- |
| The card with three buttons at the end of a focus round | `extension/watch/observers/study.ts` |
| `wechat.night`, so that the late line does not come into WeChat when you turned that off | `extension/watch/host.ts` |
| The events of the calendar for the greeting, the way back, and the bedtime line; "still chatting?" | `extension/watch/host.ts`, `observers/calendar.ts`, `observers/wechat.ts` |
| The rhythm of your typing (`typing`, with "Input Monitoring"), and the click on "errors again and again" that puts a question into the chat | `extension/watch/observers/typing.ts`, `observers/notice.ts`, `main/main-layer.ts` ([checklist](hammerspoon-move-typing.md)) |
| An event by voice, and reading the calendar again after it | With `listen`, which `off` requires: `extension/listen/reminders-service.ts` (part 7 of batch 6), `watch/observers/calendar.ts` |
| The items of the menu in the menu bar, the tea of the menu, the second line of the morning, and the events missed during osu! | `extension/main/own-menu.ts`, `watch/observers/morning.ts`, `sitting.ts`, `say.ts` ([checklist](hammerspoon-move-own-menu.md)) |
| By voice: a focus round (`study:N`, `studyStop`), the size, how much she says, and "always listening" | With `listen`: `extension/main/main-layer.ts` (`commandAlone`, `runNatsumeCommand`) |
| "Out loud" at the first time that the extension has the voice and the settings | `extension/main/main-layer.ts`, `speech.ts` |
| The button that opens the word lists | `extension/main/settings.ts` |

The voiceprint, the Whisper model, and the permissions of the microphone and Input Monitoring are on the
voice page of AIRI (part 7 of batch 6).

## What part 7 of batch 6 does

`off` refuses until `moved-status` answers with `listen` (PRO-1331).

- While she records, or holds the microphone for "always listening", the watch process knows it (`micSelf`),
  also without Hammerspoon: her own microphone does not look like a meeting.
- While you talk to her, her own lines wait (`busy`), also without Hammerspoon.
  Test of these two: `main/main-layer.test.ts` "does not take her own recording for a meeting", "keeps her own
  lines until you are recorded no more".
- Without Hammerspoon, `study:N`, `studyStop`, and the commands for the size, how much she says, and "always
  listening" go to `MainLayer.runNatsumeCommand`, the entry that the menu uses. For a command that nothing here
  can do, she says 这个我做不了。
  Test: `main/main-layer.test.ts` "does a spoken command as a pick of her menu does, and says so when it cannot".
- The item is named `listen`.

## Permissions

The switch asks for none. Without Hammerspoon, a line that cannot be shown becomes a notification of AIRI, so
macOS can ask for the permission of notifications then. If you say no, that line is lost.
