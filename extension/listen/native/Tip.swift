// What listening puts beside the pointer (the tip, the preview, the panel "听写待插入"), and what dictation does
// with the focused input field and the clipboard. It draws what it is told and decides nothing: the times and
// the rules are in the extension. The panels never take the focus, and no timer runs while nothing shows.
//
// Usage: natsume-tip <pid of the parent> <colours and fonts as JSON>
// One JSON object on a line, in and out (see tip-helper.ts). The content of the clipboard and the names of
// applications stay here: they are not written out.
// It asks for no permission. Without "Accessibility" no field is found and nothing is typed; while a preview
// shows, Escape and Return are then only heard, with "Input Monitoring", and still reach the application.
// It ends when its input closes or its parent goes.
import AppKit
import ApplicationServices
import CoreGraphics
import Darwin
import Dispatch
import Foundation

private func emit(_ packet: [String: Any]) {
    do {
        var line: Data = try JSONSerialization.data(withJSONObject: packet)
        line.append(0x0A)
        try FileHandle.standardOutput.write(contentsOf: line)
    } catch {
        exit(1)
    }
}

private struct Theme: Decodable {
    let bg: String
    let fg: String
    let muted: String
    let rule: String
    let line: String
    let accent: String
    let block: String
    let onAccent: String
    let error: String
    let body: Double
    let small: Double
    let latin: String
    let cjk: String
    let fadeIn: Double
    let fadeOut: Double
}

private struct Footer: Decodable {
    let text: String
    let tone: String
}

private struct Command: Decodable {
    let action: String
    let id: Int?
    let kind: String?
    let text: String?
    let settled: String?
    let pending: String?
    let heard: String?
    let label: String?
    let seconds: Double?
    let still: Bool?
    let source: String?
    let panel: Int?
    let target: Int?
    let rows: [String]?
    let height: Double?
    let footer: Footer?
    let buttons: Bool?
    let fade: Bool?
    let deadline: Double?
    let expected: Int?
    let snapshot: Int?
    let chars: String?

    enum CodingKeys: String, CodingKey {
        case action = "do"
        case settled = "final"
        case id, kind, text, pending, heard, label, seconds, still, source
        case panel, target, rows, height, footer, buttons, fade, deadline, expected, snapshot, chars
    }
}

// MARK: - Colours and text

private func color(_ hex: String, _ alpha: CGFloat = 1) -> NSColor {
    let digits: String = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    let value: UInt64 = UInt64(digits.prefix(6), radix: 16) ?? 0
    let red: CGFloat = CGFloat((value >> 16) & 0xFF) / 255
    let green: CGFloat = CGFloat((value >> 8) & 0xFF) / 255
    let blue: CGFloat = CGFloat(value & 0xFF) / 255
    return NSColor(srgbRed: red, green: green, blue: blue, alpha: alpha)
}

private func isCJK(_ point: UInt32) -> Bool {
    return (point >= 0x2E80 && point <= 0x9FFF) || (point >= 0xAC00 && point <= 0xD7AF)
        || (point >= 0xF900 && point <= 0xFAFF) || (point >= 0xFF00 && point <= 0xFFEF)
        || (point >= 0x20000 && point <= 0x323AF)
}

private final class Lettering {
    let theme: Theme

    init(theme: Theme) {
        self.theme = theme
    }

    private func font(cjk: Bool, size: CGFloat, bold: Bool) -> NSFont {
        let name: String = cjk ? theme.cjk : theme.latin
        let fallback: String = cjk ? "PingFang SC" : "Helvetica Neue"
        let found: NSFont = NSFont(name: name, size: size) ?? NSFont(name: fallback, size: size) ?? NSFont.systemFont(ofSize: size)
        return bold ? NSFontManager.shared.convert(found, toHaveTrait: .boldFontMask) : found
    }

    // Chinese and Latin characters each have their own font, so that measuring and drawing agree.
    func text(_ string: String, size: Double, _ ink: NSColor, bold: Bool = false, head: Bool = false) -> NSMutableAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = head ? .byTruncatingHead : .byTruncatingTail
        let result = NSMutableAttributedString()
        var run = String.UnicodeScalarView()
        var runIsCJK: Bool = false
        func flush() {
            if run.isEmpty { return }
            let attributes: [NSAttributedString.Key: Any] = [
                .font: font(cjk: runIsCJK, size: CGFloat(size), bold: bold), .foregroundColor: ink, .paragraphStyle: paragraph,
            ]
            result.append(NSAttributedString(string: String(run), attributes: attributes))
            run = String.UnicodeScalarView()
        }
        for scalar in string.unicodeScalars {
            let next: Bool = isCJK(scalar.value)
            if next != runIsCJK {
                flush()
                runIsCJK = next
            }
            run.append(scalar)
        }
        flush()
        return result
    }

    func width(_ string: NSAttributedString) -> CGFloat {
        return ceil(string.size().width) + 4
    }
}

