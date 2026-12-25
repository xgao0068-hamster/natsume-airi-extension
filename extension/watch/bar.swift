// What the extension puts in the menu bar, in processes of their own, so that a menu that is open does not
// hold up the main process of AIRI.
//
// Usage: natsume-bar --clock|--menu <pid of the parent> <file of her head>
//   --clock  "MM-dd HH:mm", and a click opens the Calendar. Nothing is read or written.
//   --menu   draws the menu of the last line of its input: {"items":[{"id","name","checked"}|{"sep":true}],
//            "tip":"…","icon":true,"dot":"#rrggbb"}. It writes {"pick":"<id>"} for the item that you choose.
//            `dot` is a small mark in the corner of her head, for the state she is in.
// It ends when its input closes or its parent goes.
import AppKit
import Darwin
import Dispatch
import Foundation

private struct Item: Decodable {
    let id: String?
    let name: String?
    let checked: Bool?
    let sep: Bool?
}

private struct Menu: Decodable {
    let items: [Item]
    let tip: String
    let icon: Bool
    let dot: String?
}

private func emit(_ packet: [String: Any]) {
    do {
        var line = try JSONSerialization.data(withJSONObject: packet)
        line.append(0x0A)
        try FileHandle.standardOutput.write(contentsOf: line)
    } catch {
        exit(1)
    }
}

private final class Clock: NSObject {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private var timer: Timer?

    override init() {
        super.init()
        item.autosaveName = "natsume.clock"
        item.button?.target = self
        item.button?.action = #selector(open)
        // Time jumps over a sleep, a lock, and a change of the clock or of the zone.
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification] {
            workspace.addObserver(self, selector: #selector(refresh), name: name, object: nil)
        }
        for name in [NSNotification.Name.NSSystemClockDidChange, NSNotification.Name.NSSystemTimeZoneDidChange] {
            NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: name, object: nil)
        }
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(refresh), name: Notification.Name("com.apple.screenIsUnlocked"), object: nil,
            suspensionBehavior: .deliverImmediately)
        refresh()
    }

    // Shows the time, and aims at the next full minute.
    @objc private func refresh() {
        let now = Date()
        let calendar = Calendar.autoupdatingCurrent
        let parts = calendar.dateComponents([.month, .day, .hour, .minute, .second], from: now)
        item.button?.title = String(format: "%02d-%02d %02d:%02d", parts.month ?? 0, parts.day ?? 0, parts.hour ?? 0, parts.minute ?? 0)
        timer?.invalidate()
        let wait: TimeInterval = Double(60 - (parts.second ?? 0)) + 0.2
        timer = Timer.scheduledTimer(withTimeInterval: wait, repeats: false) { [weak self] _ in self?.refresh() }
    }

    @objc private func open() {
        guard let calendar = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.iCal") else { return }
        NSWorkspace.shared.openApplication(at: calendar, configuration: NSWorkspace.OpenConfiguration(), completionHandler: nil)
    }
}

private func colour(_ hex: String) -> NSColor? {
    guard hex.count == 7, hex.hasPrefix("#"), let value: UInt32 = UInt32(hex.dropFirst(), radix: 16) else { return nil }
    let red: CGFloat = CGFloat((value >> 16) & 0xFF) / 255
    let green: CGFloat = CGFloat((value >> 8) & 0xFF) / 255
    let blue: CGFloat = CGFloat(value & 0xFF) / 255
    return NSColor(srgbRed: red, green: green, blue: blue, alpha: 1)
}

// Her head with a dot in the lower right corner, where `tray.lua` puts it.
private func dotted(_ head: NSImage, _ fill: NSColor) -> NSImage {
    let size: NSSize = NSSize(width: 18, height: 18)
    return NSImage(size: size, flipped: false) { (frame: NSRect) -> Bool in
        head.draw(in: frame)
        let circle: NSBezierPath = NSBezierPath(ovalIn: NSRect(x: 11, y: 0, width: 7, height: 7))
        fill.setFill()
        circle.fill()
        NSColor(white: 0, alpha: 0.6).setStroke()
        circle.lineWidth = 1
        circle.stroke()
        return true
    }
}

private final class Head: NSObject {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let file: String

    init(file: String) {
        self.file = file
        super.init()
        item.autosaveName = "natsume.menu"
        item.button?.title = "夏目"
    }

    func draw(_ menu: Menu) {
        // Read again each time: Hammerspoon writes another picture for another state.
        var image: NSImage? = menu.icon ? NSImage(contentsOfFile: file) : nil
        image?.size = NSSize(width: 18, height: 18)
        if let head: NSImage = image, let hex: String = menu.dot, let fill: NSColor = colour(hex) {
            image = dotted(head, fill)
        }
        item.button?.image = image
        item.button?.title = image == nil ? "夏目" : ""
        item.button?.toolTip = menu.tip
        let list = NSMenu()
        list.autoenablesItems = false
        for entry in menu.items {
            if entry.sep == true {
                list.addItem(NSMenuItem.separator())
                continue
            }
            guard let id = entry.id, let name = entry.name else { continue }
            let choice = NSMenuItem(title: name, action: #selector(pick(_:)), keyEquivalent: "")
            choice.target = self
            choice.representedObject = id
            choice.state = entry.checked == true ? .on : .off
            list.addItem(choice)
        }
        item.menu = list
    }

    @objc private func pick(_ choice: NSMenuItem) {
        guard let id = choice.representedObject as? String else { return }
        emit(["pick": id])
    }
}

// What lives as long as the process does.
private var clock: Clock?
private var head: Head?

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 3, let parent = pid_t(arguments[1]), parent > 1, getppid() == parent else { exit(2) }

private let parentWatch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
parentWatch.setEventHandler { _exit(0) }
parentWatch.activate()
guard getppid() == parent else { exit(1) }

private let application = NSApplication.shared
application.setActivationPolicy(.accessory)

switch arguments[0] {
case "--clock":
    clock = Clock()
case "--menu":
    head = Head(file: arguments[2])
default:
    exit(2)
}

DispatchQueue.global().async {
    let decoder = JSONDecoder()
    while let line = readLine() {
        guard let menu = try? decoder.decode(Menu.self, from: Data(line.utf8)) else { continue }
        // Also while a menu is open.
        RunLoop.main.perform(inModes: [.default, .eventTracking, .modalPanel]) { head?.draw(menu) }
        CFRunLoopWakeUp(CFRunLoopGetMain())
    }
    _exit(0)
}
application.run()
