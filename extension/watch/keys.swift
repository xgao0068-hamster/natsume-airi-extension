// Tells that ⌘S, ⌘Z, ⌘C, or ⌘V was pressed, and, when it is asked, what the right ⌥ key does, or how many keys
// went down. Only that leaves this program: which key it was is not told for any other one, and no key is kept or
// written anywhere. It listens only, so no key is changed or held back.
//
// Usage: natsume-keys <pid of the parent>
//   {"permission":false}  "Input Monitoring" is not given. It is never asked for here.
//   {"permission":true}   it listens.
//   {"key":"s"|"z"|"c"|"v"}
//   {"key":"copied"}      the clipboard changed 0.4 seconds after ⌘C. Only its change counter is read.
// The line `talk on` on its input asks for the right ⌥ key, and `talk off` ends that:
//   {"talk":"down"}       right ⌥ went down alone.
//   {"talk":"up"}         it went up.
//   {"talk":"other"}      another key or ⌘, ⌃, ⇧ was pressed while it was held, or a key within 5 seconds after
//                         it went up. It never says which key, and typing at other times is not reported.
// The line `count on` asks for the rhythm of your typing, and `count off` ends that:
//   {"typed":{"n":7,"del":2}}  in the last second 7 keys went down, 2 of them delete (⌫ or ⌦). Only a second
//                              with keys is told. A held key counts once, and a key with ⌘ or ⌃ does not count.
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

// The right ⌥ key, and the bit of the flags that is its own: the left ⌥ does not set it.
private let talkKey: Int64 = 61
private let talkBit: UInt64 = 0x40
private let armSeconds: Double = 5
private var talking: Bool = false
private var held: Bool = false
private var armedUntil: Double = 0

// The count of the keys: two numbers for the second that runs. They are read and cleared on the main thread.
private let deleteKeys: Set<Int64> = [51, 117]
private let countSeconds: Double = 1
private var counting: Bool = false
private var typedKeys: Int = 0
private var typedDeletes: Int = 0

private func tellCount() {
    let keys: Int = typedKeys
    let deletes: Int = typedDeletes
    typedKeys = 0
    typedDeletes = 0
    if counting && keys > 0 { emit(["typed": ["n": keys, "del": deletes]]) }
}

// The key code is read to tell a delete from another key, and is dropped right here.
private func countKey(_ event: CGEvent) {
    let flags: CGEventFlags = event.flags
    if flags.contains(.maskCommand) || flags.contains(.maskControl) { return }
    // The first key of a second starts its timer, so nothing runs while you do not type.
    if typedKeys == 0 {
        DispatchQueue.main.asyncAfter(deadline: .now() + countSeconds) { tellCount() }
    }
    typedKeys += 1
    let code: Int64 = event.getIntegerValueField(.keyboardEventKeycode)
    if deleteKeys.contains(code) { typedDeletes += 1 }
}

private func uptime() -> Double {
    return ProcessInfo.processInfo.systemUptime
}

private func modifiers(_ event: CGEvent) {
    let flags: CGEventFlags = event.flags
    let shortcut: Bool = flags.contains(.maskCommand) || flags.contains(.maskControl) || flags.contains(.maskShift)
    if event.getIntegerValueField(.keyboardEventKeycode) == talkKey {
        let down: Bool = flags.rawValue & talkBit != 0
        if down && !held {
            // With another modifier held already it is a shortcut, not a press to talk.
            if shortcut || flags.contains(.maskSecondaryFn) { return }
            held = true
            armedUntil = 0
            emit(["talk": "down"])
        } else if !down && held {
            held = false
            armedUntil = uptime() + armSeconds
            emit(["talk": "up"])
        }
    } else if held && shortcut {
        armedUntil = 0
        emit(["talk": "other"])
    }
}

private func otherKey() {
    if held {
        emit(["talk": "other"])
    } else if armedUntil > uptime() {
        armedUntil = 0
        emit(["talk": "other"])
    }
}

private func command(_ line: String) {
    switch line {
    case "talk on":
        talking = true
    case "talk off":
        talking = false
        held = false
        armedUntil = 0
    case "count on":
        counting = true
    case "count off":
        counting = false
        typedKeys = 0
        typedDeletes = 0
    default:
        break
    }
}

private let callback: CGEventTapCallBack = { _, type, event, _ in
    // The system stops a tap that was slow once. It says so, and is switched on again.
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let current = tap { CGEvent.tapEnable(tap: current, enable: true) }
        // The release of right ⌥ may be among what was lost, so a hold does not count.
        if held {
            held = false
            emit(["talk": "other"])
        }
        return Unmanaged.passUnretained(event)
    }
    if type == .flagsChanged {
        if talking { modifiers(event) }
        return Unmanaged.passUnretained(event)
    }
    if talking && type == .keyDown && event.getIntegerValueField(.keyboardEventAutorepeat) == 0 { otherKey() }
    if counting && type == .keyDown && event.getIntegerValueField(.keyboardEventAutorepeat) == 0 { countKey(event) }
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
    let mask: CGEventMask = (CGEventMask(1) << CGEventType.keyDown.rawValue) | (CGEventMask(1) << CGEventType.flagsChanged.rawValue)
    tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly,
        eventsOfInterest: mask, callback: callback, userInfo: nil)
}
if let made = tap {
    CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(kCFAllocatorDefault, made, 0), .commonModes)
    emit(["permission": true])
} else {
    emit(["permission": false])
}

DispatchQueue.global().async {
    while let line = readLine() {
        // On the main thread, where the events are read.
        DispatchQueue.main.async { command(line) }
    }
    _exit(0)
}
CFRunLoopRun()
