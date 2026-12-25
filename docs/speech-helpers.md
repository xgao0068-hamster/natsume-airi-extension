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
- `natsume-speech --sensevoice --model "$sensevoice_model"` loads SenseVoice in its own process.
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
The helpers used sherpa-onnx 1.13.4 and whisper.cpp 1.8.3 with Large v3 Turbo Q5_0.
Cold time starts before process launch. Hot time starts when the second file request is sent.
Both end when the corresponding JSON result arrives. The hot median uses all requests after
the first. The memory samples are `footprint` process totals taken after the
first and final requests. They exclude the driver and do not represent a peak or the full experience
from key release to insertion.

| Engine | Clips | Cold ms | Hot ms | Hot median ms | First MiB | Last MiB | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SenseVoice Python | 39 | 1042.0 | 73.2 | 95.2 | 176.05 | 187.92 | 0 |
| SenseVoice Swift | 39 | 821.7 | 192.1 | 296.7 | 540.17 | 556.09 | 0 |
| Keyword Python | 39 | 666.2 | 31.8 | 53.2 | 54.81 | 56.20 | 0 |
| Keyword Swift | 39 | 598.8 | 39.1 | 61.6 | 65.20 | 66.31 | 0 |
| CAM++ Python | 38 | 520.5 | 56.1 | 70.9 | 72.80 | 93.75 | 0 |
| CAM++ Swift | 38 | 306.2 | 54.2 | 69.2 | 92.11 | 115.16 | 0 |
| Whisper.cpp CPU | 39 | 22401.2 | 9690.8 | 0.4 | 773.83 | 846.72 | 0 |

| Recognition | With output | Reference characters | Edits against reference | Matching SenseVoice outputs |
| --- | ---: | ---: | ---: | ---: |
| SenseVoice Python | 19 | 81 | 6 | 36 |
| SenseVoice Swift | 18 | 81 | 6 | 36 |
| Whisper.cpp CPU | 14 | 81 | 7 | |

| Keyword | Hits | Labeled positives | Labeled negatives |
| --- | ---: | ---: | ---: |
| Python | 0 | 0 | 0 |
| Swift | 0 | 0 | 0 |

| CAM++ matched pairs | Mean absolute difference | Maximum absolute difference | Changes at 0.3 |
| ---: | ---: | ---: | ---: |
| 38 | 0.000 | 0.000 | 0 |

The recognition reference is prior engine output for 15 clips. The bank had zero human references
and zero references with Latin letters. The CPU Whisper median includes clips rejected by the
speech gate. The keyword benchmark used the same built-in words on both engines. It had no
labeled wake clips. A temporary profile made from one held-out clip was used for the CAM++
comparison because a saved profile was unavailable.

## Integration decisions and remaining checks

- Keep Python SenseVoice. Swift used 2.96 times the final memory and 3.12 times the median warm
  latency. This helper processes whole files. Integration of live segmentation belongs to the
  next recognition part.
- Keep MLX Whisper pending the matched Metal run and a Mandarin/English comparison on labeled
  recordings. The CPU run was an offline check of the model and wrapper.
- Keep the current wake path pending labeled positive and negative clips and a combined
  microphone, keyword and speaker process measurement. Use a saved profile and clips from
  both the enrolled and another speaker to check threshold decisions.
- Verify microphone permission attribution when AIRI launches the helper, actual echo cancellation,
  and the time from release to displayed text with a cold and a warm engine. The file-driven
  recorder check covered preroll, WAV finalization and cancellation. No microphone was opened
  for the comparison.