// MARK: - Panels

private enum Mark {
    case fill(NSRect, NSColor)
    case stroke(NSRect, NSColor, CGFloat)
    case text(NSAttributedString, NSRect)
}

private final class Canvas: NSView {
    var marks: [Mark] = [] {
        didSet { needsDisplay = true }
    }
    var buttons: [String: NSRect] = [:]
    var chosen: ((String) -> Void)?
    private var pressed: String?

    // From the top, as the frames of tip.lua.
    override var isFlipped: Bool { return true }
    // The first click counts, though the panel never becomes the key window.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { return true }

    override func draw(_ dirtyRect: NSRect) {
        for mark in marks {
            switch mark {
            case let .fill(rect, ink):
                ink.setFill()
                rect.fill()
            case let .stroke(rect, ink, width):
                ink.setStroke()
                let path = NSBezierPath(rect: rect)
                path.lineWidth = width
                path.stroke()
            case let .text(string, rect):
                string.draw(with: rect, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], context: nil)
            }
        }
    }

    private func button(at event: NSEvent) -> String? {
        let point: NSPoint = convert(event.locationInWindow, from: nil)
        for (name, rect) in buttons where rect.contains(point) {
            return name
        }
        return nil
    }

    override func mouseDown(with event: NSEvent) {
        pressed = button(at: event)
    }

    // A press and a release on the same button.
    override func mouseUp(with event: NSEvent) {
        let name: String? = button(at: event)
        if let down: String = pressed, down == name { chosen?(down) }
        pressed = nil
    }
}

private func makePanel(_ frame: NSRect, clicks: Bool) -> (NSPanel, Canvas) {
    let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.level = .popUpMenu
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.ignoresMouseEvents = !clicks
    let canvas = Canvas(frame: NSRect(origin: .zero, size: frame.size))
    panel.contentView = canvas
    return (panel, canvas)
}

private func pointerScreen() -> (mouse: NSPoint, visible: NSRect) {
    let mouse: NSPoint = NSEvent.mouseLocation
    let screen: NSScreen? = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) ?? NSScreen.main
    let visible: NSRect = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    return (mouse, visible)
}

// 16 right of and 20 below the pointer, and inside the screen.
private func besidePointer(_ width: CGFloat, _ height: CGFloat) -> NSRect {
    let (mouse, visible) = pointerScreen()
    let x: CGFloat = max(visible.minX + 4, min(mouse.x + 16, visible.maxX - width - 4))
    let y: CGFloat = max(visible.minY + 4, min(mouse.y - 20 - height, visible.maxY - height - 4))
    return NSRect(x: x, y: y, width: width, height: height)
}

private func reduceMotion() -> Bool {
    return NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
}

private func frontName() -> String {
    return NSWorkspace.shared.frontmostApplication?.localizedName ?? ""
}

// MARK: - Escape and Return while a preview waits

private var previewTap: CFMachPort?
private var previewSource: CFRunLoopSource?
private var previewSwallows: Bool = false

private let previewCallback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let current: CFMachPort = previewTap { CGEvent.tapEnable(tap: current, enable: true) }
        return Unmanaged.passUnretained(event)
    }
    if type != .keyDown { return Unmanaged.passUnretained(event) }
    let code: Int64 = event.getIntegerValueField(.keyboardEventKeycode)
    if code != 53 && code != 36 && code != 76 { return Unmanaged.passUnretained(event) }
    emit(["key": code == 53 ? "escape" : "return"])
    let passed: Unmanaged<CGEvent>? = previewSwallows ? nil : Unmanaged.passUnretained(event)
    return passed
}

private func takeKeys() {
    if previewTap != nil { return }
    let mask: CGEventMask = CGEventMask(1) << CGEventType.keyDown.rawValue
    if AXIsProcessTrusted() {
        previewSwallows = true
        previewTap = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
            eventsOfInterest: mask, callback: previewCallback, userInfo: nil)
    } else if CGPreflightListenEventAccess() {
        previewSwallows = false
        previewTap = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly,
            eventsOfInterest: mask, callback: previewCallback, userInfo: nil)
    }
    if let made: CFMachPort = previewTap {
        previewSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, made, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), previewSource, .commonModes)
    }
}

private func releaseKeys() {
    if let source: CFRunLoopSource = previewSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
    if let made: CFMachPort = previewTap { CFMachPortInvalidate(made) }
    previewSource = nil
    previewTap = nil
}

// MARK: - The tip and the preview

private let tipMax: CGFloat = 400
private let tipTextX: CGFloat = 30

private final class Tips {
    private let type: Lettering
    private var panel: NSPanel?
    private var canvas: Canvas?
    private var timer: Timer?
    private var kind: String = ""
    private var left: CGFloat = 0
    private var bright: Bool = true
    private var visible: NSRect = .zero

    init(type: Lettering) {
        self.type = type
    }

