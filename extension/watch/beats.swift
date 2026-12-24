// The sound that the Mac plays, as two numbers for each short piece of time: the loudness of all of it and of
// its low end. The watch process finds the beat in them (`beats.ts`). No audio leaves this program, nothing is
// written to disk, and no picture is read.
//
// It uses ScreenCaptureKit, which needs "Screen & System Audio Recording". The program never asks for it and
// never changes it: without it, it says so and ends. A stream of ScreenCaptureKit always has a picture. Here
// it is 2 by 2 points, at most one in a minute, and no output takes it.
//
// Usage: natsume-beats --check
//        natsume-beats --listen <pid of the parent> <pid of the application>
// Each prints one JSON object on a line. `--listen` ends when its input closes or its parent goes.
import AVFoundation
import CoreGraphics
import CoreMedia
import Darwin
import Dispatch
import Foundation
import ScreenCaptureKit

private let sampleRate = 48_000.0
private let hopSamples = 1024
private let hopsPerLine = 4
/// The corner of the one-pole filter that keeps the low end: the kick and the bass.
private let lowShare = 1.0 - exp(-2.0 * Double.pi * 150.0 / sampleRate)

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

private final class Listener: NSObject, SCStreamOutput, SCStreamDelegate {
    let queue = DispatchQueue(label: "natsume.beats")
    private var running: SCStream?

    private var filtered = 0.0
    private var sumLow = 0.0
    private var sumFull = 0.0
    private var count = 0
    private var low: [Double] = []
    private var full: [Double] = []

    private func add(_ sample: Double) {
        filtered += lowShare * (sample - filtered)
        sumLow += filtered * filtered
        sumFull += sample * sample
        count += 1
        if count < hopSamples { return }
        low.append(rounded((sumLow / Double(hopSamples)).squareRoot()))
        full.append(rounded((sumFull / Double(hopSamples)).squareRoot()))
        sumLow = 0
        sumFull = 0
        count = 0
    }

    private func rounded(_ value: Double) -> Double {
        value.isFinite ? (value * 100_000).rounded() / 100_000 : 0
    }

    private func flush() {
        if low.count < hopsPerLine { return }
        let hop = Double(hopSamples) / sampleRate * 1000
        // The time of the first piece in this line, in milliseconds since 1970.
        let start = Date().timeIntervalSince1970 * 1000 - Double(low.count) * hop - Double(count) / sampleRate * 1000
        emit(["kind": "sound", "t": start.rounded(), "hop": hop, "low": low, "full": full])
        low.removeAll(keepingCapacity: true)
        full.removeAll(keepingCapacity: true)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, sampleBuffer.isValid else { return }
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
            self.running = stream
            stream.startCapture { error in
                if error != nil { fail() }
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
    _exit(0)
}
dispatchMain()
