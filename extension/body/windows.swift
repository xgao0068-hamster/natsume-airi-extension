import AppKit
import ApplicationServices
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

// A line of `--stream`. The state of the left button comes with the list: a window that moves while it is
// down is dragged, and else something else moved it. Asking for it needs no permission.
private struct Scan: Encodable {
    let closed: [CGWindowID]
    let down: Bool
    let windows: [Window]
}

// The windows of the last list that the system no longer knows: they were closed. One that is hidden, minimized
// or on another desktop is still known. When the system cannot be asked, nothing counts as closed.
private func closedWindows(_ before: [Window], _ now: [Window]) -> [CGWindowID] {
    let present = Set(now.map(\.id))
    let gone = before.map(\.id).filter { !present.contains($0) }
    guard !gone.isEmpty else { return [] }
    // The array holds the numbers themselves in the place of pointers. A bridged array of numbers finds nothing.
    var values = gone.map { UnsafeRawPointer(bitPattern: UInt($0)) }
    guard let ids = values.withUnsafeMutableBufferPointer({ CFArrayCreate(nil, $0.baseAddress, $0.count, nil) }),
          let rows = CGWindowListCreateDescriptionFromArray(ids) as? [[String: Any]]
    else { return [] }
    let known = Set(rows.compactMap { $0[kCGWindowNumber as String] as? CGWindowID })
    return gone.filter { !known.contains($0) }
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

private func writeLine<Value: Encodable>(_ value: Value) throws {
    var line = try encoder.encode(value)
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

    var previous: (down: Bool, windows: [Window])?
    while let request = readLine(), request.isEmpty {
        try autoreleasepool {
            // The button is read first: a window that still moves after the read is then seen as dragged.
            let down = CGEventSource.buttonState(.combinedSessionState, button: .left)
            let windows = snapshot()
            if let previous, previous.down == down, previous.windows == windows {
                // A blank line acknowledges the poll without sending the same list again.
                try FileHandle.standardOutput.write(contentsOf: Data([0x0A]))
            } else {
                let closed = closedWindows(previous?.windows ?? [], windows)
                try writeLine(Scan(closed: closed, down: down, windows: windows))
                previous = (down, windows)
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
    let request: Int?
    let x: CGFloat?
    let y: CGFloat?
    let scale: Double?
    let quiet: Bool?
    let stay: Bool?
    let greet: Bool?
    let settings: Bool?
}

// Asks the system to say when a window of Raycast may have come, so that the body looks at the window list at
// once. It needs the accessibility permission of AIRI, which is never asked for here: without it the panel is
// seen at the next look of the body. Nothing of the window or of its content is read.
private final class RaycastWindows {
    private var observer: AXObserver?
    private var pid: pid_t = 0

    var observing: Bool { observer != nil }

    func attach(_ next: pid_t) {
        if next == pid && observer != nil { return }
        detach()
        pid = next
        guard next > 0, AXIsProcessTrusted() else { return }
        let callback: AXObserverCallback = { _, _, _, refcon in
            emitPacket(["kind": "window", "raycast": Int(bitPattern: refcon)])
        }
        var created: AXObserver?
        guard AXObserverCreate(next, callback, &created) == .success, let added = created else { return }
        let application = AXUIElementCreateApplication(next)
        AXUIElementSetMessagingTimeout(application, 1)
        let context = UnsafeMutableRawPointer(bitPattern: Int(next))
        // A panel that was hidden and is shown again is no new window, so the focus is watched too.
        let names = [
            kAXWindowCreatedNotification, kAXFocusedWindowChangedNotification,
            kAXMainWindowChangedNotification, kAXFocusedUIElementChangedNotification,
        ]
        let accepted = names.filter { AXObserverAddNotification(added, application, $0 as CFString, context) == .success }
        // Raycast may not answer yet while it starts. The next event of an application tries again.
        guard !accepted.isEmpty else { return }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(added), .defaultMode)
        observer = added
    }

    func detach() {
        if let current = observer {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(current), .defaultMode)
        }
        observer = nil
    }
}

// Tells when an application starts or comes to the front, for "Raycast opened it". The bundle and the
// name go only to the body process, which says the name in one line. Nothing is written anywhere else.
private func watchApps(parent: pid_t) {
    guard parent > 1, getppid() == parent else { exit(1) }
    let watcher = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
    watcher.setEventHandler { _exit(0) }
    watcher.activate()
    defer { watcher.cancel() }
    guard getppid() == parent else { exit(1) }

    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)

    let windows = RaycastWindows()
    defer { windows.detach() }

    func report(_ kind: String, _ running: NSRunningApplication?) {
        let raycast = NSRunningApplication.runningApplications(withBundleIdentifier: "com.raycast.macos")
        let process = raycast.first?.processIdentifier ?? 0
        windows.attach(process)
        var packet: [String: Any] = ["kind": kind, "raycast": process, "observing": windows.observing]
        if let bundle = running?.bundleIdentifier { packet["bundle"] = String(bundle.prefix(200)) }
        if let name = running?.localizedName { packet["name"] = String(name.prefix(200)) }
        emitPacket(packet)
    }

    let center = NSWorkspace.shared.notificationCenter
    let kinds: [(NSNotification.Name, String)] = [
        (NSWorkspace.willLaunchApplicationNotification, "launching"),
        (NSWorkspace.didLaunchApplicationNotification, "launched"),
        (NSWorkspace.didActivateApplicationNotification, "activated"),
    ]
    var observers: [NSObjectProtocol] = []
    for (name, kind) in kinds {
        observers.append(center.addObserver(forName: name, object: nil, queue: .main) { note in
            report(kind, note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
        })
    }
    defer { observers.forEach { center.removeObserver($0) } }
    report("ready", NSWorkspace.shared.frontmostApplication)

    DispatchQueue.global().async {
        while readLine() != nil {}
        _exit(0)
    }
    app.run()
}

private final class InputPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private func emitPacket(_ packet: [String: Any]) {
    do {
        var line = try JSONSerialization.data(withJSONObject: packet)
        line.append(0x0A)
        try FileHandle.standardOutput.write(contentsOf: line)
    } catch {
        exit(1)
    }
}

private final class InputView: NSView {
    var stageWindow: CGWindowID = 0
    private var pressed = false
    private var controlClick = false
    private var activeMenu: NSMenu?
    private var selectedAction: [String: Any]?
    // A scroll without ⌥ came in: it belongs to what is behind her.
    var onPlainScroll: (() -> Void)?
    // A button is down on her: the release has to come here.
    var holding: Bool { pressed || controlClick }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        if event.modifierFlags.contains(.control) {
            controlClick = true
            return
        }
        controlClick = false
        pressed = true
        emit("down", event)
    }

    override func mouseDragged(with event: NSEvent) {
        if pressed { emit("move", event) }
    }

    override func mouseUp(with event: NSEvent) {
        if controlClick {
            controlClick = false
            emit("up", event, right: true)
            return
        }
        if pressed { emit("up", event) }
        pressed = false
    }

    // With ⌥ a scroll changes her size. A trackpad that coasts after the fingers left changes nothing.
    override func scrollWheel(with event: NSEvent) {
        if event.momentumPhase != [] { return }
        let raw = event.scrollingDeltaY
        if !event.modifierFlags.contains(.option) {
            if !holding, raw != 0 || event.scrollingDeltaX != 0 { onPlainScroll?() }
            super.scrollWheel(with: event)
            return
        }
        if raw == 0 { return }
        emitPacket([
            "v": 1, "type": "body.scroll", "windowId": stageWindow,
            "delta": event.isDirectionInvertedFromDevice ? -raw : raw,
            "precise": event.hasPreciseScrollingDeltas,
        ])
    }

    override func rightMouseDown(with event: NSEvent) {}

    override func rightMouseUp(with event: NSEvent) {
        if !pressed { emit("up", event, right: true) }
    }

    func reset() {
        pressed = false
        controlClick = false
        selectedAction = nil
        activeMenu?.cancelTracking()
    }

    @objc private func choose(_ item: NSMenuItem) {
        selectedAction = item.representedObject as? [String: Any]
    }

    private func item(_ title: String, _ type: String, scale: Double? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: #selector(choose(_:)), keyEquivalent: "")
        item.target = self
        var action: [String: Any] = ["type": type]
        if let scale { action["scale"] = scale }
        item.representedObject = action
        return item
    }

    func showMenu(_ update: PanelUpdate) {
        guard let windowId = update.windowId, let request = update.request else { return }
        var result: [String: Any] = [
            "v": 1, "type": "body.menu-result", "windowId": windowId, "request": request,
        ]
        guard windowId == stageWindow, window?.isVisible == true, !pressed, activeMenu == nil,
              let x = update.x, let y = update.y, let screenTop = NSScreen.screens.first?.frame.maxY else {
            emitPacket(result)
            return
        }
        let popup = NSMenu()
        popup.addItem(item("和她聊天", "chat"))
        let size = NSMenuItem(title: "大小", action: nil, keyEquivalent: "")
        let sizes = NSMenu()
        for percent in [60, 80, 100, 125, 150, 200] {
            let scale = Double(percent) / 100
            let choice = item("\(percent)%", "size", scale: scale)
            choice.state = update.scale == scale ? .on : .off
            sizes.addItem(choice)
        }
        size.submenu = sizes
        popup.addItem(size)
        popup.addItem(item("回家", "home"))
        let quiet = item("安静：留在原地，不出声、没反应", "quiet")
        quiet.state = update.quiet == true ? .on : .off
        popup.addItem(quiet)
        // Absent when she does not go anywhere by herself.
        if let stay = update.stay {
            let choice = item("待在这里别动", "stay")
            choice.state = stay ? .on : .off
            popup.addItem(choice)
            popup.addItem(item("忘掉记住的位子", "forget"))
        }
        if let greet = update.greet {
            let choice = item("呼出 Raycast 时行礼问好", "greet")
            choice.state = greet ? .on : .off
            popup.addItem(choice)
        }
        if update.settings == true {
            popup.addItem(item("设置…", "settings"))
        }
        popup.addItem(item("藏起来（用 Raycast「显示夏目」再叫出来）", "hide"))

        activeMenu = popup
        selectedAction = nil
        // A nil view uses global AppKit screen coordinates, including displays above or left of the main one.
        popup.popUp(positioning: nil, at: NSPoint(x: x, y: screenTop - y), in: nil)
        result["action"] = selectedAction
        selectedAction = nil
        activeMenu = nil
        emitPacket(result)
    }

    private func emit(_ phase: String, _ event: NSEvent, right: Bool = false) {
        guard let window, let screenTop = NSScreen.screens.first?.frame.maxY else { return }
        let point = window.convertPoint(toScreen: event.locationInWindow)
        let local = convert(event.locationInWindow, from: nil)
        var packet: [String: Any] = [
            "v": 1, "type": "body.pointer", "windowId": stageWindow, "phase": phase,
            "x": point.x, "y": screenTop - point.y, "localX": local.x, "localY": bounds.height - local.y,
            "t": event.timestamp * 1000, "double": event.clickCount == 2,
        ]
        packet["doubleClickMs"] = NSEvent.doubleClickInterval * 1000
        if right { packet["button"] = "right" }
        emitPacket(packet)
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
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.level = .floating
    panel.ignoresMouseEvents = true
    let view = InputView(frame: .zero)
    panel.contentView = view
    var wantsPanel = false
    var pendingOrder: DispatchWorkItem?
    var wantsIgnore = true
    var yieldEnd: DispatchWorkItem?

    var optionWatch: Timer?

    func endYield() {
        yieldEnd?.cancel()
        yieldEnd = nil
        optionWatch?.invalidate()
        optionWatch = nil
        panel.ignoresMouseEvents = wantsIgnore
    }

    // Asking for the state of the keys needs no permission, unlike watching the keys.
    func optionDown() -> Bool { CGEventSource.flagsState(.combinedSessionState).contains(.maskAlternate) }

    // The system gives a scroll to one window and does not pass it on. So the panel gets out of the way, and
    // the scrolls after the first reach what is behind her. It comes back when they stop, or when ⌥ goes down.
    func yieldToScroll() {
        yieldEnd?.cancel()
        panel.ignoresMouseEvents = true
        let end = DispatchWorkItem { endYield() }
        yieldEnd = end
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(500), execute: end)
        // An ⌥ that was down when the scrolls began does not take them back.
        guard optionWatch == nil else { return }
        var wasDown = optionDown()
        optionWatch = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
            let down = optionDown()
            if down && !wasDown { endYield() }
            wasDown = down
        }
    }
    view.onPlainScroll = { yieldToScroll() }
    // It sees only the scrolls that go to other applications, and needs no permission for them.
    let scrollMonitor = NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { _ in
        if yieldEnd != nil { yieldToScroll() }
    }
    defer { if let scrollMonitor { NSEvent.removeMonitor(scrollMonitor) } }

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
        emitPacket(["type": "space-change"])
        cancelOrder()
        scheduleOrder()
    }
    defer { workspace.removeObserver(spaceObserver) }

    // Tells the body which applications are hidden: a window of one that left the list was not closed.
    var hideObservers: [NSObjectProtocol] = []
    let hides: [(NSNotification.Name, Bool)] = [
        (NSWorkspace.didHideApplicationNotification, true),
        (NSWorkspace.didUnhideApplicationNotification, false),
    ]
    for (name, hidden) in hides {
        hideObservers.append(workspace.addObserver(forName: name, object: nil, queue: .main) { note in
            guard let running = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
            emitPacket(["type": "app-hidden", "pid": running.processIdentifier, "hidden": hidden])
        })
    }
    defer { hideObservers.forEach { workspace.removeObserver($0) } }

    // Menu tracking runs a nested event loop. Deliver panel updates in that mode
    // so hide and replacement can cancel tracking while the menu is still open.
    let runLoop = RunLoop.main
    DispatchQueue.global().async {
        let decoder = JSONDecoder()
        while let line = readLine() {
            guard let update = try? decoder.decode(PanelUpdate.self, from: Data(line.utf8)) else { _exit(1) }
            runLoop.perform(inModes: [.default, .eventTracking, .modalPanel]) {
                if update.type == "body.menu-open" {
                    view.showMenu(update)
                    return
                }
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
                wantsIgnore = ignore
                guard let bounds = update.bounds, let screenTop = NSScreen.screens.first?.frame.maxY else {
                    wantsPanel = false
                    cancelOrder()
                    endYield()
                    panel.ignoresMouseEvents = true
                    panel.orderOut(nil)
                    view.reset()
                    return
                }
                let frame = NSRect(x: bounds.x, y: screenTop - bounds.y - bounds.height,
                                   width: bounds.width, height: bounds.height)
                if panel.frame != frame { panel.setFrame(frame, display: false) }
                panel.ignoresMouseEvents = ignore || yieldEnd != nil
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
        try writeLine(snapshot())
    case "--check-permission" where arguments.count == 1:
        exit(CGPreflightScreenCaptureAccess() ? 0 : 1)
    case "--stream" where arguments.count == 2:
        guard let parent = pid_t(arguments[1]) else { exit(2) }
        try stream(parent: parent)
    case "--input-panel" where arguments.count == 3:
        guard let parent = pid_t(arguments[1]), let host = pid_t(arguments[2]), host > 1 else { exit(2) }
        inputPanel(parent: parent, host: host)
    case "--apps" where arguments.count == 2:
        guard let parent = pid_t(arguments[1]) else { exit(2) }
        watchApps(parent: parent)
    default:
        exit(2)
    }
} catch {
    exit(1)
}
