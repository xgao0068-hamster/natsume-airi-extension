import Foundation
import zlib

private let prompt = "以下是普通话的句子。"
private let boilerplate = [
    "ご視聴ありがとうございました", "チャンネル登録", "thanksforwatching", "thankyouforwatching",
    "pleasesubscribe", "amaraorg", "不吝点赞", "不吝點贊", "明镜与点点", "字幕由", "字幕提供",
    "谢谢观看", "謝謝觀看", "谢谢收看", "謝謝收看", "词曲", "作词", "作曲", "编曲",
]

private struct Decoded {
    let text: String
    let segments: [String]
}

// UTF-8 bytes over the bytes of `zlib.compress`, as mlx_whisper counts it for `asr_server.py`.
private func compressionRatio(_ text: String) -> Double {
    let bytes = [UInt8](text.trimmingCharacters(in: .whitespacesAndNewlines).utf8)
    var size = compressBound(uLong(bytes.count))
    var packed = [UInt8](repeating: 0, count: Int(size))
    guard compress(&packed, &size, bytes, uLong(bytes.count)) == Z_OK else { return 0 }
    return Double(bytes.count) / Double(size)
}

private func suspicious(_ heard: Decoded) -> Bool {
    let plain = heard.text.lowercased().replacingOccurrences(of: #"[\s\W_]+"#, with: "", options: .regularExpression)
    return plain.isEmpty || boilerplate.contains { plain.contains($0) }
        || plain.range(of: #"(.{2,6})\1{3,}"#, options: .regularExpression) != nil
        // Many characters that compress this well are a loop too.
        || heard.segments.contains { compressionRatio($0) > 2.4 }
}

private func speechSpan(_ samples: [Float]) -> [Float]? {
    let frame = 480
    let levels = (0..<(samples.count / frame)).map { index in
        sqrt(samples[index * frame..<(index + 1) * frame].reduce(0) { $0 + $1 * $1 } / Float(frame))
    }
    let sorted = levels.sorted()
    guard let peak = sorted.last else { return nil }
    let threshold = max(0.004, min(sorted[sorted.count / 10] * 3, peak * 0.3))
    let loud = levels.indices.filter { levels[$0] > threshold }
    guard loud.count * frame >= sampleRate / 4, let first = loud.first, let last = loud.last else { return nil }
    let pad = sampleRate / 5
    return Array(samples[max(0, first * frame - pad)..<min(samples.count, (last + 1) * frame + pad)])
}

private final class WhisperEngine {
    private let context: OpaquePointer
    private let threads: Int32

    init(_ args: Arguments) throws {
        var parameters = whisper_context_default_params()
        parameters.use_gpu = args["gpu"] != "off"
        threads = try Int32(args.number("threads", 4, in: 1...16))
        let model = try args.require("model")
        guard FileManager.default.isReadableFile(atPath: model),
              let context = whisper_init_from_file_with_params(model, parameters) else { throw SpeechError.model }
        self.context = context
    }

    deinit { whisper_free(context) }

    func recognize(_ path: String, request: [String: Any]) throws -> [String: Any] {
        let start = now()
        guard let samples = try speechSpan(readSamples(path)) else { return ["error": "no_speech"] }
        let hint = request["hint"] as? String ?? ""
        var heard = try decode(samples, instruction: hint.isEmpty ? prompt : String(prompt.dropLast()) + "，" + hint)
        var tags: [String: Any] = [:]
        if suspicious(heard), !hint.isEmpty, request["retry"] as? Bool == true {
            heard = try decode(samples, instruction: prompt)
            tags["retried"] = "no_hint"
        }
        tags["ms"] = elapsed(start)
        if suspicious(heard) { tags["error"] = "made_up" }
        else { tags["text"] = heard.text }
        return tags
    }

    private func decode(_ samples: [Float], instruction: String) throws -> Decoded {
        var params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY)
        params.print_progress = false
        params.print_realtime = false
        params.print_timestamps = false
        params.print_special = false
        params.no_timestamps = true
        params.no_context = true
        params.n_threads = threads
        let status = "zh".withCString { language in
            instruction.withCString { prompt in
                params.language = language
                params.initial_prompt = prompt
                return whisper_full(context, params, samples, Int32(samples.count))
            }
        }
        guard status == 0 else { throw SpeechError.model }
        let segments = (0..<whisper_full_n_segments(context)).compactMap { index in
            whisper_full_get_segment_text(context, index).map { String(cString: $0) }
        }
        return Decoded(text: segments.joined().trimmingCharacters(in: .whitespacesAndNewlines), segments: segments)
    }
}

@main
struct Whisper {
    static func main() {
        whisper_log_set({ _, _, _ in }, nil)
        do {
            let engine = try WhisperEngine(Arguments(CommandLine.arguments.dropFirst()))
            serve(engine.recognize)
        } catch {
            writeError(error, fallback: .model)
            exit(1)
        }
    }
}
