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
