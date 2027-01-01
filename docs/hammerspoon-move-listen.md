# Batch 6: she listens to you (PRO-1331)

This is the plan and the checklist for `hammerspoon/plugins/natsume-listen/`: the name call, holding the
right ⌥ key, voice commands, dictation, the voiceprint, and the voice of the chat card. Parts 2 to 6 are in
`extension/listen/`; part 7 connects them (`listen/host.ts`, `main/listen.ts`). Its Swift and its Lua are not
run on a Mac yet. File names without a directory are in `natsume-listen/`. The
`file:line` numbers are those of commit `4a35a2e`.

- `[ ]` To do. The pull request that does it ticks the item and names the test case. An item can say that
  part 2 has its logic: it stays open until a later part connects it.
- `[x]` The behaviour is in the code, with its test. It runs when part 7 connects the whole.
- **(Mac)** Also check it on a real machine. Nothing marked so is verified.
- **Changed** The extension does it differently from Hammerspoon, on purpose.
- **Not ported** No port is planned. The reason is given.

## Changed afterwards (PRO-1591)

The "needs the launcher" answers below are history. Play, pause, next, and previous now go to MediaRemote
(`extension/listen/media-control.js`, no permission). Search, quit an application, the weather, "on top", and quit her
are answered with `这个我做不了。` without a model. DeepSeek has no `web_search` and `quit_app`, and its
`open_app` opens the application. Tests: `media.test.ts`, `no-launcher.test.ts`, `hear.test.ts`.

## In short

- One new item in `moved`: `listen`. It needs `voice`. All that opens the microphone moves together.
- The Python programs and `micrec` become one Swift helper on the sherpa-onnx library, plus a helper for
  whisper.cpp. No Python and no voice repository are necessary. The first pull request measures both before
  the others build on them.
- AIRI's own recognition is not used.
- What needs the launcher or the chat card is not ported, because neither is there to use it.

## Answers to the review

| | Question | Answer |
| --- | --- | --- |
| Q1 | Is the launcher handed to Raycast (`launcher-owner` = `raycast`) on the real machine? | Yes. The command screen, "say yes" (`confirm.lua`), and the other things that need the launcher are not ported. |
| Q2 | Are `chatvoice.lua`, `chatfix.lua`, and `chatterms.lua` necessary? | No. The voice of the chat card is not ported. |
| Q3 | What about the Lua cases for behaviour that is not ported? | Each is listed with its reason. The Lua spec stays in the repository while its Lua file stays. |
| Q4 | Are recognized words written to the logs? | No. |

## What leaves the machine, and what is logged

| Today | To where | In the extension |
| --- | --- | --- |
| The sentence, for a command that no local rule knows (`deepseek.lua:75-90`) | DeepSeek | Kept. The setting `listen.deepseek` turns it off. |
| The names of the reminder lists and the date and time, in the same request (`deepseek.lua:50-57`) | DeepSeek | Kept. |
| Up to 200 names of applications, in the same request (`deepseek.lua:76-82`) | DeepSeek | **Changed** Not sent. The list is empty without the launcher, so nothing goes out today, and `CLAUDE.md` forbids it. The extension builds no such list for a model. |
| The audio of a segment, only with `listen.asr` = `soniox` (`asr.lua:708-745`) | Soniox | Kept. |
| Terms with that audio: application names, and the wake words for the name call (`asr.lua:645-655,696-706`) | Soniox | The wake words are kept. Application names are not sent. |
| Terms from the chat, the words of the chat fix (`asr.lua:660-690`, `chatfix.lua:96`) | Soniox, DeepSeek | **Not ported** (Q2). |
| A hint with 12 application names (`asr.lua:755-771`) | Whisper on this machine | No names. The hint keeps her name. |

Logs today keep the recognized words: `听到「…」` (`hear.lua:107`), `识别 …：…` (`keys.lua:102`), `heard=` and
`said=` (`wakecmd.lua:113,133,231,280,290`, `confirm.lua:108`).

- [x] **Changed** The extension logs the route, the engine, the time, and the number of characters. Never
  the words, a title, or the arguments that DeepSeek returns (`hear.lua:130,138` log them today).
  Part 2 has the logic for what it logs: `hear.test.ts` "never writes the words to the log". Parts 3 and 6:
  `wake-call.test.ts` "has no wake word, no words that were heard, and no name of a device".

The voice bank keeps the words in the field `text` of its `index.json`. That is data for tests of
recognition, not a log. It stays, and it stays on the machine. Recordings and the voiceprint never leave
the machine, except the audio to Soniox when you chose Soniox.

## Who owns what

| Item | The extension does | Hammerspoon keeps |
| --- | --- | --- |
| `listen` | The right ⌥ key, the microphone, the name call, recognition, the rules, DeepSeek, dictation, the voiceprint, the voice bank, the tip and the preview. | `vocab.lua`, for what in Hammerspoon still reads the vocabulary. What the weather and the study focus do when the extension asks. |

Only one program may open the microphone: the echo cancellation of `micrec` stops other recorders. So the
item is not split.

- [x] The extension reports `listen` only when it can do all of it: the helpers are built, the models are on
  disk, and the microphone and Input Monitoring are permitted. Otherwise Hammerspoon goes on as before.
  **Changed** It also needs `voice` and `settings` in `moved`, and the Whisper model.
  Test: `main/listen.test.ts` "says so only when the process can do all of it and her voice and the settings
  are taken"; `host.test.ts` "is not ready without Input Monitoring".
- [x] With `listen` in the file, Hammerspoon starts no key tap and no recorder until the extension answered.
  If no answer comes, or the extension ends, or a helper fails three times, Hammerspoon takes it back.
  **Changed** The key tap runs and lets every key pass while the extension listens. Hammerspoon waits at its
  start only when the extension listened at the last answer. Each answer renews a lease of 12 s.
  Test: `natsume/listen_owner_spec.lua` "AIRI 没开…", "探测通但不回话…", "小程序连退三次…";
  `natsume-listen/listen_owner_spec.lua` "起来时记着是扩展在听…", "续约的只留最后一个计时器…". **(Mac)**
- [x] Hammerspoon still needs to know when you talk. A small `listen` service in `natsume-listen`, fed by
  events on the control socket, answers these: `busy` (the voice gate, `natsume/thin-shell.lua:755-759`;
  `natsume-desktop/init.lua:183`, `remote.lua:58`), `micHeld` and `busy` for the meeting watcher
  (`natsume-desktop/watch/meeting.lua:33-46`), and `turnNow`, `cmdNow`, `cfNow`.
  **Changed** `cmdNow` and `cfNow` are nil while the extension listens, and `turnNow` is not fed: only the old
  body reads them.
  Test: `natsume-listen/listen_owner_spec.lua` "忙不忙、麦克风占没占，照扩展说的".
- [x] While `listen` is taken, `voiceprintEnroll` refuses: the voiceprint is recorded on the voice page of
  AIRI. **Changed** `mic` and the microphone button of the chat card stay: the voice of the chat card is not
  moved. Right ⌥ in the chat card goes to the extension.
  Test: `natsume-listen/listen_owner_spec.lua` "录声纹到扩展那边录".
- [x] AIRI's own hearing, wake words, and push to talk must be off: each would be a second user of the
  microphone, and a second wake. No way for a plugin to read these settings is known, so the voice page says
  so. **(Mac)** whether they are off at the start, and what the echo cancellation does when they are on.
