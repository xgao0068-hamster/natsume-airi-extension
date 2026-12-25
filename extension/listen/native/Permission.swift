// The three permissions of listening. `status` only looks. `ask` makes macOS ask for one of them, and is run
// only for a button of the voice page that you press.
//
// Usage: natsume-permission status
//        natsume-permission ask <microphone|input|accessibility>
// It writes one line: {"microphone":"granted"|"denied"|"undetermined","input":…,"accessibility":…}
import AVFoundation
import ApplicationServices
import CoreGraphics
import Darwin
import Foundation

private func microphone() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return "granted"
    case .notDetermined: return "undetermined"
    default: return "denied"
    }
}

private func report() {
    // macOS does not tell "not asked" from "refused" for these two.
    let packet: [String: String] = [
        "microphone": microphone(),
        "input": CGPreflightListenEventAccess() ? "granted" : "denied",
        "accessibility": AXIsProcessTrusted() ? "granted" : "denied",
    ]
    guard var line: Data = try? JSONSerialization.data(withJSONObject: packet) else { exit(1) }
    line.append(0x0A)
    FileHandle.standardOutput.write(line)
}

let arguments = Array(CommandLine.arguments.dropFirst())
switch (arguments.first ?? "", arguments.count) {
case ("status", 1):
    report()
case ("ask", 2):
    switch arguments[1] {
    case "microphone":
        let answered = DispatchSemaphore(value: 0)
        AVCaptureDevice.requestAccess(for: .audio) { _ in answered.signal() }
        answered.wait()
    case "input":
        _ = CGRequestListenEventAccess()
    case "accessibility":
        // The value of `kAXTrustedCheckOptionPrompt`, which Swift 6 does not let a program read as a global.
        let options: CFDictionary = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
    default:
        exit(2)
    }
    report()
default:
    exit(2)
}
exit(0)
