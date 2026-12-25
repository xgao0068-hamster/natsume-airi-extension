# Batch 6: she listens to you (PRO-1331)

This is the plan and the checklist for `hammerspoon/plugins/natsume-listen/`: the name call, holding the
right ⌥ key, voice commands, dictation, the voiceprint, and the voice of the chat card. It has no product
code yet. File names without a directory are in `natsume-listen/`. The `file:line` numbers are those of
commit `4a35a2e`.

- `[ ]` To do. The pull request that does it ticks the item and names the test case.
- **(Mac)** Also check it on a real machine. Nothing marked so is verified.
- **Changed** The extension does it differently from Hammerspoon, on purpose.
- **Not ported** No port is planned. The reason is given.

## In short

- One new item in `moved`: `listen`. It needs `voice`. All that opens the microphone moves together.
- The Python programs and `micrec` become one Swift helper on the sherpa-onnx library, plus a helper for
  whisper.cpp. No Python and no voice repository are necessary. The first pull request measures both before
  the others build on them.
- AIRI's own recognition is not used.
- What needs the launcher or the chat card is not ported, because neither is there to use it.

## Questions for the review

Each has the choice that this plan takes. Only Q1 and Q2 change the size of the work.

| | Question | This plan |
| --- | --- | --- |
| Q1 | Is the launcher handed to Raycast (`launcher-owner` = `raycast`) on the real machine? | Yes. Port only what works then. If the Hammerspoon launcher is still in use, the command screen, "say yes" (`confirm.lua`), media control, search, quit, alarms, and the app list are lost at the switch, and this plan must grow. |
| Q2 | The `chat` plugin is not in the repository, so the chat card cannot open. Are `chatvoice.lua`, `chatfix.lua`, and `chatterms.lua` necessary? | No. Dictation (double tap, then hold right ⌥) types into any input field, also the one of AIRI. |
| Q3 | Some Lua cases test behaviour that is not ported. The rule of the batches says that the number of cases does not go down. | Each such case is listed with its reason. The Lua spec stays in the repository while its Lua file stays. |
| Q4 | Recognized words are now written to `listen.log` and `wake.log`. | Do not write them (see "Logs"). Tuning then uses the voice bank, which keeps the words. |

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
`said=` (`wakecmd.lua:278,290`), and more in `wakecmd.lua` and `confirm.lua`.

- [ ] **Changed** The extension logs the route, the engine, the time, and the number of characters. Never
  the words, a title, or the arguments that DeepSeek returns (`hear.lua:130,138` log them today).

The voice bank keeps the words in the field `text` of its `index.json`. That is data for tests of
recognition, not a log. It stays, and it stays on the machine. Recordings and the voiceprint never leave
the machine, except the audio to Soniox when you chose Soniox.

## Who owns what

| Item | The extension does | Hammerspoon keeps |
| --- | --- | --- |
| `listen` | The right ⌥ key, the microphone, the name call, recognition, the rules, DeepSeek, dictation, the voiceprint, the voice bank, the tip and the preview. | `vocab.lua`, so that the settings window can show the vocabulary until batch 7 takes it. What the weather and the study focus do when the extension asks. |

Only one program may open the microphone: the echo cancellation of `micrec` stops other recorders. So the
item is not split.

- [ ] The extension reports `listen` only when it can do all of it: the helpers are built, the models are on
  disk, and the microphone and Input Monitoring are permitted. Otherwise Hammerspoon goes on as before.
- [ ] With `listen` in the file, Hammerspoon starts no key tap and no recorder until the extension answered.
  If no answer comes, or the extension ends, or a helper fails three times, Hammerspoon takes it back.
- [ ] Hammerspoon still needs to know when you talk. A small `listen` service in `natsume-listen`, fed by
  events on the control socket, answers these: `busy` (the voice gate, `natsume/thin-shell.lua:755-759`;
  `natsume-desktop/init.lua:183`, `remote.lua:58`), `micHeld` and `busy` for the meeting watcher
  (`natsume-desktop/watch/meeting.lua:33-46`), and `turnNow`, `cmdNow`, `cfNow`.
- [ ] In the extension, its own "is listening" joins the voice gate in `extension/main/speech.ts`, and its
  own microphone use counts as `micSelf`.
