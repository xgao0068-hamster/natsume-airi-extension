# The menu of her head, tea, study, and the morning (PRO-1339)

This is the checklist for what was still Hammerspoon's after the earlier parts: the items of the menu in the menu
bar, the tea of the menu, the start of a focus round, the second line of the morning, and the events that were
missed in the summary of osu!. The `file:line` numbers of the old code are those of commit `066b15d`.

- `[x]` The behaviour is in the extension, and a test case has it, or it stays in Hammerspoon as noted. The
  cases run on a development machine, not on the build server.
- **(Mac)** Also check it on the real machine.

## Who owns what

| Item of `moved` | The extension does | Hammerspoon keeps |
| --- | --- | --- |
| `menu-own` | The items of the menu, their names, tick marks, and order, the dot on her head, and what a pick does. | What only it can do, shown while it runs: "stay at the edge", "in front / on the desktop", "quit", `gesture:` items, and "always listening" until the extension listens (`listen`). |
| `morning` | The second line after the greeting: a reminder that is late, else the days together. | Nothing. It does not say its own second line after a greeting of the extension. |

`menu-own` needs `voice`, `menu`, and `settings`. It is reported only when the settings were read and the menu
bar is drawn here. `morning` needs `voice`, `unlock`, `meal`, and the permission for the reminders: it is
reported only when the watchers `unlock` and `reminders` run.

The tea, the focus round, and the missed events need no item of their own: they are part of `sitting`, `study`,
`calendar`, and `osuday`. A pick of "tea" or "focus" is shown only while the watcher that does it runs.

- [x] AIRI does not run or does not answer: the thin shell takes `menu-own` and `morning` back with the other
  items. `natsume/thin-shell.lua`
- [x] The retire switch asks for both items, since it asks for all of `MOVED_ITEMS`.

## The menu (`menuitems.lua`, `watch/menu.lua:121-139`, `watch/tray.lua`)

- [x] The list and its order come from `context-menu.json`, or from its older name, beside `settings.json`.
  The extension reads it and never writes it. It is read again when it changes. Without a file, or with a broken
  or empty one: the factory list. `menuitems.lua` `decode`, `build`
- [x] A name that the file has and that nobody knows is skipped. A line at the start, at the end, or twice is
  dropped, also around an item that is not shown.
- [x] An item is shown only when somebody can carry it out. The extension builds what it can do; the rest is
  taken as Hammerspoon sends it, and without Hammerspoon it is left out.
- [x] Size: one step is 0.25, between 0.5 and 2, "reset" is 1. A change of the size calls her out. **(Mac)**
- [x] Mute, show and hide, chat, settings: as in the window of the settings and the other commands. **(Mac)**
- [x] How much she says, and "always listening": they write the setting. Hammerspoon hears it as from the window.
- [x] "open:" takes an address, an application, or a file, with `/usr/bin/open`. A target that starts with `-`
  is dropped. **(Mac)**
- [x] The tip and the dot say the first state that holds: a meeting, a focus round, hidden, quiet. The colours
  are the dark ones of `extension/design/tokens.json`. The helper draws the dot; the picture that Hammerspoon writes is
  then her plain head, which stays on the disk when Hammerspoon is retired. `watch/tray.lua` `Tr.TRAY` **(Mac)**
- [x] `desktop.menubar` off: no head in the menu bar.
- [x] Stored: nothing new. The size, the mute, and "hidden" are where the settings keep them.
- [x] Not logged: the names and the commands of the items. An item of your own can hold a path.

A voice command takes the same entry as a pick: `MainLayer.runNatsumeCommand`, with `study:25`, `studyStop`,
`bigger`, `mode:quiet`, `wake:on`, and so on.

## Tea (`watch/sitting.lua:86-124`)

- [x] Her word aloud, also in a meeting or a focus round, with the card "clink cups" for 30 seconds.
- [x] The time at the desk starts anew.
- [x] No pour: the menu tea never played one (`natsume-desktop_spec.lua:541`).
- [x] A click on "clink cups": a smile. The cup that she held out and clinked is art of the old body, which the
  extension does not have. **(Mac)**

## Focus (`watch/study.lua`)

- [x] The menu starts 25 minutes and stops a round. `study:N` from a file item or a voice command takes N
  minutes. The round, its lines, and its record are the watcher's, as before.

## The second line of the morning (`watch/unlock.lua:96-124`, `lines.lua` `overduePick`, `daysLine`)