    func hide() {
        timer?.invalidate()
        timer = nil
        releaseKeys()
        panel?.orderOut(nil)
        panel = nil
        canvas = nil
        kind = ""
    }

    private func show(_ frame: NSRect, _ marks: [Mark]) {
        let (made, view) = makePanel(frame, clicks: false)
        view.marks = marks
        made.orderFrontRegardless()
        panel = made
        canvas = view
    }

    private func box(_ width: CGFloat, _ height: CGFloat) -> [Mark] {
        let theme: Theme = type.theme
        let outer = NSRect(x: 1, y: 1, width: width - 2, height: height - 2)
        return [.fill(outer, color(theme.bg)), .stroke(outer, color(theme.rule), 2)]
    }

    func tip(_ kind: String, _ string: String) {
        hide()
        let theme: Theme = type.theme
        let shown: NSAttributedString = type.text(string, size: theme.body, color(theme.fg))
        let width: CGFloat = min(tipMax, ceil(tipTextX + type.width(shown) + 12) + 4)
        let height: CGFloat = 40
        var marks: [Mark] = box(width, height)
        let square = NSRect(x: 14, y: (height - 8) / 2, width: 8, height: 8)
        let ink: NSColor = color(kind == "note" ? theme.muted : theme.accent)
        marks.append(.fill(square, ink))
        let textHeight: CGFloat = ceil(shown.size().height)
        marks.append(.text(shown, NSRect(x: tipTextX, y: (height - textHeight) / 2, width: width - tipTextX - 2, height: textHeight + 2)))
        let frame: NSRect = besidePointer(width, height)
        show(frame, marks)
        self.kind = kind
        let (mouse, screen) = pointerScreen()
        left = mouse.x + 16
        visible = screen
        // Still going on: the square blinks, unless "reduce motion" is on.
        if (kind == "listen" || kind == "think") && !reduceMotion() {
            bright = true
            timer = Timer.scheduledTimer(withTimeInterval: 0.45, repeats: true) { [weak self] _ in
                guard let tips: Tips = self, let view: Canvas = tips.canvas, view.marks.count > 2 else { return }
                tips.bright.toggle()
                view.marks[2] = .fill(square, color(theme.accent, tips.bright ? 1 : 0.25))
            }
        }
    }

    // The settled words in the text colour, the others muted. The box grows with them up to its width, and
    // then the front is cut, so that the newest words stay. It does not follow the pointer.
    func live(_ settled: String, _ unsettled: String) {
        guard let current: NSPanel = panel, let view: Canvas = canvas, view.marks.count > 3,
              kind == "listen" || kind == "think" else { return }
        let theme: Theme = type.theme
        let shown: NSMutableAttributedString = type.text(settled, size: theme.body, color(theme.fg), head: true)
        shown.append(type.text(unsettled, size: theme.body, color(theme.muted), head: true))
        let width: CGFloat = min(tipMax, tipTextX + type.width(shown) + 14)
        let old: NSRect = current.frame
        let x: CGFloat = min(left, visible.maxX - width - 4)
        current.setFrame(NSRect(x: x, y: old.minY, width: width, height: old.height), display: false)
        view.frame = NSRect(x: 0, y: 0, width: width, height: old.height)
        let textHeight: CGFloat = ceil(shown.size().height)
        var marks: [Mark] = view.marks
        marks.replaceSubrange(0..<2, with: box(width, old.height))
        marks[3] = .text(shown, NSRect(x: tipTextX, y: (old.height - textHeight) / 2, width: width - tipTextX - 14, height: textHeight + 2))
        view.marks = marks
    }

