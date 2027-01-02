// What the watch process cannot read from Node: the application in front, whether a camera or a microphone
// is in use, the output volume, the light or dark appearance, which music application runs, and which
// applications put out sound or use the microphone. It reports facts only; every rule is in TypeScript. No
// camera and no microphone is opened, and no sound is taken: only the "is running" properties are read.
//
// One process for each source, so that a call that hangs (CoreAudio can) stops only its own source.
// Usage: natsume-sense --front|--meeting|--meeting-app|--volume|--theme|--music|--audio <pid of the parent>
// Each prints one JSON object on a line, and ends when its input closes or its parent goes.
import AppKit
import CoreAudio
import CoreMediaIO
import Darwin
import Dispatch
import Foundation
import IOKit
import IOKit.pwr_mgt

private func emit(_ packet: [String: Any]) {
    do {
        var line = try JSONSerialization.data(withJSONObject: packet, options: [.sortedKeys])
        line.append(0x0A)
        try FileHandle.standardOutput.write(contentsOf: line)
    } catch {
        exit(1)
    }
}

// The meeting applications, by bundle identifier and, for those not measured, by name. Chat applications
// that are always open are not here: the microphone is also used for dictation and recordings.
private let meetingBundles: Set<String> = [
    "us.zoom.xos", "com.microsoft.teams2", "com.microsoft.teams", "com.apple.FaceTime", "com.tencent.meeting",
    "com.bytedance.macos.feishu", "com.electron.lark", "com.larksuite.macos.lark", "Cisco-Systems.Spark",
]
private let meetingNames: Set<String> = ["腾讯会议", "VooV Meeting", "飞书", "Lark", "Zoom", "Microsoft Teams", "FaceTime"]

// What lives as long as the process does.
private var volumeWatch: DeviceWatch?
private var micWatch: DeviceWatch?
private var watchedCameras = Set<CMIOObjectID>()
private var meetingTimer: DispatchSourceTimer?
private var themeWatch: ThemeWatch?
private var musicWatch: MusicWatch?
// An `AudioProcessWatch`, which older systems do not have.
private var processWatch: AnyObject?

// MARK: - The application in front

private func watchFront() {
    func report(_ running: NSRunningApplication?) {
        var packet: [String: Any] = ["kind": "front"]
        if let bundle = running?.bundleIdentifier { packet["bundle"] = String(bundle.prefix(200)) }
        if let url = running?.bundleURL,
           let category = Bundle(url: url)?.infoDictionary?["LSApplicationCategoryType"] as? String {
            packet["category"] = String(category.prefix(100))
        }
        emit(packet)
    }

    // At the moment of a switch the application in front can still read as the one just left, and a quit
    // sends no activation. So it is looked at once more a moment later.
    var again: DispatchWorkItem?
    func later() {
        again?.cancel()
        let item = DispatchWorkItem { report(NSWorkspace.shared.frontmostApplication) }
        again = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: item)
    }

    let center = NSWorkspace.shared.notificationCenter
    _ = center.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { note in
        report(note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
        later()
    }
    for name in [NSWorkspace.didDeactivateApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
        _ = center.addObserver(forName: name, object: nil, queue: .main) { _ in later() }
    }
    report(NSWorkspace.shared.frontmostApplication)
}

// MARK: - CoreAudio

private let systemAudio = AudioObjectID(kAudioObjectSystemObject)

private func audioAddress(_ selector: AudioObjectPropertySelector,
                          _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

private func audioValue<T>(_ object: AudioObjectID, _ address: AudioObjectPropertyAddress, _ start: T) -> T? {
    var address = address
    var value = start
    var size = UInt32(MemoryLayout<T>.size)
    let status = withUnsafeMutablePointer(to: &value) { AudioObjectGetPropertyData(object, &address, 0, nil, &size, $0) }
    return status == noErr ? value : nil
}

private func defaultDevice(_ selector: AudioObjectPropertySelector) -> AudioObjectID? {
    guard let device = audioValue(systemAudio, audioAddress(selector), AudioObjectID(0)), device != 0 else { return nil }
    return device
}

// Follows the default input or output device, and calls `changed` for a change of the device or of one of
// its properties. `changed(true)` means that the device is another one.
private final class DeviceWatch {
    private let selector: AudioObjectPropertySelector
    private let properties: [AudioObjectPropertyAddress]
    private let changed: (Bool) -> Void
    private var listener: AudioObjectPropertyListenerBlock?
    private(set) var device: AudioObjectID?

    init(_ selector: AudioObjectPropertySelector, _ properties: [AudioObjectPropertyAddress], _ changed: @escaping (Bool) -> Void) {
        self.selector = selector
        self.properties = properties
        self.changed = changed
        var address = audioAddress(selector)
        AudioObjectAddPropertyListenerBlock(systemAudio, &address, .main) { [weak self] _, _ in
            self?.bind()
            self?.changed(true)
        }
        bind()
    }

    private func bind() {
        if let old = device, let listener = listener {
            for property in properties {
                var address = property
                AudioObjectRemovePropertyListenerBlock(old, &address, .main, listener)
            }
        }
        device = defaultDevice(selector)
        let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in self?.changed(false) }
        listener = block
        guard let current = device else { return }
        for property in properties {
            var address = property
            AudioObjectAddPropertyListenerBlock(current, &address, .main, block)
        }
    }
}

