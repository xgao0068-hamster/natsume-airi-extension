// The sound that the Mac plays, as seven numbers for each short piece of time: its loudness, and six that say
// where something begins in it (see `Marks`). The watch process finds the beat in
// them (`beats.ts`). No audio leaves this program, nothing is written to disk, and no picture is read. Each line
// also says how long the output device takes until the sound is heard, when CoreAudio can tell.
//
// It uses ScreenCaptureKit, which needs "Screen & System Audio Recording". The program never asks for it and
// never changes it: without it, it says so and ends. A stream of ScreenCaptureKit always has a picture. Here
// it is 2 by 2 points, at most one in a minute, and no output takes it.
//
// Usage: natsume-beats --check
//        natsume-beats --listen <pid of the parent> <pid of the application>
// Each prints one JSON object on a line. `--listen` ends when its input closes or its parent goes.
import Accelerate
import AVFoundation
import CoreAudio
import CoreGraphics
import CoreMedia
import Darwin
import Dispatch
import Foundation
import ScreenCaptureKit

private let sampleRate = 48_000.0
private let hopSamples = 1024
private let hopsPerLine = 4

private func emit(_ packet: [String: Any]) {
    do {
        var line = try JSONSerialization.data(withJSONObject: packet, options: [.sortedKeys])
        line.append(0x0A)
        try FileHandle.standardOutput.write(contentsOf: line)
    } catch {
        exit(1)
    }
}

private func fail() -> Never {
    emit(["kind": "failed"])
    exit(1)
}

private func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

/// A number of an object of CoreAudio, or 0.
private func number(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope) -> Double {
    var property = address(selector, scope)
    var value = UInt32(0)
    var size = UInt32(MemoryLayout<UInt32>.size)
    return AudioObjectGetPropertyData(object, &property, 0, nil, &size, &value) == noErr ? Double(value) : 0
}

/// How long after the mix the sound is heard, in milliseconds: what the default output device and its first
/// stream say of themselves (built in, USB, and Bluetooth do). 0 when it cannot be read. The name of the
/// device is not asked for. CoreAudio can block, so this never runs on the queue of the sound.
private func outputLatency() -> Double {
    var property = address(kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal)
    var device = AudioObjectID(0)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &property, 0, nil, &size, &device) == noErr, device != 0 else { return 0 }

    var rate = Float64(0)
    property = address(kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal)
    size = UInt32(MemoryLayout<Float64>.size)
    guard AudioObjectGetPropertyData(device, &property, 0, nil, &size, &rate) == noErr, rate > 0 else { return 0 }

    var frames = number(device, kAudioDevicePropertyLatency, kAudioObjectPropertyScopeOutput)
        + number(device, kAudioDevicePropertySafetyOffset, kAudioObjectPropertyScopeOutput)
        + number(device, kAudioDevicePropertyBufferFrameSize, kAudioObjectPropertyScopeOutput)
    property = address(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput)
    size = 0
    if AudioObjectGetPropertyDataSize(device, &property, 0, nil, &size) == noErr, size >= UInt32(MemoryLayout<AudioStreamID>.size) {
        var streams = [AudioStreamID](repeating: 0, count: Int(size) / MemoryLayout<AudioStreamID>.size)
        if AudioObjectGetPropertyData(device, &property, 0, nil, &size, &streams) == noErr, let first = streams.first {
            frames += number(first, kAudioStreamPropertyLatency, kAudioObjectPropertyScopeGlobal)
        }
    }
    return frames / rate * 1000
}

/// Six numbers for each piece: where something begins in the low end (the kick), above it (the body of a drum,
/// a bass), in the middle, and at the top (hats, claps), and in the notes of the bass, with how far these notes
/// changed. They are the same as `scripts/lib/beat-marks.ts` computes for the gauge and the specs: change both
/// together.
private final class Marks {
    private static let order = 12
    private static let size = 1 << order
    /// Kick, body, middle, top, in hertz.
    private static let bands: [(Double, Double)] = [(30, 150), (150, 400), (400, 1500), (5000, 16000)]
    /// Each sound is read as if its usual loudness were this one, so that a quiet song marks as much as a loud one.
    private static let level = 0.15
    /// A sound that is quieter than this is not raised further.
    private static let quietest = 0.008
    /// The usual loudness is that of about the last this many pieces, half a minute.
    private static let usualPieces = 1400
    private static let noteLag = 3
    private static let turnSpan = 12

