# Batch 7: the settings, and the end of Hammerspoon (PRO-1332)

This batch has two parts. The first one is here: where each file of Hammerspoon goes, the settings store in the
extension, and the settings window. The second one, the switch that stops Hammerspoon and the way back, is in
`hammerspoon-retire.md`. The `file:line` numbers are those of commit `4a35a2e`.

The table is as of the second part: batches 1 to 5 are done, and batch 6 is done up to its last part, which
connects the listening. The switch refuses until `moved` answers with `listen`.

## Every file of `hammerspoon/core` and `hammerspoon/plugins`

Paths are below `hammerspoon/`. A file that no card names is put by what uses it. A spec goes with its source.

| Where | Files |
| --- | ---: |
| Batch 1 (PRO-1244): voice. Done | 9 |
| Batch 2 (PRO-1251): status observers. Done | 19 |
| Music and osu! (PRO-1264). Done | 3 |
| Batch 3 (PRO-1328): commands, Claude, downloads, osu!, study, tally. Done | 17 |
| Batch 4 (PRO-1329): reminders, calendar, option cards. Done | 20 |
| Batch 5 (PRO-1330): menu, clock, keys, WeChat, windows. Done | 20 |
| Batch 6 (PRO-1331): listening | 64 |
| Batch 7 (PRO-1332): settings, and the switch | 13 |
| Not moved | 77 |
| Not used after Hammerspoon stops; kept for the way back | 67 |
| All | 309 |

### Batch 1 (PRO-1244): voice. Done

| Folder | Files | Note |
| --- | --- | --- |
| `plugins/natsume/` | `ja.lua` `ja_spec.lua` `raycast-open.lua` `raycast-open_spec.lua` `voice.lua` `voice_proxy_spec.lua` `voice_spec.lua` | done |
| `plugins/natsume/` | `japanese-lines.json` `play.swift` | done; **the extension build still reads it** (see "Before the delete") |

### Batch 2 (PRO-1251): status observers. Done

| Folder | Files | Note |
| --- | --- | --- |
| `plugins/natsume-desktop/` | `apps_spec.lua` `backlog_spec.lua` `day_spec.lua` `gate.lua` `lines.lua` `natsume-desktop_spec.lua` `say.lua` `sysact_spec.lua` | done |
| `plugins/natsume-desktop/watch/` | `apps.lua` `battery.lua` `focus.lua` `game.lua` `meal.lua` `meeting.lua` `screen.lua` `sitting.lua` `unlock.lua` `volume.lua` | done |
| `plugins/natsume-desktop/watch/` | `net.lua` | done; headphones and screens (`net.lua:44-77`) are batch 5 |

### Music and osu! (PRO-1264). Done

| Folder | Files | Note |
| --- | --- | --- |
| `plugins/launcher-player/` | `nowplaying.js` | ported to `extension/watch/nowplaying.js` |
| `plugins/natsume-desktop/` | `music_spec.lua` | done |
| `plugins/natsume-desktop/watch/` | `music.lua` | done |

### Batch 3 (PRO-1328): commands, Claude, downloads, osu!, study, tally. Done

| Folder | Files | Note |
| --- | --- | --- |
| `core/` | `ocr.swift` | text recognition of a screenshot |
| `plugins/natsume-desktop/` | `calendar_study_spec.lua` `claude-hook.sh` `downloads_spec.lua` `install_hooks.py` `osu_spec.lua` `shell_hook_spec.py` `study.js` `study_choice_spec.lua` `tail.lua` `zsh-hook.zsh` |  |
| `plugins/natsume-desktop/watch/` | `claude.lua` `files.lua` `shell.lua` `study.lua` `tally.lua` |  |
| `plugins/natsume-desktop/watch/` | `osu.lua` | music and osu! did the reactions; the summary, history, and import are batch 3 |

### Batch 4 (PRO-1329): reminders, calendar, option cards. Done

| Folder | Files | Note |
| --- | --- | --- |
| `plugins/natsume-desktop/` | `choice.html` `choice.lua` `choice_spec.lua` `notice.lua` `notice_spec.lua` `remind_choice_spec.lua` |  |
| `plugins/natsume-desktop/watch/` | `calendar.lua` `notice.lua` |  |
| `plugins/natsume-reminders/` | `.gitignore` `init.lua` `offline_notify_spec.lua` `permissions_spec.py` `refresh_spec.lua` `reminders.lua` `reminders.swift` `reminders_spec.lua` `todo_reply_spec.lua` |  |
| `plugins/natsume-reminders/test/` | `EventKitStub.swift` |  |
| `plugins/natsume/` | `ledger.lua` `ledger_spec.lua` | new in batch 4: the Hammerspoon side of the list of what is done |

