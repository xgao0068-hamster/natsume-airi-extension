#!/usr/bin/env python3
"""Compare speech helpers on a local voice bank and print numeric metrics only."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import select
import statistics
import subprocess
import sys
import tempfile
import time
import unicodedata
import wave

sys.dont_write_bytecode = True


def legacy(args):
    sys.path.insert(0, str(Path(args.legacy_dir).resolve()))
    with contextlib.redirect_stdout(sys.stderr):
        if args.legacy_engine == "sensevoice":
            import local_live
            run = local_live.make_engine({"svDir": args.sensevoice}, "")

            def recognize(path):
                text = local_live.clean(run(args.read_wav(path), True))
                return {"text": text} if text else {"error": "no_speech"}
        elif args.legacy_engine == "whisper":
            import asr_server

            def recognize(path):
                return asr_server.transcribe(path)
        elif args.legacy_engine == "voice":
            import voiceprint
            voice = voiceprint.Voiceprint(args.voice_model)
            voice.load(args.profile)

            def recognize(path):
                score = voice.score(args.read_wav(path))
                return {"voice": None if score is None else round(score, 3)}
        else:
            import kws
            import sherpa_onnx
            with tempfile.TemporaryDirectory(dir=args.scratch) as temp:
                keywords = Path(temp) / "keywords.txt"
                kws.keywords_file(args.keyword_model, args.words.split(","), str(keywords))
                files = {role: str(Path(args.keyword_model) / entry["name"])
                         for role, entry in kws.KWS["files"].items()}
                spotter = sherpa_onnx.KeywordSpotter(
                    **files, keywords_file=str(keywords), keywords_score=1.5, keywords_threshold=0.25,
                    num_threads=1, max_active_paths=4, num_trailing_blanks=1, provider="cpu")

            def recognize(path):
                samples = args.read_wav(path)
                stream = spotter.create_stream()
                for offset in range(0, len(samples), 1600):
                    stream.accept_waveform(16000, samples[offset:offset + 1600])
                    while spotter.is_ready(stream):
                        spotter.decode_stream(stream)
                        result = spotter.get_result(stream)
                        word = result if isinstance(result, str) else result.keyword
                        if word:
                            return {"hit": word.replace("_", " ")}
                return {"hit": None}
        if args.legacy_engine != "whisper":
            from asr_server import read_wav
            args.read_wav = read_wav
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        if line.strip() == "quit":
            return
        request = json.loads(line)
        try:
            with contextlib.redirect_stdout(sys.stderr):
                result = recognize(request["path"])
        except Exception:
            result = {"error": "recognize"}
        print(json.dumps(result), flush=True)


def footprint(pid):
    result = subprocess.run(["footprint", "-p", str(pid), "--noCategories", "-f", "bytes"],
                            capture_output=True, text=True, timeout=30)
    match = re.search(r"(?:phys(?:ical)?\.?[\s_]+footprint|total footprint)\s*:\s*([\d,]+)",
                      result.stdout, flags=re.I)
    return round(int(match[1].replace(",", "")) / 2**20, 2) if match else None


def read_packet(process):
    if not select.select([process.stdout], [], [], 180)[0]:
        raise TimeoutError
    packet = json.loads(process.stdout.readline())
    if not isinstance(packet, dict):
        raise ValueError
    return packet


def guard_gpu(args):
    if args.gpu and (not args.busy_file or Path(args.busy_file).exists()):
        raise RuntimeError("GPU busy")


def run_engine(command, samples, args, engine, *, environment_overrides=None):
    if engine == "whisper":
        guard_gpu(args)
    start = time.monotonic()
    results, times = [], []
    environment = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", HF_HUB_OFFLINE="1")
    environment.update(environment_overrides or {})
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True, env=environment) as process:
        try:
            if read_packet(process).get("ready") is not True:
                raise RuntimeError("worker startup")
            for sample in samples:
                if engine == "whisper":
                    guard_gpu(args)
                started = time.monotonic()
                process.stdin.write(json.dumps({"path": str(sample["path"])}) + "\n")
                process.stdin.flush()
                results.append(read_packet(process))
                ended = time.monotonic()
                if len(results) == 1:
                    cold = round((ended - start) * 1000, 1)
                    first_mib = footprint(process.pid)
                times.append(round((ended - started) * 1000, 1))
            warm_mib = footprint(process.pid)
            process.stdin.write("quit\n")
            process.stdin.flush()
            if process.wait(timeout=10):
                raise RuntimeError("worker exit")
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    return results, {
        "cold_ms": cold, "first_mib": first_mib, "warm_mib": warm_mib,
        "hot_ms": times[1] if len(times) > 1 else None,
        "hot_median_ms": round(statistics.median(times[1:]), 1) if len(times) > 1 else None,
        "errors": sum(result.get("error") not in (None, "no_speech", "made_up") for result in results),
    }


def normalized(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold()
                   if c.isalnum())


def edits(left, right):
    row = list(range(len(right) + 1))
    for i, a in enumerate(left, 1):
        next_row = [i]
        for j, b in enumerate(right, 1):
            next_row.append(min(row[j] + 1, next_row[-1] + 1, row[j - 1] + (a != b)))
        row = next_row
    return row[-1]


def measure(engine, args, samples):
    speech = str(Path(args.bin_dir) / "natsume-speech")
    if engine == "sensevoice":
        native = [speech, "--sensevoice", "--model", args.sensevoice]
    elif engine == "whisper":
        native = [str(Path(args.bin_dir) / "natsume-whisper"), "--model", args.whisper_model,
                  "--gpu", "on" if args.gpu else "off"]
    elif engine == "voice":
        native = [speech, "--voice-score", "--model", args.voice_model, "--profile", args.profile]
    else:
        native = [speech, "--keyword", "--model", args.keyword_model, "--words", args.words]

    if engine == "whisper" and not args.gpu:
        old, old_metrics = None, None
    else:
        old, old_metrics = run_engine([sys.executable, "-B", __file__, *sys.argv[1:],
                                       "--legacy-engine", engine], samples, args, engine)
    # This setting must be inherited at launch, before libmalloc initializes.
    native_environment = {"MallocSpaceEfficient": "1"} if engine == "sensevoice" else None
    new, new_metrics = run_engine(native, samples, args, engine, environment_overrides=native_environment)
    metrics = {"samples": len(samples), "old": old_metrics, "new": new_metrics}
    if engine in ("sensevoice", "whisper"):
        for prefix, results in (("old", old), ("new", new)):
            if results is not None:
                text = [normalized(result.get("text", "")) for result in results]
                metrics[prefix]["text_count"] = sum(bool(value) for value in text)
                for field in ("ref", "text"):
                    pairs = [(normalized(sample[field]), value) for sample, value in zip(samples, text)
                             if isinstance(sample.get(field), str) and normalized(sample[field])]
                    metrics[prefix][field + "_chars"] = sum(len(ref) for ref, _ in pairs)
                    metrics[prefix][field + "_edits"] = sum(edits(ref, value) for ref, value in pairs)
        if old is not None:
            metrics["matched"] = sum(normalized(a.get("text", "")) == normalized(b.get("text", ""))
                                     for a, b in zip(old, new))
    if engine == "voice":
        scored = [(a["voice"], b["voice"]) for a, b in zip(old, new)
                  if a.get("voice") is not None and b.get("voice") is not None]
        metrics["pairs"] = len(scored)
        metrics["mean_absolute_delta"] = round(statistics.mean(abs(a - b) for a, b in scored), 5) if scored else None
        metrics["max_absolute_delta"] = round(max(abs(a - b) for a, b in scored), 5) if scored else None
        metrics["threshold_changes"] = sum((a >= args.voice_threshold) != (b >= args.voice_threshold)
                                          for a, b in scored)
    if engine == "keyword":
        metrics["different_hits"] = sum(a.get("hit") != b.get("hit") for a, b in zip(old, new))
        for prefix, results in (("old", old), ("new", new)):
            metrics[prefix]["hits"] = sum(bool(item.get("hit")) for item in results)
            metrics[prefix]["true_hits"] = sum(bool(result.get("hit")) for sample, result in zip(samples, results)
                                              if sample.get("wake_expected") is True)
            metrics[prefix]["false_hits"] = sum(bool(result.get("hit")) for sample, result in zip(samples, results)
                                               if sample.get("wake_expected") is False)
        metrics["labeled_positive"] = sum(sample.get("wake_expected") is True for sample in samples)
        metrics["labeled_negative"] = sum(sample.get("wake_expected") is False for sample in samples)
    if args.per_clip:
        def numeric(result, sample):
            if engine == "voice":
                return result.get("voice")
            if engine == "keyword":
                return int(bool(result.get("hit")))
            reference = sample.get("ref") or sample.get("text")
            if reference:
                return edits(normalized(reference), normalized(result.get("text", "")))
            return None
        metrics["rows"] = [[sample["row"], numeric(old[index], sample) if old is not None else None,
                            numeric(new[index], sample)]
                           for index, sample in enumerate(samples)]
    return metrics


def make_profile(args, samples, directory):
    sys.path.insert(0, str(Path(args.legacy_dir).resolve()))
    from voiceprint import Voiceprint, read_wav
    extractor = Voiceprint(args.voice_model)
    for index, sample in enumerate(samples):
        vector = extractor.embed(read_wav(str(sample["path"])))
        if vector is not None:
            profile = Path(directory) / "comparison-profile.json"
            profile.write_text(json.dumps({"emb": vector.tolist()}))
            args.profile = str(profile)
            return samples[:index] + samples[index + 1:]
    raise RuntimeError("no enrollment sample")


def compatible_wav(path):
    try:
        with wave.open(str(path), "rb") as audio:
            return (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) == (16000, 1, 2) \
                and audio.getnframes() > 0
    except (OSError, EOFError, wave.Error):
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bank", required=True)
    parser.add_argument("--bin-dir", required=True)
    parser.add_argument("--legacy-dir", required=True,
                        help="hammerspoon/plugins/natsume-listen of a checkout of the tag hammerspoon-last")
    parser.add_argument("--scratch", required=True)
    parser.add_argument("--sensevoice")
    parser.add_argument("--keyword-model")
    parser.add_argument("--words")
    parser.add_argument("--voice-model")
    parser.add_argument("--profile")
    parser.add_argument("--temporary-profile", action="store_true",
                        help="Use a held-out clip for a temporary comparison profile")
    parser.add_argument("--voice-threshold", type=float, default=0.3)
    parser.add_argument("--whisper-model")
    parser.add_argument("--gpu", action="store_true")
    parser.add_argument("--busy-file")
    parser.add_argument("--wake-labels", help="Optional local JSON mapping 1-based bank row number to true or false")
    parser.add_argument("--per-clip", action="store_true")
    parser.add_argument("--engines", nargs="+", choices=("sensevoice", "keyword", "voice", "whisper"), required=True)
    parser.add_argument("--legacy-engine", choices=("sensevoice", "keyword", "voice", "whisper"), help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.legacy_engine:
        legacy(args)
        return
    bank = Path(args.bank).resolve()
    index = json.loads((bank / "index.json").read_text())["items"]
    labels = json.loads(Path(args.wake_labels).read_text()) if args.wake_labels else {}
    samples = []
    for row, item in enumerate(index, 1):
        name = item.get("file", "")
        relative = Path(name)
        if relative.name != name or relative.suffix.lower() != ".wav":
            continue
        path = bank / name
        if not path.is_symlink() and path.is_file() and compatible_wav(path):
            samples.append({**item, "path": path, "row": row, "wake_expected": labels.get(str(row))})
    if not samples:
        raise RuntimeError("no recordings")
    failures = 0
    for engine in args.engines:
        try:
            if engine == "voice" and not args.profile and args.temporary_profile:
                with tempfile.TemporaryDirectory(dir=args.scratch) as directory:
                    with contextlib.redirect_stdout(sys.stderr):
                        held_out = make_profile(args, samples, directory)
                    sys.argv += ["--profile", args.profile]
                    try:
                        metrics = measure(engine, args, held_out)
                    finally:
                        del sys.argv[-2:]
                        args.profile = None
            else:
                metrics = measure(engine, args, samples)
        except Exception:
            metrics = {"status": 1}
            failures += 1
        print(json.dumps({engine: metrics}, sort_keys=True), flush=True)
    if failures:
        sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print('{"status": 1}', flush=True)
        sys.exit(1)