- [ ] Commands that another part runs go over the control socket to Hammerspoon until that part moves:
  `weather`, `study:N`, `studyStop`, and the reload of Hammerspoon (`rules.lua:346-354`). Commands of her
  body stay in the main layer.
- [ ] `natsume.command` `wake:on` and `wake:off` from the menu (`listen.lua:309`) become one message.

Reminders and calendar entries by voice (`hear.lua:78-96`, the skill `add_event`) use the extension part of
batch 4. The voice page of the settings window is in batch 7. This batch adds the handlers that it calls:
permissions, model downloads, voiceprint, and status.

## Checklist

### The right ⌥ key (`keys.lua`, `listen.lua`)

- [ ] Holding right ⌥ (key code 61) alone records. The recording starts at the press, with 0.3 s from
  before it. After 0.3 s of holding, she stops talking and listens. `keys.lua:171-206`, `listen.lua:44-103`
  **(Mac)**
- [ ] **Changed** At 0.3 s she takes the listening pose and the tip shows, also when the microphone is not
  ready. Today the pose waits for the first audio (`keys.lua:114-119`). The tip says
  `稍等，麦克风在起来…` until audio arrives, then `在听…松开就好`. A cold start must feel like a warm one.
  **(Mac)** measure both.
- [ ] Release: 0.25 s more, then recognize. `在想…` shows only if no live words are there.
  `keys.lua:76,156-169`
- [ ] A tap, then a hold within 0.4 s, is dictation. A release while the microphone starts is not a tap.
  `keys.lua:184-185,210-213`
- [ ] Another modifier or any key while you hold throws the recording away. `keys.lua:214-216,222`
- [ ] A hold of 60 s ends it. `keys.lua:200-205`
- [ ] A new press cancels a waiting preview, "say yes", and the name call. `keys.lua:178-181`
- [ ] A recording that stops while you hold: `录音断了，再按一次`. `keys.lua:131-137`
- [ ] A segment that ends after a newer press does nothing: no text, no action, no microphone. `keys.lua:74`,
  `hear.lua:50,126`
- [ ] No speech. **Changed** The permission hint shows only when the permission is denied or the recording is
  all zeros. Today a peak under 0.001 is enough (`keys.lua:93-98`). The other case stays
  `没听到，再说一次`, and she says `太短了，没听到。`
- [ ] The permission hint names AIRI, not Hammerspoon, and the pane of System Settings. **(Mac)**
- [ ] Failures keep their words: `这次没能用本机识别。`, `没听成，再试一次。`, `……再说一遍。`
  `keys.lua:83-100`
- [ ] A transcription that times out does not block: you can hold again at once, and the late result is
  dropped.
- [ ] Dictation: remember the focused input field at the press. Paste with ⌘V only if the focus is still
  there, through the clipboard, and restore the clipboard 0.8 s later. Show `打进去了`.
  `keys.lua:19-70` **(Mac)**
- [ ] Dictation with no field, or with a changed focus: the panel "听写待插入" with 复制 and 取消, 30 s, or
  1.6 s after a copy. `keys.lua:44-52`, `tip.lua:309-431`

### The sentence (`rules.lua`)

The order of `rules.lua:319-429` is kept: a leading wake word is removed, then the first match wins.

- [ ] A shortcut of the vocabulary, by text or by sound (`listen.shortcutFuzz`): open a URL or a file, run
  an Apple Shortcut (`这个快捷指令没跑起来。` on failure), or a command of hers. Then its reply or `好了。`
  `rules.lua:149-169,329-331`
- [ ] A shortcut of the kind `launcher`: `启动器关着，这个我做不了，请用 Raycast。` `rules.lua:162-165`
- [ ] Study focus, with Chinese or Arabic numbers. `rules.lua:122-146,332-335`
- [ ] Media words: the same "needs the launcher" answer. `rules.lua:243-285`
- [ ] A negation with a mute word mutes her. `rules.lua:339-345`
- [ ] Reload Hammerspoon. `rules.lua:346-354`
- [ ] Commands of her body (bigger, smaller, mute, hide, show, and so on). "Show" needs the whole sentence,
  or a short one with her name. `rules.lua:355-368`