### Batch 5 (PRO-1330): menu, clock, keys, WeChat, windows. Done

The extension draws the menu in the menu bar and hands each pick to Hammerspoon, so the menu goes with it.

| Folder | Files | Note |
| --- | --- | --- |
| `plugins/menuclock/` | `init.lua` `menuclock.lua` `menuclock_spec.lua` |  |
| `plugins/natsume-desktop/` | `act.lua` | the gesture for a key or the volume |
| `plugins/natsume-desktop/` | `clicktap.lua` `context-menu.json` `menu.html` `menu_spec.lua` `menuitems.lua` `out-probe.lua` `out-probe.swift` `out-probe_spec.lua` `window_spec.lua` |  |
| `plugins/natsume-desktop/watch/` | `facing.lua` `keys.lua` `menu.lua` `touch.lua` `tray.lua` `wechat.lua` `window.lua` |  |

### Batch 6 (PRO-1331): listening

| Folder | Files | Note |
| --- | --- | --- |
| `core/` | `ds.lua` | the DeepSeek client of the voice commands |
| `core/` | `natsume-locations.txt` | where the natsume project is, for the local voice |
| `core/` | `paste.lua` | dictation puts text at the cursor |
| `core/` | `pinyin.lua` `pinyin.swift` | match a name by its sound |
| `core/` | `skills.lua` | the table of voice skills |
| `plugins/natsume-listen/` | `asr.lua` `asr_chat_terms_spec.lua` `asr_pipe_spec.lua` `asr_privacy_spec.lua` `asr_retry_spec.lua` `asr_server.py` `asr_server_spec.py` `chatfix.lua` `chatfix_spec.lua` `chatterms.lua` `chatvoice.lua` `command-phrases.json` `confirm.lua` `deepseek.lua` `hear.lua` `init.lua` `keys.lua` `kws.py` `kws_spec.py` `launcher_registration_spec.lua` `listen.lua` `listen_chat_handoff_spec.lua` `listen_chat_spec.lua` `listen_confirm_spec.lua` `listen_dictate_spec.lua` `listen_no_launcher_spec.lua` `listen_owner_spec.lua` `listen_rules_spec.lua` `listen_skills_spec.lua` `listen_vp_spec.lua` `listen_wake_spec.lua` `local_live.py` `local_live_spec.py` `mic.lua` `mic_spec.lua` `micrec.swift` `models.lua` `repair_model.py` `repair_model_spec.py` `rules.lua` `single-microphone-refactor.md` `soniox_ws.py` `soniox_ws_spec.py` `tip.lua` `turn.lua` `turn_spec.lua` `vocab.lua` `vocab_spec.lua` `voice-models.json` `voice-vocabulary.json` `voice_env_spec.lua` `voicebank.lua` `voicebank_spec.lua` `voiceprint.py` `vpenroll.lua` `wake.lua` `wake_spec.lua` `wakecmd.lua` `wakeroute.lua` |  |

### Batch 7 (PRO-1332): settings, and the switch

| Folder | Files | Note |
| --- | --- | --- |
| `core/` | `keychain.lua` | the three keys: ported to `extension/settings/keys.ts` |
| `core/` | `retired.lua` | new in the second part: with the file `hammerspoon-off`, `init.lua` starts nothing |
| `core/` | `settings.lua` | the settings store: ported to `extension/settings/` |
| `plugins/natsume/` | `settings_owner_spec.lua` | new in this part: the Hammerspoon side of the settings |
| `plugins/natsume-settings/` | `init.lua` `panel.lua` `panel_spec.lua` `settings-catalog.json` `settings-manifest.json` `settings.html` `settings_inventory_spec.lua` `settings_page_spec.js` `test-state.json` |  |

### Not moved