// MARK: - The output volume

// 'vmvc', the virtual main volume, as a number: the name of the constant differs between SDKs.
private let mainVolume = AudioObjectPropertySelector(0x766D_7663)

private func watchVolume() {
    let volume = audioAddress(mainVolume, kAudioObjectPropertyScopeOutput)
    let mute = audioAddress(kAudioDevicePropertyMute, kAudioObjectPropertyScopeOutput)
    func report(_ reset: Bool) {
        var packet: [String: Any] = ["kind": "volume", "reset": reset]
        if let device = volumeWatch?.device {
            if let level = audioValue(device, volume, Float32(0)) { packet["volume"] = Double(level) * 100 }
            if let muted = audioValue(device, mute, UInt32(0)) { packet["muted"] = muted != 0 }
        }
        emit(packet)
    }
    volumeWatch = DeviceWatch(kAudioHardwarePropertyDefaultOutputDevice, [volume, mute]) { reset in report(reset) }
    report(true)
}

// MARK: - A camera or a microphone in use

private func cameraAddress<T: BinaryInteger>(_ selector: T) -> CMIOObjectPropertyAddress {
    CMIOObjectPropertyAddress(
        mSelector: CMIOObjectPropertySelector(selector),
        mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
        mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
}

private func cameras() -> [CMIOObjectID] {
    var address = cameraAddress(kCMIOHardwarePropertyDevices)
    let system = CMIOObjectID(kCMIOObjectSystemObject)
    var size: UInt32 = 0
    guard CMIOObjectGetPropertyDataSize(system, &address, 0, nil, &size) == 0, size > 0 else { return [] }
    var list = [CMIOObjectID](repeating: 0, count: Int(size) / MemoryLayout<CMIOObjectID>.size)
    var used: UInt32 = 0
    guard CMIOObjectGetPropertyData(system, &address, 0, nil, size, &used, &list) == 0 else { return [] }
    return Array(list.prefix(Int(used) / MemoryLayout<CMIOObjectID>.size))
}

private func cameraInUse(_ camera: CMIOObjectID) -> Bool {
    var address = cameraAddress(kCMIODevicePropertyDeviceIsRunningSomewhere)
    var value: UInt32 = 0
    var used: UInt32 = 0
    let size = UInt32(MemoryLayout<UInt32>.size)
    return CMIOObjectGetPropertyData(camera, &address, 0, nil, size, &used, &value) == 0 && value != 0
}

private func meetingApplication() -> Bool {
    NSWorkspace.shared.runningApplications.contains { application in
        if let bundle = application.bundleIdentifier, meetingBundles.contains(bundle) { return true }
        if let name = application.localizedName, meetingNames.contains(name) { return true }
        return false
    }
}

// Whether a meeting application runs, whatever the microphone does: listening stops while one does. It is
// read at each start and end of an application, and nothing runs in between.
private func watchMeetingApp() {
    var last: Bool?
    func report() {
        let open = meetingApplication()
        if open == last { return }
        last = open
        emit(["kind": "meetingApp", "open": open])
    }
    let center = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
        _ = center.addObserver(forName: name, object: nil, queue: .main) { _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { report() }
        }
    }
    report()
}