- [x] In the extension, its own "is listening" joins the voice gate in `extension/main/speech.ts`, and its
  own microphone use counts as `micSelf`. **(Mac)**
- [x] Commands that another part runs go over the control socket to Hammerspoon until that part moves:
  `weather`, `study:N`, `studyStop`, and the reload of Hammerspoon (`rules.lua:346-354`).
  **Changed** Without Hammerspoon, the main layer does hide, show, mute, unmute, and open the settings. Each
  other command goes to `runNatsumeCommand`, the entry that her menu uses: bigger and smaller, 少说点 and
  正常点, 一直在听, and 专注. For a command that it cannot do either, she says 这个我做不了。 in Japanese: to
  the front, to the desktop, 退出夏目, the weather, the reload, and a focus round while the watcher `study`
  does not run here.
  Test: `main/listen.test.ts` "goes to the sender, and is done here when there is none";
  `main/main-layer.test.ts` "does a spoken command as a pick of her menu does, and says so when it cannot";
  `natsume/listen_owner_spec.lua` "listen、turn、command、reload 各走各的".
- [x] Without Hammerspoon, what the extension records itself still reaches the watch process: her lines wait
  while you are recorded, and her own microphone is no meeting.
  Test: `main/main-layer.test.ts` "does not take her own recording for a meeting", "keeps her own lines until
  you are recorded no more".
- [x] `natsume.command` `wake:on` and `wake:off` from the menu (`listen.lua:309`) become one message.
  **Changed** Hammerspoon writes the setting `listen.wake`, as before, and the extension takes the setting.

Reminders and calendar entries by voice (`hear.lua:78-96`, the skill `add_event`) use the extension part of
batch 4. Batch 7 merges before this batch, so at the switch its settings window in AIRI serves the voice
page. This batch adds the handlers that the page calls: permissions, model downloads, voiceprint, and
status.

## Checklist

### The right ⌥ key (`keys.lua`, `listen.lua`)

- [x] Holding right ⌥ (key code 61) alone records. The recording starts at the press, with 0.3 s from
  before it. After 0.3 s of holding, she stops talking and listens. `keys.lua:171-206`, `listen.lua:44-103`
  **(Mac)**
  Part 5 has it: `talk-key.test.ts` "records at the press with 0.3 s before it, and listens after 0.3 s of holding". The key
  comes from `natsume-keys` after `talk on`: `key-line.test.ts`.
- [x] **Changed** At 0.3 s she takes the listening pose and the tip shows, also when the microphone is not
  ready. Today the pose waits for the first audio (`keys.lua:114-119`). The tip says
  `稍等，麦克风在起来…` until audio arrives, then `在听…松开就好`. A cold start must feel like a warm one.
  **(Mac)** measure both.
  Part 5 has it: `talk-key.test.ts` "takes the pose at 0.3 s and says that the microphone is starting, until it writes".
- [x] Release: 0.25 s more, then recognize. `在想…` shows only if no live words are there.
  `keys.lua:76,156-169`
  Test: `talk-key.test.ts` "records 0.25 s more after the release, then recognizes, and the command goes on", "keeps the
  live words on the tip instead of 在想".
- [x] A tap, then a hold within 0.4 s, is dictation. A release while the microphone starts is not a tap.
  `keys.lua:184-185,210-213`
  Test: `talk-key.test.ts` "takes a hold within 0.4 s of a tap as dictation, and remembers the field at the press", "does
  not count a release while the microphone starts, after 0.3 s, as a tap".
- [x] Another modifier or any key while you hold throws the recording away. `keys.lua:215-216,222`
  Test: `talk-key.test.ts` "throws the recording away at another key or modifier, and then it was no tap".
- [x] A hold of 60 s ends it. `keys.lua:200-205`
  Test: `talk-key.test.ts` "ends a hold of 60 s as a release does", "gives up after 60 s when the microphone never wrote".
- [x] A new press cancels a waiting preview, "say yes", and the name call. `keys.lua:178-181`
  Part 5 has the preview: `talk-key.test.ts` "ends the name call and a waiting preview at a new press". "Say yes" is not
  ported. Part 6 has the name call, for `stopOthers` (part 7 connects it): `wake-call.test.ts` "stops for a
  recording of the key, and ignores a hit while the key is held".
- [x] A recording that stops while you hold: `录音断了，再按一次`. `keys.lua:131-137`
  Test: `talk-key.test.ts` "says that a recording stopped while you held the key".
- [x] A segment that ends after a newer press does nothing: no text, no action, no microphone. `keys.lua:74`,
  `hear.lua:50,126`
  Test: `talk-key.test.ts` "does nothing with a result that comes after a newer press", "leaves the tip of the newer press
  when an older recording closes late".
- [x] No speech. **Changed** The permission hint shows only when the permission is denied or the recording is
  all zeros. Today a peak under 0.001 is enough (`keys.lua:93-98`). The other case stays
  `没听到，再说一次`, and she says `太短了，没听到。`
  Test: `talk-key.test.ts` "says that nothing was heard, also for a quiet recording", "names the permission only when it
  is refused or the recording is all zeros".
- [x] The permission hint names AIRI, not Hammerspoon, and the pane of System Settings. **(Mac)**
  Part 5 has it: the tip `麦克风没有声音：隐私与安全性 → 麦克风 → AIRI`, and `permissions.test.ts` "says where to turn
  on what is not given".
- [x] Failures keep their words: `这次没能用本机识别。`, `没听成，再试一次。`, `……再说一遍。`
  `keys.lua:83-100`
  Test: `talk-key.test.ts` "keeps the words of the other failures".
- [x] A transcription that times out does not block: you can hold again at once, and the late result is
  dropped.
  Test: `talk-key.test.ts` "does not wait for a transcription: you can hold again at once, and the late result is dropped".
- [x] Dictation: remember the focused input field at the press. Paste with ⌘V only if the focus is still
  there, through the clipboard, and restore the clipboard 0.8 s later. Show `打进去了`.
  `keys.lua:19-70` **(Mac)**
  Part 5 has it: `dictation.test.ts`; `natsume-tip` reads the field and sends ⌘V.
- [x] Dictation with no field, or with a changed focus: the panel "听写待插入" with 复制 and 取消, 30 s, or
  1.6 s after a copy. `keys.lua:44-52`, `tip.lua:309-431`
  Part 5 has it: `pending.test.ts`, `dictation.test.ts`; `natsume-tip` draws the panel.

### The sentence (`rules.lua`)

The order of `rules.lua:319-429` is kept: a leading wake word is removed, then the first match wins.

- [x] A shortcut of the vocabulary, by text or by sound (`listen.shortcutFuzz`): open a URL or a file, run
  an Apple Shortcut (`这个快捷指令没跑起来。` on failure), or a command of hers. Then its reply or `好了。`
  `rules.lua:149-169,329-331`
  Part 2 has the logic: `rules.test.ts` "takes a shortcut before "open"", "finds a shortcut by sound".
- [x] A shortcut of the kind `launcher`: `启动器关着，这个我做不了，请用 Raycast。` `rules.lua:162-165`
  Part 2 has the logic: `no-launcher.test.ts` "a shortcut that opens the launcher".
- [x] Study focus, with Chinese or Arabic numbers. `rules.lua:122-146,332-335`
  Test: `rules.test.ts` "focuses for half an hour or a number of minutes, and stops".
- [x] Media words: the same "needs the launcher" answer. `rules.lua:243-285`
  Part 2 has the logic: `rules.test.ts` the cases of "play, pause, and the next song"; `no-launcher.test.ts` "play, pause, and next".