| Folder | Files | Note |
| --- | --- | --- |
| `plugins/launcher-browser/` | `init.lua` `launcher-browser_spec.js` `launcher-browser_spec.lua` `part.js` `searchweb_spec.js` `tabs.js` `tabs_spec.js` `webhistory.lua` | launcher group |
| `plugins/launcher-clipboard/` | `clipboard.lua` `clipboard_spec.lua` `init.lua` `part.js` | launcher group |
| `plugins/launcher-color/` | `init.lua` `part.css` `part.js` `picker.lua` `picker_spec.lua` | launcher group |
| `plugins/launcher-daily/` | `daily.lua` `daily_spec.lua` `downloads.py` `downloads_spec.py` `init.lua` `part.js` `tz_spec.js` | launcher group |
| `plugins/launcher-files/` | `init.lua` `launcher-files_spec.js` `launcher-files_spec.lua` `part.js` | launcher group |
| `plugins/launcher-fx/` | `fx.lua` `init.lua` `part.js` | launcher group |
| `plugins/launcher-player/` | `init.lua` `part.css` `part.js` `player.lua` `player_spec.lua` | launcher group |
| `plugins/launcher-procs/` | `init.lua` `launcher-procs_spec.lua` `part.js` | launcher group |
| `plugins/launcher-records/` | `init.lua` `part.js` | launcher group |
| `plugins/launcher-terminal/` | `init.lua` `part.js` | launcher group |
| `plugins/launcher/` | `init.lua` `launcher.css` `launcher.html` `launcher.js` `launcher.lua` `launcher_alias_spec.lua` `launcher_beat_spec.js` `launcher_close_spec.lua` `launcher_ft_spec.js` `launcher_help_spec.js` `launcher_help_spec.lua` `launcher_keyboard_spec.js` `launcher_mark_spec.js` `launcher_motion_spec.py` `launcher_msg_spec.lua` `launcher_open_spec.lua` `launcher_perf_spec.lua` `launcher_ready_spec.lua` `launcher_receipt_spec.lua` `launcher_redact_spec.lua` `launcher_select_spec.js` `launcher_spec.lua` `launcher_stop_spec.lua` `launcher_voice_spec.js` `pinyin.lua` `usage.lua` `zhimo.css` | launcher group |
| `plugins/natsume-desktop/` | `forecast.lua` `forecast_spec.lua` | weather |
| `plugins/natsume-desktop/watch/` | `rain.lua` | rain does not work now |
| `plugins/natsume-desktop/watch/` | `translate.lua` | translation does not work now |
| `plugins/natsume-desktop/watch/` | `weather.lua` | weather does not work now |
| `plugins/natsume/` | `launcher.js` `launcher_attach_spec.lua` | commands of the launcher |

### Not used after Hammerspoon stops; kept for the way back

| Folder | Files | Note |
| --- | --- | --- |
| `core/` | `appid.lua` `bundle-id.txt` `launcher-owner.lua` `perf.lua` `perf_compare.py` `slow.lua` | about the Hammerspoon process itself |
| `core/` | `assets.lua` | old renderer assets |
| `core/` | `atomicfile.lua` `bus.lua` `init.lua` `log.lua` `paths.lua` `plugin.lua` `redact.lua` `registry.lua` `store.lua` `task.lua` `util.lua` `web.lua` | framework of Hammerspoon |
| `core/` | `tokens.lua` `typography.lua` | colours and fonts of the canvas panels |
| `plugins/natsume-desktop/` | `handover_spec.lua` `remote.lua` | the bridge to the extension |
| `plugins/natsume-desktop/` | `init.lua` | plugin wiring; its setting declarations are in `extension/settings/` (batch 7) |
| `plugins/natsume-settings/` | `merge_settings.py` `merge_settings_spec.py` | merge driver of the shared preferences (see "Missed") |
| `plugins/natsume/` | `action-engine-command-interface.md` `character-backend-interface.md` `integration-requirements.md` `module-pack-format.md` `state-machine-design.md` | old body (design note) |
| `plugins/natsume/` | `backend.lua` `backend_spec.lua` `companion.lua` `companion_spec.lua` `dragwindows.lua` `dragwindows_spec.lua` `enabled.json` `enabled_spec.js` `feedback-table.json` `focus_pose_spec.lua` `ground.lua` `ground_spec.lua` `hammerspoon-json.cjs` `installed-pack.cjs` `native-prerequisites.cjs` `native.lua` `natsume.lua` `paste.lua` `physics.lua` `physics_spec.lua` `pick_up_while_seated_spec.lua` `pointer.lua` `preview.lua` `preview_spec.lua` `shell_spec.lua` `shellwin.lua` `stay.lua` `stay_spec.lua` `windowseat.lua` | old body |
| `plugins/natsume/` | `body-owner.lua` `body-owner_spec.lua` `control.lua` `control_spec.lua` `init.lua` `listen_owner_spec.lua` `thin-shell.lua` `thin-shell_spec.lua` | thin shell and its socket client |

