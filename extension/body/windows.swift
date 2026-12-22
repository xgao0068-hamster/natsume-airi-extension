import CoreGraphics
import Darwin
import Dispatch
import Foundation

// Order in the array is front to back, as returned by WindowServer.
private struct Window: Encodable, Equatable {
    let id: CGWindowID
    let pid: pid_t
    let layer: Int32
    let x: CGFloat
    let y: CGFloat
    let w: CGFloat
    let h: CGFloat

    init?(_ row: [String: Any]) {
        guard
            let id = row[kCGWindowNumber as String] as? CGWindowID, id != kCGNullWindowID,
            let pid = row[kCGWindowOwnerPID as String] as? pid_t, pid > 0,
            let layer = row[kCGWindowLayer as String] as? Int32,
            let alpha = row[kCGWindowAlpha as String] as? Double, alpha > 0,
            let bounds = row[kCGWindowBounds as String] as? [String: CGFloat],
            let x = bounds["X"], let y = bounds["Y"],
            let w = bounds["Width"], let h = bounds["Height"],
            abs(x) <= 1_000_000, abs(y) <= 1_000_000,
            w > 0, w <= 1_000_000, h > 0, h <= 1_000_000
        else {
            return nil
        }

        self.id = id
        self.pid = pid
        self.layer = layer
        self.x = x
        self.y = y
        self.w = w
        self.h = h
    }
}

private let encoder = JSONEncoder()
encoder.outputFormatting = .sortedKeys

private func snapshot() -> [Window] {
    // A failed query is different from a successful list with no visible windows.
    guard let rows = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
    ) as? [[String: Any]] else {
        exit(1)
    }

    // Match the reader's row limit and keep the closest windows when the list is full.
    var windows: [Window] = []
    for row in rows {
        if let window = Window(row) {
            windows.append(window)
            if windows.count == 512 {
                break
            }
        }
    }

    return windows
}

private func writeSnapshot(_ windows: [Window]) throws {
    var line = try encoder.encode(windows)
    line.append(0x0A)
    try FileHandle.standardOutput.write(contentsOf: line)
}

private func stream(parent: pid_t) throws {
    // EOF handles a closed input pipe. Watching the parent also covers a query
    // stuck inside WindowServer when the utility process dies.
    guard parent > 1, getppid() == parent else { exit(1) }
    let watcher = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
    watcher.setEventHandler { _exit(0) }
    watcher.activate()
    defer { watcher.cancel() }
    guard getppid() == parent else { exit(1) }

    var previous: [Window]?
    while let request = readLine(), request.isEmpty {
        try autoreleasepool {
            let windows = snapshot()
            if windows == previous {
                // A blank line acknowledges the poll without sending the same list again.
                try FileHandle.standardOutput.write(contentsOf: Data([0x0A]))
            } else {
                try writeSnapshot(windows)
                previous = windows
            }
        }
    }
}

do {
    let arguments = Array(CommandLine.arguments.dropFirst())
    switch arguments.first {
    case nil:
        try writeSnapshot(snapshot())
    case "--check-permission" where arguments.count == 1:
        exit(CGPreflightScreenCaptureAccess() ? 0 : 1)
    case "--stream" where arguments.count == 2:
        guard let parent = pid_t(arguments[1]) else { exit(2) }
        try stream(parent: parent)
    default:
        exit(2)
    }
} catch {
    exit(1)
}
