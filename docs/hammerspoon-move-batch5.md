# Batch 5: the summary of osu!, the focus study, the numbers of the day, and repeated errors (PRO-1328, second part)

This is the checklist for the second part of the move that `hammerspoon-move-batch4.md` started. All
`file:line` numbers are those of commit `3da0912`, before this move, and are relative to
`hammerspoon/plugins/natsume-desktop/`. The lines, the cooldowns, and the files do not change.

- `[x]` The behaviour is ported, and a test case has it, or it stays where it is as noted. The cases run on a
  development machine, not on the build server.
- **(Mac)** Also check it on the real machine.

## Who owns what

The file `moved` has four new items. Each needs `voice`. No item needs another one.

| Item | The extension speaks and writes | Hammerspoon keeps |
| --- | --- | --- |
| `osuday` | the summary after osu!, "wrist", the time in osu!, `osu-history.json` | the line for the chat and the screen in the launcher (they read the file) |
| `study` | the timer, the lines, `focus.json` | the launcher commands, the voice commands, the menu, the chat card, the card with three buttons |
| `tally` | counts the time at the Mac, adds the numbers to the bedtime line | the screen in the launcher and the line for the chat |
| `errors` | reads `fail.log`, says that commands failed again and again | the question to the model, the typing rhythm, the other signals of `notice` |

- Three stores of Hammerspoon are not files: the focus round (`study`), the place in the log of osu!
  (`osuLog`), and the time at the Mac (`useDay`). The extension does not write the settings store of
  Hammerspoon. It sends each change over the control socket, and Hammerspoon writes it. When an item changes
  hands, Hammerspoon sends what it has, and that replaces what the extension had kept.
- The counts of today of osu! (`osuDay`) are not copied. Both sides can make them from `osu-history.json`.
- While an item is taken, Hammerspoon still reads the logs and says nothing, as in `hammerspoon-move-batch4.md`.

## Common rules

- [x] Hammerspoon stands back until it has the answer of the extension, and takes an item back when it is no
  longer in that answer (the rules of `hammerspoon-move-batch2.md`). **(Mac)**
- [x] A copy of Hammerspoon that went stale is not used: after a reload, Hammerspoon does not send its stores
  again, and the extension sends its own to each new subscriber. **(Mac)**
- [x] AIRI starts again, or the Mac sleeps and wakes: a focus round goes on from the kept time. A round that
  was over meanwhile is said once, not twice. **(Mac)**
- [x] All lines go by the gate, except the answer to your own command (start, once more, stop), as before.
- [x] Nothing polls. The log of osu! is read when you leave it. Whether osu! still runs is asked once then, and
  once when another application comes while you are away from it. **(Mac)**
- [x] No name of a map, event, command, or project is logged or sent to a model. A line with such a name has
  no Japanese.

## The summary of osu! (`watch/osu.lua`)

| What | Before | Now |
| --- | --- | --- |
| Time in osu! | added to the day when it leaves the front, `374-392` | the same |
| Log | read when you leave or close it; the first start begins at the end, `309-355` | the same, also the same file of records |
| A play | counted from 10 seconds, or when it passed, `101-107`; kept 60 days, `178-181` | [x] the same; a play that is recorded already is not recorded again |
| After leaving | 3 seconds, then: still running? `395-425` | [x] the same **(Mac)** |
| Summary | closed, or away 15 minutes; not for under a minute with no play, `357-371`; pose bow, waits 30 s | [x] the same line; `desktop.osuSummary` off: none |
| Wrist | once, after `desktop.osuWrist` (40) minutes; in the summary, or the first held line, `139-160` | [x] the same; the time at the desk starts anew |
| Held lines | missed events and a bedtime line go into the summary; the rest 6 s after it | [x] the same: Hammerspoon sorts its held lines when the extension asks |
| Closed while away | the summary 2 s later, `427-433` | [x] by the front application, not by the end of the application. See below. |

- Changed: Hammerspoon heard the end of the application at once. The extension asks whether osu! still runs
  when another application comes to the front. Without such a change, the summary comes after 15 minutes.
- Stays: the line about today for the chat, the screen "osu! records" of the launcher, and the line when you
  click a new map. They read `osu-history.json`.

## The focus study (`watch/study.lua`)

| What | Before | Now |
| --- | --- | --- |
| Start, once more, stop | launcher, voice, menu, `221-264` | [x] the commands stay; they go to the extension. Her lines: the same |
| Due | the record, the line, the card with three buttons for 30 s, `174-208` | [x] the same; Hammerspoon opens the card when the extension asks |
| No answer | 120 s, `36` | [x] the same |
| Ten more, rest, done | `157-171` | [x] the same |
| "You rested" | after 5 minutes; waits while you are away, at most 10 minutes, `126-152` | [x] the same |
| Record | `focus.json`, 120 days, `62-75` | [x] the same file and form |
| A start during a round | it goes on; overdue: said without the card, `316-336` | [x] the same, 15 s after the start |
| Her pose | the body of Hammerspoon | the pose of the extension body **(Mac)** |

- Found on the way: with the thin shell, the card with three buttons did not show already, because the shell has
  no window frame to place it by. This move does not change that. A round then ends as "done" after the line or
  after 120 seconds. **(Mac)**
- Without Hammerspoon, a round that runs goes on and ends without the card.
- Not ported: the test entry `studyQuick`, which makes the rest and "ten more" short. It stays in Hammerspoon.