## Who owns what

The item is `settings` in the file `moved`. It does not need `voice`.

| Part | Without the item | With the item |
| --- | --- | --- |
| Where `settings.json` is | Hammerspoon (`core/paths.lua`) | Hammerspoon says it (`settings-file`). The extension keeps it in `settings-state.json` of its support folder, so it works later without Hammerspoon. |
| Who writes the file | `core/settings.lua` | Only the extension. `core/settings.lua` sends the keys that changed (`setting-set`). While the extension is not there, the line does not arrive, or a value does not fit the schema of the extension, it writes itself. A key that the schema does not have (a plugin of your own) is written as it is. |
| Who reads it | Hammerspoon | Both. Hammerspoon sees a change with its file watch, as with a change by hand. The extension watches the folder, and gives `desktop.*`, `wechat.quiet`, and `wechat.call` to the watch process and `voice.*` to the voice. |
| Her size, "out loud", shown or hidden | `hs.settings` of Hammerspoon | The extension. It tells Hammerspoon each change, and all of them when Hammerspoon connects; Hammerspoon keeps a copy for the way back. It no longer sends the size or "hidden" when it connects, so what was chosen on the side of the extension while it was away stays. The first time, before the extension ever had "out loud", it takes the value of Hammerspoon. |
| The three keys | Keychain, `core/keychain.lua` | Keychain, the same entries. The window can set and test them. |
| "夏目设置" | The panel of Hammerspoon | The window in AIRI: her menu ("设置…"), the item "设置" of the menu bar, Raycast ("夏目设置"), and the old command. The window has a button that opens the old panel for what is not moved. |

Nothing is said twice and nothing is left out: the extension reports `settings` only when it has the item and knows
the file, and Hammerspoon goes by that answer. Without an answer it writes and opens its own panel.

The extension does not copy or convert anything. The file keeps its shape (only what differs from the default, the
same order, unknown keys kept), so removing the item from `moved` gives Hammerspoon everything back.

## The window

It is the page of the old panel (`settings.html`), with the style sheet put into it at build time, so the design,
the light and dark colours, the search, and the keyboard are the same. `extension/settings/pages.json` is the old
`settings-catalog.json` without what is gone. The window is made when it is opened and destroyed when it is closed.

