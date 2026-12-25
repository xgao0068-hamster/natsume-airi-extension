import Foundation

// The config strings must stay alive until the C constructor returns.
private final class ConfigStrings {
    private var buffers: [UnsafeMutablePointer<CChar>] = []
    func add(_ value: String) -> UnsafePointer<CChar>? {
        guard let buffer = strdup(value) else { return nil }
        buffers.append(buffer)
        return UnsafePointer(buffer)
    }
    deinit { buffers.forEach { free($0) } }
}

private func existing(_ path: String) throws -> String {
    guard FileManager.default.isReadableFile(atPath: path) else { throw SpeechError.model }
    return path
}

final class SenseVoice {
    private let recognizer: OpaquePointer

    init(_ args: Arguments) throws {
        let directory = try args.require("model")
        let strings = ConfigStrings()
        var config = SherpaOnnxOfflineRecognizerConfig()
        config.feat_config.sample_rate = Int32(sampleRate)
        config.feat_config.feature_dim = 80
        config.model_config.tokens = try strings.add(existing(directory + "/tokens.txt"))
        config.model_config.sense_voice.model = try strings.add(existing(directory + "/model.int8.onnx"))
        config.model_config.sense_voice.language = strings.add(args["language"] ?? "zh")
        config.model_config.sense_voice.use_itn = 1
        config.model_config.provider = strings.add("cpu")
        config.model_config.num_threads = 2
        config.decoding_method = strings.add("greedy_search")
        guard let recognizer = withExtendedLifetime(strings, { SherpaOnnxCreateOfflineRecognizer(&config) }) else {
            throw SpeechError.model
        }
        self.recognizer = recognizer
    }

    deinit { SherpaOnnxDestroyOfflineRecognizer(recognizer) }

    func recognize(_ samples: [Float]) throws -> String {
        guard let stream = SherpaOnnxCreateOfflineStream(recognizer) else { throw SpeechError.model }
        defer { SherpaOnnxDestroyOfflineStream(stream) }
        SherpaOnnxAcceptWaveformOffline(stream, Int32(sampleRate), samples, Int32(samples.count))
        SherpaOnnxDecodeOfflineStream(recognizer, stream)
        guard let result = SherpaOnnxGetOfflineStreamResult(stream) else { throw SpeechError.model }
        defer { SherpaOnnxDestroyOfflineRecognizerResult(result) }
        let text = String(cString: result.pointee.text)
            .replacingOccurrences(of: #"<\|[^|]*\|>"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return text.rangeOfCharacter(from: .alphanumerics) == nil ? "" : text
    }
}

final class Voiceprint {
    private let extractor: OpaquePointer
    private let profiles: [String: [Float]]

    init(model: String, profile: String) throws {
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: profile)))
        guard let record = json as? [String: Any] else { throw SpeechError.profile }
        let devices = record["devices"] as? [String: [String: Any]] ?? ["未知设备": record]
        let strings = ConfigStrings()
        var config = SherpaOnnxSpeakerEmbeddingExtractorConfig()
        config.model = try strings.add(existing(model))
        config.provider = strings.add("cpu")
        config.num_threads = 1
        guard let extractor = withExtendedLifetime(strings, { SherpaOnnxCreateSpeakerEmbeddingExtractor(&config) }) else {
            throw SpeechError.model
        }
        let dimension = Int(SherpaOnnxSpeakerEmbeddingExtractorDim(extractor))
        self.extractor = extractor
        profiles = devices.compactMapValues { entry in
            guard let vector = entry["emb"] as? [NSNumber], vector.count == dimension else { return nil }
            return Self.normalized(vector.map(\.floatValue))
        }
    }

    deinit { SherpaOnnxDestroySpeakerEmbeddingExtractor(extractor) }

    private static func normalized(_ vector: [Float]) -> [Float]? {
        let norm = sqrt(vector.reduce(0) { $0 + $1 * $1 })
        return norm.isFinite && norm > 0 ? vector.map { $0 / norm } : nil
    }

    func score(_ samples: [Float]) -> (value: Float, device: String)? {
        guard samples.count >= sampleRate / 2, !profiles.isEmpty,
              let stream = SherpaOnnxSpeakerEmbeddingExtractorCreateStream(extractor) else { return nil }
        defer { SherpaOnnxDestroyOnlineStream(stream) }
        SherpaOnnxOnlineStreamAcceptWaveform(stream, Int32(sampleRate), samples, Int32(samples.count))
        SherpaOnnxOnlineStreamInputFinished(stream)
        guard SherpaOnnxSpeakerEmbeddingExtractorIsReady(extractor, stream) != 0,
              let embedding = SherpaOnnxSpeakerEmbeddingExtractorComputeEmbedding(extractor, stream) else { return nil }
        defer { SherpaOnnxSpeakerEmbeddingExtractorDestroyEmbedding(embedding) }
        let dimension = Int(SherpaOnnxSpeakerEmbeddingExtractorDim(extractor))
        guard let vector = Self.normalized(Array(UnsafeBufferPointer(start: embedding, count: dimension))) else { return nil }
        return profiles.sorted(by: { $0.key < $1.key }).map { device, profile in
            (value: zip(vector, profile).reduce(Float(0)) { $0 + $1.0 * $1.1 }, device: device)
        }.max { $0.value < $1.value }
    }
}

private let bakedKeywords = [
    "夏目": "x ià m ù",
    "natsume": "N AA2 T S UW1 M EY0",
    "控制台": "k òng zh ì t ái",
]
private let natsumeAliases = ["n à c ì m éi", "n à z ì m éi", "n á z ì m éi", "n à z ǐ m éi"]