- [x] A negation with a mute word mutes her. `rules.lua:339-345`
  Test: `rules.test.ts` "mutes on a negation of making a sound", "takes no other command from a negation".
- [x] Reload Hammerspoon. `rules.lua:346-354`
  Part 2 has the logic: `rules.test.ts` "reloads Hammerspoon; a long sentence needs her name or "Hammerspoon"".
- [x] Commands of her body (bigger, smaller, mute, hide, show, and so on). "Show" needs the whole sentence,
  or a short one with her name. `rules.lua:355-368`
  Test: `rules.test.ts` "takes a short command of her body", "shows her for the whole sentence, or a short one with her name", "does not show her for a monitor, a return, or a long sentence".
- [x] "What is left to do today": the list on a card, and how many she says. The list is today on the card of
  the `ask` plugin, which is not in the repository, so only the sentence remains. `rules.lua:177-215,370`
  Part 2 has the logic: `rules.test.ts` "shows it without a preview", "reads the paper only when the reminders came".
- [x] Weather words. `rules.lua:219-230,371-375`
  Test: `rules.test.ts` "asks for the weather of today or tomorrow", "is not a weather question when it searches or opens something".
- [x] "Search": the "needs the launcher" answer. `rules.lua:396-409`
  Part 2 has the logic: `rules.test.ts` the cases of "search".
- [x] "Open X": the vocabulary turns a spoken name into the application name, and macOS opens it. `好了。`, or
  `没找到这个应用。` with the name in the tip only. `rules.lua:411-418` **(Mac)**
  Part 2 has the logic: `rules.test.ts` "hands the name after "open" to the system", "opens the application that another name means"; `no-launcher.test.ts` "open an application by its name through the system".
- [x] "Quit X": the "needs the launcher" answer. `rules.lua:423-427`
  Part 2 has the logic: `rules.test.ts` "says that quitting needs the launcher".
- **Not ported** The match of a spoken name against the app list, by sound, and the learning of a new alias
  (`rules.lua:52-96,419-422`, `listen.lua:292-307`). They need the app list of the launcher.

### After recognition (`hear.lua`, `deepseek.lua`, `turn.lua`)

- [x] A "do" result shows the preview for `listen.preview` (1 s) and then runs. Esc cancels (`取消了`),
  Return runs at once. A skill that asks for a confirmation waits for Return. `hear.lua:40-56`,
  `keys.lua:230-235`
  Part 2 has the logic: `hear.test.ts` "show a preview, then run, and she says what the skill gave", "wait for Return when they ask for it, and Esc drops them".
  Part 5 has the card and the keys: `tip.test.ts`, `tip-helper.test.ts`, `tip-native.test.ts`.
- [x] A "now" result runs without a preview. `hear.lua:109`
  Part 2 has the logic: `rules.test.ts` "shows it without a preview".
- [x] A sentence that no rule knows shows in the tip for 2.5 s and goes to DeepSeek (4 s, model and key as
  today). `hear.lua:118-147`
  Part 2 has the logic: `deepseek.test.ts` "puts the key in the header only and returns the whole reply", "times out, and a late answer counts for nothing".
- [x] The request has the same tools as today, and `tool_choice` stays `required`: `open_app`,
  `media_control`, `web_search`, `quit_app`, `chat`, `add_reminder`, `list_reminders`, `cannot_do`
  (`deepseek.lua:26-48`), and one tool for each skill (`deepseek.lua:59-72`). Without the launcher the only
  skill is `add_event` of the reminders plugin (`natsume-reminders/reminders.lua:347-350`).
  Test: `lua-contract.test.ts` "asks DeepSeek with the words of deepseek.lua"; `deepseek.test.ts` "has the sentence, the time, and the names of the reminder lists, and no application"; `hear.test.ts` "are tools beside the fixed ones".
- [x] `media_control`: the preview, then the "needs the launcher" answer. `hear.lua:142`, `rules.lua:270-285`
  Part 2 has the logic: `hear.test.ts` "previews a media command and then says that it needs the launcher".
- [x] `open_app`, `web_search`, `quit_app`, `chat`, `cannot_do`, no answer in time, or DeepSeek turned
  off: `启动器关着，这句我没法照做。` with the tip
  `启动器关着：这句要在 Raycast 里做`. `hear.lua:17-23`
  Part 2 has the logic: `hear.test.ts` "says that it cannot do what needs the launcher or the chat card".
- [x] A new reminder: preview, then `记下了。`; a tip when the named list is missing. `hear.lua:78-96`
  Part 2 has the logic: `hear.test.ts` "adds a reminder after the preview".
- [x] A turn goes idle → listen → think → process, speak, or confirm → idle, and drives her poses. A turn
  that stays open for 60 s is cancelled, except while it waits for your confirmation.
  `turn.lua:5-32`
  Test: the seven cases of `turn.test.ts`.

### The name call (`wake.lua`, `wakecmd.lua`, `wakeroute.lua`)

- [x] With `listen.wake` on, the keyword model listens on the machine for the wake words of the vocabulary.
  `wake.lua:122-153`
  Test: `wake.test.ts` "starts the recorder with the words, the sensitivity, and the frames", "starts again for other words and other settings, and only then", "does not count with a file that is missing, cut, or changed at the same length".
  **(Mac)** hits and false hits with a real voice. Without that result the switch does not happen.
- [x] A hit is ignored while she talks (and 0.6 s after), while you record, and for the reasons below.
  `wake.lua:164-177`
  Test: `wake.test.ts` "ignores a hit while it is held, ends its file, and deletes it", "ignores a hit while she speaks, and while somebody records".
- [x] It stops listening while the screen is locked or asleep, in a meeting (and 3 s after), and while a
  meeting application runs. The extension takes the meeting state from its watch process.
  `wake.lua:112-119,205-227` **(Mac)**
  Part 3 has the logic: `wake.test.ts` "stops the process in a meeting, and starts it 3 s after", "stops while the screen is locked and while a meeting application runs". Part 7 gives it the facts: the
  meeting and the lock from the main layer, and "a meeting application runs" from `sense.swift --meeting-app`,
  which does not look at the microphone. `host.test.ts` "stay closed to the microphone while a meeting
  application runs".
  As before, do-not-disturb does not stop it.
- [x] With a voiceprint of this microphone, another voice does not wake her. `wake.lua:127-136,197`
  The recorder judges; the rules give it the model, the profile, and the threshold.
  Test: `wake.test.ts` "gives the voiceprint to the recorder only with both files, and says once why not". **(Mac)** the scores.
- [x] On a hit: the sound volume goes down to `listen.wakeDuck`, she stops talking, the tip shows `在听…`
  with live words. `wakecmd.lua:43-57,342-365`
  Part 6 has the logic: `wake-call.test.ts` the cases of "the volume while you speak after the name" and
  "takes "夏目，打开 Safari" in one breath: the words show, a preview, then it opens".
  Part 7 reads and sets the system volume with `osascript` (`listen/process.ts`). **Changed** It does not know
  which output device it is: the old volume comes back only while the volume is still near the one that was set.
  `listen.wakeDuck` is 1 (off) by default.