`schema.json`, `pages.json`, and `line-labels.json` of `extension/settings/` were made once from the files of
Hammerspoon. From now on they are kept by hand: a new setting gets its own entry, and `settings.test.ts` compares
the inherited keys with `settings-manifest.json`. Two synced keys belong to the extension alone:
`motion.activity` (quiet, normal by default, or lively) and `motion.followBeat` (on by default).
Neither changes speech frequency. `voice.readChat` (off by default), which reads the
answers of the chat aloud in Japanese, and `reply.chinese` (on by default), which asks the chat to answer in
Chinese (see [the official channel](main-layer.md#the-official-channel)), are also of the extension alone. In the shared preferences folder the current file takes priority.
The old name remains a fallback even if it arrives by sync after an empty start.

There is no entry in the menu of the AIRI tray. The entries are her right-click menu ("设置…"), the item "设置" of
the menu in the menu bar (batch 5, PRO-1330), and Raycast ("夏目设置").

Still set in the old panel (the button "打开旧面板", there while Hammerspoon runs): the voiceprint, the local
voice environment, and the Whisper model, until the voice page of part 7 of batch 6 has them. The word lists and
voice shortcuts open as a file ("语音词表"). The context menu, the plugins, and the focus grid have no place
(see `hammerspoon-retire.md`).

Rows that only Hammerspoon reads are on the window only while it listens (`"hs": true` in `pages.json`).

Removed from the window, because no side reads them in the extension, or their plugin is gone. The keys stay in the
file as they are.

| Keys | Why |
| --- | --- |
| `bubble.*` (2 keys) | the bubble of the old body |
| `ask.*` (7 keys) | the answer card is not in this repository |
| `launcher.*` (6 keys) | the old launcher |
| `roam.*` (17 keys) | kept for older clients and rollback; the extension uses the independent motion settings |
| `look.*` (2 keys) | small actions of the old body |
| `chat.*` (14 keys) | the chat card is not in this repository |
| `clipboard.*` (3 keys) | a plugin of the old launcher |
| `browser.*` (1 key) | a plugin of the old launcher |
| `alarm.*` (4 keys) | a plugin of the old launcher |
| `listen.wakeHide`, `listen.confirmVoice`, `listen.confirmListen`, `listen.chatFix`, `desktop.followUp`, `osu.chat`, `osu.launcher`, `desktop.drag`, `desktop.faceMouse`, `desktop.rain`, `desktop.nowPlaying`, `desktop.translateCopy`, `desktop.glance`, `desktop.climb`, `wechat.chat`, `desktop.noticeChat`, `desktop.stand`, `reminders.chat` | they act on the old body, the chat card, or the old launcher |

Also removed: the button "检查更新并更新" and the sync note (`update.sh` is not here; the group "同步" of the window
is in their place, `settings-sync.md`), the reading aloud of the chat (void, see "Missed"), and the old launcher.

Not moved on purpose: the question that the old panel asks when two sides changed the same item
("同一项设置有两个值"). The extension reads the file before each write and changes only that key, so no other key is
lost; for the same key, the last choice wins.

## Permissions and privacy

No new permission of macOS is asked for. The window uses the keychain of the login (`security`, the same entries as
before), a dialog of the system for typing a key (`osascript`), `open` for the file and the log folder, and `plutil`
to read the bundle id of the application that you pick. These four run from the main process
(`extension/settings/run.ts`). A key goes from the dialog to `security` over the standard input: it is never on a
command line, on the page, in a message of the socket, or in a log. The test of a key sends it only to its own
service. No value of a setting and no path is logged.

The folder of the local voice engine (`sovitsRoot`) still comes from Hammerspoon and is kept in `voice.json`.

## Specs

| Lua spec | Here |
| --- | --- |
| `test/settings_spec.lua` (the store) | `extension/settings/settings.test.ts` for the parts that moved: the shape of the file, unknown keys, broken file, the old name, the messages of a refused value. The Lua spec stays, since Hammerspoon still reads the file. Its lock and conflict cases have none: see above. |
| `natsume-settings/panel_spec.lua`, `settings_page_spec.js` | `extension/main/settings.test.ts` for the messages of the page that the window keeps. None for the rest: the old panel stays as it is. |
| `natsume-settings/settings_inventory_spec.lua` | `extension/settings/settings.test.ts` compares the schema with `settings-manifest.json`, `lines.lua`, and the page. |
| (new) `natsume/settings_owner_spec.lua` | The Hammerspoon side: with the item it writes nothing and opens no panel. |

## Missed: no batch takes these

What this means after Hammerspoon stops is in `hammerspoon-retire.md`.

- [ ] The second bubble of the morning (`watch/unlock.lua:71-136`). The overdue reminder (`desktop.overdue`) and
  the days together (`desktop.days`) still work in Hammerspoon and end when it stops. The follow-up of yesterday
  reads the memory of the chat card, which is not in this repository.
- [ ] The gesture at a change of the brightness (`watch/screen.lua:29`). It reads a private interface.
- [ ] The title of the song on hover (`watch/music.lua:53-59,149-160`). It needs the frame of the old window, so it
  has no effect with the body of the extension.
- [ ] The tea of the menu and its card (`watch/sitting.lua:90-119`). The card is of batch 4 and the menu of batch 5.
- [ ] The motion preview of the settings (`plugins/natsume/preview.lua`). It plays on the old body only.
- [x] The sync of the shared settings between two Macs: the extension does it (PRO-1348, `settings-sync.md`).
- Void: reading the chat aloud (PRO-687). The chat card (`natsume-chat`) is not in this repository, and AIRI has
  its own chat.

## Before the delete

The switch deletes nothing. The extension still reads these files of `hammerspoon/`, so a later delete has to move
them first.

| File | Who reads it |
| --- | --- |
| `plugins/natsume/japanese-lines.json` | `extension/voice/ja.ts`, `extension/watch/greet-ja.ts` (bundled into the build) |
| `plugins/natsume/play.swift` | `scripts/lib/build.ts` compiles the player from it |
| `core/ocr.swift` | `scripts/lib/build.ts` compiles `natsume-ocr` from it |
| `plugins/natsume-desktop/out-probe.swift` | `scripts/lib/build.ts` compiles `natsume-out-probe` from it |
| `plugins/natsume-settings/settings.html` | `scripts/lib/build.ts` copies it as the settings page |
| `plugins/natsume-desktop/lines.lua` | `extension/watch/lines.test.ts` compares the lines |
| `test/fixtures/` | tests of `extension/` and `raycast/` |