    private let setup = vDSP_create_fftsetupD(vDSP_Length(Marks.order), FFTRadix(kFFTRadix2))!
    private let window: [Double] = (0..<Marks.size).map { 0.5 - 0.5 * cos(2 * Double.pi * Double($0) / Double(Marks.size)) }
    private var recent = [Double](repeating: 0, count: Marks.size)
    private var before: [Double] = []
    private var usual = 0.0
    private var pieces = 0
    private var notes: [[Double]] = []
    private var logs: [[Double]] = []

    private static func bin(_ hz: Double) -> Int { Int((hz * Double(size) / sampleRate).rounded(.up)) }

    private static func noteOf(_ hz: Double) -> Int {
        ((Int((12 * log2(hz / 440)).rounded()) % 12) + 12) % 12
    }

    func read(_ piece: [Double]) -> [Double] {
        recent.removeFirst(piece.count)
        recent.append(contentsOf: piece)
        let power = piece.reduce(0.0) { $0 + $1 * $1 }
        pieces = min(pieces + 1, Marks.usualPieces)
        usual += ((power / Double(piece.count)).squareRoot() - usual) / Double(pieces)
        let gain = Marks.level / max(Marks.quietest, usual)

        var real = [Double](repeating: 0, count: Marks.size)
        var imaginary = real
        for index in 0..<Marks.size { real[index] = recent[index] * window[index] }
        real.withUnsafeMutableBufferPointer { realPointer in
            imaginary.withUnsafeMutableBufferPointer { imaginaryPointer in
                var split = DSPDoubleSplitComplex(realp: realPointer.baseAddress!, imagp: imaginaryPointer.baseAddress!)
                vDSP_fft_zipD(setup, &split, 1, vDSP_Length(Marks.order), FFTDirection(kFFTDirection_Forward))
            }
        }
        // A sine of full scale comes out near 1.
        let size = (0..<(Marks.size / 2)).map { hypot(real[$0], imaginary[$0]) * 4 / Double(Marks.size) * gain }
        let compressedSize = size.map { log1p(100 * $0) }

        var marks = Marks.bands.map { band -> Double in
            let first = Marks.bin(band.0)
            let end = Marks.bin(band.1)
            var rise = 0.0
            if !before.isEmpty {
                for index in first..<end { rise += max(0, compressedSize[index] - before[index]) }
            }
            return rise / Double(end - first)
        }
        before = compressedSize

        var note = [Double](repeating: 0, count: 12)
        for index in Marks.bin(40)..<Marks.bin(250) {
            note[Marks.noteOf(Double(index) * sampleRate / Double(Marks.size))] += size[index]
        }
        let compressed = note.map { log1p(30 * $0) }
        if logs.count >= Marks.noteLag {
            let earlier = logs[logs.count - Marks.noteLag]
            marks.append(zip(compressed, earlier).reduce(0.0) { $0 + max(0, $1.0 - $1.1) })
        } else {
            marks.append(0)
        }
        notes.append(note)
        logs.append(compressed)

        var turn = 0.0
        if notes.count >= 2 * Marks.turnSpan {
            func sum(_ from: Int) -> [Double] {
                var total = [Double](repeating: 0, count: 12)
                for item in notes[from..<(from + Marks.turnSpan)] {
                    for key in 0..<12 { total[key] += item[key] }
                }
                var norm = total.reduce(0.0) { $0 + $1 * $1 }.squareRoot()
                if norm == 0 { norm = 1 }
                return total.map { $0 / norm }
            }
            let alike = zip(sum(0), sum(Marks.turnSpan)).reduce(0.0) { $0 + $1.0 * $1.1 }
            turn = alike > 0 ? max(0, 1 - alike) : 0
            notes.removeFirst()
            logs.removeFirst()
        }
        marks.append(turn)
        return marks
    }
}

private final class Listener: NSObject, SCStreamOutput, SCStreamDelegate {
    let queue = DispatchQueue(label: "natsume.beats")
    // Only the main queue changes these. EOF can arrive before startCapture returns.
    private var running: SCStream?
    private var stopping = false

    func stop() {
        guard !stopping else { return }
        stopping = true
        // Bound a stalled start or stop even if the main queue is blocked.
        DispatchQueue.global().asyncAfter(deadline: .now() + 4) { _exit(1) }
        running?.stopCapture { _ in exit(0) }
    }

    private var sumFull = 0.0
    private var count = 0
    private var full: [Double] = []
    private var marks: [[Double]] = []
    private let reader = Marks()
    private var piece: [Double] = []
    /// The time of the first piece that waits, in milliseconds since 1970.
    private var start = 0.0
    private var latency = 0.0
    private let devices = DispatchQueue(label: "natsume.beats.devices")
    private var latencyTimer: DispatchSourceTimer?

