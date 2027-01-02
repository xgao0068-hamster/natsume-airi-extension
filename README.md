# natsume-airi-extension

An extension for [AIRI](https://github.com/moeru-ai/airi) on macOS. It puts the Live2D character Natsume on the desktop.
You can pick her up, throw her, and put her on the edge of a window. She reacts to the chat of the official AIRI app.

The extension can be built and installed. She is drawn in six directions with a speech bubble, walks, sits on
windows, falls and lands, and reacts to the chat of the official AIRI app. She can also speak and listen, and
watch the desktop for reminders.

When AIRI runs, she checks what she relies on in it. What does not match is a line at the top of her settings
window and a line `airi-check` in the log, with what stops working. The rest goes on.

AIRI v0.17.3 moves its data to a new layout at its first start. v0.16.2 does not see what is changed after that, and
it no longer finds imported models and chat pictures. To be able to go back, quit AIRI and copy its whole user data
directory before the update.

If she keeps failing, she stops and a system notification says so. Run 「显示夏目」 in Raycast, or quit AIRI and
open it again, to bring her back.

| Directory | Content |
| --- | --- |
| `extension/` | The AIRI extension: window, Live2D stage, physics, and window positions. |
| `extension/main/` | The main layer. It runs in the AIRI main process. |
| `extension/stage/` | The renderer layer: the Live2D stage, the bubble, and the hit region. |
| `extension/body/` | The body process: the pure rules of the physics and the window positions. |
| `extension/shared/` | The messages between the layers, with runtime checks and size limits. |
| `extension/hooks/` | The hooks of zsh and Claude Code that tell her when a command ends or Claude waits. |
| `extension/legacy-fixtures/` | Frozen copies of the Hammerspoon side, which the specs compare with. |
| `raycast/` | The Raycast extension that asks Natsume and controls her. |
| `design/` | The motion notes. The tokens and the style sheet are in `extension/design/`. |

## Build, install, and remove

It needs Node.js 22 or later and AIRI on macOS. The oldest supported version of AIRI is v0.17.3. The manifest
still lets v0.16.2 load the extension, but there the hidden character window of AIRI may go on drawing.
Building also needs the Swift compiler (`swiftc`) and macOS SDK from Xcode or its Command Line Tools. The build
compiles `natsume-windows`, `natsume-play`, `natsume-sense`, and `natsume-beats` for the architecture of the Node process running the build.

```sh
npm ci
export NATSUME_SPEECH_CACHE="$HOME/.cache/natsume-speech"
NATSUME_SPEECH_DOWNLOAD=1 npm run build  # first build, see Speech helpers below
npm run install:extension     # copies it into AIRI and enables it
npm run uninstall:extension   # removes it and its entries, and nothing else
```

Quit AIRI first. These two scripts refuse to change anything while AIRI runs.
They use `~/Library/Application Support/ai.moeru.airi` as the user data directory.
Add `--user-data <directory>` to use another directory, for example an isolated one for a test.
A directory that does not exist yet needs `--create-user-data`. Run with `--help` for all options.

The install script copies the Live2D Cubism Core from the installed official app into the installed extension folder.
It does not put it in this repository. If it cannot find the Core, it says so and still installs the extension.
Use `--app <path to AIRI.app>` when the app is not in `/Applications`.

The check commands are `npm run typecheck` and `npm test`.
Before a release, [measure what she costs](docs/measure.md) and compare it with the last release.

## Install on a Mac, check, and go back

These five commands are the usual way to update a Mac that she lives on. Run them in a checkout of this
repository after `npm ci`. `<commit>` is the full 40-character id of a commit on `dev`.

```sh
export NATSUME_SPEECH_CACHE="$HOME/.cache/natsume-speech"   # already filled by a build before
npm run release:prepare -- --commit <commit>    # export, dependencies, build, hashes; AIRI is not touched
npm run release:switch -- --commit <commit> --switch voice.readChat=off
npm run release:status                          # installed commit, time, version before
npm run release:rollback                        # back to the version before
npm run release:restart                         # quit AIRI and open it again, now
```

**Before it changes anything** it checks that the commit is on `origin/dev`, that the official AIRI and Node are
in the ranges that the commit declares (`engines`), that there is room on the disk, and that the newest finished
`ci.yml` run of exactly this commit passed. Without such a run it stops. Only when the owner agrees to skip, add
`--owner-approved-skip-tests`; the install record keeps that.

The run is looked up with `gh api`, so the Mac needs `gh` and a `gh auth login`; there is no lookup without a
login. `prepare` or `switch` writes a pass into
`~/.local/state/natsume-install/slots/<commit>/passed-run.json` and later commands use it
without asking GitHub. A re-run of the same commit that fails after that does not take the pass back. Delete the
file to look again. A file that was edited is not used.

**Switches that are put aside** are listed in [scripts/held-switches.json](scripts/held-switches.json). `switch`
asks for `--switch <name>=on|off` for each one and gives the choice to the running extension.

**When AIRI runs,** `switch` and `rollback` change her without quitting it (official AIRI 0.17.3 or later). She
disappears for a second or two and comes back, and the chat is not touched. While she talks or listens they wait.
The first install, and a change that the running version cannot take by itself, ask you to quit AIRI first. The
commands never quit it to change a version. **When AIRI is closed,** they only change the files.

**Each version has a folder of its own** in the extension folder, named by its commit. The manifest is rewritten
last, in one write, and that names the version that runs. So a change that stops half way leaves a whole version.
`previous.json` names the version before; only that one is kept. The native helpers are in `native/`, at a path
that does not change; one is replaced only when its bytes differ.

**If the new version cannot be imported,** nothing is changed. **If it does not come up,** the manifest is put
back, and if that does not bring her back either, AIRI is restarted once. If only the Raycast extension fails,
she is already changed: run `switch` again.

After an update of the official app, `release:restart` restarts AIRI. You choose the time.

Candidates and the record are in `~/.local/state/natsume-install`. Remove old candidates there yourself when the
disk fills. The commands push nothing to GitHub.

For a trial with an isolated profile, give every command the same
`--state <dir> --user-data <dir> --raycast-dir <dir>`, add `--create-user-data` to the first `switch`, and see
`npm run release:status -- --help` for the other paths. The socket folder is shared by all profiles, so quit the
AIRI of the daily profile first.

### Speech helpers

Set `NATSUME_SPEECH_CACHE` to an external cache directory. On the first build, set
`NATSUME_SPEECH_DOWNLOAD=1` to fetch the pinned sherpa-onnx and whisper.cpp build
inputs. Subsequent builds can use the cache offline. A missing cache or incomplete
dependencies stop the default build before it publishes the extension manifest.
To build without dictation, even with a populated cache, run `npm run build -- --without-speech`.

```sh
NATSUME_SPEECH_CACHE="$HOME/.cache/natsume-speech" NATSUME_SPEECH_DOWNLOAD=1 npm run build
```

The build puts `natsume-speech` and `natsume-whisper` in `dist/natsume`. The speech
helper needs macOS 13 or later and expects `speech-libs` beside it. The Whisper
helper needs macOS 13.3 or later and expects `whisper.framework` beside it.
The build records `speech` in `capabilities.json` alongside the AIRI manifest.
Use `npm run install:extension` to install this build with its framework links.
The installer checks the listen bundle, six executables, both dynamic libraries and
the framework binary before replacing any files. Rebuild old source packages that
lack the capabilities file. A speech-free build can install from scratch or replace
another speech-free build. It cannot replace an installation declaring speech or
containing either native speech helper, including older installations.

Before release on a Mac with the build inputs cached, run:

```sh
NATSUME_SPEECH_CACHE="$HOME/.cache/natsume-speech" npm test -- scripts/lib/build.test.ts -t 'loads both native speech helpers'
```

Require one passing test. A skipped test or the Linux packaging checks do not verify
native loading. This test builds and installs in a temporary directory, removes a
helper from the candidate upgrade, and checks that both installed helpers still
load. It uses no microphone, model, or running AIRI instance.

Use existing model files by passing their paths to the helpers. The optional
`NATSUME_WHISPER_MODEL_DOWNLOAD=1` downloads the pinned 574 MB Whisper model to
the same cache. See [the speech helper notes](docs/speech-helpers.md) for commands
and offline measurements.

This project is not part of AIRI. It works with the official app and does not change it.

## License

The code has the [MIT license](LICENSE). The license does not cover the character art and the Live2D models.
The Live2D Cubism Core is not in this repository. The extension uses the copy in the AIRI app.

The speech helpers use [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.3/LICENSE)
(Apache-2.0), [ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/main/LICENSE)
(MIT), and [whisper.cpp](https://github.com/ggml-org/whisper.cpp/blob/v1.8.3/LICENSE) (MIT).
Whisper weights are from [OpenAI Whisper](https://github.com/openai/whisper/blob/main/LICENSE)
(MIT). The CAM++ speaker model comes from [3D-Speaker](https://github.com/modelscope/3D-Speaker)
(Apache-2.0). SenseVoiceSmall by FunAudioLLM uses the [FunASR Model Open Source License 1.1](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE).
The Zipformer keyword model mirror declares Apache-2.0. The original keyword release's model
license still needs verification before redistribution.