    func preview(heard: String, label: String, seconds: Double, still: Bool, source: String) {
        hide()
        let theme: Theme = type.theme
        let ink: NSColor = color(theme.fg)
        let muted: NSColor = color(theme.muted)
        let heardText: NSAttributedString = type.text(heard, size: theme.body, ink)
        let labelText: NSAttributedString = type.text(label, size: theme.body, ink)
        let valueX: CGFloat = 58
        let width: CGFloat = max(340, min(560, valueX + max(type.width(heardText), type.width(labelText)) + 18))
        let height: CGFloat = 150
        let edge: CGFloat = 18
        let inner: CGFloat = width - 36
        var marks: [Mark] = box(width, height)
        let header: NSMutableAttributedString = type.text("先看再做", size: theme.small, muted, bold: true)
        let application: String = frontName()
        if !application.isEmpty { header.append(type.text(" · " + application, size: theme.small, muted)) }
        marks.append(.text(header, NSRect(x: edge, y: 14, width: inner, height: 16)))
        marks.append(.fill(NSRect(x: 2, y: 42, width: width - 4, height: 1), color(theme.line)))
        let rows: [(String, NSAttributedString, CGFloat)] = [("听到", heardText, 54), ("要做", labelText, 82)]
        for (name, value, y) in rows {
            marks.append(.text(type.text(name, size: theme.small, muted, bold: true), NSRect(x: edge, y: y + 1, width: 40, height: 16)))
            marks.append(.text(value, NSRect(x: valueX, y: y, width: width - valueX - 18, height: 20)))
        }
        marks.append(.fill(NSRect(x: edge, y: 114, width: inner, height: 2), color(theme.line)))
        let bar: Int = marks.count
        marks.append(.fill(NSRect(x: edge, y: 114, width: inner, height: 2), color(theme.accent)))
        marks.append(.text(type.text(source, size: theme.small, muted, bold: true), NSRect(x: edge, y: 124, width: 120, height: 16)))
        var right: CGFloat = width - 18
        let keys: [(String, String)] = [("Esc", " 取消"), ("↩", " 马上做")]
        for (name, what) in keys {
            let group: NSMutableAttributedString = type.text(name, size: theme.small, ink, bold: true)
            group.append(type.text(what, size: theme.small, muted))
            let groupWidth: CGFloat = type.width(group)
            marks.append(.text(group, NSRect(x: right - groupWidth, y: 124, width: groupWidth, height: 16)))
            right = right - groupWidth - 16
        }
        show(besidePointer(width, height), marks)
        kind = "preview"
        takeKeys()
        if !still && !reduceMotion() && seconds > 0 {
            let started: TimeInterval = ProcessInfo.processInfo.systemUptime
            timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] running in
                guard let view: Canvas = self?.canvas, view.marks.count > bar else { return }
                let rest: Double = max(0, 1 - (ProcessInfo.processInfo.systemUptime - started) / seconds)
                view.marks[bar] = .fill(NSRect(x: edge, y: 114, width: floor(inner * CGFloat(rest)), height: 2), color(theme.accent))
                if rest <= 0 { running.invalidate() }
            }
        }
    }
}

// MARK: - The panel "听写待插入"

private final class Pending {
    private let type: Lettering
    private var panel: NSPanel?
    private var canvas: Canvas?
    private var shown: Int = 0

    init(type: Lettering) {
        self.type = type
    }

    func close(fade: Bool) {
        guard let current: NSPanel = panel else { return }
        panel = nil
        canvas = nil
        if fade && !reduceMotion() {
            let duration: TimeInterval = type.theme.fadeOut / 1000
            NSAnimationContext.runAnimationGroup({ context in
                context.duration = duration
                current.animator().alphaValue = 0
            }, completionHandler: { current.orderOut(nil) })
        } else {
            current.orderOut(nil)
        }
    }

    // The same number again draws the same panel anew, where it is.
    func draw(number: Int, application: String, rows: [String], height: CGFloat, footer: Footer, withButtons: Bool) {
        let theme: Theme = type.theme
        let ink: NSColor = color(theme.fg)
        let muted: NSColor = color(theme.muted)
        let width: CGFloat = 400
        let edge: CGFloat = 18
        let valueX: CGFloat = 58
        let outer = NSRect(x: 1, y: 1, width: width - 2, height: height - 2)
        var marks: [Mark] = [.fill(outer, color(theme.bg)), .stroke(outer, color(theme.rule), 2)]
        let header: NSMutableAttributedString = type.text("听写待插入", size: theme.small, muted, bold: true)
        if !application.isEmpty { header.append(type.text(" · " + application, size: theme.small, muted)) }
        marks.append(.text(header, NSRect(x: edge, y: 14, width: width - edge * 2, height: 16)))
        marks.append(.fill(NSRect(x: 2, y: 42, width: width - 4, height: 1), color(theme.line)))
        let bodyY: CGFloat = 54
        marks.append(.text(type.text("原文", size: theme.small, muted, bold: true), NSRect(x: edge, y: bodyY + 1, width: 40, height: 16)))
        // The lines are laid out by the extension. Each is drawn on its own and cut at its end if it is wider.
        for (index, row) in rows.enumerated() {
            let line = NSRect(x: valueX, y: bodyY + CGFloat(index) * 20, width: width - valueX - edge, height: 20)
            marks.append(.text(type.text(row, size: theme.body, ink), line))
        }
        let footY: CGFloat = bodyY + CGFloat(rows.count) * 20 + 12
        marks.append(.fill(NSRect(x: 2, y: footY, width: width - 4, height: 1), color(theme.line)))
        let buttonY: CGFloat = footY + 9
        let tone: NSColor = footer.tone == "error" ? color(theme.error) : (footer.tone == "plain" ? ink : muted)
        marks.append(.text(type.text(footer.text, size: theme.small, tone), NSRect(x: edge, y: buttonY + 4, width: 200, height: 16)))
        var buttons: [String: NSRect] = [:]
        if withButtons {
            var right: CGFloat = width - edge
            let specs: [(String, String, Bool)] = [("copy", "复制", true), ("cancel", "取消", false)]
            for (name, title, primary) in specs {
                let label: NSAttributedString = type.text(title, size: theme.small, primary ? color(theme.onAccent) : ink, bold: primary)
                let buttonWidth: CGFloat = max(56, type.width(label) + 16)
                let rect = NSRect(x: right - buttonWidth, y: buttonY, width: buttonWidth, height: 24)
                if primary {
                    marks.append(.fill(rect, color(theme.block)))
                } else {
                    marks.append(.stroke(rect.insetBy(dx: 0.5, dy: 0.5), ink, 1))
                }
                marks.append(.text(label, NSRect(x: rect.minX + 8, y: rect.minY + 4, width: rect.width - 16, height: 16)))
                buttons[name] = rect
                right = rect.minX - 8
            }
        }
        if number == shown, let view: Canvas = canvas {
            view.buttons = buttons
            view.marks = marks
            return
        }
        close(fade: false)
        let (made, view) = makePanel(besidePointer(width, height), clicks: true)
        view.buttons = buttons
        view.marks = marks
        view.chosen = { name in
            if name == "cancel" { copies.close(number) }
            emit(["panel": number, "press": name])
        }
        panel = made
        canvas = view
        shown = number
        if reduceMotion() {
            made.orderFrontRegardless()
        } else {
            made.alphaValue = 0
            made.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup({ context in
                context.duration = theme.fadeIn / 1000
                made.animator().alphaValue = 1
            }, completionHandler: nil)
        }
    }
}