    /// The output device can change while the song plays, so it is asked again and again.
    private func watchLatency() {
        let timer = DispatchSource.makeTimerSource(queue: devices)
        timer.schedule(deadline: .now(), repeating: 2.0)
        timer.setEventHandler { [weak self] in
            let value = outputLatency()
            self?.queue.async { self?.latency = value }
        }
        timer.activate()
        latencyTimer = timer
    }

    private func add(_ sample: Double) {
        sumFull += sample * sample
        piece.append(sample)
        count += 1
        if count < hopSamples { return }
        full.append(rounded((sumFull / Double(hopSamples)).squareRoot()))
        marks.append(reader.read(piece).map(rounded))
        piece.removeAll(keepingCapacity: true)
        sumFull = 0
        count = 0
    }

    private func rounded(_ value: Double) -> Double {
        value.isFinite ? (value * 100_000).rounded() / 100_000 : 0
    }

    /// Keeps the time of what waits by the time of the buffer that comes now: when it was captured, and not
    /// when it arrived here.
    private func mark(_ sampleBuffer: CMSampleBuffer) {
        let age = CMTimeGetSeconds(CMTimeSubtract(CMClockGetTime(CMClockGetHostTimeClock()), sampleBuffer.presentationTimeStamp))
        // A time that makes no sense: the buffer is taken as captured just before it arrived.
        let usual = Double(sampleBuffer.numSamples) / sampleRate
        let ago = age.isFinite && age > -0.5 && age < 2 ? age : usual
        let waiting = Double(full.count * hopSamples + count) / sampleRate
        start = (Date().timeIntervalSince1970 - ago - waiting) * 1000
    }

    private func flush() {
        if full.count < hopsPerLine { return }
        let hop = Double(hopSamples) / sampleRate * 1000
        emit(["kind": "sound", "t": start.rounded(), "hop": hop, "full": full, "marks": marks, "latency": latency.rounded()])
        start += Double(full.count) * hop
        full.removeAll(keepingCapacity: true)
        marks.removeAll(keepingCapacity: true)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, sampleBuffer.isValid else { return }
        mark(sampleBuffer)
        try? sampleBuffer.withAudioBufferList { list, _ in
            guard let buffer = list.first, let data = buffer.mData else { return }
            let samples = data.assumingMemoryBound(to: Float.self)
            for index in 0..<(Int(buffer.mDataByteSize) / MemoryLayout<Float>.size) {
                add(Double(samples[index]))
            }
        }
        flush()
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fail()
    }

    /// The sound of the display, without the sound of the application itself: her own voice does not count.
    func start(applicationPid: pid_t) {
        watchLatency()
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { content, _ in
            guard let content, let display = content.displays.first else { fail() }
            let own = content.applications.first { $0.processID == applicationPid }?.bundleIdentifier ?? ""
            let excluded = content.applications.filter {
                $0.processID == applicationPid || (!own.isEmpty && $0.bundleIdentifier.hasPrefix(own))
            }
            let configuration = SCStreamConfiguration()
            configuration.capturesAudio = true
            configuration.excludesCurrentProcessAudio = true
            configuration.sampleRate = Int(sampleRate)
            configuration.channelCount = 1
            configuration.width = 2
            configuration.height = 2
            configuration.minimumFrameInterval = CMTime(value: 60, timescale: 1)
            configuration.showsCursor = false
            let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
            let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
            do {
                try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: self.queue)
            } catch {
                fail()
            }
            DispatchQueue.main.async {
                if self.stopping { exit(0) }
                stream.startCapture { error in
                    DispatchQueue.main.async {
                        if error != nil { fail() }
                        if self.stopping {
                            stream.stopCapture { _ in exit(0) }
                        } else {
                            self.running = stream
                        }
                    }
                }
            }
        }
    }
}

// What lives as long as the process does.
private let listener = Listener()

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments == ["--check"] {
    emit(["kind": "permission", "granted": CGPreflightScreenCaptureAccess()])
    exit(0)
}
guard arguments.count == 3, arguments[0] == "--listen",
      let parent = pid_t(arguments[1]), parent > 1, getppid() == parent,
      let application = pid_t(arguments[2]), application > 1 else { exit(2) }

private let parentWatch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
parentWatch.setEventHandler { _exit(0) }
parentWatch.activate()
guard getppid() == parent else { exit(1) }

// Asked before anything of ScreenCaptureKit, so that the system shows no prompt.
if !CGPreflightScreenCaptureAccess() {
    emit(["kind": "permission", "granted": false])
    exit(0)
}
emit(["kind": "permission", "granted": true])
listener.start(applicationPid: application)

Thread.detachNewThread {
    while readLine() != nil {}
    DispatchQueue.main.async { listener.stop() }
}
dispatchMain()
