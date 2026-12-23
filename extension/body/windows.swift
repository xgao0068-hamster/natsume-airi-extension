import AppKit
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

private struct PanelUpdate: Decodable {
    struct Bounds: Decodable {
        let x: CGFloat
        let y: CGFloat
        let width: CGFloat
        let height: CGFloat
    }
    let type: String
    let windowId: CGWindowID?
    let bounds: Bounds?
    let ignore: Bool?
}

private final class InputPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class InputView: NSView {
    var stageWindow: CGWindowID = 0
    private var pressed = false

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        pressed = true
        emit("down", event)
    }

    override func mouseDragged(with event: NSEvent) {
        if pressed { emit("move", event) }
    }

    override func mouseUp(with event: NSEvent) {
        if pressed { emit("up", event) }
        pressed = false
    }

    func reset() { pressed = false }

    private func emit(_ phase: String, _ event: NSEvent) {
        guard let window, let screenTop = NSScreen.screens.first?.frame.maxY else { return }
        let point = window.convertPoint(toScreen: event.locationInWindow)
        let local = convert(event.locationInWindow, from: nil)
        let packet: [String: Any] = [
            "v": 1, "type": "body.pointer", "windowId": stageWindow, "phase": phase,
            "x": point.x, "y": screenTop - point.y, "localX": local.x, "localY": bounds.height - local.y,
            "t": event.timestamp * 1000, "double": event.clickCount == 2,
        ]
        do {
            var line = try JSONSerialization.data(withJSONObject: packet)
            line.append(0x0A)
            try FileHandle.standardOutput.write(contentsOf: line)
        } catch {
            exit(1)
        }
    }
}

private func inputPanel(parent: pid_t, host: pid_t) {
    guard parent > 1, getppid() == parent else { exit(1) }
    let watcher = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
    watcher.setEventHandler { _exit(0) }
    watcher.activate()
    defer { watcher.cancel() }
    guard getppid() == parent else { exit(1) }

    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let panel = InputPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                           backing: .buffered, defer: false)
    panel.isOpaque = false
    // WindowServer passes events through fully clear pixels. One thousandth is enough to receive them.
    panel.backgroundColor = NSColor.black.withAlphaComponent(0.001)
    panel.hasShadow = false
    panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.stationary, .ignoresCycle]
    panel.level = .floating
    panel.ignoresMouseEvents = true
    let view = InputView(frame: .zero)
    panel.contentView = view
    var wantsPanel = false
    var pendingOrder: DispatchWorkItem?

    func cancelOrder() {
        pendingOrder?.cancel()
        pendingOrder = nil
    }

    func scheduleOrder() {
        guard wantsPanel, pendingOrder == nil else { return }
        // Mission Control can list the stage before its Space becomes active.
        // Wait for the transition before ordering into the active Space.
        let order = DispatchWorkItem {
            pendingOrder = nil
            let rows = CGWindowListCopyWindowInfo(
                [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
            ) as? [[String: Any]] ?? []
            let windowId = view.stageWindow
            guard rows.contains(where: {
                $0[kCGWindowNumber as String] as? CGWindowID == windowId &&
                $0[kCGWindowOwnerPID as String] as? pid_t == host
            }) else {
                panel.orderOut(nil)
                view.reset()
                return
            }
            guard !rows.contains(where: {
                $0[kCGWindowNumber as String] as? Int == panel.windowNumber
            }) else { return }
            // A panel ordered during a transition can be visible to AppKit
            // but reside in a different Space from the stage.
            panel.orderOut(nil)
            panel.order(.above, relativeTo: Int(windowId))
        }
        pendingOrder = order
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(500), execute: order)
    }

    let workspace = NSWorkspace.shared.notificationCenter
    let spaceObserver = workspace.addObserver(
        forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main
    ) { _ in
        cancelOrder()
        scheduleOrder()
    }
    defer { workspace.removeObserver(spaceObserver) }

    DispatchQueue.global().async {
        let decoder = JSONDecoder()
        while let line = readLine() {
            guard let update = try? decoder.decode(PanelUpdate.self, from: Data(line.utf8)) else { _exit(1) }
            DispatchQueue.main.async {
                if update.type == "body.activate-chat" {
                    // This request comes from the app after two taps were recognized on the body.
                    NSRunningApplication(processIdentifier: host)?.activate(options: [])
                    return
                }
                guard update.type == "body.input-panel", let windowId = update.windowId, let ignore = update.ignore else {
                    _exit(1)
                }
                if windowId != view.stageWindow {
                    cancelOrder()
                    panel.orderOut(nil)
                    view.reset()
                    view.stageWindow = windowId
                }
                guard let bounds = update.bounds, let screenTop = NSScreen.screens.first?.frame.maxY else {
                    wantsPanel = false
                    cancelOrder()
                    panel.ignoresMouseEvents = true
                    panel.orderOut(nil)
                    view.reset()
                    return
                }
                let frame = NSRect(x: bounds.x, y: screenTop - bounds.y - bounds.height,
                                   width: bounds.width, height: bounds.height)
                if panel.frame != frame { panel.setFrame(frame, display: false) }
                panel.ignoresMouseEvents = ignore
                wantsPanel = true
                if !panel.isVisible { scheduleOrder() }
            }
        }
        _exit(0)
    }
    app.run()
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
    case "--input-panel" where arguments.count == 3:
        guard let parent = pid_t(arguments[1]), let host = pid_t(arguments[2]), host > 1 else { exit(2) }
        inputPanel(parent: parent, host: host)
    default:
        exit(2)
    }
} catch {
    exit(1)
}
