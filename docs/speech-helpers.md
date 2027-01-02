# Native speech helpers · PRO-1333

The helpers are built separately from the AIRI runtime. The Hammerspoon flow continues to own recording and recognition.

## Interfaces

- `natsume-speech --permission` reports the current macOS microphone status. The recorder checks
  authorization before creating an audio engine. The helper never calls the permission request API.
- `natsume-speech --model "$keyword_model" --words "$wake_words" --clip-dir "$scratch"` uses the
  default microphone and voice processing. `--wake off` defers loading the keyword model.
  Add `--voiceprint "$speaker_model" --profile "$profile"` to check the nearest saved profile at each hit.
  The recorder reads `wake on`, `wake off`, `rec`, `recend`, `reccancel`, `endstream` and `quit`
  from stdin and emits the corresponding `kws.py` JSON lines. It retains two seconds of audio.
- Prefix the recorder options with `--file-input` to exercise the same code with audio files.
  Each `feed <path>` command consumes another 16 kHz mono signed 16-bit WAV.
- The recorder reads `--aec off` to record without voice processing. It follows the default input
  device: after a change of the device, or of its format (`AVAudioEngineConfigurationChange`), it
  prints `{"reopen":"device"|"format"}`, wires the same engine again, and prints a new ready line.
  A recording goes on in the same file. Without an input device it prints `{"waiting":true}` once,
  ends the recording, and waits.
- To try the microphone by hand, run `natsume-speech --wake off --clip-dir "$scratch"` and type
  `heard`. It writes no file and prints `{"heard":<blocks of 0.1 s since the last wiring>,"sound":<not all zeros>}`.
- `natsume-speech --device` prints the name of the default input device in the same form.
- `natsume-speech --voice-embed --model "$speaker_model"` takes the requests of the recognizers and
  answers `{"embedding":[...]}`, a normalized vector, or `null` for less than 0.5 s of audio.
- `MallocSpaceEfficient=1 natsume-speech --sensevoice --model "$sensevoice_model"` loads
  SenseVoice in its own process. Set the environment variable on that process before launch.
  The caller can send `quit` after the last request to release the model.
- `natsume-whisper --model "$whisper_model"` loads Whisper. Pass `--gpu off` for a CPU run.
- The recognizers send a ready line, then accept one JSON request per line with a `path` field and
  return `text` or `error`. Whisper also accepts `hint` and `retry`. The offline `--keyword`
  and `--voice-score` modes use the same request framing.
- The existing sherpa-onnx model pins for keyword spotting and SenseVoice are in
  [voice-models.json](../extension/listen/voice-models.json). The compared CAM++
  model has SHA-256 `aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2`.
  The helper uses the local copies and the build downloads the pinned Whisper model only on request.

## Offline comparison

Use the legacy Python environment that has sherpa-onnx and mlx-whisper. The legacy modules are not
in the current tree. Check out the tag `hammerspoon-last` into a second folder and point
`legacy_dir` at its `hammerspoon/plugins/natsume-listen`:

```sh
git worktree add --detach "$scratch/hammerspoon-last" hammerspoon-last
legacy_dir="$scratch/hammerspoon-last/hammerspoon/plugins/natsume-listen"
```

The benchmark reads the bank and profile without updating them. It sends local inputs to child
processes and prints numeric metrics. The optional per-clip rows contain the bank row number and metrics. Wake labels can be
supplied as a local JSON object whose keys are one-based bank row numbers and whose values are booleans.

The keyword tokenizer regression can be run on macOS with the legacy Python environment
and the pinned keyword model. It compares 137 individual characters and 11 words.

```sh
"$legacy_python" -B scripts/keyword-tokens-spec.py --model "$keyword_model" --legacy-dir "$legacy_dir"

"$legacy_python" -B scripts/measure-speech.py \
  --bank "$voice_bank" --bin-dir dist/natsume --scratch "$scratch" --legacy-dir "$legacy_dir" \
  --sensevoice "$sensevoice_model" --keyword-model "$keyword_model" --words "$wake_words" \
  --voice-model "$speaker_model" --profile "$profile" \
  --engines sensevoice keyword voice

"$legacy_python" -B scripts/measure-speech.py \
  --bank "$voice_bank" --bin-dir dist/natsume --scratch "$scratch" --legacy-dir "$legacy_dir" \
  --whisper-model "$whisper_model" --engines whisper --gpu --busy-file "$gpu_busy_file"
```

ARM64 MacBook Pro M1, 16 GB, Swift 6.4.4. The legacy Python environment used sherpa-onnx 2.0.3.
The initial Swift run used sherpa-onnx 1.13.4. The Whisper runs used whisper.cpp 1.8.3 with
Large v3 Turbo Q5_0. The MLX run used its GPU, and the native GPU helper initialized Metal.
Cold time starts before process launch. Hot time starts when the second file request is sent.
Both end when the corresponding JSON result arrives. The hot median uses all requests after
the first. The memory samples are `footprint` process totals taken after the
first and final requests. They exclude the driver and do not represent a peak or the full experience
from key release to insertion.

