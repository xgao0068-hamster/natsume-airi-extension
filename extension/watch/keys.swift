// Tells that ⌘S, ⌘Z, ⌘C, or ⌘V was pressed. Only that leaves this program: every other key is dropped where
// it is read, and no key is kept or written anywhere. It listens only, so no key is changed or held back.
//
// Usage: natsume-keys <pid of the parent>
//   {"permission":false}  "Input Monitoring" is not given. It is never asked for here.
//   {"permission":true}   it listens.
//   {"key":"s"|"z"|"c"|"v"}
//   {"key":"copied"}      the clipboard changed 0.4 seconds after ⌘C. Only its change counter is read.
// It ends when its input closes or its parent goes.
import AppKit
import CoreGraphics
import Darwin
import Dispatch
import Foundation

private func emit(_ packet: [String: Any]) {
    do {
        var line = try JSONSerialization.data(withJSONObject: packet)
        line.append(0x0A)
        try FileHandle.standardOutput.write(contentsOf: line)
    } catch {
        exit(1)
    }
}

// The places of the keys on the keyboard, so another input method changes nothing.
private let keys: [Int64: String] = [1: "s", 6: "z", 8: "c", 9: "v"]
private var tap: CFMachPort?

private let callback: CGEventTapCallBack = { _, type, event, _ in
    // The system stops a tap that was slow once. It says so, and is switched on again.
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let current = tap { CGEvent.tapEnable(tap: current, enable: true) }
        return Unmanaged.passUnretained(event)
    }
    let flags: CGEventFlags = event.flags
    guard type == .keyDown,
          flags.contains(.maskCommand), !flags.contains(.maskShift), !flags.contains(.maskAlternate), !flags.contains(.maskControl),
          event.getIntegerValueField(.keyboardEventAutorepeat) == 0,
          let key = keys[event.getIntegerValueField(.keyboardEventKeycode)]
    else { return Unmanaged.passUnretained(event) }
    let before: Int = key == "c" ? NSPasteboard.general.changeCount : 0
    emit(["key": key])
    if key == "c" {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            if NSPasteboard.general.changeCount != before { emit(["key": "copied"]) }
        }
    }
    return Unmanaged.passUnretained(event)
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 1, let parent = pid_t(arguments[0]), parent > 1, getppid() == parent else { exit(2) }

private let parentWatch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
parentWatch.setEventHandler { _exit(0) }
parentWatch.activate()
guard getppid() == parent else { exit(1) }

// Looked at without a prompt. Without the permission no tap is made, since making one may ask for it.
if CGPreflightListenEventAccess() {
    tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly,
        eventsOfInterest: CGEventMask(1) << CGEventType.keyDown.rawValue, callback: callback, userInfo: nil)
}
if let made = tap {
    CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(kCFAllocatorDefault, made, 0), .commonModes)
    emit(["permission": true])
} else {
    emit(["permission": false])
}

DispatchQueue.global().async {
    while readLine() != nil {}
    _exit(0)
}
CFRunLoopRun()
