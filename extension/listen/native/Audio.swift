import AVFoundation
import Foundation

let sampleRate = 16_000

enum SpeechError: String, Error {
    case arguments, bad_audio, model, mic, permission, profile, output
}

func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return }
    FileHandle.standardOutput.write(data + Data([10]))
}

func now() -> Double { ProcessInfo.processInfo.systemUptime }
func elapsed(_ start: Double) -> Int { Int((now() - start) * 1000) }

func readSamples(_ path: String) throws -> [Float] {
    let file = try AVAudioFile(forReading: URL(fileURLWithPath: path), commonFormat: .pcmFormatFloat32, interleaved: false)
    let format = file.fileFormat
    guard format.sampleRate == Double(sampleRate), format.channelCount == 1,
          format.streamDescription.pointee.mBitsPerChannel == 16,
          file.length > 0, file.length <= Int64(sampleRate * 300),
          let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))
    else { throw SpeechError.bad_audio }
    try file.read(into: buffer)
    guard let channel = buffer.floatChannelData?[0] else { throw SpeechError.bad_audio }
    return Array(UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength)))
}

func writeError(_ error: Error, fallback: SpeechError) {
    emit(["error": (error as? SpeechError ?? fallback).rawValue])
}

func serve(_ recognize: (String, [String: Any]) throws -> [String: Any]) {
    emit(["ready": true])
    while let line = readLine() {
        if line == "quit" { return }
        let request = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
        guard let request, let path = request["path"] as? String else {
            emit(["error": SpeechError.arguments.rawValue])
            continue
        }
        do { emit(try recognize(path, request)) }
        catch { writeError(error, fallback: .bad_audio) }
    }
}

struct Arguments {
    var values: [String: String] = [:]

    init(_ args: ArraySlice<String>) throws {
        var index = args.startIndex
        while index < args.endIndex {
            let option = args[index]
            guard option.hasPrefix("--"), index + 1 < args.endIndex, values[option] == nil else {
                throw SpeechError.arguments
            }
            values[option] = args[index + 1]
            index += 2
        }
    }

    subscript(_ key: String) -> String? { values["--" + key] }

    func require(_ key: String) throws -> String {
        guard let value = self[key], !value.isEmpty else { throw SpeechError.arguments }
        return value
    }

    func number(_ key: String, _ fallback: Double, in range: ClosedRange<Double>) throws -> Double {
        guard let value = self[key] else { return fallback }
        guard let number = Double(value), range.contains(number) else { throw SpeechError.arguments }
        return number
    }
}