- [ ] "What is left to do today": the list on a card, and how many she says. The list is today on the card of
  the `ask` plugin, which is not in the repository, so only the sentence remains. `rules.lua:177-215,370`
- [ ] Weather words. `rules.lua:219-230,371-375`
- [ ] "Search": the "needs the launcher" answer. `rules.lua:396-409`
- [ ] "Open X": the vocabulary turns a spoken name into the application name, and macOS opens it. `好了。`, or
  `没找到这个应用。` with the name in the tip only. `rules.lua:411-418` **(Mac)**
- [ ] "Quit X": the "needs the launcher" answer. `rules.lua:423-427`
- **Not ported** The match of a spoken name against the app list, by sound, and the learning of a new alias
  (`rules.lua:52-96,419-422`, `listen.lua:292-307`). They need the app list of the launcher.

### After recognition (`hear.lua`, `deepseek.lua`, `turn.lua`)

- [ ] A "do" result shows the preview for `listen.preview` (1 s) and then runs. Esc cancels (`取消了`),
  Return runs at once. A skill that asks for a confirmation waits for Return. `hear.lua:40-56`,
  `keys.lua:230-235`
- [ ] A "now" result runs without a preview. `hear.lua:109`
- [ ] A sentence that no rule knows shows in the tip for 2.5 s and goes to DeepSeek (4 s, model and key as
  today). Tools: `add_reminder`, `list_reminders`, `add_event`. `hear.lua:118-147`, `deepseek.lua:26-48`
- [ ] All else that DeepSeek picks (`open_app`, `web_search`, `quit_app`, `chat`, `cannot_do`), no answer in
  time, or DeepSeek turned off: `启动器关着，这句我没法照做。` with the tip
  `启动器关着：这句要在 Raycast 里做`. `hear.lua:17-23`
- [ ] A new reminder: preview, then `记下了。`; a tip when the named list is missing. `hear.lua:78-96`
- [ ] A turn goes idle → listen → think → process, speak, or confirm → idle, and drives her poses. A turn
  that stays open for 60 s is cancelled, except while it waits for your confirmation.
  `turn.lua:5-32`

### The name call (`wake.lua`, `wakecmd.lua`, `wakeroute.lua`)

- [ ] With `listen.wake` on, the keyword model listens on the machine for the wake words of the vocabulary.
  `wake.lua:122-153`
- [ ] A hit is ignored while she talks (and 0.6 s after), while you record, and for the reasons below.
  `wake.lua:164-177`
- [ ] It stops listening while the screen is locked or asleep, in a meeting (and 3 s after), and while a
  meeting application runs. The extension takes the meeting state from its watch process.
  `wake.lua:112-119,205-227` **(Mac)**
- [ ] With a voiceprint of this microphone, another voice does not wake her. `wake.lua:127-136,197`
- [ ] On a hit: the sound volume goes down to `listen.wakeDuck`, she stops talking, the tip shows `在听…`
  with live words. `wakecmd.lua:43-57,342-365`
- [ ] 1 s of quiet ends the sentence; at most 20 s; 4 s with no words means one try on the whole recording.
  `wakecmd.lua:317-339,377-386`
- [ ] The sentence must start with a wake word (by sound too). If not, she stays silent. Then the rest goes
  the same way as a sentence of the key. `wakeroute.lua:55-123`, `wakecmd.lua:242-293`
- [ ] Only the name, and nothing for 1.5 s: she says `启动器关着，叫了名字请把话接着说完。`
  `wakecmd.lua:208-215,226-237`
- [ ] A recording that fails or has no speech ends the turn; a tip `没听清，再说一次` for a failed one.
  `wakecmd.lua:263-274`
- [ ] The state text (在听, 暂停：…, 停了：…, 出错了：…, and so on) goes to the voice page.
  `wake.lua:86-103`
- **Not ported** The command screen, its words (执行, 第几个), the short answer `嗯？`, and `listen.wakeHide`
  (`wakecmd.lua:81-206`, `wakeroute.lua:128-173`, `listen.lua:203-217`). The screen is a screen of the
  launcher, and the answer comes only after it opened.

### Voice "yes" and the chat card

- **Not ported** `confirm.lua`: it starts only after the launcher was filled and shown (`hear.lua:24-28`).
  Its settings `listen.confirm*` stay in the file, unused.