private func watchMeeting() {
    let running = audioAddress(kAudioDevicePropertyDeviceIsRunningSomewhere)
    var last: [Bool]?

    func report() {
        let camera = cameras().contains(where: cameraInUse)
        // Written out: Swift 6.4 takes `micWatch?.device.map { … }` for a `Bool??`.
        let mic: Bool
        if let device = micWatch?.device {
            mic = (audioValue(device, running, UInt32(0)) ?? 0) != 0
        } else {
            mic = false
        }
        // The list of applications is only read while the microphone is in use.
        let app = mic && meetingApplication()
        let now = [camera, mic, app]
        if now == last { return }
        last = now
        emit(["kind": "meeting", "camera": camera, "mic": mic, "app": app])
    }

    func watchCameras() {
        for camera in cameras() where !watchedCameras.contains(camera) {
            watchedCameras.insert(camera)
            var address = cameraAddress(kCMIODevicePropertyDeviceIsRunningSomewhere)
            CMIOObjectAddPropertyListenerBlock(camera, &address, .main) { _, _ in report() }
        }
    }

    var devices = cameraAddress(kCMIOHardwarePropertyDevices)
    CMIOObjectAddPropertyListenerBlock(CMIOObjectID(kCMIOObjectSystemObject), &devices, .main) { _, _ in
        watchCameras()
        report()
    }
    watchCameras()
    micWatch = DeviceWatch(kAudioHardwarePropertyDefaultInputDevice, [running]) { _ in report() }
    // Some cameras send no change. A slow look catches them.
    let timer = DispatchSource.makeTimerSource(queue: .main)
    timer.schedule(deadline: .now() + 5, repeating: 5)
    timer.setEventHandler { report() }
    timer.activate()
    meetingTimer = timer
    report()
}

// MARK: - Light and dark

private final class ThemeWatch: NSObject {
    override init() {
        super.init()
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(changed),
            name: Notification.Name("AppleInterfaceThemeChangedNotification"), object: nil,
            suspensionBehavior: .deliverImmediately)
    }

    @objc private func changed() {
        // The stored value is written a moment after the notification.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
            CFPreferencesAppSynchronize(kCFPreferencesAnyApplication)
            let style = CFPreferencesCopyAppValue("AppleInterfaceStyle" as CFString, kCFPreferencesAnyApplication) as? String
            emit(["kind": "theme", "dark": style == "Dark"])
        }
    }
}

// MARK: - Music

// The players that are known by their identifier. Another one counts when its `Info.plist` says music.
private let musicBundles: Set<String> = [
    "com.apple.Music", "com.netease.163music", "com.tencent.QQMusicMac", "com.spotify.client",
]

// The browsers, and Bilibili, that can be picked to be followed (`shared/follow-apps.ts`: change both).
private let followableBundles: Set<String> = [
    "com.apple.Safari", "com.google.Chrome", "company.thebrowser.dia", "com.microsoft.edgemac", "org.mozilla.firefox",
    "company.thebrowser.Browser", "com.brave.Browser", "com.bilibili.bilibiliPC",
]

// Which music applications run, which of the followable ones, and the message of Apple Music after each
// change. Only the state of that
// message is passed on: it also has the title and the artist, which are not read.
private final class MusicWatch: NSObject {
    private var last: [[String]]?

    override init() {
        super.init()
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(changed(_:)),
            name: Notification.Name("com.apple.Music.playerInfo"), object: nil,
            suspensionBehavior: .deliverImmediately)
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
            _ = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self?.report() }
            }
        }
        report()
    }

    private func report() {
        let running = NSWorkspace.shared.runningApplications.compactMap { application -> String? in
            guard let bundle = application.bundleIdentifier else { return nil }
            if musicBundles.contains(bundle) { return bundle }
            guard application.activationPolicy == .regular, let url = application.bundleURL,
                  Bundle(url: url)?.infoDictionary?["LSApplicationCategoryType"] as? String == "public.app-category.music"
            else { return nil }
            return String(bundle.prefix(200))
        }
        let apps = Array(Set(running)).sorted()
        let open = NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier)
        let followable = followableBundles.intersection(open).sorted()
        if [apps, followable] == last { return }
        last = [apps, followable]
        emit(["kind": "music", "apps": apps, "followable": followable])
    }

    @objc private func changed(_ note: Notification) {
        emit(["kind": "musicNote", "playing": note.userInfo?["Player State"] as? String == "Playing"])
    }
}

// MARK: - Who puts out sound and who uses the microphone

private let netease = "com.netease.163music"

// The bundle identifiers of the processes that CoreAudio says are running output, and input, after each change.
// A process may be a helper of an application. The system has this list since macOS 14.2: before that nothing
// is said, and the reader does not know.
//
// `IsRunningOutput` and `IsRunningInput` can be read, but on macOS 27 they change without a notification
// (measured on a Mac). So `IsRunning` is listened to, and the devices of each direction: those are to change
// also when an application that already puts out sound starts to record (reported by another project, not
// measured here).
@available(macOS 14.2, *)
private final class AudioProcessWatch {
    private var watched = Set<AudioObjectID>()
    private var last: [[String]]?
    // Only while NetEase puts out sound.
    private var neteaseLook: DispatchSourceTimer?

