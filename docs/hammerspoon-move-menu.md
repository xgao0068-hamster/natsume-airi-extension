# Batch 5: the menu bar, the four keys, WeChat in front, devices, and the head taps (PRO-1330)

This is the checklist for what this batch moves. The `file:line` numbers of the old code are those of
commit `4a35a2e`. The paths are under `hammerspoon/plugins/`.

- `[x]` The behaviour is in the extension, and a test case has it, or it stays in Hammerspoon as noted. The
  cases run on a development machine, not on the build server.
- **(Mac)** Also check it on the real machine.

## Who owns what

The file `moved` has seven new items. Each needs `voice`, as all watchers do.

| Item | The extension does | Hammerspoon keeps |
| --- | --- | --- |
| `clock` | The date and time in the menu bar, and the click that opens the Calendar. | Nothing. `menuclock` stops its item. |
| `menu` | Her head in the menu bar, the menu, and the tooltip. | What is in the menu, the tick marks, the picture of the head, and what a pick does (`natsume-desktop/menuitems.lua`, `watch/menu.lua`, `watch/tray.lua`). Settings, study, and the other items of the menu have not moved. |
| `keys` | The small gesture at ⌘S, ⌘Z, ⌘C, and ⌘V. | Its own listener, until the extension may listen. |
| `wechat` | She is quiet while WeChat is in front. | Which application is in front, for the line at night (`watch/wechat.lua:36`, `watch/sitting.lua`). |
| `window` | Nothing: the windows are the body of the extension. | Nothing runs. `watch/window.lua` stops its tap and its timers. |
| `output` | A word when headphones are connected, or a screen comes or goes. | Nothing. |
| `touch` | The line for a pat on her head, and its voice. | `watch/touch.lua`, which is asked only when the item is not taken. |

`touch` is not in the list of the card. The card names `watch/touch.lua`, and it is in use: the thin shell
asks it for the line at each `touch` event (`natsume/thin-shell.lua:523-526`).

While Hammerspoon does not know yet what was taken over, it shows none of its own, and the extension shows
nothing until Hammerspoon can have heard (the flag `held`). So a thing is never there two times.

Later the items moved too (`menu-own`, see `hammerspoon-move-own-menu.md`). Without that item there is no menu
in the menu bar when Hammerspoon is gone, since nothing could carry out a pick. The clock, the
keys, and the other items go on.

## Not moved

| What | Why |
| --- | --- |
| The radial menu (`natsume-desktop/menu.html`, the wheel in `watch/menu.lua`, its use of `clicktap.lua`) | Not in use. Only the old body sends `natsume.rightClick` (`natsume/natsume.lua:2764-2770`). The extension has its own menu on a right click, which this batch does not change. `clicktap.lua` is also used by `choice.lua`. |
| `menuitems.lua`, `context-menu.json` | Most of their items open or change things of Hammerspoon. The menu stays in one place until those move. |
| The unread count of WeChat and what hangs on it (`watch/wechat.lua:47-117,131-145`) | Off in the old code: `W.READ = false` (`watch/wechat.lua:23`), since the badge cannot be read. |
| What `watch/window.lua` does on a window | The thin shell has no window list and no window ground (`natsume/thin-shell.lua:604,613`), so it does nothing now either. |
| `watch/facing.lua` | Off in the old code: `Fa.READY = false` (`watch/facing.lua:10`). |

## The clock (`menuclock/menuclock.lua`)

- [x] Text "10-26 14:05": month, day, hour, and minute, each two digits. `menuclock.lua:9-12` **(Mac)**
- [x] One timer to the next whole minute plus 0.2 seconds, then the next one. No polling. `menuclock.lua:19-26`
- [x] Drawn again after a wake and after the screen is unlocked. The extension also does it after a change
  of the clock or of the time zone. `menuclock.lua:36-41` **(Mac)**
- [x] A click opens the Calendar. `menuclock.lua:32` **(Mac)**
- [x] Stored: nothing. The place of the item in the menu bar is kept by macOS under the name of the item.
  It is a new name, so the item can come up in another place one time. **(Mac)**

## The head and the menu (`watch/tray.lua`)

- [x] The head of her waiting picture, 18 points, without text. Without the picture, the text "夏目".
  `tray.lua:7-8,15-19,57` **(Mac)**
- [x] A dot in one corner for a meeting, a study time, hidden, or a quiet application, and the tooltip
  "夏目 · 开会中" and the like. `tray.lua:20-30,56-58`. Hammerspoon writes the picture to
  `~/Library/Application Support/natsume/menu-icon.png`.