- **Not ported** `chatvoice.lua` (hold to talk in the chat card: 0.4 s, a 20 s limit for transcription, the
  error texts at `chatvoice.lua:39-55`), `chatfix.lua`, `chatterms.lua`, and `hear.lua:98-117` (Q2).

### The vocabulary (`vocab.lua`)

- [ ] Read the same files with the same Chinese keys: the preference file or the seed
  `voice-vocabulary.json`, plus `private-vocab.json` on top, and `command-phrases.json` from the code.
  `vocab.lua:103-186`
- [ ] Read again when a file changes. `vocab.lua:448-473`
- [ ] A file that cannot be read keeps the last good one and says so. `vocab.lua:164-186`
- [ ] Writes keep the format and replace the file in one step. `vocab.lua:187-261`
- [ ] A change of the wake words restarts the keyword model.

### Tip and preview (`tip.lua`)

- [ ] A one-line tip beside the pointer: listen, think, heard, done, note; at most 400 wide; a blinking
  square unless "reduce motion" is on. `tip.lua:44-90`
- [ ] The preview card: 听到, 要做, a countdown bar, the source. `tip.lua:99-160`
- [ ] Live words, with the newest always visible. `tip.lua:163-205`
- [ ] The panel "听写待插入". `tip.lua:216-431`
- [ ] The windows never take the focus: native panels of the helper, not Electron windows. No timer runs
  while nothing shows. **(Mac)**

### The microphone (`mic.lua`, `micrec.swift`)

- [ ] One program holds the microphone, with echo cancellation and a 2 s buffer. The setting `listen.aec`
  turns cancellation off.
- [ ] One recording at a time. Keys, dictation, and voiceprint come before the name call. `mic.lua:43,339-370`
- [ ] With the name call off, the microphone closes 60 s after a recording. `mic.lua:23`
- [ ] Before the recorder opens or closes, she is asked to be quiet, because macOS sets the speakers up
  again. `mic.lua:28,63,275-305`
- [ ] A segment that does not end 30 s after its limit counts as failed. `mic.lua:32-33,169-198`
- [ ] A recorder that cannot start is tried again after 5, 15, then 60 s. Three exits stop it.
  `mic.lua:36,225-255`
- [ ] All zeros in the first 3 s means that the permission is missing. `mic.lua:137`
- [ ] A changed default microphone restarts it. **Changed** By the notice of CoreAudio, not by a look every
  5 s (`mic.lua:383-389`). No timer runs while idle.
- **Changed** No `ffmpeg` fallback: the helper records with and without cancellation itself.

### Recognition (`asr.lua`)

- [ ] `listen.asr` = `whisper`: Whisper, then SenseVoice if it fails. `soniox`: Soniox, then this machine.
  A recording with a peak under 0.001 is not recognized. `asr.lua:840-893`
- [ ] Live words while you hold (`listen.live`, `listen.liveTip`): SenseVoice locally, or Soniox. At the end,
  one pass over the whole recording. `asr.lua:894-1060`, `local_live.py`
- [ ] A made-up sentence (known phrases, repeats, compression ratio) is dropped; a command is tried once more
  without the hint, a dictation is not. `asr_server.py:49-137`, `asr.lua:773-813`
- [ ] A missing Soniox key means local recognition. A new key is read for the next segment.
  `asr.lua:611-632`
- [ ] Switching to local only cancels a request to Soniox that is on the way. `asr.lua:22-29`
- [ ] A missing model is downloaded only when you press the button; the size and the SHA-256 are checked;
  a broken download continues. `repair_model.py`, `asr.lua:399-425`
- **Changed** The checks of the Python environment and its repair button (`asr.lua:135-610`) become checks
  of the helpers and the models.

### Voiceprint (`vpenroll.lua`, `voiceprint.py`)

- [ ] Five sentences, 4.5 s each, 2 s to get ready. `vpenroll.lua:22,144-170`
- [ ] Accept only with 4 usable sentences or more and a lowest score of 0.6; otherwise keep the old one.
  One per microphone. A changed microphone during the recording stops it. `vpenroll.lua:104-143`
- [ ] Forget the one of a microphone; download the model when you press the button.
  `vpenroll.lua:193-238`

### Voice bank (`voicebank.lua`)

