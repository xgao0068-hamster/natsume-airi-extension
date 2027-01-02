import AVFoundation
import CoreAudio
import Foundation

private let null = NSNull()
private let chunkSize = sampleRate / 10

private func roundedScore(_ score: Float) -> Double { (Double(score) * 1000).rounded() / 1000 }

private func systemAddress(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                               mElement: kAudioObjectPropertyElementMain)
}

private let noDevice = AudioDeviceID(kAudioObjectUnknown)

private func defaultInput() -> AudioDeviceID {
    var address: AudioObjectPropertyAddress = systemAddress(kAudioHardwarePropertyDefaultInputDevice)
    var device: AudioDeviceID = noDevice
    var size: UInt32 = UInt32(MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr
    else { return noDevice }
    return device
}

// The name that Hammerspoon keeps with a voiceprint (`hs.audiodevice.defaultInputDevice():name()`).
private func defaultInputName() -> String {
    let device: AudioDeviceID = defaultInput()
    guard device != noDevice else { return "default" }
    var nameAddress: AudioObjectPropertyAddress = systemAddress(kAudioObjectPropertyName)
    var name: Unmanaged<CFString>? = nil
    var size: UInt32 = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(device, &nameAddress, 0, nil, &size, &name) == noErr,
          let value: Unmanaged<CFString> = name else { return "default" }
    return value.takeRetainedValue() as String
}

private final class Recording {
    let id: String
    let path: String
    private let file: FileHandle
    let pre: Double
    private let limit: Int
    private var count = 0
    private var peak: Float = 0
    var started: Bool
    var full: Bool { count >= limit }

    init(id: String, path: String, pre: [Float], seconds: Double) throws {
        let fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
        guard fd >= 0 else { throw SpeechError.output }
        self.file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        self.id = id
        self.path = path
        self.pre = Double(pre.count) / Double(sampleRate)
        self.limit = pre.count + Int(seconds * Double(sampleRate))
        started = id == "wake"
        do {
            // Readers can follow the data while it is being written.
            try file.write(contentsOf: Self.header(UInt32.max, riffLength: UInt32.max))
            try append(pre)
        } catch {
            try? file.close()
            try? FileManager.default.removeItem(atPath: path)
            throw error
        }
    }

    private static func header(_ bytes: UInt32, riffLength: UInt32) -> Data {
        var data = Data("RIFF".utf8)
        func add<T: FixedWidthInteger>(_ value: T) {
            data.append(withUnsafeBytes(of: value.littleEndian) { Data($0) })
        }
        add(riffLength)
        data.append(Data("WAVEfmt ".utf8))
        add(UInt32(16))
        for value: UInt16 in [1, 1] { add(value) }
        add(UInt32(sampleRate))
        add(UInt32(sampleRate * 2))
        for value: UInt16 in [2, 16] { add(value) }
        data.append(Data("data".utf8))
        add(bytes)
        return data
    }

    func append(_ samples: [Float]) throws {
        let pcm = samples.prefix(max(0, limit - count)).map { value -> Int16 in
            let value = value.isFinite ? max(-1, min(32767.0 / 32768.0, value)) : 0
            peak = max(peak, abs(value))
            return Int16(value * 32768).littleEndian
        }
        try file.write(contentsOf: pcm.withUnsafeBytes { Data($0) })
        count += pcm.count
    }

    func finish(_ why: String, cancel: Bool) {
        var cancelled = cancel || !started
        do {
            let bytes = UInt32(count * 2)
            try file.seek(toOffset: 0)
            try file.write(contentsOf: Self.header(bytes, riffLength: bytes + 36))
        } catch {
            cancelled = true
        }
        try? file.close()
        if cancelled { try? FileManager.default.removeItem(atPath: path) }
        let secs = (Double(count) / Double(sampleRate) - pre) * 10
        var result: [String: Any] = ["why": why, "secs": secs.rounded() / 10, "peak": cancelled ? null : peak as Any]
        if id == "wake" {
            result["streamEnd"] = path
            emit(result)
            result.removeValue(forKey: "streamEnd")
        }
        result["recEnd"] = id
        result["path"] = path
        result["cancelled"] = cancelled
        emit(result)
    }
}

// Commands and samples are consumed on the main queue. Only the tap owns its converter.
private final class Recorder {
    private let args: Arguments
    /** One for as long as the program runs. It is wired again and never released (PRO-1702). */
    private lazy var engine = AVAudioEngine()
    /** The default microphone that the engine was wired to. */
    private var device: AudioDeviceID = noDevice
    /** There is no microphone: nothing runs until there is one. */
    private var waiting = false
    private var reopening = false
    /** Samples of a tap that was removed count for nothing. */
    private var generation = 0
    private var startedAt = now()
    private let clipDir: String
    private let voiceprint: Voiceprint?
    private let voiceThreshold: Double
    private let voiceSamples: Int
    private var spotter: KeywordSpotter?
    private var wakeOn: Bool
    private var ring: [Float] = []
    private var pending: [Float] = []
    private var recording: Recording?
    private var chunks = 0
    private var heardAudio = false
    private var silent = false

    init(_ args: Arguments) throws {
        self.args = args
        clipDir = try args.require("clip-dir")
        wakeOn = args["wake"] != "off"
        voiceThreshold = try args.number("vp-threshold", 0.3, in: -1...1)
        voiceSamples = try Int(args.number("vp-secs", 1.5, in: 0.5...2) * Double(sampleRate))
        if let model = args["voiceprint"], let profile = args["profile"], !model.isEmpty, !profile.isEmpty {
            voiceprint = try? Voiceprint(model: model, profile: profile)
            if voiceprint == nil { emit(["warn": "voiceprint", "detail": "profile"]) }
        } else {
            voiceprint = nil
        }
        if wakeOn { spotter = try KeywordSpotter(args) }
        try FileManager.default.createDirectory(atPath: clipDir, withIntermediateDirectories: true)
    }

    /// Wires the engine to the default microphone of now. It does not follow a change by itself.
    private func openEngine() throws {
        device = defaultInput()
        waiting = device == noDevice
        if waiting {
            finish("没有麦克风")
            emit(["waiting": true])
            return
        }
        startedAt = now()
        let input = engine.inputNode
        if args["aec"] != "off", !input.isVoiceProcessingEnabled {
            do { try input.setVoiceProcessingEnabled(true) }
            catch { throw SpeechError.mic }
            if #available(macOS 14.0, *) {
                input.voiceProcessingOtherAudioDuckingConfiguration =
                    AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
            }
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0,
              let mono = AVAudioFormat(standardFormatWithSampleRate: format.sampleRate, channels: 1),
              let target = AVAudioFormat(standardFormatWithSampleRate: Double(sampleRate), channels: 1),
              let converter = AVAudioConverter(from: mono, to: target) else { throw SpeechError.mic }
        let current = generation
        input.installTap(onBus: 0, bufferSize: 1600, format: format) { [weak self] buffer, _ in
            guard let source = buffer.floatChannelData?[0], buffer.frameLength > 0,
                  let channel = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buffer.frameLength),
                  let destination = channel.floatChannelData?[0],
                  let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity:
                    AVAudioFrameCount(Double(buffer.frameLength) * Double(sampleRate) / mono.sampleRate) + 64) else { return }
            channel.frameLength = buffer.frameLength
            destination.update(from: source, count: Int(buffer.frameLength))
            var given = false
            let status = converter.convert(to: output, error: nil) { _, inputStatus in
                inputStatus.pointee = given ? .noDataNow : .haveData
                if given { return nil }
                given = true
                return channel
            }
            guard status != .error, let converted = output.floatChannelData?[0] else { return }
            let samples = Array(UnsafeBufferPointer(start: converted, count: Int(output.frameLength)))
            DispatchQueue.main.async {
                if self?.generation == current { self?.accept(samples) }
            }
        }
        do { try engine.start() }
        catch { throw SpeechError.mic }
    }

    private func closeEngine() {
        generation += 1
        // Without a microphone there is no tap, and the input node is not to be asked for.
        if !waiting { engine.inputNode.removeTap(onBus: 0) }
        engine.stop()
        engine.reset()
        // What was heard so far is of the old microphone. A recording goes on in the same file.
        ring.removeAll(keepingCapacity: true)
        pending.removeAll(keepingCapacity: true)
        spotter?.reset()
        chunks = 0
        heardAudio = false
        silent = false
    }

    /// One switch raises both notifications, and CoreAudio needs a moment to settle on the new device.
    private func reopenSoon(_ why: String) {
        if reopening { return }
        reopening = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
            self.reopening = false
            self.closeEngine()
            emit(["reopen": why])
            // A microphone that is there and does not open ends the program: the caller starts it again.
            do { try self.openEngine() }
            catch {
                writeError(error, fallback: .mic)
                self.finish("麦克风打不开")
                exit(1)
            }
        }
    }

    func runMicrophone() throws -> Never {
        try openEngine()
        var inputAddress: AudioObjectPropertyAddress = systemAddress(kAudioHardwarePropertyDefaultInputDevice)
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &inputAddress, DispatchQueue.main) { [weak self] _, _ in
            guard let self, defaultInput() != self.device else { return }
            self.reopenSoon("device")
        }
        // A new sample rate or channel count stops the engine, and this is posted.
        // The block keeps nothing of the notification: Apple warns against releasing the engine in it.
        _ = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            DispatchQueue.main.async {
                // One that runs was not stopped: to wire it again then could go on for ever.
                guard let self, !self.waiting, !self.engine.isRunning else { return }
                self.reopenSoon("format")
            }
        }

        // Keep these alive while dispatchMain is running.
        let signals = [SIGTERM, SIGINT].map { code in
            signal(code, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: code, queue: .main)
            source.setEventHandler { self.quit() }
            source.resume()
            return source
        }
        return withExtendedLifetime(signals) { () -> Never in
            DispatchQueue.global().async {
                while let line = readLine() {
                    DispatchQueue.main.async { self.command(line) }
                }
                DispatchQueue.main.async { self.quit() }
            }
            dispatchMain()
        }
    }

    private func quit() -> Never {
        finish("退出")
        engine.stop()
        exit(0)
    }

    func runFileInput() {
        emit(["input": "file"])
        while let line = readLine() {
            if line.hasPrefix("feed ") {
                do {
                    accept(try readSamples(String(line.dropFirst(5))))
                    emit(["fed": true])
                } catch { writeError(error, fallback: .bad_audio) }
            } else {
                command(line)
            }
        }
        finish("退出")
    }

    private func finish(_ why: String, cancel: Bool = false) {
        guard let recording else { return }
        recording.finish(why, cancel: cancel)
        self.recording = nil
        spotter?.reset()
        ring.removeAll(keepingCapacity: true)
    }

    private func start(_ id: String, _ pre: [Float], _ seconds: Double, _ path: String) -> Bool {
        finish("让给 " + id)
        if waiting {
            emit(["recEnd": id, "path": path, "secs": 0, "why": "没有麦克风", "cancelled": true])
            return false
        }
        do {
            recording = try Recording(id: id, path: path, pre: pre, seconds: seconds)
            return true
        } catch {
            emit(["warn": "rec", "id": id, "detail": "output"])
            if id != "wake" {
                emit(["recEnd": id, "path": path, "secs": 0, "why": "无法写入录音", "cancelled": true])
            }
            return false
        }
    }

    private func command(_ line: String) {
        let fields = line.split(separator: " ", maxSplits: 4)
        switch fields.first {
        case "quit": quit()
        // For a try by hand: the blocks of 0.1 s since the microphone was wired, and whether any was not all zeros.
        case "heard": emit(["heard": chunks, "sound": heardAudio])
        case "endstream": finish("说完")
        case "wake" where fields.count == 2:
            if fields[1] == "on" {
                if spotter == nil {
                    let started = now()
                    do {
                        let new = try KeywordSpotter(args)
                        spotter = new
                        emit(["wakeReady": elapsed(started), "words": new.words, "skipped": new.skipped, "model": new.encoder])
                    } catch {
                        emit(["wakeError": "model", "detail": (error as? SpeechError ?? .model).rawValue])
                        return
                    }
                }
                wakeOn = true
            } else if fields[1] == "off" {
                wakeOn = false
            }
            spotter?.reset()
        case "rec":
            guard fields.count == 5, let pre = Double(fields[2]), pre.isFinite,
                  let seconds = Double(fields[3]), (0...300).contains(seconds) else {
                emit(["warn": "rec", "detail": "arguments"])
                return
            }
            let preSamples = Int(min(2, max(0, pre)) * Double(sampleRate))
            _ = start(String(fields[1]), Array(ring.suffix(preSamples)), seconds, String(fields[4]))
        case "recend", "reccancel":
            if fields.count == 2, recording?.id == String(fields[1]) {
                let cancel = fields[0] == "reccancel"
                finish(cancel ? "不要了" : "说完", cancel: cancel)
            }
        default: break
        }
    }

    private func accept(_ samples: [Float]) {
        pending += samples
        while pending.count >= chunkSize {
            let chunk = Array(pending.prefix(chunkSize))
            pending.removeFirst(chunkSize)
            consume(chunk)
        }
    }

    private func consume(_ chunk: [Float]) {
        chunks += 1
        heardAudio = heardAudio || chunk.contains { $0 != 0 }
        if chunks == 1 {
            emit(["ready": elapsed(startedAt), "words": spotter?.words ?? [], "skipped": spotter?.skipped ?? [],
                  "model": spotter?.encoder ?? "", "wake": wakeOn])
        }
        if chunks == 30, !heardAudio {
            silent = true
            emit(["silent": true])
        }
        if silent, heardAudio {
            silent = false
            emit(["silent": false])
        }
        if let recording {
            do {
                try recording.append(chunk)
                if !recording.started {
                    recording.started = true
                    emit(["rec": recording.id, "path": recording.path, "pre": recording.pre])
                }
                if recording.full { finish("太长") }
            } catch { finish("无法写入录音", cancel: true) }
            return
        }
        ring += chunk
        if ring.count > 2 * sampleRate { ring.removeFirst(ring.count - 2 * sampleRate) }
        guard wakeOn, let word = spotter?.accept(chunk) else { return }
        let pre = ring
        ring.removeAll(keepingCapacity: true)
        let voice = voiceprint?.score(Array(pre.suffix(voiceSamples)))
        let score = voice.map { roundedScore($0.value) }
        let timestamp = Date().timeIntervalSince1970
        var event: [String: Any] = ["score": null, "voice": score as Any? ?? null,
                                    "vpDevice": voice?.device as Any? ?? null, "t": timestamp]
        if let score, score < voiceThreshold {
            event["reject"] = word
        } else {
            let path = clipDir + "/wake-" + UUID().uuidString + ".wav"
            event["hit"] = word
            event["stream"] = start("wake", pre, 130, path) ? path as Any : null
        }
        emit(event)
    }
}

