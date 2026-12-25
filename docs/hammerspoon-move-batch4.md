# Batch 4: commands, Claude Code, downloads, and screenshots (PRO-1328, first part)

This is the checklist for the move of these observers from `hammerspoon/plugins/natsume-desktop/` to the
extension. All `file:line` numbers are those of commit `10c0c41`, before this move. The lines, the cooldowns,
and the files do not change.

- `[x]` The behaviour is ported, and a test case has it, or it stays where it is as noted. The cases run on a
  development machine, not on the build server.
- **(Mac)** Also check it on the real machine.

The other parts of osu!, the focus study, and the numbers of the day are the second part.

## Who owns what

The file `moved` has three new items: `shell`, `claude`, `files`. Each needs `voice`.

- [x] Hammerspoon holds its observer back until it has the answer of the extension, and takes it back when the
  item is no longer in that answer (the rules of `hammerspoon-move-batch2.md`).
- [x] While an item is taken, Hammerspoon still reads the logs and notes the files, and says nothing. So when
  it takes over again, nothing old is said a second time.
- [x] While `shell` or `claude` is taken, only the extension empties the log that is over 256 KB.
- [x] `files` counts as taken only after the folders were listed. A folder that may not be read gives the
  item back. **(Mac)**

## Common rules

- [x] All lines go by the gate and the lines of the hour, as before (`gate.lua:81-125`). `claudeWait` does not
  count. Kept for later while a game, WeChat, a focus study, a quiet application, typing, or the chat card:
  `shell` 10 minutes, `download` 10, `shot` 5, `claudeWait` and `claudeDone` 30, `osz` 10.
  `gate.lua:34-38`, `watch/osu.lua:23`
- [x] A click on her within 8 seconds after a line that asks for it does its thing: no petting. A newer such
  line takes its place. A double click still opens the chat. `natsume.lua:1581-1590`
- Changed: with the thin shell, a click did nothing (`claimClick` of `thin-shell.lua` is empty). In the
  extension the click works again, as the lines say. **(Mac)**
- [x] No command, file name, project name, or word of a screenshot is logged or sent to a model. A line with
  such a name has no Japanese, so the voice does not send it to its service: it stays a bubble.
- [x] Her face: after a command that went well and after Claude is done, she also smiles. `say.lua:40-45`
- [x] No polling. Only while a download is not complete is its size read each second. **(Mac)**

## Commands (`watch/shell.lua`, `tail.lua`, `lines.lua:234-253`)

- [x] Source: the new lines of `~/Library/Caches/zhimo-natsume/cmd.log`. What is there at the start is old.
  Half a line waits. A shorter file is read from its beginning. `tail.lua:5-32`
- [x] A command of `shellSeconds` (30) or more, and you are not at that terminal:
  `跑完了：{命令}，{时长}。` with a hand to the mouth, or `{命令} 没过，退出码 {N}。` with arms akimbo.
  `watch/shell.lua:22-31`
- [x] Not said: shorter; Ctrl-C or suspend (130, 146, 148); a program that stays open (`vim`, `ssh`,
  `claude`, …); `python`, `node`, … without arguments. 0 seconds: off.
- [x] No cooldown of its own. The word for one command is said once. **(Mac)**
- Stays: `zsh-hook.zsh` writes the same file. `fail.log` is read by `watch/notice.lua` only.

## Claude Code (`watch/claude.lua`, `lines.lua:257-300`)

- [x] Source: the new lines of `claude.log`, read as `cmd.log` is.
- [x] It waits for you, and its application is not in front: `Claude 在等你点头：{项目}。`, arms akimbo, not
  counted for the hour, once in 30 seconds for a session. `desktop.claudeWait` off: not said.
- [x] A turn of `claudeSeconds` (60) or more ended, and you do not look: `Claude 做完了：{项目}，{时长}。`
  A turn whose start was not seen: without the time. 0 seconds: off.
- [x] The first end waits 10 seconds for others, each further one 3: `两个 Claude 都做完了。`
  `watch/claude.lua:40-43`
- [x] A click brings that application to the front. Only a text of the shape of a bundle identifier is
  given to `open`. **(Mac)**
- Changed: a `TERM_PROGRAM` name in the line is turned into the bundle identifier for the click too.
- Stays: `claude-hook.sh` and `install_hooks.py`. The installed hooks point to the same files.

## Downloads (`watch/files.lua:60-160`, `lines.lua:643-653`)

- [x] Only the files of `~/Downloads` itself. `.crdownload`, `.download`, `.part`, `.tmp`, `.partial`,
  `.opdownload`, and hidden files do not count. **(Mac)**
- [x] Complete: the size did not change for 2 seconds. The same file is told by its inode; written over in
  place counts again; a changed time alone does not.