- [ ] After recognition, a recording moves to the bank with its words, or is deleted when the bank is off.
  At most 300 recordings and 100 MB; the longest unused go first; files named `真声-` stay.
  `voicebank.lua:12-159,194-221`
- [ ] A damaged index stops collection and says why once. Nothing is overwritten. `voicebank.lua:20-81`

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

Memory of these programs is **not measured**: the build server has no Mac. Whisper is by far the largest.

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

- [ ] The keyword process stays while the name call is on. SenseVoice and Whisper load at the key press or
  the wake hit and end after a time without use, the least recently used first. The budget and the times are
  set after the measurement. **(Mac)**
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
| Whisper model | New for whisper.cpp. The MLX copy stays for Hammerspoon. |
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

- [ ] The code checks each permission and never asks by itself. It opens no microphone while the permission
  is not decided.
- Speech Recognition and Screen Recording are not necessary.
- Batch 5 also needs Input Monitoring and has a key helper. It merges first. Use one key tap for both if its
  helper can report the press and the release of right ⌥.

## Cases of the specs

The specs have 432 Lua cases (`it(` blocks) and 69 Python checks and tests. A ported case gets a test beside
the new code, and the pull request lists old name and new name. "Part" is the part of the split below.

| Spec | Cases | Part | Note |
| --- | --- | --- | --- |
| `listen_rules_spec.lua` | 58 | 2 | Cases of the launcher and the app list are listed as not ported. |
| `listen_no_launcher_spec.lua` | 8 | 2 | All. |
| `vocab_spec.lua` | 20 | 2 | All. |
| `listen_skills_spec.lua` | 4 | 2 | |
| `turn_spec.lua` | 7 | 2 | All. |
| `mic_spec.lua` | 21 | 3 | |
| `kws_spec.py` | 28 | 3 | Against the helper, with a recording in place of the microphone. |
| `asr_privacy_spec.lua` | 10 | 4 | |
| `asr_pipe_spec.lua` | 2 | 4 | |
| `asr_retry_spec.lua` | 9 | 4 | |
| `asr_server_spec.py` | 28 | 4 | |
| `local_live_spec.py` | 7 | 4 | |
| `soniox_ws_spec.py` | 4 | 4 | |
| `repair_model_spec.py` | 2 | 4 | |
| `voice_env_spec.lua` | 45 | 4 | Most cases are about Python packages. Listed one by one. |
| `voicebank_spec.lua` | 14 | 4 | All. |
| `listen_dictate_spec.lua` | 39 | 5 | All. |
| `wake_spec.lua` | 16 | 6 | |
| `listen_wake_spec.lua` | 27 | 6 | Command screen cases are not ported. |
| `listen_vp_spec.lua` | 15 | 6 | All. |
| `asr_chat_terms_spec.lua` | 57 | none | Q2. |
| `listen_chat_spec.lua` | 33 | none | Q2. |
| `listen_chat_handoff_spec.lua` | 4 | none | Q2. |
| `chatfix_spec.lua` | 18 | none | Q2. |
| `listen_confirm_spec.lua` | 24 | none | Q1. |
| `launcher_registration_spec.lua` | 1 | none | Q1. |

The Lua side gets cases for "not started while the extension has `listen`" and "started again when the
extension is gone".

## How it is split

The new code is in `extension/listen/`, a utility process of its own, so that a failure does not reach the
voice or the watchers. Shared files get only the lines of this batch.

| Part | Content | Changes what you see |
| --- | --- | --- |
| 1 | The two helpers, their build with pinned downloads, and the measurement. | No. |
| 2 | Rules, vocabulary, turn, DeepSeek, in TypeScript with their cases. | No. |
| 3 | Microphone, wake words, voiceprint check in the helper, and the microphone logic. | No. |
| 4 | Recognition, Soniox, model downloads, voice bank. | No. |
| 5 | Right ⌥, dictation, tip and preview, permissions. | No. |
| 6 | The name call and the voiceprint recording. | No. |
| 7 | The switch: `moved` item `listen`, the Lua guard, the README row, the voice page handlers. | Yes. |

Parts 1 and 2 can merge at any time. The order of the batches is PRO-1328, 5, 4, the second part of 3, 7,
then 6, so part 7 comes last. Batches 6 and 7 are installed together.