@main
struct Speech {
    static func main() {
        do {
            let cli = CommandLine.arguments.dropFirst()
            switch cli.first {
            case "--permission":
                let status = AVCaptureDevice.authorizationStatus(for: .audio)
                emit(["permission": status == .authorized, "status": status.rawValue])
            case "--device":
                emit(["device": defaultInputName()])
            case "--voice-embed":
                let args = try Arguments(cli.dropFirst())
                let voice = try Voiceprint(model: args.require("model"), profile: nil)
                serve { path, _ in
                    guard let vector: [Float] = voice.embed(try readSamples(path)) else { return ["embedding": null] }
                    let values: [Double] = vector.map { Double($0) }
                    return ["embedding": values]
                }
            case "--sensevoice":
                let engine = try SenseVoice(Arguments(cli.dropFirst()))
                serve { path, _ in
                    let start = now()
                    let text = try engine.recognize(readSamples(path))
                    return text.isEmpty ? ["error": "no_speech"] : ["text": text, "ms": elapsed(start)]
                }
            case "--keyword":
                let engine = try KeywordSpotter(Arguments(cli.dropFirst()))
                serve { path, _ in
                    let samples = try readSamples(path)
                    engine.reset()
                    for offset in stride(from: 0, to: samples.count, by: chunkSize) {
                        if let word = engine.accept(Array(samples[offset..<min(offset + chunkSize, samples.count)])) {
                            return ["hit": word]
                        }
                    }
                    return ["hit": null]
                }
            case "--voice-score":
                let args = try Arguments(cli.dropFirst())
                let voice = try Voiceprint(model: args.require("model"), profile: args.require("profile"))
                serve { path, _ in
                    let result = voice.score(try readSamples(path))
                    return ["voice": result.map { roundedScore($0.value) } as Any? ?? null]
                }
            case "--file-input":
                try Recorder(Arguments(cli.dropFirst())).runFileInput()
            default:
                guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
                    throw SpeechError.permission
                }
                try Recorder(Arguments(cli)).runMicrophone()
            }
        } catch {
            writeError(error, fallback: .mic)
            exit(1)
        }
    }
}