- [x] The same items in the same order with the same tick marks, and a pick runs the same command.
  `tray.lua:32-39`, `watch/menu.lua:121-139,374`
- [x] Sent again when the old code drew the head again (each tick, a study time, a meeting, after a command,
  after a change of the setting), and at each look of the thin shell, every 3 seconds. Only a change is sent.
  `tray.lua:64-68`
- [ ] **(Mac)** The tick marks can be up to 3 seconds old. The old menu was built when it was opened.
- [x] The setting `desktop.menubar` off: no head. `tray.lua:42-45`
- [x] Stored: nothing new. The names of the items are not logged.
- The menu is drawn by the helper `natsume-bar` and not by Electron, since an open menu would hold up the
  main process of AIRI.

## The four keys (`watch/keys.lua`)

- [x] Trigger: ⌘ alone with S, Z, C, or V, by the place of the key, so it also works with a Chinese input
  method. A repeated key does not count. `keys.lua:11,21-26` **(Mac)**
- [x] The event is not taken away from the application. `keys.lua:50-57`
- [x] The gesture comes 0.3 seconds later, without a line. ⌘C only when the clipboard changed within 0.4
  seconds. `keys.lua:36-47`
- [x] Cooldown: the same kind one time a minute. `act.lua:10,20-23`
- [x] Not while: a meeting, do-not-disturb, hidden, a game, locked, away, a quiet application, a talk key or
  another thing of yours open. Over a full screen: copy, paste, and save, and not undo.
- [x] ⌘C pressed with the launcher open makes none. The extension looks at whether one of your things was
  open at the press. `keys.lua:34-38`
- [x] Setting `desktop.keys` off: nobody listens. `keys.lua:58-65`
- [x] Stored and logged: nothing. The helper `natsume-keys` writes only which of the four it was. No other
  key, no text, and no content of the clipboard leaves it: it reads only the change count.
- [x] Undo is one gesture toward the left. The old code chose the side by where she stood (`keys.lua:14-19`);
  the extension has only the one.

## WeChat in front (`watch/wechat.lua`)

- [x] Trigger: WeChat in front (`desktop.wechatQuiet`), or in front while the microphone is in use and it is
  not her own recording (`desktop.wechatCall`). Both need `desktop.wechat`. `wechat.lua:33,38-45,119-129`
- [x] No line. She does not speak on her own, and keeps what waits until you leave WeChat. The line at night
  stays the exception. `wechat.lua:41-45`
- [x] Stored: nothing. Read: which application is in front, and whether the microphone is in use. Nothing of
  WeChat itself, and no window title.
- [ ] **(Mac)** The extension reads the microphone while WeChat is in front.

## Windows (`watch/window.lua`)

- [x] `window` taken: the tap that sees a dragged window is off, and the timers for a video window, a glance
  at a new window, and a jump onto a window return at once. `window.lua:83,349-383,385,421,442`
- [x] Taken back: the tap is on again, and off during a game as before.

## Headphones and screens (`watch/net.lua`)

- [x] Headphones: the default output device is now Bluetooth, or its name says headphones. "耳机连上了。"
  What is connected at the start is no news, and a question that fails changes nothing. `net.lua:49-59`
- [x] Screens: one more display "接上外接屏了。", one less "外接屏拔了。". `net.lua:61-77`
- [x] Setting `desktop.devices`, off by default. The gate of her other lines and of the hour applies.
- [x] The question to CoreAudio runs in a process of its own with a time limit (`out-probe.swift`). The name
  of the device does not leave it.
- [ ] **(Mac)** A change of the default output device is told by `natsume-sense`, and a plug of a screen by
  Electron.

## A pat on her head (`watch/touch.lua`, `L.touchPick`)

- [x] Trigger: a tap on the head or the face. `touch.lua:11-35`
- [x] Lines, in this order: from the 5th tap within 10 seconds "……再摸收费。"; from the 3rd "……你很闲？"; after
  the bedtime "……还不睡？" (one time a night); after a lunch or dinner reminder "……吃了没？"; after a sit
  reminder "……站起来了没？"; from 5 to 10 o'clock "……刚起，别闹。"; one time in eight a sentence about her own
  day; one time in eight after 30 days "……笨蛋。"; else one of the five first lines. `lines.lua:503-520`