| Engine | Clips | Cold ms | Hot ms | Hot median ms | First MiB | Last MiB | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SenseVoice Python | 39 | 1042.0 | 73.2 | 95.2 | 176.05 | 187.92 | 0 |
| SenseVoice Swift 1.13.4 | 39 | 821.7 | 192.1 | 296.7 | 540.17 | 556.09 | 0 |
| Keyword Python | 39 | 666.2 | 31.8 | 53.2 | 54.81 | 56.20 | 0 |
| Keyword Swift | 39 | 598.8 | 39.1 | 61.6 | 65.20 | 66.31 | 0 |
| CAM++ Python | 38 | 520.5 | 56.1 | 70.9 | 72.80 | 93.75 | 0 |
| CAM++ Swift | 38 | 306.2 | 54.2 | 69.2 | 92.11 | 115.16 | 0 |
| Whisper.cpp CPU | 39 | 22401.2 | 9690.8 | 0.4 | 773.83 | 846.72 | 0 |
| Whisper MLX | 39 | 4996.7 | 1341.2 | 1.1 | 2243.97 | 2524.72 | 0 |
| Whisper.cpp Metal | 39 | 15527.5 | 1860.8 | 1.4 | 713.94 | 788.99 | 0 |

| Recognition | With output | Reference characters | Edits against reference | Matching paired outputs |
| --- | ---: | ---: | ---: | ---: |
| SenseVoice Python | 19 | 81 | 6 | 36 |
| SenseVoice Swift | 18 | 81 | 6 | 36 |
| Whisper.cpp CPU | 14 | 81 | 7 | |
| Whisper MLX | 14 | 81 | 11 | 36 |
| Whisper.cpp Metal | 14 | 81 | 7 | 36 |

| Keyword | Hits | Labeled positives | Labeled negatives |
| --- | ---: | ---: | ---: |
| Python | 0 | 0 | 0 |
| Swift | 0 | 0 | 0 |

| CAM++ matched pairs | Mean absolute difference | Maximum absolute difference | Changes at 0.3 |
| ---: | ---: | ---: | ---: |
| 38 | 0.000 | 0.000 | 0 |

The recognition reference is prior engine output for 15 clips. The bank had zero human references
and zero references with Latin letters. Whisper medians include clips rejected by the speech
gate. The keyword benchmark used the same built-in words on both engines. It had no
labeled wake clips. A temporary profile made from one held-out clip was used for the CAM++
comparison because a saved profile was unavailable.

## Whisper first result after restart

Both engines ran three times with the same local clip that started the full comparison.
Each run exited before the next launch. The order alternated, and the machine stayed up
between runs. Startup time spans process launch through readiness. MLX loads its weights
after readiness when it receives the first request, so launch-to-result is the comparison.

| Run | MLX ready ms | MLX first result ms | Metal ready ms | Metal first result ms | Metal / MLX |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 92.5 | 3281.6 | 5294.1 | 7188.8 | 2.19 |
| 2 | 122.6 | 2628.2 | 279.4 | 2170.6 | 0.83 |
| 3 | 99.3 | 2728.1 | 250.9 | 2140.0 | 0.78 |

The normalized first result matched on all three pairs. The original 15527.5 ms run
was followed by a 7188.8 ms first repeat and two runs near 2150 ms. The first repeat
spent 5294.1 ms before readiness. Runs 2 and 3 brought that phase below 280 ms,
with first-request inference near 1890 ms throughout. The test kept operating-system
caches intact, so it cannot attribute the change to shader compilation or file caching
individually.

| Run | Flash on ready ms | Flash on first result ms | Flash off ready ms | Flash off first result ms |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 8552.3 | 10448.0 | 284.5 | 2945.9 |
| 2 | 282.5 | 2171.8 | 281.2 | 2741.1 |
| 3 | 282.0 | 2173.6 | 279.6 | 2737.0 |

The temporary helper toggled the context's Flash Attention setting and alternated launch
order. Each pair produced the same normalized first result. Turning it off left later
readiness near 280 ms and added about 570 ms to the first result. The pinned library's
default has Flash Attention enabled.