- [ ] 1 s of quiet ends the sentence; at most 20 s; 4 s with no words means one try on the whole recording.
  `wakecmd.lua:317-339,377-386`
  Test: `wake-call.test.ts` "takes the sentence after a pause behind the name, when it comes before 1.5 s", "ends a sentence after wakeHear seconds", "closes quietly after 4 s without a word", "goes on when the file never ends, one second after", "recognizes the whole recording after 4 s without a word, and finds the name by its sound". The recognizer in them is a fake: part 4 makes the real one.
- [ ] The sentence must start with a wake word (by sound too). If not, she stays silent. Then the rest goes
  the same way as a sentence of the key. `wakeroute.lua:55-123`, `wakecmd.lua:242-293`
  Test: `wake-call.test.ts` "does nothing and says nothing for a sentence that does not start with a wake word", "takes a name that a local engine wrote by its sound", and the cases of "a local Whisper".
- [ ] Only the name, and nothing for 1.5 s: she says `启动器关着，叫了名字请把话接着说完。`
  `wakecmd.lua:208-215,226-237`
  Test: `wake-call.test.ts` "says after 1.5 s of the name alone that the launcher is off, and closes the file", "says the line when the whole recording has the name alone (#273)".
- [ ] A recording that fails or has no speech ends the turn; a tip `没听清，再说一次` for a failed one.
  `wakecmd.lua:263-274`
  Test: `wake-call.test.ts` "tells of a recognition that failed, and says nothing of silence".
- [x] The state text (在听, 暂停：…, 停了：…, 出错了：…, and so on) goes to the voice page.
  `wake.lua:86-103`
  Part 3 has the logic: `statusText()` of `wake.ts`, checked in `wake.test.ts`. The voice page shows it in the row 现在谁在听.
#### The command screen: **Not ported** (Q1)

The screen is a screen of the launcher, and the short answer comes only after it opened. So is
`listen.wakeHide`. With the launcher, this is what happens today:

- Start: only the name, and nothing for 1.5 s. The screen lists her commands and your shortcuts.
  `wakecmd.lua:226-237`, `wakeroute.lua:142-150`, `listen.lua:203-217`
- She says `嗯？` (`listen.wakeReply`) and listens when it ends, after 4 s at most. Her own words that the
  microphone hears in the next 1.5 s are dropped. `wakecmd.lua:97-102,191-206`
- 执行, 取消, or 第 N 个 (1 to 9) act on the list. A command of hers or a matching application runs at once.
  Other words filter the list. A filter with no row is handled as a sentence of the key.
  `wakeroute.lua:128-138,167-173`, `wakecmd.lua:89-141`
- It stops after 8 s of quiet (4 s more while words are still arriving), or after 120 s.
  `wakecmd.lua:124,149,235`

### Voice "yes" and the chat card

#### "Say yes" (`confirm.lua`): **Not ported** (Q1)

Its settings `listen.confirm*` stay in the file, unused. Today:

- Start: the launcher was closed, and an uncertain command filled and showed it. `listen.confirmVoice` is on,
  and neither right ⌥ nor the name call is in use. `hear.lua:24-28`, `confirm.lua:179-188`
- It waits for her line to end (1 s for it to start, 8 s at most), then opens the microphone.
  `confirm.lua:150-177`
- The words of the vocabulary for yes, no, and "sure" (for what cannot be undone), with fillers and
  repeats. Yes presses Return, no closes. A refused yes keeps listening. What she says does not count.
  `confirm.lua:33-61,97-121,190-197`
- It stops after 8 s of quiet, after 30 s, when the microphone is not ready in 10 s, and at a key other than
  up or down, at right ⌥, at the name call, or when the launcher closes. `confirm.lua:90-95,146-147,162`,
  `keys.lua:225-228`
- The recording goes to the voice bank with its words. `confirm.lua:78`

#### The chat card (`chatvoice.lua`, `chatfix.lua`, `chatterms.lua`): **Not ported** (Q2)

Today, with a `chat` plugin:

- Start: the button of the card, or right ⌥ while the card has the focus. Hold 0.4 s; a shorter press shows
  `按住说话`. The microphone has 5 s to start. `chatvoice.lua:24,142-190,236-265`
- At most 60 s. Release records 0.25 s more. Transcription has 20 s. A press during it shows that the last
  piece is still in work. `chatvoice.lua:111,146,180-206`
- The errors are named one by one, each with what to do. `chatvoice.lua:39-55`
- Esc, 取消, 重录, closing the card, or a shortcut throws it away. `chatvoice.lua:208-220`
- The words go into the input field and are not sent. The recording goes to the voice bank; the log has the
  number of characters only. `chatvoice.lua:114-134`
- With `listen.chatFix` on, the words and the last turns go to DeepSeek, which marks words that may be
  wrong. `chatfix.lua:96-111`
- Soniox gets names, words of the vocabulary, and words of the chat. `asr.lua:660-690`,
  `chatterms.lua:251-284`
- A sentence of the key that no rule knows goes to the open card. `hear.lua:98-104,111-117`

### The vocabulary (`vocab.lua`)

- [x] Read the same files with the same Chinese keys: the preference file or the seed
  `voice-vocabulary.json`, plus `private-vocab.json` on top, and `command-phrases.json` from the code.
  `vocab.lua:103-186`
  Part 2 has the logic: `vocabulary.test.ts` the cases of "the private vocabulary". Hammerspoon says the paths
  (`listen-files`): `main/listen.test.ts` "keeps the places of the vocabulary, and takes no other file".
- [x] Read again when a file changes. `vocab.lua:448-473`
  Part 2 has the logic: `vocabulary.test.ts` "keeps everything when a write fails, and tells of a change once". The listen process watches both files.
- [x] A file that cannot be read keeps the last good one and says so. `vocab.lua:164-186`
  Test: `vocabulary.test.ts` "keeps the last good one when the file is broken".
- [x] Writes keep the format and replace the file in one step. `vocab.lua:187-261`
  Test: `vocabulary.test.ts` "writes only applications with another name, by name, so that two machines write the same", "replaces a file on disk and leaves no temporary file".
- [x] A change of the wake words restarts the keyword model.
  Part 3 has the logic: `wake.test.ts` "starts again for other words and other settings, and only then".

### Tip and preview (`tip.lua`)

- [x] A one-line tip beside the pointer: listen, think, heard, done, note; at most 400 wide; a blinking
  square unless "reduce motion" is on. `tip.lua:44-90`
  Part 5 has it: `tip.test.ts`; `natsume-tip` draws it.
- [x] The preview card: 听到, 要做, a countdown bar, the source. `tip.lua:99-160`
  Part 5 has it: `natsume-tip`.
- [x] Live words, with the newest always visible. `tip.lua:163-205`
  Part 5 has it: `tip.test.ts` "takes live words in the place of 在听 and 在想 only"; `natsume-tip` cuts the front.
- [x] The panel "听写待插入". `tip.lua:216-431`
  Part 5 has it: `pending.test.ts`; `natsume-tip` draws it.
- [x] The windows never take the focus: native panels of the helper, not Electron windows. No timer runs
  while nothing shows. **(Mac)**
  Part 5 has it: `tip-native.test.ts` "are above other windows, on every desktop and full screen, and take no focus".

### The microphone (`mic.lua`, `micrec.swift`)

The recorder is `natsume-speech` (`docs/speech-helpers.md`); `mic.ts` keeps it. The cases that need the real
recorder are in `recorder-native.test.ts`. They are skipped unless `NATSUME_SPEECH_BIN` names a built one.
`talk-mic.ts` is the microphone that the right ⌥ key of part 5 asks for (`talk-ports.ts`):
`talk-mic.test.ts` "is a segment: it starts when the recorder writes, and close gives the loudest sample", "is
lost when the recorder ends by itself", "tells nothing more after a cancel".

