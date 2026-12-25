# hammerspoon

The Hammerspoon part of Natsume. It is the slim copy of the plugins that stay, with one change:
the `natsume` plugin can give the body to the AIRI extension.

The body is the Live2D window of Natsume, her physics, and her place on the desktop. It has one owner at a time.
The owner is a file with one word. There is always exactly one Natsume on the desktop.

## Who is the body

The file is `~/Library/Application Support/natsume/body-owner`. It holds one word.

| Content of the file | Hammerspoon | The extension |
| --- | --- | --- |
| `extension` | Starts no renderer and opens no window. The `natsume` service is a thin shell (`plugins/natsume/thin-shell.lua`) that passes `say`, `act`, `show`, `hide`, `size`, `home`, and `quiet` to `natsume.sock`. | Opens its window. |
| `hammerspoon`, no file, or anything else | The body works as it did before (`plugins/natsume/natsume.lua`). | Opens no window and writes one log line. |

Both sides read the file when they start. Only the exact word `extension` (with spaces and line ends around it) counts.
A file that is empty, longer than 64 characters, unreadable, or has another word means `hammerspoon` here
and "no window" there, so no content of the file gives two bodies. `test/fixtures/body-owner-cases.json` is the
table of cases. The Lua spec and `extension/main/hammerspoon-contract.test.ts` both run it.

## Switch to the extension

1. Write the word: `printf 'extension\n' > ~/Library/Application\ Support/natsume/body-owner`
   (make the `natsume` folder first if it is not there).
2. Reload Hammerspoon. Natsume disappears from the desktop.
3. Start the official AIRI app, or restart it if it runs. The extension opens its window.

## Switch back

1. Quit the official AIRI app. The extension reads the file only when it starts, so its window closes with the app.
2. Write the word `hammerspoon`, or delete the file: `printf 'hammerspoon\n' > ~/Library/Application\ Support/natsume/body-owner`
3. Reload Hammerspoon. The Hammerspoon body comes back.

The two switches are one file and one reload. The order matters only so that the two bodies are never on
the desktop together.

The body of the Hammerspoon mode needs the renderer and the shell configuration of the old checkout.
They are not in this repository. Link them once into the root of this checkout:

```sh
ln -s <the old checkout>/integrations/natsume-hammerspoon/engine engine
```

The link is ignored by git. Without it the `hammerspoon` mode cannot start the renderer, and the log says so.
The `extension` mode does not need it.

## Retire Hammerspoon

When the extension has taken everything over, `npx tsx scripts/hammerspoon.ts off` stops Hammerspoon and keeps it
from starting, and `on` brings it back. See `../docs/hammerspoon-retire.md`.

## Who has ⌘Space: the launcher or Raycast

The launcher of Hammerspoon uses ⌘Space. Raycast can take the key instead. A second small file decides, in the same
style as the body owner. It is `~/Library/Application Support/natsume/launcher-owner`.

| Content of the file | Hammerspoon |
| --- | --- |
| `raycast` (spaces and line ends around it are fine) | The launcher group of `plugins.json` is not started: `launcher` and the ten `launcher-*` plugins. No hotkey, no window, no background task of the launcher. |
| a missing file, an empty file, anything longer than 64 bytes, any other word | The launcher works as it did. This is the default, so a machine changes only when somebody writes the word. |

Only the group `launcher` is switched. `menuclock`, `natsume`, `natsume-desktop` (all the desktop watchers, including
`watch/osu.lua` and `watch/tally.lua` and the data they write), `natsume-reminders`, `natsume-listen`, and
`natsume-settings` start in both states. The settings panel cannot start a plugin of a switched-off group; change the
file and reload instead. `hs -c 'return core.status()'` shows the launcher plugins as off, with the reason.

### Hand ⌘Space to Raycast

The order matters so that the key never opens two things.

1. Write the word: `printf 'raycast\n' > ~/Library/Application\ Support/natsume/launcher-owner`
   (make the `natsume` folder first if it is not there).
2. Reload Hammerspoon. The launcher hotkey is gone.
3. Free the key in the system. Open System Settings, then Keyboard, then Keyboard Shortcuts, then Spotlight, and turn
   off "Show Spotlight search" (it is ⌘Space by default). The wording differs between macOS versions; if the key is still
   taken, search the same window for any other entry that uses ⌘Space, such as an input source switch.
4. In Raycast, open Settings, then General, and set "Raycast Hotkey" to ⌘Space.
5. Press ⌘Space. Only Raycast opens.

### Take it back