The pinned XCFramework embeds Metal source. With a probe file named `default.metallib`
beside the executable, the diagnostic still reported loading the embedded Metal library
and selecting the Metal backend. Loading a precompiled
`default.metallib` requires a build with `GGML_METAL_EMBED_LIBRARY=OFF`. The installed
Xcode could locate the `metal` launcher, but it reported that the Metal Toolchain was
missing, and `metallib` was unavailable. No precompiled-library timing was collected.
[Metal loader](https://github.com/ggml-org/whisper.cpp/blob/v1.8.3/ggml/src/ggml-metal/ggml-metal-device.m)
[XCFramework build options](https://github.com/ggml-org/whisper.cpp/blob/v1.8.3/build-xcframework.sh)

## SenseVoice memory investigation

All runs used the same 239233841-byte int8 model with the hash from `voice-models.json`.
Both callers construct one recognizer. `vmmap` showed no mapping named for the model in the
plain Swift and Python runs. Comparing the same sherpa-onnx 2.0.3 dynamic libraries, Swift's
default malloc zone had 262.2 MiB allocated and 243.6 MiB of dirty fragmentation at ready.
Python showed 278.2 MiB allocated and 8.6 MiB of dirty fragmentation. The excess was
already present before the first request.

| Trial | Ready MiB | Last MiB | Hot median ms |
| --- | ---: | ---: | ---: |
| Python 2.0.3 | 317.06 | 338.58 | 82.9 |
| Swift 1.13.4, CPU, 2 threads | 536.88 | 554.22 | 279.7 |
| Swift 1.13.4, CPU, 1 thread | 536.56 | 443.92 | 541.2 |
| Swift 1.13.4, memory pattern off | 536.19 | 550.83 | 281.0 |
| Swift 1.13.4, CPU arena off | 536.66 | 576.20 | 275.2 |
| Swift 1.13.4, arena and pattern off | 536.36 | 573.56 | 274.4 |
| Swift 1.13.4, arena, pattern and graph optimization off | 538.50 | 609.25 | 286.6 |
| Swift 1.13.4, macOS malloc pressure relief | 536.06 | 553.63 | 274.0 |
| Swift 1.13.4 with Python's ONNX Runtime 1.28.2 | 536.36 | 554.20 | 81.2 |
| Swift with Python's sherpa-onnx 2.0.3 libraries | 537.11 | 554.74 | 80.3 |
| Python 2.0.3, space-efficient malloc | 74.42 | 94.69 | 83.3 |
| Swift 1.13.4, space-efficient malloc | 58.25 | 80.88 | 274.8 |
| Swift with Python's sherpa-onnx 2.0.3 libraries, space-efficient malloc | 58.34 | 81.22 | 82.8 |

The provider settings affected runtime allocations but left the startup footprint near
536 MiB. Setting `MallocSpaceEfficient=1` at launch reduced the retained malloc space.
A separate test setting `MallocLargeCache=0` reached 66.63 MiB at ready. The 2.0.3
static release reached 80.61 MiB after the last request but still took 270.8 ms at the
hot median. The pinned 2.0.3 shared release restores hot latency. Its two dylibs ship
beside the executable, which runs as a separate process.
[sherpa-onnx CPU provider options](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.4/sherpa-onnx/csrc/session.cc)

| Shared release comparison | Clips | Cold ms | Hot ms | Hot median ms | First MiB | Last MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Python, first run | 39 | 961.1 | 61.6 | 86.5 | 230.50 | 243.74 |
| Swift, first run | 39 | 2412.7 | 56.8 | 80.5 | 64.27 | 81.11 |
| Python, repeat | 39 | 809.1 | 58.5 | 83.0 | 315.89 | 337.03 |
| Swift, repeat | 39 | 1674.6 | 56.2 | 82.6 | 64.03 | 80.92 |

Both paired runs matched all 39 outputs, with 6 edits against 81 reference characters and
zero errors per engine. The keyword rerun had zero hits on 39 clips for each engine. The
CAM++ rerun had 38 matching score pairs and zero changes at 0.3.

## Integration decisions and remaining checks

- Use the native SenseVoice helper with `MallocSpaceEfficient=1` and launch it at key press
  or wake. Verify that startup is hidden by recording and measure release-to-text in AIRI.
  This helper processes whole files. Live segmentation belongs to the next recognition part.
- Use native Whisper with Metal and the default Flash Attention in the AIRI integration.
  The second and third fresh processes were below the 1.5× MLX limit, with ratios of 0.83
  and 0.78. The first launch can still take longer. Start it at key press or wake and
  measure the first launch after a reboot from release to displayed text. The labeled
  Mandarin and English comparison remains open. The 81 reference characters came
  from prior engine output. The Python MLX path stays available to Hammerspoon until
  the integration takes ownership.
- Keep the current wake path pending labeled positive and negative clips and a combined
  microphone, keyword and speaker process measurement. Use a saved profile and clips from
  both the enrolled and another speaker to check threshold decisions.
- Verify microphone permission attribution when AIRI launches the helper, actual echo cancellation,
  and the time from release to displayed text with a cold and a warm engine. The file-driven
  recorder check covered preroll, WAV finalization and cancellation. No microphone was opened
  for the comparison.