- [x] One program holds the microphone, with echo cancellation and a 2 s buffer. The setting `listen.aec`
  turns cancellation off.
  Test: `mic.test.ts` "opens a segment: the process starts with --wake off and gets rec with pre-roll and limit"; `wake.test.ts` "records without it when listen.aec is off, and does not touch her voice"; `recorder-native.test.ts` "writes the pre-roll and then every block, and ends on recend". **(Mac)** both ways of recording.
- [x] One recording at a time. Keys, dictation, and voiceprint come before the name call. `mic.lua:43,339-370`
  Test: `mic.test.ts` "gives the microphone by priority", "calls beforeOpen for the priority of the name call and above".
- [x] With the name call off, the microphone closes 60 s after a recording. `mic.lua:23`
  Test: `mic.test.ts` "keeps the process 60 s after a recording when the name call is off".
- [x] Before the recorder opens or closes, she is asked to be quiet, because macOS sets the speakers up
  again. `mic.lua:28,63,275-305`
  Part 3 has the logic: `wake.test.ts` the cases of "the start and the stop of the echo cancellation". The
  listen process sends `listen.quiet` to the main layer, which holds her voice.
- [x] A segment that does not end 30 s after its limit counts as failed. `mic.lua:32-33,169-198`
  **Changed** One timer for each segment, not a look every 5 s.
  Test: `mic.test.ts` "stops a process that never ends a segment, after the limit and 30 s more", "times out only a preempted segment and keeps the process".
- [x] A recorder that cannot start is tried again after 5, 15, then 60 s. Three exits stop it.
  `mic.lua:36,225-255`
  **Changed** After three exits, or without the permission, it stays off until the listen process starts
  again, and tells its owner, so that part 7 can hand `listen` back.
  Test: `mic.test.ts` "tries a start again after 5, 15, 60, and 60 s while the name call is on", "stays off after three exits in a row and says so once", "gives up at once without the permission of the microphone".
- [x] All zeros in the first 3 s means that the permission is missing. `mic.lua:137`
  Test: `wake.test.ts` "says that the permission is missing after 3 s of silence, until there is sound". **(Mac)**
- [x] A changed default microphone restarts it. **Changed** The recorder reports the notice of CoreAudio; there
  is no look every 5 s (`mic.lua:383-389`). No timer runs while idle. The log has no device name.
  Test: `mic.test.ts` "starts the process again when the default microphone changes". **(Mac)**
- **Changed** No `ffmpeg` fallback: the helper records with and without cancellation itself.
- **Changed** The peak of a segment takes every sample, not every other one (`kws.py`), and a hit has no
  score.

### Recognition (`asr.lua`)

- [x] `listen.asr` = `whisper`: Whisper, then SenseVoice if it fails. `soniox`: Soniox, then this machine.
  A recording with a peak under 0.001 is not recognized. `asr.lua:840-893` `asr/recognizer.test.ts` "falls
  back to this machine only after a Whisper error", "falls back to this machine with the same recording when
  the whole recognition online fails", "stops a silent recording by the peak of the recorder".
- [x] Live words while you hold (`listen.live`, `listen.liveTip`): SenseVoice locally, or Soniox. At the end,
  one pass over the whole recording. `asr.lua:894-1060`, `local_live.py`
  Part 4 has the recognition: `asr/recognizer.test.ts` "is dropped at the release, and the whole recording
  is recognized"; `asr/local-live.test.ts`. The tip that shows the words is part 5.
  **Changed** The sentences are cut in the extension, and each goes to the same helper as a whole recording.
- [ ] A made-up sentence (known phrases, repeats, compression ratio) is dropped; a command is tried once more
  without the hint, a dictation is not. `asr_server.py:49-137`, `asr.lua:773-813`
  Part 4 asks for the retry for commands only (`asr/recognizer.test.ts` "the retry without the hint"). The
  phrases, repeats, and compression ratio are in `native/Whisper.swift`, which has no test. **(Mac)**
- [x] A missing Soniox key means local recognition. A new key is read for the next segment.
  `asr.lua:611-632` `asr/recognizer.test.ts` "keeps the kind of a segment while its key is read", "#299 reads
  a new Soniox key for the next segment".
- [x] Switching to local only cancels a request to Soniox that is on the way. `asr.lua:22-29`
  `asr/recognizer.test.ts` "opens Soniox only when it is chosen, and stops an open stream at the switch to
  local".
- [x] A missing model is downloaded only when you press the button; the size and the SHA-256 are checked;
  a broken download continues. `repair_model.py`, `asr.lua:399-425`
  Part 4 has the logic: `asr/models.test.ts` "the download of a model". The button is on the voice page. After a
  download of Whisper, and from the settings page, it is loaded once (`prime`): the first start compiles
  the Metal shaders.
- **Changed** The checks of the Python environment and its repair button (`asr.lua:135-610`) become checks
  of the helpers and the models.

### Voiceprint (`vpenroll.lua`, `voiceprint.py`)

**Changed** The recorder gives one embedding for each file (`--voice-embed`); the mean and the judgement are
in `voiceprint.ts`. The paths and the format of `声纹.json` are the same, with the same device names. A
missing Python package cannot happen. The buttons are on the voice page.

- [x] Five sentences, 4.5 s each, 2 s to get ready. `vpenroll.lua:22,144-170`
  Test: `voiceprint.test.ts` "holds the name call, records five sentences, and puts the new one in place of the old". **(Mac)**
- [x] Accept only with 4 usable sentences or more and a lowest score of 0.6; otherwise keep the old one.
  One per microphone. A changed microphone during the recording stops it. `vpenroll.lua:104-143`
  Test: `voiceprint.test.ts` "keeps the old one when a sentence is not like the others", "needs four sentences with a voice", "stops when the microphone changes in the middle". **(Mac)** that the helper gives the vectors of `voiceprint.py`.
- [x] Forget the one of a microphone; download the model when you press the button.
  `vpenroll.lua:193-238`
  Test: `voiceprint.test.ts` "deletes one and keeps the others; without any there is no file", "takes its place when the size and the SHA-256 are right", "is thrown away with another size or other bytes".

### Voice bank (`voicebank.lua`)

- [x] After recognition, a recording moves to the bank with its words, or is deleted when the bank is off.
  At most 300 recordings and 100 MB; the longest unused go first; files named `真声-` stay.
  `voicebank.lua:12-159,194-221`
  Part 4 has the logic: `asr/voicebank.test.ts`. The parts that record call it.
- [x] A damaged index stops collection and says why once. Nothing is overwritten. `voicebank.lua:20-81`
  `asr/voicebank.test.ts` "says a bad record once, collects again after the repair, and says it again",
  "does not overwrite an index that cannot be decoded, and removes no sample".

## The programs

### What runs today