1. In Raycast, set the hotkey to another key (or clear it), so that two programs never hold ⌘Space.
2. Write the word `hammerspoon`, or delete the file.
3. Reload Hammerspoon. The launcher comes back with its hotkey.
4. If you want Spotlight back on ⌘Space instead, turn "Show Spotlight search" on again in the same settings page.

### What the voice commands do without the launcher

With no launcher the voice commands never fail silently. Each one below either takes another way or says that it
cannot do it, with a failure reaction and a short tip.

| Voice command | Without the launcher |
| --- | --- |
| "reload" (reload Hammerspoon) | Works: Hammerspoon reloads itself. |
| "open <app>" | Works by the spoken name (a name of the alias table in `voice-vocabulary.json` is turned into the app name first): the system opens the app, or she says it was not found. The system matches the name of the app file, so a Chinese display name may not be found; the app list of the launcher knew more. |
| "search <words>" and a bare "search" | She says that she cannot. Search in Raycast. |
| "close <app>" and "quit <app>" | She says that she cannot. Ending a process was confirmed in the launcher. |
| "play", "pause", "next", "previous" and the other player words | She says that she cannot. The player is a launcher plugin. |
| A timer or an alarm by voice (a skill of `launcher-daily`) | The skill is gone with the group, so it is not offered. Use Raycast. |
| A voice shortcut of `voice-vocabulary.json` that opens the launcher (the `启动器` key) | She says that she cannot. Shortcuts with a URL, a file, a system shortcut, or a Natsume command still work. |
| A sentence that she cannot match and that used to be filled into the launcher for a look | She says that she cannot do it. |
| Saying only her name, which used to open the command screen | She says to say the whole sentence after the name. The sentence after the name works as before. |
| "quit Natsume" (quit Hammerspoon) | She says to use the Hammerspoon icon in the menu bar. |

Unchanged: the Natsume commands (bigger, smaller, mute, hide, show, focus, weather), the reminders, the receipts of
`launcher.done` and `launcher.fail` (Raycast sends none; `raycast-open.lua` sends `launcher.done` when Raycast opens
an application, see "An application opened with Raycast"). Double-tapping her no longer opens
the launcher.

The launcher plugins also carry the screens "osu! record" (`launcher-records`), "today" and the timers (`launcher-daily`).
They are off with the rest. The data of the desktop watchers stays; Raycast has no "osu! record" and no "today's summary"
yet, which is a known gap.

## What the thin shell does

- `say` and `react` come from the desktop watchers, the reminders, the voice commands, and the receipts
  of the launcher (`launcher.done`, `launcher.fail`). The shell sends them as `say` (a bubble) and `act` (a face or
  an action from the list of the extension). An extension that is older than `act` refuses it once, and the shell
  then sends `react` for the rest of that run.
- The text does not go to a model. The shell never adds a window title, the text of the clipboard, or the name of
  an app by itself: it passes on the line that a watcher, the launcher, or `raycast-open.lua` already made.
- The same line is also spoken, as before: `ja.lua` turns it into Japanese and `voice.lua` makes and plays the
  sound (see "Her voice"). The Japanese line, with the name of an application when the line has one, goes to the
  voice service. `say` through the control socket from anywhere else (for example the Raycast command) is a bubble only.
- The extension is not running (no socket file), or it does not answer: the command is dropped quietly, and
  the natsume service does not report that she is visible. The log gets one line for one time without the
  extension. Each command uses its own short connection with a timeout, and at most 8 are open at once, so
  nothing waits and nothing piles up.
- A reminder that is due while the extension is not there goes to a system notification instead: a to-do, and a
  calendar event (not when you have hidden her yourself). The speaking gate of `natsume-desktop` treats her as hidden,
  so a meeting, do-not-disturb, a game, and the other quiet cases keep their own routes. The other lines of the
  watchers are dropped.
- Quiet times: a game in front sends `quiet` with the reason `game` (she stays on the Dock and says nothing),
  and do-not-disturb sends `quiet` with the reason `dnd` (she is hidden). A meeting uses `hide` and `show`.
  WeChat in front, a study timer, and quiet apps are not sent.
- Every few seconds the shell connects to the socket and writes nothing. When the extension is new (started
  late, or restarted), or after a reload of Hammerspoon, it sends `hide` when she is hidden, and `quiet` on or
  off for `game` and `dnd`.
- The old questions ("is she lifted", "is she sitting") get the answer "no". The watchers then say their lines as usual.
- The log has the type of a command and the reason of a drop, never the text.

## Her voice

A line is spoken only after the extension answered `ok` for its bubble. No sound when:

| Rule | How the shell knows |
| --- | --- |
| Muted (the setting of the old body) | `zhimo.natsume.muted`. Turning it on also stops the running line. |
| Hidden by you (a command of Hammerspoon) | the shell's own `hide` |
| Do-not-disturb, a game | the switches of `natsume-desktop` |
| A meeting | the flag of `natsume-desktop`. Her own two lines about a meeting are still spoken, as before. |
| A talk key is held or a recording runs | `natsume-listen`, which also says what the extension hears. The answer to her name (`speakOnly`) is not checked, as before. |
| A line that a watcher says by itself | bubble only, unless "主动的话也念出来" is on, as before |
| Hidden or quiet in the extension (Raycast, the body menu) | the extension shows no bubble and answers `ok:false` with `hidden` or `quiet` |
| The extension is not running or refuses the line | no `ok` answer |
| No Japanese line in `ja.lua` or `japanese-lines.json` | bubble only; `voice.log` names the line |

A new sentence needs the voice service. `voice.lua` reads the HTTPS proxy of macOS for each request and gives it to
`curl`; an automatic proxy file (PAC) and a SOCKS-only proxy are not read. A request that takes longer than the
limit (8 seconds by default) gives a bubble only. A sentence in the cache plays at once.

The mouth moves for as long as the sound lasts: the shell sends `speak` with the length when the sound starts, and
`speak` with 0 when the sound is stopped early. A line that is played with `afplay` (before the player program is
built) has no length, so the mouth does not move.

For a tap on her head and for a fall from a window, the shell keeps one connection on the control socket
(`subscribe`). The extension shows the face and writes an event word. The shell picks the line, and it goes the
way of every line: bubble, voice, mouth. Without that connection the extension shows its own bubble.

### Which lines of the old body are spoken again

| Line | Old trigger | Spoken now | Why not |
| --- | --- | --- | --- |
| A tap on her head | the extension (`subscribe`) | Yes, with the rules of the old body for the line | |
| "……掉下来了。", "……喂。" | a window that closed or shook her off | Yes. The line comes one time in three, as before | |
| "打开 X 了。" | the launcher opened an application | Yes, with Raycast (see below) or with the launcher | |
| Reminder due ("到点了：…") | `natsume-reminders` | Yes | While the extension is not running it is a system notification, without her voice |
| Answers of the reminders ("记下了。" and others) | a button or a voice command | Yes | |
| Desktop watcher lines | `natsume-desktop` | As before: greetings, weather, focus, tea, and replies to you; the others only with "主动的话也念出来" | |
| Answers of voice commands ("好了。", "这个我做不了。", "……再说一遍。") | `natsume-listen` | Yes, when the sentence has a Japanese line | |
| The answer to her name | wake word or talk key | Yes | |
| Answers in the chat card and the lines of the old state machine | chat card, renderer | No | The chat plugin and the old renderer are gone |
| Petting her head ("……别闹。") | a click on the old body | No | The extension shows its own bubble and does not tell Hammerspoon |
| Kitchen timer of the launcher (system sound Glass three times) | `launcher-daily` | No | It goes with the launcher group. Raycast has its own timers. |
| "复制好了。", "贴上了。", "去搜了。", "切过去了。", colour, file, Warp lines | the launcher | No with Raycast; yes with the launcher | Raycast tells nobody what it did |
| "关掉了 X 。", "强制结束了 X 。" | `launcher-procs` | No with Raycast; yes with the launcher | Same |
| Player lines | `launcher-player` | No with Raycast; yes with the launcher | Same |
| Raycast commands that use the control socket ("夏目说一句" and others) | Raycast | No | They go from Raycast to the extension, not through Hammerspoon |
| "问夏目" in Raycast | Raycast | No | Same |

### An application opened with Raycast

Only when the launcher is handed to Raycast. `plugins/natsume/raycast-open.lua` sends `launcher.done` when an
application starts or comes to the front while the Raycast panel is on the screen, or within 1.5 seconds after it
left. It watches Raycast with accessibility notifications and then reads the window list (owner, layer, size; no
title, no text). It does not poll.

- Why not the frontmost application: the panel of Raycast does not become the frontmost application.
- Why not only the window list at the time of the event: the panel is usually gone then.
- Dock, ⌘Tab, and clicks give nothing, unless the panel was on the screen right before.
- macOS posts no launch event for a menu bar application, so a Raycast that starts later is picked up at the next
  application event. The first opening right after that start can be missed.
- A Raycast window that floats (notes, chat) counts like the panel during its first two minutes.

Check on a machine: `hs -c 'return hs.inspect(core.get("natsume").raycastOpen.status())'` shows whether it is
attached, how many notifications of each kind arrived, the layers of the Raycast windows it saw, and the last decision.