- [x] 3 seconds after the greeting of the extension.
- [x] A reminder that is due before today, the oldest first, not one that was brought up twice in the last 7
  days. With more than one, "还有 N 件。". A click opens Reminders. **(Mac)**
- [x] Else the days together on day 7, 30, 100, and 365, each once.
- [x] `desktop.overdue` and `desktop.days` switch them.
- [x] Old data: the first day is the one that the watchers already keep. `overdueSaid` and `daysSaid` are read
  from the settings store of Hammerspoon at each start, and nothing is written there. **(Mac)**
- [x] The title of a reminder is only in the bubble and its voice. The log has the number of late ones.
- The question about yesterday (`followUp`) is not ported: the chat card that made it is gone.

## Events that were missed during osu! (`watch/osu.lua` `O.sort`)

- [x] A line before an event that was held during the game, and whose event is over when you leave osu!, is not
  said. The summary names the event.
- [x] The title is only in the bubble and its voice, not in the log.

## Cases of the Lua specs

`menu-items.test.ts` and `own-menu.test.ts` are in `extension/main`, `move-own-menu.test.ts` is in
`extension/watch`.

| Lua case | Case here |
| --- | --- |
| `menu_spec.lua:24` the order of the file | `menu-items`: in the order of the file |
| `menu_spec.lua:30` the factory list | `menu-items`: the factory one |
| `menu_spec.lua:37` "always listening" | `menu-items`: the two cases about "always listening" |
| `menu_spec.lua:45` words that change with the state | `menu-items`: changes its words |
| `menu_spec.lua:53` written as a command, once | `menu-items`: written as its command |
| `menu_spec.lua:57` the three steps | `menu-items`: the three steps |
| `menu_spec.lua:64` the lines | `menu-items`: no line at the start |
| `menu_spec.lua:68` an item of your own | `menu-items`: an item of your own |
| `menu_spec.lua:75` an unknown name | `menu-items`: skips a name |
| `menu_spec.lua:86` the factory file | `menu-items`: the list of the factory file |
| `menu_spec.lua:148` reset, in front, chat | `menu-items`: sends reset and chat; only as Hammerspoon shows them |
| `menu_spec.lua:164` `gesture:` and `open:` | `menu-items`: only Hammerspoon can do; what a command asks for |
| `menu_spec.lua:178` `openTarget` | `menu-items`: opens an address |
| `menu_spec.lua:487` "stay at the edge" | `menu-items`: only as Hammerspoon shows them |
| `menu_spec.lua:502`, `:510` "show" | `menu-items`: "show" with a tick |
| `menu_spec.lua:522` hidden or shown in the menu bar | `own-menu`: carries out each pick |
| `menu_spec.lua:160` "quit" asks twice | none: it is the wheel that asks twice |
| `menu_spec.lua:94`, `:107`, `:120-142`, `:190`, `:536-600` | none: the texts and the writing of the old settings panel, and the filling of an old file. The extension does not write the file. |
| `menu_spec.lua:202-475`, `:605-900` | none: the radial menu, which did not move |
| `natsume-desktop_spec.lua:343` the dot | `own-menu`: the dot of the first state |
| `natsume-desktop_spec.lua:359` late reminders | `move-own-menu`: a reminder that is late |
| `natsume-desktop_spec.lua:541`, `:568-600` the tea and its card | `move-own-menu`: the tea of the menu |
| `natsume-desktop_spec.lua:642` she cannot hand out a cup | none: the extension never hands one |
| `osu_spec.lua:119` the summary with missed events | already in `desk-records.test.ts` |
| `osu_spec.lua:140`, `:160` sorting the held lines | `move-own-menu`: an event that was missed |

New on the Hammerspoon side: two cases in `handover_spec.lua` (`morning`, `menu-own`).

## Privacy and permissions

No new permission. The reminders permission is the one of `reminders`. Opening Reminders, an application, or a
file goes through `/usr/bin/open`. Nothing goes to a model. No title of a reminder or an event, and no name or
target of a menu item, is logged.

## Where it differs from before

- With Hammerspoon gone, "stay at the edge", "in front / on the desktop", `gesture:` items, and "quit" are not in
  the menu.
- A clink of the tea is a smile, not a clink of two cups.
- A Mac that keeps its `context-menu.json` in the folder of the old plugin, not beside `settings.json`, gets the
  factory list.
