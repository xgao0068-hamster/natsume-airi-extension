# Batch 3: music and osu! (PRO-1264, first part)

This is the checklist for the reactions to music and to osu!. The `file:line` numbers of the old code are
those of commit `e44c61f`.

- `[x]` The behaviour is in the extension, and a test case has it, or it stays in Hammerspoon as noted. The
  cases run on a development machine, not on the build server.
- **(Mac)** Also check it on the real machine.

The first batch moved at a calm speed of its own and did not claim to hit the beat. Since PRO-1346 she moves
only on a beat that is heard: see "The beat of the song" below.

## Who owns what

The file `moved` has two new items, `music` and `osu`. Each needs `voice`, as all watchers do.

| Item | The extension does | Hammerspoon keeps |
| --- | --- | --- |
| `music` | Everything that she does with her body while a song plays. | The bubble with the title on hover, and the title for the chat (`watch/music.lua:53-59,149-160,173`). They are features of the pointer and of the chat card. |
| `osu` | What she does while you play, at the results, and in the song selection. | The summary when you stop (`watch/osu.lua:120-134,357-370`), "move your wrist", the history, the launcher screen, the chat line, and the import of `.osz`. They merge the calendar and the bedtime, which did not move. She now bows or stretches with the summary. |

- [x] `music` taken: `watch/music.lua` does no reaction, also before the answer of the extension is read.
- [x] `osu` taken: nothing in Hammerspoon is held back, because Hammerspoon never moved her during osu!.
  Its setting `desktop.osuMove` goes to the extension.

## Music (`watch/music.lua`, `launcher-player/nowplaying.js`)

Sources:

- [x] Apple Music sends `com.apple.Music.playerInfo` at each change. `natsume-sense --music` passes on the
  state only. `music.lua:21,38-44,112-126` **(Mac)**
- [x] Every other player: the system "now playing" (MediaRemote), read only while a music application runs.
  Starting `osascript` every 3 seconds costs more than the reading, so one `osascript` stays while somebody
  asks: it looks once a second and prints a line when something changed. It ends with the watch process, 30
  seconds after the last question, and after ten minutes. `nowplaying.js`, `music.lua:19-20,138-145` **(Mac)**
  whether `osascript` that AIRI starts can still read it, and whether what a long-lived one reads stays fresh.
- [x] NetEase can play while a video is "now playing": the power assertion of NetEase tells.
  `nowplaying.js:48-53`
- [x] No Apple event is sent to any application, so no automation prompt. `nowplaying.js:37-46,69` is not
  ported. **(Mac)**
- [x] A video is not music: only the listed music applications, or an item that the system reports as
  music, count.
- [x] The title, artist, and album become a number inside the script. They are not passed on, logged, or kept.

What she does:

- [x] Start: she looks up, then smiles with narrowed eyes, then moves once the beat is heard. The models have
  no ears, so there is no "ear twitch": the look up stands for it.
- [x] While it plays: nod, sway, tap, shoulders, one at a time, a new one every 8 to 16 beats, never the same
  twice in a row, with a rest between them. The models have no shoulder or foot parameters: these two are
  moves of the body as a whole.
- [x] A bigger one every 3 to 6 minutes: a turn (only on a beat, and it begins on a strong one), humming
  with a note, or eyes closed. The small steps and the sway of the humming are left out of a song: they have a
  pace of their own, which crosses the beat (PRO-1346).
- [x] The longer the same song plays, the more she lets herself go: the moves get up to a third larger
  (full after 3 minutes).
- [x] Pause: she stops, looks toward the pointer, and returns to her usual face after 4 seconds.
- [x] Another song: another move, at the speed of its beat.
- [x] Sitting: her upper body and her whole body sway.
- [x] No daily scene and no nap while a song plays. Nap and music would fight, and music wins.
- [x] Not while: hidden, any reason to be quiet (meeting, do-not-disturb, game, menu), you hold a talk key or
  record, full screen, held or thrown, on a trip, the screen is locked. During a game the source is not read.
- [x] `music.lua:86-101` (one nod per song, 10 minutes per song, 3 seconds merge): replaced by the above.
- Not done: she does not walk to the window of the player. The card leaves that open.

## osu! (`watch/osu.lua`)

Source:

- [x] The newest `*.runtime.log` of `~/Library/Application Support/osu/logs`. A notification of a change of
  the file, not a timer. Only new lines are read: from the end at the start, from the beginning of a new file,
  and again from the beginning when the file became shorter. `osu.lua:465-533` **(Mac)**
- [x] The lines: the selected map, and "entered" and "exit from" of a screen. `osu.lua:42-58`
- [x] A play is one that you play yourself; a replay and spectating are not. `osu.lua:60-62`
- [x] Results reached: passed. Left without them, or entered again: failed or quit. Under 10 seconds without
  results does not count. `osu.lua:81-95,100-107`
- [x] The name of a map becomes a number where the line is parsed.
- [ ] **(Mac)** How soon osu! writes its lines to the file is not measured. The old code read them only after
  you left the game.

What she does, only while osu! is in front:

- [x] Playing: she goes to her home corner, turns toward the middle of the screen, and nods a little. No
  sound, no bubble, no walk, no jump. At most 30 frames a second; the skirt, the side hair, the speed lines,
  and the light of the day are off, the shadow stays.
- [x] Setting "打歌时完全不动" (`desktop.osuMove` off): she does none of that during a play.
- [x] Passed: a joy, a turn, or starry eyes, in turn, and a short line in a bubble. A play of 3 minutes or
  more: a second joy.
- [x] Failed or quit: a start, then a firm nod. The models have no fist: the firm nod stands for it.
- [x] The same map failed 3 or 4 times in a row: she only keeps you company. The 5th time: one caring line.
  Later: company only. A line that falls into a quick retry comes after that play.