| Program | What it does | Model, size on disk | Licence of the model |
| --- | --- | --- | --- |
| `micrec.swift` | Records with echo cancellation. | none | |
| `kws.py` | Holds the recorder, writes segments, hears the wake words, checks the voiceprint. | Zipformer keyword model (archive 33 MB); CAM++ speaker model (28 MB) | Apache-2.0 as tagged by the mirror that AIRI uses; CAM++: Apache-2.0 (3D-Speaker). The licence of the original keyword release is not confirmed. |
| `local_live.py` | Cuts speech into pieces and recognizes them while you speak. | SenseVoice int8 (239 MB) | FunASR Model Open Source License 1.1: use and redistribution are permitted with attribution and the model name. |
| `asr_server.py` | Keeps Whisper loaded, answers on `127.0.0.1`. | `whisper-large-v3-turbo` for MLX (1.61 GB) | OpenAI Whisper: MIT. The MLX conversion states none. |
| `voiceprint.py` | Makes and compares voiceprints. | CAM++, as above | |
| `soniox_ws.py` | Sends one recording or a stream to Soniox. | none | |
| `repair_model.py` | Downloads and checks the sherpa-onnx models of `voice-models.json`. | | |

No model goes into this public repository. Each is downloaded when you ask, with a fixed SHA-256.

Memory is **not measured**: the build server has no Mac. Part 1 measures it. The weights on disk show the
order of size. A loaded model is expected to take about that much or more.

| Choice | Weights that are loaded |
| --- | --- |
| Keyword model and voiceprint | about 5 MB and 28 MB |
| SenseVoice int8 | 239 MB |
| Whisper on whisper.cpp | 0.57 GB (`q5_0`), 0.87 GB (`q8_0`), or 1.62 GB |
| Whisper on MLX (keep Python) | 1.61 GB, plus Python and its libraries |

### The choice for each

| Program | Recommendation | For | Against |
| --- | --- | --- | --- |
| `micrec.swift`, `kws.py`, `local_live.py`, `voiceprint.py` | One Swift helper, `natsume-speech`, on the C library of sherpa-onnx (Apache-2.0; 23 MB static archive for arm64). One process for microphone, wake words, and voiceprint; a second run of it for SenseVoice, which can end. | No Python, `ffmpeg`, or voice repository. Same models, so the thresholds and `声纹.json` should stay valid. Same line protocol as `kws.py`, so the microphone logic moves one to one. | Most new code. The tokens of the wake words (`kws.py:104-166`) must be written again; the pinyin comes from `CFStringTransform`. |
| `asr_server.py` | A second helper, `natsume-whisper`, on whisper.cpp (MIT; its release has a prebuilt XCFramework, 67 MB). | No Python or PyTorch. Ending the process frees the memory. | A new model download (MIT; 0.57 GB at `q5_0`, 0.87 GB at `q8_0`, 1.62 GB full). Quality for Chinese with English must be compared. |
| `soniox_ws.py` | TypeScript in the listen process. | One program and one language less. The key stays in the request header. | |
| `repair_model.py` | TypeScript, with the pins of `voice-models.json`. | One downloader for all models. | |

Other ways, not recommended:

- **Keep Python, and let the extension install the environment.** Least new code. But it needs `uv` and a
  Python of the right processor, downloads a large stack (`mlx-whisper` needs PyTorch and runs only on Apple
  silicon), and breaks when that stack changes. It is the fallback for Whisper only, if whisper.cpp is worse.
- **AIRI's built-in recognition.** The release that the extension targets (v0.16.2) has Apple Speech, a
  sherpa transcription in the renderer, wake words, a voiceprint, and push to talk. They serve AIRI's chat
  through its windows. A plugin has no supported way to call them, and its push to talk refuses a lone
  modifier, so right ⌥ cannot be its key.
- **The sherpa-onnx add-on for Node inside AIRI.** AIRI is signed with the hardened runtime, without the
  right to load libraries of others. A separate helper does not have this problem, and a crash does not
  take AIRI down.

