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
- `MallocSpaceEfficient=1 natsume-speech --sensevoice --model "$sensevoice_model"` loads
  SenseVoice in its own process. Set the environment variable on that process before launch.
  The caller can send `quit` after the last request to release the model.
- `natsume-whisper --model "$whisper_model"` loads Whisper. Pass `--gpu off` for a CPU run.
- The recognizers send a ready line, then accept one JSON request per line with a `path` field and
  return `text` or `error`. Whisper also accepts `hint` and `retry`. The offline `--keyword`
  and `--voice-score` modes use the same request framing.
- The existing sherpa-onnx model pins for keyword spotting and SenseVoice are in
  [voice-models.json](../hammerspoon/plugins/natsume-listen/voice-models.json). The compared CAM++
  model has SHA-256 `aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2`.
  The helper uses the local copies and the build downloads the pinned Whisper model only on request.

## Offline comparison

Use the legacy Python environment that has sherpa-onnx and mlx-whisper. The benchmark reads the
bank and profile without updating them. It sends local inputs to child processes and prints numeric
metrics. The optional per-clip rows contain the bank row number and metrics. Wake labels can be
supplied as a local JSON object whose keys are one-based bank row numbers and whose values are booleans.

```sh
"$legacy_python" -B scripts/measure-speech.py \
  --bank "$voice_bank" --bin-dir dist/natsume --scratch "$scratch" \
  --sensevoice "$sensevoice_model" --keyword-model "$keyword_model" --words "$wake_words" \
  --voice-model "$speaker_model" --profile "$profile" \
  --engines sensevoice keyword voice

"$legacy_python" -B scripts/measure-speech.py \
  --bank "$voice_bank" --bin-dir dist/natsume --scratch "$scratch" \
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
- Keep MLX Whisper. In the matched run, Metal saved 1735.73 MiB after the last request and took
  10530.8 ms longer on the cold request and 519.6 ms longer on the first warm request. A labeled
  Mandarin and English comparison remains open. The source of the 81 reference characters was
  prior engine output.
- Keep the current wake path pending labeled positive and negative clips and a combined
  microphone, keyword and speaker process measurement. Use a saved profile and clips from
  both the enrolled and another speaker to check threshold decisions.
- Verify microphone permission attribution when AIRI launches the helper, actual echo cancellation,
  and the time from release to displayed text with a cold and a warm engine. The file-driven
  recorder check covered preroll, WAV finalization and cancellation. No microphone was opened
  for the comparison.