## What stays and what is gone

Stays: `core`, `launcher` and the `launcher-*` plugins (a switch turns the group off, see "Who has ⌘Space"), `menuclock`, `natsume-desktop` (the desktop watchers and
their lines), `natsume-reminders`, `natsume-listen` (the command branch; there is no chat plugin, so the chat branch
is off), `natsume-settings` (the panel), and `natsume` (the shell and the old body).

Gone, because the official AIRI takes over: `natsume-roam`, `natsume-airi`, `natsume-ask`, `natsume-chat`.
The update script of the settings panel is not copied. It assumes the layout of the old checkout.

## Known gaps

- The size slider and the update button of the settings panel still point at the old body and the old checkout.
  The panel reads `zhimo.natsume.scale`. The shell keeps the size of the extension in its own key
  (`zhimo.natsume.extensionScale`), because the unit is not the same. Pointing the panel at the extension is a later change.
- The option cards that the desktop watchers show next to her need her window frame. The shell has none, so those cards do not show.
  The lines and the bubbles are not affected.
- The watchers that make her climb a window or sit on one do nothing in the `extension` mode: the extension does the physics.
- The settings catalog and `settings-manifest.json` still name the keys of the plugins that are gone (`natsume-ask`,
  `natsume-chat`, `natsume-roam`). `settings_inventory_spec.lua` leaves these keys out of the comparison.
- `env.sh`, `update.sh`, and `download-model.sh` are not copied. So the repair button of the local voice environment
  says that it cannot find the script, and the update button of the settings panel does not update anything.
- With the launcher handed to Raycast, the screens of the launcher (osu! record, today's summary, timers, alarms,
  the player, clipboard, files, and the rest) are gone, and Raycast has only some of them. See the section above.
- The shell sends the size to the extension once, when it starts. A `size`, `say`, `act`, or `show` that
  finds the extension not running is dropped and is not sent again.

## Install

`init.lua`, `core`, `plugins`, and `plugins.json` of this directory are linked into `~/.hammerspoon/`.
`design/` at the root of the repository holds the style sheet that some plugins read.

## Tests

`test/run.sh` runs every `*_spec.lua`, `*_spec.js`, and `*_spec.py` under this directory. It needs Lua 5.4, Node.js,
Python 3, and zsh. `test/run.sh listen settings` runs only the files with one of these words in the path.
The CI job `specs` runs all of them, and the tests of `tools/migration/`. CI is started by hand.

`test/known-failures.txt` names the spec files that are allowed to fail, one line for each file with the reason.
Use it only for a file that needs a Mac session or a private file outside the repository. A failure of any other
file fails the run. When a listed file passes, the run says to delete its line.

## Parts that moved to the extension

The extension can take parts of the work over from Hammerspoon, one at a time. The file
`~/Library/Application Support/natsume/moved` lists them, one item on each line. It counts only when the
extension is the body.