// MARK: - The focused field and the clipboard

private struct Target {
    let pid: pid_t
    let window: AXUIElement
    let field: AXUIElement
    let application: String
}

private func element(_ from: AXUIElement, _ attribute: String) -> AXUIElement? {
    var value: CFTypeRef?
    let result: AXError = AXUIElementCopyAttributeValue(from, attribute as CFString, &value)
    guard result == .success, let found: CFTypeRef = value, CFGetTypeID(found) == AXUIElementGetTypeID() else { return nil }
    return (found as! AXUIElement)
}

// The field that has the focus in the application in front, when it takes text. Two inputs with the same
// name and role can be different places, so they are compared as objects.
private func focused() -> Target? {
    guard AXIsProcessTrusted(), let application: NSRunningApplication = NSWorkspace.shared.frontmostApplication else { return nil }
    let system: AXUIElement = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 1)
    guard let field: AXUIElement = element(system, kAXFocusedUIElementAttribute),
          let window: AXUIElement = element(field, kAXWindowAttribute) else { return nil }
    var windowPid: pid_t = 0
    let pid: pid_t = application.processIdentifier
    guard AXUIElementGetPid(window, &windowPid) == .success, windowPid == pid else { return nil }
    var role: CFTypeRef?
    AXUIElementCopyAttributeValue(field, kAXRoleAttribute as CFString, &role)
    let name: String = (role as? String) ?? ""
    if name != kAXTextFieldRole && name != kAXTextAreaRole && name != kAXComboBoxRole {
        var settable: DarwinBoolean = false
        let result: AXError = AXUIElementIsAttributeSettable(field, kAXSelectedTextAttribute as CFString, &settable)
        guard result == .success, settable.boolValue else { return nil }
    }
    return Target(pid: pid, window: window, field: field, application: application.localizedName ?? "")
}

// The input reader and the panel can both revoke a copy during a provider read.
// Never hold this lock across a pasteboard call. Only the request number goes on the main queue.
private final class CopyRequests: @unchecked Sendable {
    private let lock = NSLock()
    private var panel: Int?
    private var request: Command?
    private var last = 0

    func receive(_ command: Command) {
        lock.lock()
        defer { lock.unlock() }
        switch command.action {
        case "pending":
            if panel != command.panel || command.buttons != true { request = nil }
            panel = command.buttons == true ? command.panel : nil
        case "pendingClose":
            panel = nil
            request = nil
        case "cancelCopy":
            if request?.id == command.id { request = nil }
        case "copy":
            guard let id = command.id, id > last, let current = panel, command.panel == current else { return }
            last = id
            request = command
        default: break
        }
    }

    func close(_ number: Int) {
        lock.lock()
        defer { lock.unlock() }
        if panel == number {
            panel = nil
            request = nil
        }
    }

    func current(_ id: Int, consume: Bool = false) -> Command? {
        lock.lock()
        defer { lock.unlock() }
        guard let value = request, value.id == id else { return nil }
        if consume { request = nil }
        guard let deadline = value.deadline, Date().timeIntervalSince1970 < deadline else {
            request = nil
            return nil
        }
        return value
    }
}

private let copies = CopyRequests()

// A provider can block AppKit. Run it on the main thread of a disposable copy of this
// executable. Only the anonymous output pipe carries snapshot bytes, never the dictation.
private enum BoardSnapshot: Codable, Sendable {
    struct Part: Codable, Sendable {
        let type: String
        let bytes: Data
    }
    case unreadable
    case overLimit
    case saved([[Part]])