    init() {
        var address = audioAddress(kAudioHardwarePropertyProcessObjectList)
        AudioObjectAddPropertyListenerBlock(systemAudio, &address, .main) { [weak self] _, _ in self?.report() }
        report()
    }

    private func processes() -> [AudioObjectID] {
        var address = audioAddress(kAudioHardwarePropertyProcessObjectList)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(systemAudio, &address, 0, nil, &size) == noErr else { return [] }
        var list = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(systemAudio, &address, 0, nil, &size, &list) == noErr else { return [] }
        return Array(list.prefix(Int(size) / MemoryLayout<AudioObjectID>.size))
    }

    // A player such as that of NetEase still "runs output" 5 seconds after a pause. What it declares to the
    // power management says whether it plays.
    private func neteasePlays() -> Bool {
        var found: Unmanaged<CFDictionary>?
        guard IOPMCopyAssertionsByProcess(&found) == kIOReturnSuccess,
              let byProcess = found?.takeRetainedValue() as NSDictionary?
        else { return false }
        return byProcess.allValues.contains { value in
            (value as? [[String: Any]] ?? []).contains {
                ($0["AssertName"] as? String)?.contains("NetEase CloudMusic is playing music") == true
            }
        }
    }

    private func report() {
        let current = processes()
        let listened = [
            audioAddress(kAudioProcessPropertyIsRunning),
            audioAddress(kAudioProcessPropertyDevices, kAudioObjectPropertyScopeInput),
            audioAddress(kAudioProcessPropertyDevices, kAudioObjectPropertyScopeOutput),
        ]
        for process in current where !watched.contains(process) {
            for property in listened {
                var address = property
                AudioObjectAddPropertyListenerBlock(process, &address, .main) { [weak self] _, _ in self?.report() }
            }
        }
        // The listeners of a process that is gone went with it.
        watched = Set(current)

        func running(_ selector: AudioObjectPropertySelector) -> [String] {
            let bundles = current.compactMap { process -> String? in
                guard (audioValue(process, audioAddress(selector), UInt32(0)) ?? 0) != 0,
                      let value = audioValue(process, audioAddress(kAudioProcessPropertyBundleID), nil as Unmanaged<CFString>?),
                      let name = value
                else { return nil }
                // The caller releases the string.
                let bundle = name.takeRetainedValue() as String
                return bundle.isEmpty ? nil : String(bundle.prefix(100))
            }
            return Array(Set(bundles).sorted().prefix(16))
        }
        var output = running(kAudioProcessPropertyIsRunningOutput)
        if output.contains(where: { $0.hasPrefix(netease) }) {
            if neteaseLook == nil {
                let timer = DispatchSource.makeTimerSource(queue: .main)
                timer.schedule(deadline: .now() + 2, repeating: 2)
                timer.setEventHandler { [weak self] in self?.report() }
                timer.activate()
                neteaseLook = timer
            }
            if !neteasePlays() { output.removeAll { $0.hasPrefix(netease) } }
        } else {
            neteaseLook?.cancel()
            neteaseLook = nil
        }
        let now = [output, running(kAudioProcessPropertyIsRunningInput)]
        if now == last { return }
        last = now
        emit(["kind": "audio", "output": now[0], "input": now[1]])
    }
}

// MARK: - Entry

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 2, let parent = pid_t(arguments[1]), parent > 1, getppid() == parent else { exit(2) }

private let parentWatch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
parentWatch.setEventHandler { _exit(0) }
parentWatch.activate()
guard getppid() == parent else { exit(1) }

private let application = NSApplication.shared
application.setActivationPolicy(.prohibited)

switch arguments[0] {
case "--front":
    watchFront()
case "--meeting":
    watchMeeting()
case "--meeting-app":
    watchMeetingApp()
case "--volume":
    watchVolume()
case "--theme":
    themeWatch = ThemeWatch()
case "--music":
    musicWatch = MusicWatch()
case "--audio":
    if #available(macOS 14.2, *) { processWatch = AudioProcessWatch() }
default:
    exit(2)
}

DispatchQueue.global().async {
    while readLine() != nil {}
    _exit(0)
}
application.run()