| Item | What the extension does then |
| --- | --- |
| `voice` | It makes and plays the sound of her lines, and moves the mouth. |
| `app-open` | It says which application Raycast opened. It works only together with `voice`. |
| `unlock`, `meal` | The morning greeting, the word for your return, and the question about your meal. The two move only together, and with `voice`. |
| `sitting` | "Stand up" and "go to bed". It works only together with `voice`. |
| `battery` | The lines of the battery and of the power. It works only together with `voice`. |
| `net` | "The network is down" and "it is back". Headphones and screens stay here. It works only together with `voice`. |
| `game`, `apps` | It sees the application in front: a game, or an application of `desktop.appModes`. Each works only together with `voice`. |
| `meeting` | It sees the meeting, hides her, and says the two lines. It works only together with `voice`. |
| `volume`, `screen` | The gesture at a change of the volume or of the appearance. The brightness stays here. Each works only together with `voice`. |
| `focus` | It reads the focus file and hides her for do-not-disturb. It works only together with `voice`. |
| `music` | She moves to the song that plays. The title on hover and in the chat stays here. It works only together with `voice`. |
| `shell` | It reads `cmd.log` of `zsh-hook.zsh` and says that a command ended or failed. It works only together with `voice`. |
| `claude` | It reads `claude.log` of `claude-hook.sh` and says that Claude Code waits or is done. It works only together with `voice`. |
| `files` | The lines of downloads, new maps of osu!, and screenshots, and reading the words of a screenshot. It works only together with `voice`. |
| `osu` | She keeps you company in osu!: a nod during a play, a joy or a kind word after it. It works only together with `voice`. |
| `osuday` | The summary after osu!, the word about the wrist, and the history of the plays. The chat line and the screen of the launcher stay here. It works only together with `voice`. |
| `study` | The focus round, its lines, and its record. The launcher, the voice, the menu, and the card with three buttons stay here. It works only together with `voice`. |
| `tally` | It counts the time at the Mac and adds the numbers of the day to the bedtime line. The screen of the launcher stays here. It works only together with `voice`. |
| `clock` | The date and time in the menu bar, and the click that opens the Calendar. `menuclock` stops its own. It works only together with `voice`. |
| `menu` | Her head in the menu bar with the menu. Without `menu-own` the items and what a pick does stay here, so without Hammerspoon there is no menu. It works only together with `voice`. |
| `menu-own` | It builds the items of that menu and carries out a pick, so the menu stays without Hammerspoon. What only Hammerspoon can do is still shown while it runs. It works only together with `menu` and `settings`. |
| `morning` | The second line after the greeting: a late reminder, else the days together. It works only together with `unlock`, `meal`, and the permission for the reminders. |
| `keys` | The small gesture at ⌘S, ⌘Z, ⌘C, and ⌘V. It needs "Input Monitoring" for AIRI; without it this stays here. It works only together with `voice`. |
| `wechat` | It quiets her while WeChat is in front. It works only together with `voice`. |
| `window` | The windows are the body of the extension, so `watch/window.lua` stops its tap and timers. It works only together with `voice`. |
| `output` | The words for headphones and external screens (`desktop.devices`). It works only together with `voice`. |
| `touch` | It picks and says the line for a pat on her head. It works only together with `voice`. |
| `choice` | It draws the card of buttons under her bubble, for its own lines and for the cards of Hammerspoon. It works only together with `voice`. |
| `reminders`, `calendar` | The line and the card when a reminder is due and before an event. Each works only together with `voice` and `choice`, and is taken only with the permission. Reading for the launcher and the chat, and adding, stay here. |
| `typing` | It counts how many keys went down and how many delete, never which, so that "late" comes sooner when you look stuck. It needs "Input Monitoring" for AIRI; without it the count stays here. The line for a rough day stays here. It works only together with `voice` and `notice`. |
| `notice` | Late at night and still at it, and a command that fails again and again. A click on her after the line about errors puts a question into the chat of AIRI, and does not send it. It works only together with `voice`. |
| `settings` | It reads and writes `settings.json`, and has a window for the settings. Hammerspoon sends its own changes to it. It does not need `voice`. See `docs/hammerspoon-move-settings.md`. |
| `listen` | It hears the right ⌥ key and her name: voice commands, dictation, and the voiceprint. `natsume-listen` then leaves the key and the wake word to it, and takes them back when AIRI is closed or does not answer, or when a helper ended three times. The voice of the chat card stays here. It needs `voice` and `settings`, and the permissions "Microphone" and "Input Monitoring" for AIRI. See `docs/hammerspoon-move-listen.md`. |

Without the file, or without an item, Hammerspoon does that work as before. The extension reads the file
when it starts. Hammerspoon does not read it: it asks the extension over the control socket what it took
over, and goes by that answer. While the extension is not there, the last answer holds, and no line is
spoken. If the voice process of the extension fails three times in a row, the extension takes nothing, and
Hammerspoon speaks again.

To switch: update Hammerspoon to a version that has this section and reload it first. Then write the file,
restart AIRI, and reload Hammerspoon again. The order matters: an older Hammerspoon does not ask what was
taken over and goes on speaking, so each line of an opened application is then heard two times.
To go back: remove the line, restart AIRI, and reload Hammerspoon.
The sound cache in `~/Library/Caches/zhimo-natsume/tts` is used by both.

The watchers run in a process of their own in the extension. Until Hammerspoon hears what was taken over, it
holds back the items that say or do something (the extension holds its lines until that answer was read); it
keeps reading the states of `game`, `apps`, and `focus` until the answer names them. Hammerspoon
keeps sending what only it knows: the reasons to be quiet that were not taken over, the `desktop.*` settings,
today's calendar, and the chat record. The extension sends back the states that it owns (meeting,
do-not-disturb, game, quiet application), so reminders, dictation, and passphrases work as before.
Hammerspoon also writes each day that the extension says something on (`greetDay` and the like) into its own
store, so it goes on from there when you go back. See `docs/hammerspoon-move-batch2.md` for each behaviour.

For the items from `game` on, update Hammerspoon first as well: an older one does not know them and goes on
watching, so she would react two times.

For the items from `clock` on, the same holds. See `docs/hammerspoon-move-menu.md` for each behaviour and for
the permission.