    static let limit = 16 * 1024 * 1024
    static let wireLimit = limit + 1024 * 1024

    static func capture(before: Int) -> BoardSnapshot? {
        guard Thread.isMainThread else { return nil }
        let board = NSPasteboard.general
        guard board.changeCount == before else { return nil }
        guard let contents = board.pasteboardItems else { return .unreadable }
        guard contents.count <= 4096 else { return .overLimit }
        var remaining = limit
        var parts = 4096
        var result: [[Part]] = []
        for item in contents {
            var row: [Part] = []
            for type in item.types {
                parts -= 1
                remaining -= type.rawValue.utf8.count
                guard parts >= 0, remaining >= 0 else { return .overLimit }
                guard let bytes = item.data(forType: type) else { return .unreadable }
                guard bytes.count <= remaining else { return .overLimit }
                remaining -= bytes.count
                row.append(Part(type: type.rawValue, bytes: bytes))
            }
            result.append(row)
        }
        return .saved(result)
    }

    // Only a successfully encoded snapshot can be classified by its wire size.
    func packet() throws -> Data {
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        let data = try encoder.encode(self)
        if data.count > Self.wireLimit { return try encoder.encode(BoardSnapshot.overLimit) }
        return data
    }

    static func serve(parent: pid_t, before: Int) -> Never {
        var path = [CChar](repeating: 0, count: 4096)
        var info = stat(), own = stat(), caller = stat()
        guard parent > 1, getppid() == parent,
              proc_pidpath(parent, &path, UInt32(path.count)) > 0,
              let url = Bundle.main.executableURL, stat(url.path, &own) == 0,
              stat(String(cString: path), &caller) == 0,
              own.st_dev == caller.st_dev, own.st_ino == caller.st_ino,
              fstat(STDOUT_FILENO, &info) == 0, info.st_mode & S_IFMT == S_IFIFO else { _exit(2) }
        let watch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
        watch.setEventHandler { _exit(1) }
        watch.activate()
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) { [watch] in
            watch.cancel()
            _exit(1)
        }
        guard getppid() == parent, let value = capture(before: before),
              NSPasteboard.general.changeCount == before,
              let data = try? value.packet(), data.count <= wireLimit else { _exit(1) }
        do {
            try FileHandle.standardOutput.write(contentsOf: data)
            _exit(0)
        } catch { _exit(1) }
    }

    // Called only on the serial reader queue. Polling here also bounds cancellation latency
    // when the provider never returns. Reap this child before admitting another request.
    static func fetch(_ id: Int, before: Int) -> BoardSnapshot? {
        guard copies.current(id) != nil, let url = Bundle.main.executableURL else { return nil }
        let child = Process()
        let pipe = Pipe()
        let ended = DispatchGroup()
        child.executableURL = url
        child.arguments = ["--snapshot", String(getpid()), String(before)]
        child.environment = [:]
        child.standardInput = FileHandle.nullDevice
        child.standardOutput = pipe
        child.standardError = FileHandle.nullDevice
        child.terminationHandler = { _ in ended.leave() }
        ended.enter()
        do { try child.run() } catch {
            ended.leave()
            return nil
        }
        let input = pipe.fileHandleForReading
        defer {
            try? input.close()
            if child.isRunning { child.terminate() }
            ended.wait()
        }
        var data = Data()
        var descriptor = pollfd(fd: input.fileDescriptor, events: Int16(POLLIN), revents: 0)
        while copies.current(id) != nil {
            let ready = poll(&descriptor, 1, 25)
            if ready == 0 || (ready < 0 && errno == EINTR) { continue }
            guard ready > 0 else { return nil }
            do {
                guard let chunk = try input.read(upToCount: 65536), !chunk.isEmpty else {
                    guard ended.wait(timeout: .now() + 0.5) == .success else { return nil }
                    guard child.terminationReason == .exit, child.terminationStatus == 0 else { return nil }
                    return try? PropertyListDecoder().decode(BoardSnapshot.self, from: data)
                }
                guard data.count + chunk.count <= wireLimit else { return nil }
                data.append(chunk)
            } catch { return nil }
        }
        return nil
    }
}

private final class Desk {
    private var targets: [Int: Target] = [:]
    private var lastTarget: Int = 0
    private typealias Items = [[(NSPasteboard.PasteboardType, Data)]]
    private var snapshots: [Int: Items] = [:]
    private var ownedChanges: [Int: Int] = [:]
    private var lastSnapshot: Int = 0

    func remember() -> Int? {
        guard let found: Target = focused() else { return nil }
        lastTarget += 1
        targets[lastTarget] = found
        targets[lastTarget - 8] = nil
        return lastTarget
    }

    func application(_ number: Int?) -> String {
        guard let key: Int = number else { return "" }
        return targets[key]?.application ?? ""
    }