private func keywordTokens(_ word: String, lexicon: [String: String], known: Set<String>) -> String? {
    if let baked = bakedKeywords[word.lowercased()] { return baked }
    var tokens: [String] = []
    for part in word.split(whereSeparator: \.isWhitespace) {
        if part.unicodeScalars.allSatisfy(\.isASCII) {
            guard let phones = lexicon[part.lowercased()] else { return nil }
            tokens.append(contentsOf: phones.split(whereSeparator: \.isWhitespace).map(String.init))
            continue
        }
        let pinyin = NSMutableString(string: String(part))
        guard CFStringTransform(pinyin as CFMutableString, nil, kCFStringTransformMandarinLatin, false) else { return nil }
        for syllable in (pinyin as String).precomposedStringWithCanonicalMapping.split(whereSeparator: \.isWhitespace) {
            let split = ["zh", "ch", "sh"].first { syllable.hasPrefix($0) } ?? String(syllable.prefix(1))
            let final = String(syllable.dropFirst(split.count))
            if known.contains(split), known.contains(final) {
                tokens += [split, final]
            } else {
                tokens.append(String(syllable))
            }
        }
    }
    return tokens.joined(separator: " ")
}

final class KeywordSpotter {
    private let spotter: OpaquePointer
    private let stream: OpaquePointer
    let words: [String]
    let skipped: [String]
    let encoder = "encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx"

    init(_ args: Arguments) throws {
        let directory = try args.require("model")
        let tokenFile = try existing(directory + "/tokens.txt")
        let known = Set(try String(contentsOfFile: tokenFile, encoding: .utf8).split(whereSeparator: \.isNewline)
            .compactMap { $0.split(whereSeparator: \.isWhitespace).first.map(String.init) })
        let lexiconText = (try? String(contentsOfFile: directory + "/en.phone", encoding: .utf8)) ?? ""
        var lexicon: [String: String] = [:]
        for line in lexiconText.split(whereSeparator: \.isNewline) {
            let fields = line.split(maxSplits: 1, whereSeparator: \.isWhitespace)
            if fields.count == 2, lexicon[fields[0].lowercased()] == nil {
                lexicon[fields[0].lowercased()] = String(fields[1])
            }
        }
        let requested = try args.require("words").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        var lines: [String] = []
        var accepted: [String] = []
        var skipped: [String] = []
        for word in requested {
            guard !word.isEmpty, !word.contains(where: \.isNewline),
                  let tokens = keywordTokens(word, lexicon: lexicon, known: known), !tokens.isEmpty,
                  tokens.split(separator: " ").allSatisfy({ known.contains(String($0)) }) else {
                skipped.append(word)
                continue
            }
            accepted.append(word)
            let label = " @" + word.replacingOccurrences(of: " ", with: "_")
            lines.append(tokens + label)
            if word.lowercased() == "natsume" {
                lines += natsumeAliases.filter { $0.split(separator: " ").allSatisfy { known.contains(String($0)) } }
                    .map { $0 + label }
            }
        }
        guard !lines.isEmpty else { throw SpeechError.arguments }
        self.words = accepted
        self.skipped = skipped
        let keywords = lines.joined(separator: "\n") + "\n"
        let strings = ConfigStrings()
        var config = SherpaOnnxKeywordSpotterConfig()
        config.feat_config.sample_rate = Int32(sampleRate)
        config.feat_config.feature_dim = 80
        config.model_config.tokens = strings.add(tokenFile)
        config.model_config.transducer.encoder = try strings.add(existing(directory + "/" + encoder))
        config.model_config.transducer.decoder = try strings.add(existing(directory + "/decoder-epoch-13-avg-2-chunk-16-left-64.onnx"))
        config.model_config.transducer.joiner = try strings.add(existing(directory + "/joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx"))
        config.model_config.provider = strings.add("cpu")
        config.model_config.num_threads = try Int32(args.number("threads", 1, in: 1...16))
        config.max_active_paths = 4
        config.num_trailing_blanks = try Int32(args.number("frames", 1, in: 1...100))
        config.keywords_score = try Float(args.number("score", 1.5, in: 0...100))
        config.keywords_threshold = try Float(args.number("threshold", 0.25, in: 0...1))
        config.keywords_buf = strings.add(keywords)
        config.keywords_buf_size = Int32(keywords.utf8.count)
        guard let spotter = withExtendedLifetime(strings, { SherpaOnnxCreateKeywordSpotter(&config) }) else {
            throw SpeechError.model
        }
        guard let stream = SherpaOnnxCreateKeywordStream(spotter) else {
            SherpaOnnxDestroyKeywordSpotter(spotter)
            throw SpeechError.model
        }
        self.spotter = spotter
        self.stream = stream
    }

    deinit {
        SherpaOnnxDestroyOnlineStream(stream)
        SherpaOnnxDestroyKeywordSpotter(spotter)
    }

    func reset() { SherpaOnnxResetKeywordStream(spotter, stream) }

    func accept(_ samples: [Float]) -> String? {
        SherpaOnnxOnlineStreamAcceptWaveform(stream, Int32(sampleRate), samples, Int32(samples.count))
        while SherpaOnnxIsKeywordStreamReady(spotter, stream) != 0 {
            SherpaOnnxDecodeKeywordStream(spotter, stream)
            guard let result = SherpaOnnxGetKeywordResult(spotter, stream) else { continue }
            let word = String(cString: result.pointee.keyword)
            SherpaOnnxDestroyKeywordResult(result)
            if !word.isEmpty {
                reset()
                return word.replacingOccurrences(of: "_", with: " ")
            }
        }
        return nil
    }
}