The first pull request checks the two recommendations on a real machine: recognition of the recordings in
the voice bank (today's engine against the new one), voiceprint scores, wake hits, and the memory of each
process. A result that is worse stops that part, and the Python program stays for it.

### Memory and time

**Decided** after part 1 (`docs/speech-helpers.md`): the wake words, the voiceprint, SenseVoice, and Whisper
all run in the native helpers, and the extension has no Python backend. SenseVoice starts with
`MallocSpaceEfficient=1`. The choices and the estimates above are the plan from before the measurement. The
extension switches the wake words over only after hits and false hits are checked on a real machine with
real voices.

- [x] The keyword process stays while the name call is on. SenseVoice and Whisper load at the key press or
  the wake hit and end after a time without use, the least recently used first. The budget and the times are
  set after the measurement. **(Mac)**
  Part 4 has the pool for SenseVoice and Whisper: `asr/pool.test.ts`. The numbers in `asr/config.ts` (300 s
  idle, 1536 MiB) are a first choice.
- [ ] From release to action is as fast as today or faster, also for the first one. **(Mac)**
- [ ] No polling while idle, and no more frames for her window.

## Data that is used as it is

| Data | Where |
| --- | --- |
| Vocabulary | The preference directory and `private-vocab.json`, as `core/paths.lua` finds them. |
| Settings `listen.*` | `settings.json`, through the store of batch 7, with the same lock and one-step write. |
| Voiceprint | `~/Library/Application Support/zhimo-natsume/声纹.json`. |
| Voiceprint recordings and model | `~/Library/Caches/zhimo-natsume/speaker/`. |
| Voice bank | `~/Library/Caches/zhimo-natsume/asr/语音库/`. |
| Keyword and SenseVoice models | `~/Library/Caches/zhimo-natsume/kws/` and `asr/`. |
| Whisper model | New for whisper.cpp, in `~/Library/Caches/zhimo-natsume/whisper/`. The MLX copy stays for Hammerspoon. |
| Keys | Keychain items `soniox-api` and `deepseek-api`, account `hammerspoon`, read with `/usr/bin/security`. **(Mac)** that no prompt comes. |
| Logs | `~/Library/Logs/zhimo-natsume/`. |

Hammerspoon can take all of it back, because the formats do not change.

## Permissions

macOS should count the helpers as AIRI, because AIRI starts them. **(Mac)**, not verified.

| Permission | For | What makes macOS ask | If refused |
| --- | --- | --- | --- |
| Microphone | All recording. | A button on the voice page. System Settings has no "+" for the microphone, so the helper must ask once. | `listen` stays with Hammerspoon. The page says which pane to open. |
| Input Monitoring | Right ⌥, and "another key was pressed". | A button on the voice page. | `listen` stays with Hammerspoon. |
| Accessibility | Dictation (read the focused field, send ⌘V). Keeping Esc and Return from the front application while a preview waits. | A button on the voice page. | Dictation shows the panel with 复制. Esc and Return also reach the front application. |

- [x] The code checks each permission and never asks by itself. It opens no microphone while the permission
  is not decided.
  Test: `permissions.test.ts` "looks without asking", "asks only for a button of the page", "has the questions of macOS
  in natsume-permission only"; `talk-key.test.ts` "opens no microphone while the permission is refused or not decided".
- Speech Recognition and Screen Recording are not necessary.
- Batch 5 also needs Input Monitoring and has a key helper. It merges first. Use one key tap for both if its
  helper can report the press and the release of right ⌥.

## Part 5: the key, dictation, the tip, and the permissions (PRO-1335)

Nothing starts this yet. The microphone and the recognizer are the interfaces of `talk-ports.ts`; `talk-mic.ts`
(part 3) is that microphone.

- `natsume-keys` reports right ⌥ after the line `talk on`: `down`, `up`, and `other`, with the same listener as
  the four keys. It never says which key. After a release it reports one key, within 5 s, so that typing
  after a tap ends the dictation.
- `natsume-tip` (`native/Tip.swift`) draws the tip, the preview, and the panel, and reads the field, the
  clipboard, and sends ⌘V for dictation. The clipboard content and the application names stay in it.
  Escape and Return are taken only while a preview shows. It sends ⌘V by the place of the key V.
- `natsume-permission` (`native/Permission.swift`) looks at the three permissions, and asks for one only for
  a button. `permissions.ts` has the messages and the rows for the voice page.
- The listen process starts them, the voice page has the buttons, and `listen` is reported only if
  `listenPermitted`. Without
  Accessibility `listen` is still taken: dictation is offered to copy, as the table of "Permissions" says.

**(Mac)** Not built and not run yet: the two helpers and the change of `natsume-keys`; which application macOS
names when it asks for the three permissions; the paste, the focus, and the panels.

## Cases of the specs

The specs have 432 Lua cases (`it(` blocks) and 69 Python checks and tests. The table comes from file and
case names; the bodies were not all read. Q3 is about 137 cases in six whole files, and some cases of
`listen_rules_spec.lua` and `listen_wake_spec.lua`, which parts 2 and 6 count. A ported case gets a test beside
the new code, and the pull request lists old name and new name. "Part" is the part of the split below.

| Spec | Cases | Part | Note |
| --- | --- | --- | --- |
| `listen_rules_spec.lua` | 58 | 2 | 45 ported, 13 not ported (below). |
| `listen_no_launcher_spec.lua` | 8 | 2 | All ported. |
| `vocab_spec.lua` | 20 | 2 | All ported. |
| `listen_skills_spec.lua` | 4 | 2 | All ported, in `hear.test.ts`. |
| `turn_spec.lua` | 7 | 2 | All ported. |
| `mic_spec.lua` | 21 | 3 | All ported, in `mic.test.ts`. |
| `kws_spec.py` | 28 | 3 | 24 ported to `recorder-native.test.ts`, against the helper with a recording in place of the microphone; 4 not ported (below). |
| `asr_privacy_spec.lua` | 10 | 4 | |
| `asr_pipe_spec.lua` | 2 | 4 | |
| `asr_retry_spec.lua` | 9 | 4 | |
| `asr_server_spec.py` | 28 | 4 | |
| `local_live_spec.py` | 7 | 4 | |
| `soniox_ws_spec.py` | 4 | 4 | |
| `repair_model_spec.py` | 2 | 4 | |
| `voice_env_spec.lua` | 45 | 4 | Many case names are about the Python environment. Listed one by one. |
| `voicebank_spec.lua` | 14 | 4 | |
| `listen_dictate_spec.lua` | 39 | 5 | |
| `wake_spec.lua` | 16 | 6 | All ported, in `wake.test.ts`. |
| `listen_wake_spec.lua` | 27 | 6 | 22 ported, in `wake-call.test.ts` and `wake.test.ts`; 5 not here (below). |
| `listen_vp_spec.lua` | 15 | 6 | 12 ported, in `voiceprint.test.ts`; 3 not ported (below). |
| `asr_chat_terms_spec.lua` | 57 | none | Q2. |
| `listen_chat_spec.lua` | 33 | none | Q2. |
| `listen_chat_handoff_spec.lua` | 4 | none | Q2. |
| `chatfix_spec.lua` | 18 | none | Q2. |
| `listen_confirm_spec.lua` | 24 | none | Q1. |
| `launcher_registration_spec.lua` | 1 | none | Q1. |

The Lua side gets cases for "not started while the extension has `listen`" and "started again when the
extension is gone".

### Part 2: the cases that are not ported

The five one-shot cases of `D.call` in `hammerspoon/test/ds_spec.lua` are also ported, to `deepseek.test.ts`.

| `listen_rules_spec.lua` line | What the case checks | Reason |
| --- | --- | --- |
| 237 | A name that only contains the spoken word, if one application does. | Needs the app list of the launcher. |
| 241 | An English name with a few wrong letters. | Needs the app list. |
| 246 | Several applications match: confirm in the launcher. | Needs the app list and the launcher. |
| 251 | No application matches: confirm in the launcher. | Needs the launcher. `no-launcher.test.ts` checks the answer for an application that is not found. |
| 292 | The weather entries of the command screen. | The command screen (Q1). |
| 409 | A name call while the command screen is open. | The command screen (Q1). |
| 442 | Words that act as Return, Esc, and the arrows. | The command screen (Q1). |
| 455 | "The first" to "the ninth" as ⌘1 to ⌘9. | The command screen (Q1). |
| 465 | Words that filter instead of act. | The command screen (Q1). |
| 473 | The entries of her group on the command screen. | The command screen (Q1). |
| 513 | An application name that matches by sound. | Needs the app list. |
| 551 | Other names that the launcher reads from the applications. | Needs the launcher. |
| 556 | A new other name that is learned from the launcher. | Needs the launcher. |

Ported cases that differ: an "open" command hands the spoken name (or what the vocabulary means by it) to
macOS, not to an app list. "Search" and "quit" answer that they need the launcher.

### Part 4: the cases that are not ported

The tests are in `extension/listen/asr/`. All cases of `asr_privacy_spec.lua` (10), `asr_pipe_spec.lua` (2),
`repair_model_spec.py` (2), and `voicebank_spec.lua` (14) are ported. The others:

| Spec | Ported | Not ported | Reason for what is not ported |
| --- | ---: | ---: | --- |
| `asr_retry_spec.lua` | 6 | 3 | Lines 937, 946 (the chat card inserts, Q2) and 990 (the right ⌘ voice question, which is not part of this directory). |
| `local_live_spec.py` | 4 | 3 | The two checks without `retry`: live Whisper runs only for the name call, which is a command. `retry` that is not `true`: the type does not allow it. |
| `soniox_ws_spec.py` | 2 | 2 | The confidence of each word serves the chat fix (Q2). |
| `asr_server_spec.py` | 0 | 28 | `asr_server.py` is not used by the extension. Its work is in `native/Whisper.swift`, which has no test here. The retry is asked for commands only, and that is tested. |
| `voice_env_spec.lua` | 7 | 38 | Below. |

`voice_env_spec.lua`, by the line of each case. Ported: 108, 122 (without the part about Python), 131, 201,
269, 376, 386. Not ported:

| Lines | Cases | Reason |
| --- | ---: | --- |
| 51, 69, 77, 86, 95 | 5 | The shared Python environment is missing or broken. There is none. |
| 148, 167 | 2 | The Python download of Whisper misses a package, or writes much to standard error. The download is in TypeScript. |
| 183, 225, 235, 249, 260 | 5 | The record of missing Python packages. A helper that fails is started again at the next use (`helper.test.ts`). |
| 211 | 1 | The status summary for the voice page. The page is part 7. |
| 283, 318, 334, 346, 353, 359 | 6 | The path of the Python program. |
| 430, 453, 472, 489, 505, 520, 537 | 7 | `asr_server.py` misses a package. |
| 545, 578, 598 | 3 | Reading the log of the server, and probing its port. A helper has no log and no port. |
| 642, 671, 700, 730, 753, 774, 802, 814, 824 | 9 | The repair button, which runs `env.sh`. |

### Parts 3 and 6: the cases that are not ported

| Spec and line | What the case checks | Reason |
| --- | --- | --- |
| `kws_spec.py`, sampled peak | The peak takes every other sample. | The helper takes every sample. |
| `kws_spec.py`, old recordings (5 s and 60 s) | The peak of a file that has none (`--file-peak`). | Only recognition asks for it (`asr.lua:640`): part 4. |
| `kws_spec.py`, fallback (two cases) | `micrec` that fails to start gives way to `ffmpeg`. | No `ffmpeg`. |
| `listen_wake_spec.lua` 173 | A sentence on the command screen that filters to nothing. | The command screen (Q1). |
| `listen_wake_spec.lua` 394 | A slow sentence that arrives after the command screen opened. | The command screen (Q1). |
| `listen_wake_spec.lua` 428 | SenseVoice while Whisper is not ready. | The choice of the engine: part 4. |
| `listen_wake_spec.lua` 464 | The menu command writes `listen.wake`, and she answers. | Writing a setting is part 7. The reading of the command is ported. |
| `listen_wake_spec.lua` 479 | A changed Soniox key is read again. | Part 4. |
| `listen_vp_spec.lua` 257, 277 | The records of a missing Python package, and another place of Python. | No Python. |
| `listen_vp_spec.lua` 296 | No voiceprint while the Python environment is repaired. | No repair of an environment. |

Ported cases that differ: where the command screen opened, she says that the launcher is off.

### Part 5: the cases of `listen_dictate_spec.lua`

A name without an ending is `<name>.test.ts`. "Source only": the spec reads the Swift source, so only a Mac
shows that it works.

| Old case | New test |
| --- | --- |
| 只按住右 ⌥：照旧是口令 | `talk-key` "records at the press with 0.3 s before it, and listens after 0.3 s of holding" |
| 轻点一下、0.4 秒内再按住：听写 | `talk-key` "takes a hold within 0.4 s of a tap as dictation, and remembers the field at the press" |
| 麦克风进程还没起来：先写「稍等」 | `talk-key` "takes the pose at 0.3 s and says that the microphone is starting, until it writes" (**Changed**: the pose does not wait) |
| 麦克风还没起来时按满 hold 秒：她就停念 | `talk-key` "stops her at 0.3 s, also before the microphone writes, and not at a tap" |
| 轻点后隔太久、或者中间打了字：不算听写 | `talk-key` "does not take a late hold, or one after typing, as dictation" |
| 打进去：借剪贴板贴、标成临时 | `dictation` "pastes through the clipboard, marked as temporary, and puts the old content back after 0.8 s" |
| 连续听写回到最早的剪贴板 | `dictation` "goes back to the first content after two dictations", "puts nothing back after you copied something yourself" |
| 焦点变了的五种（一条循环）：显示原文 | `dictation` "offers the text when …" (five cases) |
| 录音中已切窗：以按下时的窗口为准 | `dictation` "takes the field of the press, not the one at the end of the words" |
| 备份剪贴板期间换输入框 | `dictation` "puts the clipboard back when the focus moves while the copy is made" |
| 开始时取不到焦点 | `dictation` "offers the text when no field was found at the press, also if there is one now"; `pending` "takes the buttons away after a copy, and a second click writes nothing" |
| 焦点保持：重复回调只贴一次 | `talk-key` "takes one result of a transcription, however often it comes" |
| 浮层：置顶、所有桌面和全屏、不激活 | `tip-native` "are above other windows, on every desktop and full screen, and take no focus" (source only) |
| 浮层：页头写原应用，主次按钮 | `tip-native` "name the application of the dictation, and have one main button" (source only) |
| 浮层：矩形外放行，外按内松等不算 | `tip-native` "count a click that goes down and up on the same button". The rest is **not ported**: there is no tap of the whole mouse, the panel gets only its own clicks |
| 浮层：鼠标 tap 在各种收起后停掉 | `pending` "goes at 取消 with a fade, and a panel that is replaced goes without one", "goes after 30 s, and the clipboard is not touched". No tap to stop |
| 浮层：show / delete 不传 nil | **Not ported** (a fault of `hs.canvas`). The fade: `pending` "goes at 取消 with a fade, and a panel that is replaced goes without one" |
| 浮层：删画布出错也清掉状态和 tap | **Not ported** (`hs.canvas` and the mouse tap) |
| 浮层：按下后被替换，松开放行 | `pending` "goes at 取消 with a fade, and a panel that is replaced goes without one" (the old panel's buttons do nothing) |
| 浮层：显示出错时停掉 tap、删掉画布 | **Not ported** (no tap). A helper that is gone: `pending` "does not come when it is closed while it is measured, or when the helper is gone" |
| 浮层：鼠标回调出错时放行 | **Not ported** (no tap) |
| 浮层：不拦键盘 | `tip-native` "take Escape and Return only while a preview shows" (source only) |
| 浮层：放着到时自己收起 | `pending` "goes after 30 s, and the clipboard is not touched" |
| 浮层：长原文截断，复制完整原文 | `pending` "cuts a long text after three lines and copies all of it" |
| 浮层：正好两行画两行 | `pending` "draws two lines for two full lines of text" |
| 浮层：每行不超过正文宽，英文词不断开 | `pending` "keeps every line inside, and does not split a word" |
| 浮层：第 3 行接上剩下的再截尾 | `pending` "puts the rest on the third line and cuts it there, not earlier" |
| 浮层：超宽的词按字拆开 | `pending` "splits a word that is wider than a line" |
| 浮层：45 个汉字排 23/22 | `pending` "lays out 45 characters of 14 points as 23 and 22" |
| 浮层：逗号句号不排到行首 | `pending` "does not start a line with a comma" |
| 浮层：超长词跨到第 3 行，不加空格 | `pending` "adds no space when a long word reaches the third line" |
| 浮层：第 3 行保留原文空格 | `pending` "keeps the spaces of the text on the third line" |
| 浮层：短原文一行 | `pending` "is as high as one short line needs" |
| 浮层：鼠标在右下角，整个在可见区域 | `tip-native` "stay inside the screen" (source only) |
| 浮层：又一次待插入换掉上一个 | `pending` "goes at 取消 with a fade, and a panel that is replaced goes without one" |
| 浮层：写不了剪贴板时可再点 | `pending` "says on the panel itself that it cannot copy, and lets you try again" |
| 浮层：点复制、取消、写失败都不另开画布 | `pending` "says on the panel itself that it cannot copy, and lets you try again": every answer redraws the same panel |
| 浮层：复制后按钮收掉 | `pending` "takes the buttons away after a copy, and a second click writes nothing" |
| 听写时给 Whisper 的提示不带应用名 | Part 4 has the hint. Here: `talk-key` "takes a hold within 0.4 s of a tap …" passes `dictation` to recognition |

## How it is split

The new code is in `extension/listen/`, a utility process of its own, so that a failure does not reach the
voice or the watchers. Shared files get only the lines of this batch.

| Part | Content | Changes what you see |
| --- | --- | --- |
| 1 | The two helpers, their build with pinned downloads, and the measurement. | No. |
| 2 | Rules, vocabulary, turn, DeepSeek, in TypeScript with their cases (`extension/listen/`). | No. |
| 3 | Microphone, wake words, voiceprint check in the helper, and the microphone logic. | No. |
| 4 | Recognition, Soniox, model downloads, voice bank. | No. |
| 5 | Right ⌥, dictation, tip and preview, permissions. | No. |
| 6 | The name call and the voiceprint recording. | No. |
| 7 | The switch: `moved` item `listen`, the Lua guard, the README row, the voice page handlers. | Yes. |

Parts 1 and 2 can merge at any time. The order of the batches is PRO-1328, 5, 4, the second part of 3, 7,
then 6, so part 7 comes last. Batches 6 and 7 are installed together.