    func same(_ number: Int) -> Bool {
        guard let before: Target = targets[number], let now: Target = focused() else { return false }
        return now.pid == before.pid && CFEqual(now.window, before.window) && CFEqual(now.field, before.field)
    }

    var count: Int { return NSPasteboard.general.changeCount }

    // Every item with every type. `nil` when one cannot be read or the clipboard changed meanwhile.
    private static func read(_ board: NSPasteboard) -> Items? {
        var items: Items = []
        guard let contents = board.pasteboardItems else { return nil }
        for item in contents {
            var copy: [(NSPasteboard.PasteboardType, Data)] = []
            for kind in item.types {
                guard let data: Data = item.data(forType: kind) else { return nil }
                copy.append((kind, data))
            }
            items.append(copy)
        }
        return items
    }

    private func store(_ items: Items) -> Int {
        lastSnapshot += 1
        snapshots[lastSnapshot] = items
        return lastSnapshot
    }

    func save() -> (number: Int, count: Int)? {
        let board = NSPasteboard.general
        let before = board.changeCount
        guard let items = Self.read(board), board.changeCount == before else { return nil }
        return (number: store(items), count: before)
    }

    // Only automatic paste may use the temporary write path.
    func write(_ text: String, expected: Int?, snapshot: Int?) -> Int? {
        let item = NSPasteboardItem()
        guard let wanted = expected, let number = snapshot,
              item.setString(text, forType: .string),
              item.setString("", forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType")),
              snapshots[number] != nil, count == wanted else { return nil }
        return replace(item, number: number)
    }

    // A lost reply must not turn a retry into another write over a subsequent user copy.
    private var copied: (panel: Int, count: Int)?

    private static let reader = DispatchQueue(label: "dictation.copy")
    @MainActor private var reading = false
    @MainActor private var nextRead: CheckedContinuation<Bool, Never>?

    // Keep at most one retry behind a stalled provider. Only value data returns to the UI.
    @MainActor private func prepare(_ id: Int, before: Int) async -> BoardSnapshot? {
        if reading {
            let proceed = await withCheckedContinuation { continuation in
                nextRead?.resume(returning: false)
                nextRead = continuation
            }
            guard proceed else { return nil }
        }
        reading = true
        defer {
            reading = nextRead != nil
            nextRead?.resume(returning: true)
            nextRead = nil
        }
        return await snapshot(id, before)
    }

    private let snapshot: @MainActor (Int, Int) async -> BoardSnapshot?

    init(snapshot: @escaping @MainActor (Int, Int) async -> BoardSnapshot? = { id, before in
        await withCheckedContinuation { continuation in
            Desk.reader.async {
                let result = BoardSnapshot.fetch(id, before: before)
                DispatchQueue.main.async { continuation.resume(returning: result) }
            }
        }
    }) {
        self.snapshot = snapshot
    }

    @MainActor func copy(_ id: Int) async -> Int? {
        guard let panel = copies.current(id)?.panel else { return nil }
        defer { _ = copies.current(id, consume: true) }
        if let prior = copied, prior.panel == panel {
            if count == prior.count { return prior.count }
            // Do not tell the user to paste someone else's text. A fresh click can try again.
            copied = nil
            return nil
        }
        let before = count
        guard let snapshot = await prepare(id, before: before),
              copies.current(id)?.panel == panel else { return nil }
        let saved: Int?
        switch snapshot {
        // Only a manual copy can proceed without a backup. A rejected write after
        // clearing cannot restore the previous contents in these two cases.
        case .unreadable, .overLimit: saved = nil
        case .saved(let rows):
            saved = store(rows.map { $0.map { (NSPasteboard.PasteboardType($0.type), $0.bytes) } })
        }
        defer { if let saved = saved { drop(saved) } }
        // Never replace a new copy made during preparation.
        let item = NSPasteboardItem()
        guard let text = copies.current(id)?.text, item.setString(text, forType: .string),
              count == before, copies.current(id, consume: true) != nil else { return nil }
        // Consuming the request commits the replacement. A later cancel cannot undo it.
        let result = replace(item, number: saved)
        if let result = result { copied = (panel, result) }
        else if let saved = saved { _ = restore(saved) }
        return result
    }

    private func replace(_ item: NSPasteboardItem, number: Int?) -> Int? {
        let board = NSPasteboard.general
        let cleared = board.clearContents()
        if let number = number { ownedChanges[number] = cleared }
        guard board.changeCount == cleared, board.writeObjects([item]),
              board.changeCount == cleared else { return nil }
        return cleared
    }

    func restore(_ number: Int) -> Bool {
        let board = NSPasteboard.general
        guard let saved = snapshots[number], let expected = ownedChanges[number],
              board.changeCount == expected else { return false }
        let items: [NSPasteboardItem] = saved.map { parts in
            let item = NSPasteboardItem()
            for (kind, data) in parts { item.setData(data, forType: kind) }
            return item
        }
        guard board.changeCount == expected else { return false }
        let cleared = board.clearContents()
        return items.isEmpty || (board.changeCount == cleared && board.writeObjects(items))
    }

    func drop(_ number: Int) {
        ownedChanges[number] = nil
        snapshots[number] = nil
    }

    // ⌘V to that application only, and only while its field still has the focus.
    func paste(_ number: Int) -> Bool {
        guard same(number), let target: Target = targets[number] else { return false }
        guard let down: CGEvent = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: true),
              let up: CGEvent = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: false) else { return false }
        down.flags = .maskCommand
        up.flags = .maskCommand
        down.postToPid(target.pid)
        up.postToPid(target.pid)
        return true
    }
}