- [x] What is there at the start is old, also after AIRI started again.
- [x] Several that end close together become one line: 8 seconds after the last, at the latest 60 after the
  first. `下好了：{文件}。点我一下在访达里打开。` / `下好了 {个数} 个。…` The action once a minute; a click
  shows the last one in Finder. `desktop.downloads` off: not said. **(Mac)**
- [x] A map of osu! (`.osz`): `新图：{歌名}。` / `新图 {N} 张。`, a click imports it with osu!
  (`desktop.osuMaps`), and the other downloads 6 seconds later. `watch/files.lua:70-84`,
  `watch/osu.lua:227-257` **(Mac)**

## Screenshots (`watch/files.lua:161-200`, `core/ocr.swift`)

- [x] A new screenshot on the desktop or in the folder of the system (read at start). A recording, a hidden
  file, and a picture older than 30 seconds do not count. **(Mac)**
- [x] After 0.8 seconds: the gesture, once a minute, and `截到了。点我一下，把上面的字认出来。`
  `desktop.shots` off: neither.
- [x] A click: the words are read on this Mac (Vision) and put on the clipboard:
  `认出 {N} 个字，复制好了。` or `没认出字。` It is said without the gate. **(Mac)**
- Changed: `ocr --copy` puts the words on the clipboard itself and gives the extension only their number.
- Changed: the helper is built with the extension (`natsume-ocr`), so "not built yet" cannot happen.

## Without Hammerspoon, after a restart, after sleep

- [x] Without Hammerspoon the extension uses the defaults above, or the settings that it kept.
- [x] After AIRI started again, the lines and files that are there already are old.
- [x] While the screen is locked nothing is said, and what comes after the unlock is said. **(Mac)**

## Permissions

- No new kind of permission is asked for by the code. **Not verified (Mac):** macOS can ask whether `AIRI` may
  read the folders "Downloads" and "Desktop" (and the folder of the screenshots, when it is a protected one).
  Without it, `files` stays with Hammerspoon. After you allow it in System Settings, start AIRI again.
- Reading the words needs no permission of its own: it reads the picture file. **(Mac)**

## Cases of the Lua specs

`D` is `extension/watch/desk-files.test.ts`, `G` is `extension/watch/gate.test.ts`, `L` is
`extension/main/desk.test.ts`.

| Lua case (`natsume-desktop_spec`) | TypeScript case |
| --- | --- |
| success and failure (the lines of the preview) | D: says success and failure |
| short, Ctrl-C, open, interactive python | D: says nothing for a short one, Ctrl-C, … |
| waits for your approval: not in front, once in 30 seconds, off | D: says that it waits only when you do not look, … |
| done: from the start, long enough, not in front | D: counts a turn from its start, … |
| several that end together | D: puts several that end together into one sentence |
| waiting for approval does not count for the cap | D: does not count the question that waits for you … |
| temporary files | D: leaves temporary files out |
| several in one sentence | D: says one by its name, and several in one sentence |
| screenshot names | D: knows a screenshot, and not a recording or a hidden file |

| Lua case (`downloads_spec`, all 13) | TypeScript case (D) |
| --- | --- |
| screenshot events repeated, deleted, inode used again | says a screenshot once for repeated events, … |
| a fresh screenshot at start is silent, a new inode | is silent for a screenshot that is there at the start, … |
| deleted and downloaded again | says a file that was deleted and downloaded again two times |
| replaced at the same path | says again when another file takes the same path |
| written in parts | says a file that is written in parts once |
| stopped for more than 2 seconds, then went on | counts a file once that stopped for a moment … |
| time of birth changed | does not take a changed time of birth for a new file |
| written over in place | says a file that was written over in place once it rests again |
| only the time of change | says nothing when only the time of a file changed |
| same length, other bytes | says an overwrite of the same length with other bytes, … |
| atomic save of an editor | takes a save of an editor that makes a new file … |
| deleted before complete | says nothing for a file that was deleted before it was complete |
| there at start, touched, then replaced | does not take a file that is there at the start … |

| Lua case (`osu_spec`, `.osz`) | TypeScript case (D) |
| --- | --- |
| the name of a song out of a file name | takes the name of a song out of the file of a map |
| a map that came during a game is kept | keeps a map that came during a game |

| Other Lua cases that touch these kinds | Where |
| --- | --- |
| gate: meeting, do-not-disturb, game, busy, WeChat, quiet application, typing; the backlog (`natsume-desktop_spec`, `day_spec`, `backlog_spec`) | The same gate and speaker, moved in batch 2: G and `say.test.ts`. |
| `S.react`: which reaction a pose has | L: are those that the thin shell of Hammerspoon plays for the same pose |
| `shell_hook_spec.py` | Stays: the hook does not move. |

The Lua specs stay. `handover_spec.lua` has the new cases: each of the three observers says nothing while it is
taken, and the new settings are sent only then.