## The numbers of the day (`watch/tally.lua`)

- [x] Every 10 seconds that the screen is not locked and you were active in the last 5 minutes count. The day
  turns at 4 o'clock. `55-60`
- [x] The bedtime line ends with the first two numbers that are not 0: focus, Claude, commands, osu!, time at
  the Mac. `lines.lua:598-603`. `desktop.dayTally` off: nothing is added.
- Stays: the screen "today" of the launcher and the line for the chat. They read the same files and `useDay`.

## Repeated errors (`watch/notice.lua`, `notice.lua`)

- [x] Source: the new lines of `fail.log`. The first word of a command stays in the watch process.
- [x] 3 fails in one window within 10 minutes (`desktop.noticeErrors`; one less when the typing looks stuck):
  `……一直报错？点我一下，帮你问问。` A click within 10 seconds asks the model. `notice.lua:57-85`,
  `watch/notice.lua:132-145`
- [x] Not asked: `grep`, `diff`, `ssh`, `claude`, … ; codes 127, 130, 146, 148; the same window within 30
  minutes; any window within 15; soon after "go to bed", "stand up", or "it is late".
  `notice.lua:34-55`
- [x] While `errors` is taken, only the extension empties a log that is over 256 KB.
- Stays: the question to the model. Hammerspoon reads the same log and makes it from what it saw, when the
  extension says that you clicked. So without Hammerspoon the line is not said. **(Mac)**

## Permissions

No new one. Asking whether osu! runs (`application id … is running`) sends no event to it. **(Mac)**

## Cases of the Lua specs

`R` is `extension/watch/desk-records.test.ts`, `M` is `extension/watch/music-osu.test.ts`, `D` is
`extension/watch/desk-files.test.ts`, `G` is `extension/watch/gate.test.ts`.

| Lua case (`osu_spec`) | TypeScript case |
| --- | --- |
| the lines of the log; the time of the log is UTC; replays and spectating do not count | M (moved before) |
| the title of a map | R: takes the title of a map, or nothing |
| one play: results pass, an exit or a new start does not | R: a play ends with the results … |
| a play that is not over when you leave | R: a play that is not over when you leave … |
| under 10 seconds | R: leaves a play under 10 seconds … |
| the summary; a map that failed 5 times | R: has the plays, the passes, and the time, … |
| missed events, wrist, bed; only the time | R: takes in the events that were missed, … |
| only away: the wrist first; the bedtime line stays | R: only away: the word about the wrist comes first … |
| before the time for the wrist | R: before the time for the wrist … |
| closed: wrist and bed in the summary | R: closed: the wrist is in the summary …; is said when osu! is closed … |
| knows osu! | R: knows osu! by its application |
| `.osz` names; kept during a game | D (moved before) |
| an event that started during the game | Stays: the calendar. |
| records by day | R: records each play under the day … |
| 60 days | R: keeps the last 60 days … |
| the week; the sums; the line for the chat | Stays: the launcher and the chat. |

| Lua case (`study_choice_spec`, all 34) | TypeScript case (R) |
| --- | --- |
| the line with three buttons; the round stays open | asks with a line …; keeps the round open … |
| ten more; asked again with 35 minutes | only moves the end …; asks again when they are over … |
| rest five minutes; a new round drops it | ends the round, and says once …; a new round during the rest … |
| done; the card goes; no answer; not said | the 4 cases of "done, and a card that goes away" |
| old card; a new record; "no more" while it asks | the 3 cases of "an old card" |
| reload while it asks; reload during ten more | the 2 cases of "a start of the process during a round" |
| once more: after ten more, while it asks, in the first part | the 3 cases of "once more during a round" |
| the real card: ten more; old ticket; busy; busy too long; another line takes the card; stop while waiting | ten more from the card …; an answer of the card of the round before …; while you talk with her …; a talk that lasts …; a card that another line takes …; "no more", or a new round, while the line waits … |
| rested while away or locked; too long; `studyQuick` | you are away or the screen is locked …; after more than 10 minutes away …; the rest is five minutes … |
| "you rested" only while you rest: 3 cases | the 3 cases of the same name |
| held lines after "done": 4 cases | the 4 cases of "what was held is said after done" |

| Other Lua case | TypeScript case |
| --- | --- |
| `calendar_study_spec`: an old round is said once, a new one can end early | R: says a round that was over once, … |
| `natsume-desktop_spec`: the words of study, the minutes of a voice command | Stays in Hammerspoon (the command). The words: `lines.test.ts`. |
| `natsume-desktop_spec`: study keeps other lines, the end does not count; quiet applications | G (moved before) |
| `natsume-desktop_spec`: the numbers of the day | R: takes the first two for the bedtime line … |
| `natsume-desktop_spec`: the focus grid, the tray | Stays in Hammerspoon. |
| `notice_spec`: the 6 cases of repeated errors except the question | R: "commands that fail again and again" |
| `notice_spec`: the question to the model | Stays in Hammerspoon. |
| `notice_spec`: asked in quiet applications, not kept; three lines ask once; switched off | R: is asked about in a quiet application …; says the line at the third fail …; says nothing when the whole of it … |
| `notice_spec`: late at night, typing, the tone of a chat | Stays in Hammerspoon. |

The Lua specs stay. `handover_spec.lua` and `control_spec.lua` have the new cases of the handover.