// MARK: - The lines of the input

private final class Screen {
    private let type: Lettering
    private let tips: Tips
    private let panel: Pending
    private let desk = Desk()

    init(theme: Theme) {
        type = Lettering(theme: theme)
        tips = Tips(type: type)
        panel = Pending(type: type)
    }

    private func answer(_ id: Int?, _ fields: [String: Any]) {
        guard let number: Int = id else { return }
        var packet: [String: Any] = fields
        packet["id"] = number
        emit(packet)
    }

    @MainActor func copy(_ id: Int) async {
        if let count = await desk.copy(id) {
            answer(id, ["count": count])
        } else {
            answer(id, [:])
        }
    }

    func handle(_ command: Command) {
        switch command.action {
        case "tip":
            tips.tip(command.kind ?? "note", command.text ?? "")
        case "live":
            tips.live(command.settled ?? "", command.pending ?? "")
        case "preview":
            tips.preview(heard: command.heard ?? "", label: command.label ?? "", seconds: command.seconds ?? 0,
                         still: command.still ?? false, source: command.source ?? "")
        case "hide":
            tips.hide()
        case "pending":
            guard let number: Int = command.panel, let rows: [String] = command.rows,
                  let height: Double = command.height, let footer: Footer = command.footer else { return }
            panel.draw(number: number, application: desk.application(command.target), rows: rows,
                       height: CGFloat(height), footer: footer, withButtons: command.buttons ?? false)
        case "pendingClose":
            panel.close(fade: command.fade ?? false)
        case "measure":
            let widths: [Int] = (command.chars ?? "").unicodeScalars.map { (scalar: Unicode.Scalar) -> Int in
                let one: NSAttributedString = type.text(String(Character(scalar)), size: type.theme.body, color(type.theme.fg))
                return Int((one.size().width * 100).rounded())
            }
            answer(command.id, ["widths": widths])
        case "target":
            if let number: Int = desk.remember() {
                answer(command.id, ["target": number])
            } else {
                answer(command.id, [:])
            }
        case "same":
            answer(command.id, ["ok": desk.same(command.target ?? 0)])
        case "count":
            answer(command.id, ["count": desk.count])
        case "save":
            if let saved: (number: Int, count: Int) = desk.save() {
                answer(command.id, ["snapshot": saved.number, "count": saved.count])
            } else {
                answer(command.id, [:])
            }
        case "write":
            if let count: Int = desk.write(command.text ?? "", expected: command.expected, snapshot: command.snapshot) {
                answer(command.id, ["count": count])
            } else {
                answer(command.id, [:])
            }
        case "restore":
            answer(command.id, ["ok": desk.restore(command.snapshot ?? 0)])
        case "drop":
            desk.drop(command.snapshot ?? 0)
            answer(command.id, [:])
        case "paste":
            answer(command.id, ["ok": desk.paste(command.target ?? 0)])
        default:
            break
        }
    }
}

// What lives as long as the process does.
private var screen: Screen?

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.count == 3, arguments[0] == "--snapshot",
   let parent = pid_t(arguments[1]), let before = Int(arguments[2]) {
    BoardSnapshot.serve(parent: parent, before: before)
}
guard arguments.count == 2, let parent = pid_t(arguments[0]), parent > 1, getppid() == parent else { exit(2) }

private let parentWatch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
parentWatch.setEventHandler { _exit(0) }
parentWatch.activate()
guard getppid() == parent else { exit(1) }

private let application = NSApplication.shared
application.setActivationPolicy(.accessory)

guard let theme: Theme = try? JSONDecoder().decode(Theme.self, from: Data(arguments[1].utf8)) else { exit(2) }
screen = Screen(theme: theme)
emit(["ready": true])

DispatchQueue.global().async {
    let decoder = JSONDecoder()
    while let line = readLine() {
        guard let command: Command = try? decoder.decode(Command.self, from: Data(line.utf8)) else { continue }
        copies.receive(command)
        if command.action == "copy", let id = command.id {
            Task { @MainActor in await screen?.copy(id) }
        } else if command.action != "cancelCopy" {
            DispatchQueue.main.async { screen?.handle(command) }
        }
    }
    _exit(0)
}
application.run()