- [x] No cooldown, not one of the lines of the hour, no gate: it is an answer. Nothing shows while she is
  hidden.
- [x] Spoken with the same Japanese as before.
- [x] Stored: the night of "……还不睡？" (`touchBed`), also told to Hammerspoon. Read: the first day
  (`firstDay`).
- [x] The meal and sit reminders are known only when `sitting` and `meal` are in the extension too.
- Not done: at the 8th tap she stepped aside (`lines.lua:509`, `touch.lua:25-28`). The body of the extension
  has no such step, and the thin shell had none.

## Cases of the Lua specs

The Lua cases stay: they cover Hammerspoon when an item is not taken. `E:` is
`extension/watch/move-menu.test.ts`.

| Lua case (line in `4a35a2e`) | In the extension |
| --- | --- |
| `menuclock/menuclock_spec.lua`: text and click | **(Mac)** `bar.swift`. E: "starts its helper only when Hammerspoon can have heard…" covers the start |
| `menuclock/menuclock_spec.lua`: redraw after wake and unlock | **(Mac)** `bar.swift` |
| `natsume-desktop/sysact_spec.lua:27` one time a minute | E: "give a gesture for each of the four, once a minute for each" |
| `sysact_spec.lua:37` quiet reasons make no gesture, typing does | `extension/watch/gate.test.ts` (kind `act` goes through the same gate) |
| `sysact_spec.lua:56` full screen | E: "make copy, paste, and save over a window in full screen too, and not undo" |
| `sysact_spec.lua:75` only ⌘ alone; the side of undo | **(Mac)** `keys.swift`. E: "take from the helper only which of the four it was". The side of undo: none, one gesture |
| `sysact_spec.lua:117` ⌘C with the launcher open | E: "make no copy gesture for a ⌘C that was pressed with the launcher open" |
| `sysact_spec.lua:127` ⌘C with the launcher closed | the same case, second half |
| `natsume-desktop/out-probe_spec.lua:469` headphones | E: "says it when headphones come, not for those that were there at the start" |
| `natsume-desktop/natsume-desktop_spec.lua:248` WeChat in front | E: "quiets her, until another application is in front"; `gate.test.ts` |
| `natsume-desktop_spec.lua:343` the dot of the menu bar | none: Hammerspoon still picks it |
| `natsume-desktop_spec.lua:371` a pat on the head | E: "picks by the row of taps…" (without the step aside) |
| `natsume-desktop_spec.lua:419` the days | E: "counts the days from the first one". The lines of the days 7, 30, 100, and 365 are not part of a pat |
| `natsume/thin-shell_spec.lua:789` a pat picks a line | E: "answers at once and out loud, and counts the taps of one row" |
| `thin-shell_spec.lua:801` without the desktop plugin (2 cases) | none: the watcher has its own lines |
| `thin-shell_spec.lua:826` each line has Japanese | E: "has Japanese for each line" |
| `natsume-desktop/menu_spec.lua:522` hidden or shown in the menu bar menu | none: Hammerspoon still builds the items |
| `menu_spec.lua`, the other 57 cases | none: the radial menu did not move, and Hammerspoon still builds the items |
| `natsume-desktop/window_spec.lua`, 23 cases | none: nothing of the window behaviour moved |
| `natsume-desktop_spec.lua:203,216,243` the unread count | none: off in the old code |

New Lua cases for "taken, so it does not start": `natsume-desktop/handover_spec.lua` (keys, WeChat, windows,
devices, the menu, the settings), `natsume/thin-shell_spec.lua` (the menu and the head taps),
`natsume/control_spec.lua` (`desk-menu`, `pick`), and `menuclock/menuclock_spec.lua` (the clock).

## Privacy and permissions

One new permission: **Input Monitoring** for AIRI, for `keys`.

- Nothing asks for it. `natsume-keys` only checks whether it may listen.
- To give it: System Settings → Privacy & Security → Input Monitoring → add AIRI, then start AIRI again.
- Without it: `keys` does not count as taken, the log of the main layer has `keys` with `no-permission`, and
  Hammerspoon goes on listening as before.

**Accessibility** is not needed. The card expected it for WeChat and the windows: the unread count of WeChat
is not read, and the windows are not read.

The new helpers send this and nothing else: `natsume-bar` the item that you picked, `natsume-keys` which of
the four combinations (and, only after `talk on`, that right ⌥ went down or up or another key was pressed), `natsume-out-probe` the class of the output device. No window title, clipboard text,
or application name is logged or sent to a model.