- [x] A pass of that map after 3 fails or more: the biggest joy.
- [x] Song selection: another map, she peeks (once in 8 seconds at most). 45 seconds on one map, she tilts
  her head and waits.
- [x] No sound in all of this. A line is only a bubble, and does not count for the lines of the hour.
- [x] Every other game: as quiet as before. A meeting, do-not-disturb, a recording: nothing.
- [ ] **(Mac)** The frame rate and the input delay of osu! with and without her. If they are worse, the
  default of `desktop.osuMove` changes to off.

## Cases of the Lua specs

`O` is `extension/watch/music-osu.test.ts`, `A` is `extension/main/life/accompany.test.ts`.

| Lua case | TypeScript case |
| --- | --- |
| `music_spec`: a start gives one nod after 3 seconds; start and change give one reaction | A: begins with a look, then a smile, then moves |
| `music_spec`: start and pause within 3 seconds | O: a pause needs two looks that say so; A: stops at a pause |
| `music_spec`: the same song within 10 minutes | None: she moves as long as it plays. |
| `music_spec`: game, recording, meeting, do-not-disturb | A: does nothing while … |
| `music_spec`: no title, artist, or album in the log | O: passes no title on |
| `osu_spec`: which lines are read; UTC | O: reads only the lines that it knows. The times are only compared with each other, so UTC does not matter. |
| `osu_spec`: own plays, not replays | O: a replay and spectating are not a play |
| `osu_spec`: one play, enter to results or exit; enter again | O: tells a pass from a fail |
| `osu_spec`: under 10 seconds | O: a play under 10 seconds does not count |
| `osu_spec`: summary, switching out, `.osz`, history | They stay in Hammerspoon with their cases. |

## Privacy and permissions

- Read: which of the listed music applications run, the state that Apple Music sends, the system "now
  playing", the power assertions, and the log of osu!.
- No title or name leaves the place where it is read, except as a number that only says "the same one".
- No new permission. Screen recording is not used in this part.

## The beat of the song (second batch)

The first batch moves at an easy speed of its own. The second one listens to the sound that the Mac plays, so
that her moves land on the beat. It is new: Hammerspoon never had it.

- **The beat of the official app is not used.** Its capture and its detector run inside the hidden
  `beat-sync.html` window of AIRI, and its events go over the `BroadcastChannel` `airi::beat-sync`, which only
  pages of the same origin and session receive. Her stage has a session of its own, and the main layer cannot
  receive that channel. Reaching it would mean code injected into that window, which depends on an internal
  message format, and would switch the beat sync of the official app on and off under your hand. So
  `natsume-beats` (`extension/watch/beats.swift`) listens itself, and `extension/watch/beats.ts` with
  `extension/watch/beat-tracker.ts` finds the beat with a small recognition of its own. `natsume-beats` says for
  each short piece where something begins, in four bands and in the notes of the bass. How well these onsets
  repeat only proposes tempos. A tempo is taken when the same beat was found several times in a row, and from
  then on the next beat is predicted and the prediction is moved a little by what is heard. A beat that cannot
  be heard is carried on for a few seconds. A beat that is heard elsewhere than predicted (another song,
  another tempo) is given up at once.
- **The beat or the middle between two beats.** The loudest hits of many songs are between the beats.
  `extension/watch/beat-side.ts` asks the low drum, the notes of the bass and their changes, the top, and how
  one beat differs from the next, and checks it all the time. While that is not clear, or the other
  instruments are at another place of the beat (a broken rhythm), nothing is told and she listens quietly.
  Before she moves over to the other place she rests for a moment.
- **On the beat (PRO-1346).** The stage begins a move so that it is whole on a strong beat, changes moves on
  beats, draws one frame ahead, and has no speed of its own. With no clear beat she listens quietly: a slow
  tilt of her head or a smile at uneven times, and her breath.
- **Output latency.** Each line of `natsume-beats` says how long the default output device takes until the
  sound is heard, as CoreAudio tells it (0 when it cannot), and the beat is told that much later.
- **The gauge.** `npx tsx scripts/measure-beat.ts song.wav --beats song.beats.txt` runs a sound through the
  same parts and tells how far her moves land from the beats; `--synthetic` runs the made-up songs of
  `scripts/lib/beat-meter.test.ts`. The gauge requests the listener one second before the first sample.
- **Sound only.** It uses ScreenCaptureKit (macOS 13 or later). A stream of ScreenCaptureKit always has a
  picture: here it is 2 by 2 points, at most one in a minute, and no output takes it. Only seven numbers for
  each 21 ms leave the program: the loudness, and six that say where something begins. The sound of AIRI itself is left out of the capture, and nothing is counted
  while she speaks.
- **The permission** is "Screen & System Audio Recording". macOS gives it to the application that is
  responsible for the process, which for a helper that AIRI starts is `AIRI` (`/Applications/AIRI.app`, the
  official application that is in daily use). The extension never asks for it and never changes it: you switch
  it on in System Settings, and you may have to add `AIRI` with the "+" there and start it again. **(Mac)** the
  name that the list shows.
- **Without it** she listens to a song with no move of a beat, and the control socket says so:
  `{"v":1,"type":"beats"}` answers `{"v":1,"ok":true,"listening":false,"permission":"missing","failed":false}`.
- **When to listen.** A song playing or osu! in front must call for movement for one second before capture
  starts. She stops moving to the beat immediately when the request ends. The listener stays available for
  three seconds in case focus returns. Four seconds of silence still stop it. On shutdown the helper waits
  for capture startup to finish, then stops the stream and exits. A timeout bounds the wait. Losing the
  parent process ends the helper immediately.
- **To compare what it costs:** `act` with `beats.off` and `beats.on`.

